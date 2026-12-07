// On-demand EPUB archive reader backed by Rust's `zip` crate.
// Large EPUBs (such as 621 MB fixed-layout books) stay on disk; only the requested
// chapter XHTML, stylesheet, font, or image entry is extracted per call as raw binary bytes.

use crate::book_io::{
    find_matching_file_on_disk, normalize_entry_name, try_advance_doc_id_for_close,
    try_advance_doc_id_for_open, PendingUploadStore, TempFileGuard,
};
use crate::startup::percent_decode_utf8;
use serde::Serialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::State;
use zip::ZipArchive;

const MAX_CONTAINER_BYTES: usize = 1024 * 1024;
const MAX_OPF_BYTES: usize = 16 * 1024 * 1024;
const MAX_EPUB_ENTRY_BYTES: usize = 128 * 1024 * 1024;
const MAX_INITIAL_ENTRY_CAPACITY: usize = 4 * 1024 * 1024;
const MAX_VIEWPORT_PEEK_BYTES: u64 = 16 * 1024;
const MAX_POOLED_READERS: usize = 4;

const ALLOWED_EPUB_FONT_OBFUSCATION_ALGORITHMS: &[&str] = &[
    "http://www.idpf.org/2008/embedding",
    "http://ns.adobe.com/pdf/enc#RC",
];

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EpubViewportDims {
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EpubZipEntry {
    pub filename: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EpubOpenInfo {
    pub title: Option<String>,
    pub is_fixed_layout: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ibooks_binding: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reading_direction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixed_viewport: Option<EpubViewportDims>,
    pub entries: Vec<EpubZipEntry>,
}

struct ActiveEpubArchive {
    doc_id: u32,
    path: PathBuf,
    fingerprint: Option<String>,
    // Keep readers before temp_guard so Rust drops every File handle before removing temp files.
    readers: Vec<ZipArchive<File>>,
    entry_lookup: HashMap<String, String>,
    temp_guard: Option<Arc<TempFileGuard>>,
}

pub struct EpubState {
    active_doc_id: Arc<AtomicU32>,
    active_archive: Arc<Mutex<Option<ActiveEpubArchive>>>,
    pending_uploads: Arc<PendingUploadStore>,
}

impl Default for EpubState {
    fn default() -> Self {
        Self::new()
    }
}

impl EpubState {
    pub fn new() -> Self {
        Self {
            active_doc_id: Arc::new(AtomicU32::new(0)),
            active_archive: Arc::new(Mutex::new(None)),
            pending_uploads: Arc::new(PendingUploadStore::new("epub", "EPUB", "epub")),
        }
    }
}

impl Drop for EpubState {
    fn drop(&mut self) {
        self.pending_uploads.cleanup_all();
        if let Ok(mut guard) = self.active_archive.lock() {
            *guard = None;
        }
    }
}

fn resolve_raw_zip_name(entry_lookup: &HashMap<String, String>, requested: &str) -> Option<String> {
    let normalized = normalize_entry_name(requested);
    if let Some(raw) = entry_lookup.get(&normalized) {
        return Some(raw.clone());
    }

    if normalized.contains('%') {
        let decoded = normalize_entry_name(&percent_decode_utf8(&normalized));
        if let Some(raw) = entry_lookup.get(&decoded) {
            return Some(raw.clone());
        }
        if let Some((_, raw)) = entry_lookup
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(&decoded))
        {
            return Some(raw.clone());
        }
    }

    entry_lookup
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(&normalized))
        .map(|(_, raw)| raw.clone())
}

fn read_zip_entry_limited(
    archive: &mut ZipArchive<File>,
    raw_name: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    let entry = archive
        .by_name(raw_name)
        .map_err(|err| format!("Could not find EPUB entry \"{raw_name}\": {err}"))?;

    if entry.size() > max_bytes as u64 {
        return Err(format!(
            "EPUB entry \"{raw_name}\" ({} bytes) exceeds the safety limit ({max_bytes} bytes).",
            entry.size()
        ));
    }

    let initial_cap = entry
        .size()
        .min(max_bytes as u64)
        .min(MAX_INITIAL_ENTRY_CAPACITY as u64) as usize;
    let mut bytes = Vec::with_capacity(initial_cap);
    entry
        .take((max_bytes + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|err| format!("Could not read EPUB entry \"{raw_name}\": {err}"))?;

    if bytes.len() > max_bytes {
        return Err(format!(
            "EPUB entry \"{raw_name}\" exceeds the safety limit ({max_bytes} bytes)."
        ));
    }

    Ok(bytes)
}

fn decode_xml_text(bytes: &[u8]) -> Result<String, String> {
    let text = String::from_utf8_lossy(bytes);
    let trimmed = text.strip_prefix('\u{feff}').unwrap_or(&text);
    if trimmed.contains('\0') {
        return Err("EPUB metadata file contains unexpected binary data.".to_string());
    }
    Ok(trimmed.to_string())
}

fn strip_xml_comments(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("<!--") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 4..];
        if let Some(end) = after_open.find("-->") {
            rest = &after_open[end + 3..];
        } else {
            return out;
        }
    }
    out.push_str(rest);
    out
}

fn decode_xml_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp_idx) = rest.find('&') {
        out.push_str(&rest[..amp_idx]);
        let after_amp = &rest[amp_idx + 1..];
        if let Some(semi_idx) = after_amp.find(';') {
            let entity = &after_amp[..semi_idx];
            let decoded_char = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => {
                    entity[1..].parse::<u32>().ok().and_then(char::from_u32)
                }
                _ => None,
            };
            if let Some(ch) = decoded_char {
                out.push(ch);
                rest = &after_amp[semi_idx + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after_amp;
    }
    out.push_str(rest);
    out
}

fn find_tag_start_ci(haystack: &str, tag_prefix: &str, from: usize) -> Option<usize> {
    let bytes = haystack.as_bytes();
    let pat = tag_prefix.as_bytes();
    if pat.is_empty() || bytes.len() < pat.len() || from >= bytes.len() {
        return None;
    }
    let mut i = from;
    while i + pat.len() <= bytes.len() {
        if bytes[i..i + pat.len()].eq_ignore_ascii_case(pat) {
            let next_byte = bytes.get(i + pat.len()).copied();
            if next_byte.is_none_or(|b| b.is_ascii_whitespace() || b == b'>' || b == b'/') {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn find_tag_close(xml: &str, open_end: usize) -> Option<usize> {
    let bytes = xml.as_bytes();
    let mut in_quote: Option<u8> = None;
    let mut i = open_end;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = in_quote {
            if b == q {
                in_quote = None;
            }
        } else if b == b'"' || b == b'\'' {
            in_quote = Some(b);
        } else if b == b'>' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn find_closing_tag_ci(xml: &str, tag_name: &str, from: usize) -> Option<usize> {
    let closing = format!("</{tag_name}");
    let bytes = xml.as_bytes();
    let pat = closing.as_bytes();
    let mut i = from;
    while i + pat.len() <= bytes.len() {
        if bytes[i..i + pat.len()].eq_ignore_ascii_case(pat) {
            let next_byte = bytes.get(i + pat.len()).copied();
            if next_byte.is_some_and(|b| b.is_ascii_whitespace() || b == b'>') {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn read_xml_attribute(attrs: &str, target_name: &str) -> Option<String> {
    let bytes = attrs.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        let name_start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' && bytes[i] != b'>' {
            i += 1;
        }
        if name_start == i {
            i += 1;
            continue;
        }
        let attr_name = &attrs[name_start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let quote = bytes[i];
        if quote != b'"' && quote != b'\'' {
            continue;
        }
        i += 1;
        let val_start = i;
        while i < bytes.len() && bytes[i] != quote {
            i += 1;
        }
        let val = &attrs[val_start..i];
        if i < bytes.len() {
            i += 1;
        }
        if attr_name.eq_ignore_ascii_case(target_name) {
            return Some(decode_xml_entities(val));
        }
    }
    None
}

pub(crate) fn extract_container_opf_path(container_xml: &str) -> Option<String> {
    let cleaned = strip_xml_comments(container_xml);
    let mut pos = 0;
    let mut fallback: Option<String> = None;

    while let Some(tag_start) = find_tag_start_ci(&cleaned, "<rootfile", pos) {
        let Some(tag_end) = find_tag_close(&cleaned, tag_start + 9) else {
            break;
        };
        let attrs = &cleaned[tag_start + 9..tag_end];
        if let Some(full_path) = read_xml_attribute(attrs, "full-path") {
            let normalized = normalize_entry_name(full_path.trim());
            if !normalized.is_empty() {
                let media_type = read_xml_attribute(attrs, "media-type");
                if media_type
                    .as_deref()
                    .is_some_and(|mt| mt.trim().eq_ignore_ascii_case("application/oebps-package+xml"))
                {
                    return Some(normalized);
                }
                if fallback.is_none() {
                    fallback = Some(normalized);
                }
            }
        }
        pos = tag_end + 1;
    }

    fallback
}

fn validate_opf_structure_cleaned(cleaned_opf: &str) -> Result<(), String> {
    let has_package = find_tag_start_ci(cleaned_opf, "<package", 0).is_some();
    let has_manifest = find_tag_start_ci(cleaned_opf, "<manifest", 0).is_some();
    let has_spine = find_tag_start_ci(cleaned_opf, "<spine", 0).is_some();

    if !has_package || !has_manifest || !has_spine {
        return Err(
            "Invalid EPUB: package file (.opf) is missing required EPUB structure.".to_string(),
        );
    }
    Ok(())
}

fn normalize_opf_direction(raw: Option<String>) -> Option<String> {
    let value = raw?.trim().to_ascii_lowercase();
    match value.as_str() {
        "rtl" => Some("rtl".to_string()),
        "ltr" => Some("ltr".to_string()),
        _ => None,
    }
}

pub(crate) fn detect_package_dir_in_opf(cleaned_opf: &str) -> Option<String> {
    let tag_start = find_tag_start_ci(cleaned_opf, "<package", 0)?;
    let tag_end = find_tag_close(cleaned_opf, tag_start + 8)?;
    let attrs = &cleaned_opf[tag_start + 8..tag_end];
    normalize_opf_direction(read_xml_attribute(attrs, "dir"))
}

pub(crate) fn detect_reading_direction_in_opf(cleaned_opf: &str) -> Option<String> {
    let spine_dir = find_tag_start_ci(cleaned_opf, "<spine", 0)
        .and_then(|start| find_tag_close(cleaned_opf, start + 6).map(|end| &cleaned_opf[start + 6..end]))
        .and_then(|attrs| normalize_opf_direction(read_xml_attribute(attrs, "page-progression-direction")));
    spine_dir.or_else(|| detect_package_dir_in_opf(cleaned_opf))
}

#[derive(Default)]
struct OpfMetaSummary {
    explicit_layout: Option<bool>,
    legacy_fixed_layout: bool,
    ibooks_binding: Option<bool>,
    rendition_viewport: Option<EpubViewportDims>,
}

fn parse_bool_flag(raw: &str) -> Option<bool> {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("true") {
        Some(true)
    } else if trimmed.eq_ignore_ascii_case("false") {
        Some(false)
    } else {
        None
    }
}

fn scan_opf_meta_tags(cleaned_opf: &str) -> OpfMetaSummary {
    let mut summary = OpfMetaSummary::default();
    let mut pos = 0usize;

    while let Some(tag_start) = find_tag_start_ci(cleaned_opf, "<meta", pos) {
        let Some(tag_end) = find_tag_close(cleaned_opf, tag_start + 5) else {
            break;
        };
        let self_closing = cleaned_opf[..tag_end].trim_end().ends_with('/');
        let attrs = &cleaned_opf[tag_start + 5..tag_end];

        let property = read_xml_attribute(attrs, "property");
        let refines = read_xml_attribute(attrs, "refines");
        let name = read_xml_attribute(attrs, "name");
        let content = read_xml_attribute(attrs, "content");

        if !self_closing
            && let Some(close_start) = find_closing_tag_ci(cleaned_opf, "meta", tag_end + 1)
        {
            if refines.is_none()
                && let Some(prop) = property.as_deref().map(str::trim)
            {
                let inner = decode_xml_entities(cleaned_opf[tag_end + 1..close_start].trim());
                if prop.eq_ignore_ascii_case("rendition:layout") {
                    if inner.trim().eq_ignore_ascii_case("pre-paginated") {
                        summary.explicit_layout = Some(true);
                    } else if inner.trim().eq_ignore_ascii_case("reflowable") {
                        summary.explicit_layout = Some(false);
                    }
                } else if prop.eq_ignore_ascii_case("ibooks:binding") {
                    if let Some(val) = parse_bool_flag(&inner) {
                        summary.ibooks_binding = Some(val);
                    }
                } else if prop.eq_ignore_ascii_case("rendition:viewport")
                    && summary.rendition_viewport.is_none()
                {
                    summary.rendition_viewport = parse_viewport_content(&inner);
                }
            }
            pos = close_start + 7;
            continue;
        }

        if let (Some(meta_name), Some(raw_val)) =
            (name.as_deref().map(str::trim), content.as_deref())
        {
            if meta_name.eq_ignore_ascii_case("fixed-layout")
                && raw_val.trim().eq_ignore_ascii_case("true")
            {
                summary.legacy_fixed_layout = true;
            } else if meta_name.eq_ignore_ascii_case("ibooks:binding") {
                if let Some(val) = parse_bool_flag(raw_val) {
                    summary.ibooks_binding = Some(val);
                }
            } else if meta_name.eq_ignore_ascii_case("rendition:viewport")
                && summary.rendition_viewport.is_none()
            {
                summary.rendition_viewport = parse_viewport_content(raw_val);
            }
        }

        pos = tag_end + 1;
    }

    summary
}

fn detect_fixed_layout_from_meta(
    meta: &OpfMetaSummary,
    display_options_xml: Option<&str>,
) -> bool {
    if let Some(is_fixed) = meta.explicit_layout {
        return is_fixed;
    }
    if meta.legacy_fixed_layout {
        return true;
    }

    if let Some(options_xml) = display_options_xml {
        let cleaned_opts = strip_xml_comments(options_xml);
        let mut opt_pos = 0;
        while let Some(tag_start) = find_tag_start_ci(&cleaned_opts, "<option", opt_pos) {
            let Some(tag_end) = find_tag_close(&cleaned_opts, tag_start + 7) else {
                break;
            };
            let attrs = &cleaned_opts[tag_start + 7..tag_end];
            if read_xml_attribute(attrs, "name")
                .as_deref()
                .is_some_and(|n| n.trim().eq_ignore_ascii_case("fixed-layout"))
                && let Some(close_start) = find_closing_tag_ci(&cleaned_opts, "option", tag_end + 1)
            {
                let inner = cleaned_opts[tag_end + 1..close_start].trim();
                if inner.eq_ignore_ascii_case("true") {
                    return true;
                }
            }
            opt_pos = tag_end + 1;
        }
    }

    false
}

#[cfg(test)]
pub(crate) fn detect_fixed_layout_in_opf(opf_xml: &str, display_options_xml: Option<&str>) -> bool {
    let cleaned = strip_xml_comments(opf_xml);
    let meta = scan_opf_meta_tags(&cleaned);
    detect_fixed_layout_from_meta(&meta, display_options_xml)
}

#[cfg(test)]
pub(crate) fn detect_ibooks_binding_in_opf(opf_xml: &str) -> Option<bool> {
    let cleaned = strip_xml_comments(opf_xml);
    scan_opf_meta_tags(&cleaned).ibooks_binding
}

fn strip_inner_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn extract_title_from_cleaned_opf(cleaned_opf: &str) -> Option<String> {
    for tag_name in ["dc:title", "title"] {
        let open_prefix = format!("<{tag_name}");
        if let Some(tag_start) = find_tag_start_ci(cleaned_opf, &open_prefix, 0)
            && let Some(tag_end) = find_tag_close(cleaned_opf, tag_start + open_prefix.len())
            && !cleaned_opf[..tag_end].trim_end().ends_with('/')
            && let Some(close_start) = find_closing_tag_ci(cleaned_opf, tag_name, tag_end + 1)
        {
            let raw_inner = &cleaned_opf[tag_end + 1..close_start];
            let plain = decode_xml_entities(&strip_inner_tags(raw_inner));
            let collapsed: String = plain.split_whitespace().collect::<Vec<_>>().join(" ");
            if !collapsed.is_empty() {
                return Some(collapsed);
            }
        }
    }
    None
}

pub(crate) fn parse_viewport_content(raw: &str) -> Option<EpubViewportDims> {
    let mut width: Option<f32> = None;
    let mut height: Option<f32> = None;
    let bytes = raw.as_bytes();
    let mut i = 0usize;

    let is_sep = |b: u8| b == b',' || b == b';' || b.is_ascii_whitespace();

    while i < bytes.len() {
        while i < bytes.len() && is_sep(bytes[i]) {
            i += 1;
        }
        let key_start = i;
        while i < bytes.len() && bytes[i] != b'=' && !is_sep(bytes[i]) {
            i += 1;
        }
        let key = &raw[key_start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let val_start = i;
        while i < bytes.len() && !is_sep(bytes[i]) {
            i += 1;
        }
        let val_str = raw[val_start..i].trim();
        // Check trailing `px` on raw bytes first so multi-byte UTF-8 characters never split mid-codepoint.
        let val_bytes = val_str.as_bytes();
        let num_str = if val_bytes.len() >= 2
            && val_bytes[val_bytes.len() - 2..].eq_ignore_ascii_case(b"px")
        {
            val_str[..val_str.len() - 2].trim()
        } else {
            val_str
        };
        if let Ok(num) = num_str.parse::<f32>()
            && num.is_finite()
            && num > 0.0
        {
            if key.eq_ignore_ascii_case("width") {
                width = Some(num);
            } else if key.eq_ignore_ascii_case("height") {
                height = Some(num);
            }
        }
    }

    match (width, height) {
        (Some(w), Some(h)) => Some(EpubViewportDims { width: w, height: h }),
        _ => None,
    }
}

#[cfg(test)]
pub(crate) fn extract_viewport_from_opf(opf_xml: &str) -> Option<EpubViewportDims> {
    let cleaned = strip_xml_comments(opf_xml);
    scan_opf_meta_tags(&cleaned).rendition_viewport
}

pub(crate) fn extract_viewport_from_markup(markup: &str) -> Option<EpubViewportDims> {
    let cleaned = strip_xml_comments(markup);

    let mut pos = 0usize;
    while let Some(tag_start) = find_tag_start_ci(&cleaned, "<meta", pos) {
        let Some(tag_end) = find_tag_close(&cleaned, tag_start + 5) else {
            break;
        };
        let attrs = &cleaned[tag_start + 5..tag_end];
        if read_xml_attribute(attrs, "name")
            .as_deref()
            .is_some_and(|n| n.trim().eq_ignore_ascii_case("viewport"))
            && let Some(content) = read_xml_attribute(attrs, "content")
            && let Some(dims) = parse_viewport_content(&content)
        {
            return Some(dims);
        }
        pos = tag_end + 1;
    }

    let mut svg_pos = 0usize;
    while let Some(tag_start) = find_tag_start_ci(&cleaned, "<svg", svg_pos) {
        let Some(tag_end) = find_tag_close(&cleaned, tag_start + 4) else {
            break;
        };
        let attrs = &cleaned[tag_start + 4..tag_end];
        if let Some(view_box) = read_xml_attribute(attrs, "viewBox") {
            let nums: Vec<f32> = view_box
                .split(|c: char| c == ',' || c.is_ascii_whitespace())
                .filter(|s| !s.is_empty())
                .filter_map(|s| s.parse::<f32>().ok())
                .collect();
            if nums.len() >= 4
                && nums[2].is_finite()
                && nums[2] > 0.0
                && nums[3].is_finite()
                && nums[3] > 0.0
            {
                return Some(EpubViewportDims {
                    width: nums[2],
                    height: nums[3],
                });
            }
        }
        svg_pos = tag_end + 1;
    }

    None
}

fn resolve_opf_relative_path(opf_path: &str, href: &str) -> String {
    let without_frag = href.split('#').next().unwrap_or(href);
    let without_query = without_frag.split('?').next().unwrap_or(without_frag);
    let decoded = if without_query.contains('%') {
        percent_decode_utf8(without_query)
    } else {
        without_query.to_string()
    };
    let clean_href = decoded.replace('\\', "/");

    let mut stack: Vec<String> = Vec::new();
    if !clean_href.starts_with('/')
        && let Some((base_dir, _)) = opf_path.rsplit_once('/')
    {
        for seg in base_dir.split('/').filter(|s| !s.is_empty()) {
            stack.push(seg.to_string());
        }
    }

    for seg in clean_href.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            stack.pop();
        } else {
            stack.push(seg.to_string());
        }
    }

    stack.join("/")
}

fn detect_fixed_viewport(
    archive: &mut ZipArchive<File>,
    entry_lookup: &HashMap<String, String>,
    opf_path: &str,
    cleaned_opf: &str,
    opf_meta: &OpfMetaSummary,
) -> Option<EpubViewportDims> {
    if let Some(dims) = opf_meta.rendition_viewport {
        return Some(dims);
    }

    let mut manifest_items: HashMap<String, (String, bool)> = HashMap::new();
    let mut pos = 0usize;
    while let Some(tag_start) = find_tag_start_ci(cleaned_opf, "<item", pos) {
        let Some(tag_end) = find_tag_close(cleaned_opf, tag_start + 5) else {
            break;
        };
        let attrs = &cleaned_opf[tag_start + 5..tag_end];
        if let (Some(id), Some(href)) = (
            read_xml_attribute(attrs, "id"),
            read_xml_attribute(attrs, "href"),
        ) {
            let props = read_xml_attribute(attrs, "properties").unwrap_or_default();
            let is_nav = props
                .split_whitespace()
                .any(|token| token.eq_ignore_ascii_case("nav"));
            let resolved = resolve_opf_relative_path(opf_path, href.trim());
            if !id.trim().is_empty() && !resolved.is_empty() {
                manifest_items.insert(id.trim().to_string(), (resolved, is_nav));
            }
        }
        pos = tag_end + 1;
    }

    let mut spine_entries: Vec<(String, bool)> = Vec::new();
    let mut spine_pos = 0usize;
    while let Some(tag_start) = find_tag_start_ci(cleaned_opf, "<itemref", spine_pos) {
        let Some(tag_end) = find_tag_close(cleaned_opf, tag_start + 8) else {
            break;
        };
        let attrs = &cleaned_opf[tag_start + 8..tag_end];
        if let Some(idref) = read_xml_attribute(attrs, "idref")
            && let Some((path, is_nav)) = manifest_items.get(idref.trim())
        {
            spine_entries.push((path.clone(), *is_nav));
        }
        spine_pos = tag_end + 1;
    }

    let mut candidates: Vec<String> = Vec::with_capacity(8);
    // Prefer interior non-cover (index > 0), non-nav spine pages so cover and TOC overrides never win.
    for (idx, (path, is_nav)) in spine_entries.iter().enumerate() {
        if idx > 0 && !*is_nav && !candidates.contains(path) {
            candidates.push(path.clone());
            if candidates.len() >= 6 {
                break;
            }
        }
    }
    if let Some((cover_path, is_nav)) = spine_entries.first()
        && !*is_nav
        && !candidates.contains(cover_path)
    {
        candidates.push(cover_path.clone());
    }
    for (path, _) in &spine_entries {
        if !candidates.contains(path) {
            candidates.push(path.clone());
            if candidates.len() >= 8 {
                break;
            }
        }
    }

    let mut buf = Vec::with_capacity(MAX_VIEWPORT_PEEK_BYTES as usize);
    for cand_path in candidates {
        let Some(raw_name) = resolve_raw_zip_name(entry_lookup, &cand_path) else {
            continue;
        };
        let Ok(entry) = archive.by_name(&raw_name) else {
            continue;
        };
        buf.clear();
        if entry.take(MAX_VIEWPORT_PEEK_BYTES).read_to_end(&mut buf).is_err() {
            continue;
        }
        let text = String::from_utf8_lossy(&buf);
        let cleaned_text = text.strip_prefix('\u{feff}').unwrap_or(&text);
        if cleaned_text.contains('\0') {
            continue;
        }
        if let Some(dims) = extract_viewport_from_markup(cleaned_text) {
            return Some(dims);
        }
    }

    None
}

pub(crate) fn check_epub_encryption_xml(encryption_xml: &str) -> Result<(), String> {
    let cleaned = strip_xml_comments(encryption_xml);
    let bytes = cleaned.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        let Some(rel_lt) = cleaned[i..].find('<') else {
            break;
        };
        let tag_start = i + rel_lt;
        let after_lt = tag_start + 1;
        if after_lt >= bytes.len() {
            break;
        }
        // Skip closing tags, processing instructions (`<?`), and declarations (`<!`).
        if matches!(bytes[after_lt], b'/' | b'?' | b'!') {
            i = after_lt;
            continue;
        }

        let mut name_end = after_lt;
        while name_end < bytes.len()
            && !bytes[name_end].is_ascii_whitespace()
            && bytes[name_end] != b'>'
            && bytes[name_end] != b'/'
        {
            name_end += 1;
        }
        let full_tag_name = &cleaned[after_lt..name_end];
        let local_name = full_tag_name
            .rsplit_once(':')
            .map_or(full_tag_name, |(_, local)| local);

        let Some(tag_end) = find_tag_close(&cleaned, name_end) else {
            break;
        };

        if local_name.eq_ignore_ascii_case("EncryptionMethod") {
            let attrs = &cleaned[name_end..tag_end];
            let algorithm = read_xml_attribute(attrs, "Algorithm");
            let is_font_obfuscation = algorithm.as_deref().is_some_and(|alg| {
                let trimmed = alg.trim();
                ALLOWED_EPUB_FONT_OBFUSCATION_ALGORITHMS.contains(&trimmed)
            });
            if !is_font_obfuscation {
                return Err("This EPUB is DRM-protected and cannot be opened.".to_string());
            }
        }

        i = tag_end + 1;
    }

    Ok(())
}

type OpenedEpubArchive = (EpubOpenInfo, ZipArchive<File>, HashMap<String, String>);

fn open_epub_archive_from_path(path: &Path) -> Result<OpenedEpubArchive, String> {
    let file = File::open(path).map_err(|err| format!("Could not open EPUB file: {err}"))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|err| format!("This file is corrupted or is not a valid EPUB archive: {err}"))?;

    if archive.is_empty() {
        return Err("This EPUB archive is empty.".to_string());
    }
    if archive.len() > crate::book_io::MAX_ARCHIVE_ENTRIES {
        return Err(format!(
            "This EPUB archive has too many entries ({} > {}).",
            archive.len(),
            crate::book_io::MAX_ARCHIVE_ENTRIES
        ));
    }

    let mut entries = Vec::with_capacity(archive.len());
    let mut entry_lookup = HashMap::with_capacity(archive.len());

    for index in 0..archive.len() {
        let entry = archive
            .by_index_raw(index)
            .map_err(|err| format!("Corrupted EPUB ZIP directory: {err}"))?;
        let raw_name = entry.name().to_string();
        if entry.is_dir() || raw_name.ends_with('/') || raw_name.ends_with('\\') {
            continue;
        }
        if entry.encrypted() {
            return Err("This EPUB archive is password-protected and cannot be opened.".to_string());
        }
        let normalized = normalize_entry_name(&raw_name);
        if normalized.is_empty() {
            continue;
        }
        let size = entry.size();
        entry_lookup.entry(normalized.clone()).or_insert(raw_name);
        entries.push(EpubZipEntry {
            filename: normalized,
            size,
        });
    }

    if entries.is_empty() {
        return Err("This EPUB archive does not contain any readable files.".to_string());
    }

    if let Some(enc_raw) = resolve_raw_zip_name(&entry_lookup, "META-INF/encryption.xml") {
        let enc_bytes = read_zip_entry_limited(&mut archive, &enc_raw, MAX_CONTAINER_BYTES)?;
        let enc_xml = decode_xml_text(&enc_bytes)?;
        check_epub_encryption_xml(&enc_xml)?;
    }

    let container_raw = resolve_raw_zip_name(&entry_lookup, "META-INF/container.xml")
        .ok_or_else(|| "Invalid EPUB: missing META-INF/container.xml.".to_string())?;
    let container_bytes = read_zip_entry_limited(&mut archive, &container_raw, MAX_CONTAINER_BYTES)?;
    let container_xml = decode_xml_text(&container_bytes)?;
    let opf_path = extract_container_opf_path(&container_xml).ok_or_else(|| {
        "Invalid EPUB: missing package document (.opf) in META-INF/container.xml.".to_string()
    })?;

    let opf_raw = resolve_raw_zip_name(&entry_lookup, &opf_path)
        .ok_or_else(|| format!("Invalid EPUB: missing package file ({opf_path})."))?;
    let opf_bytes = read_zip_entry_limited(&mut archive, &opf_raw, MAX_OPF_BYTES)?;
    let opf_xml = decode_xml_text(&opf_bytes)?;
    let cleaned_opf = strip_xml_comments(&opf_xml);
    validate_opf_structure_cleaned(&cleaned_opf)?;

    let display_options_xml =
        resolve_raw_zip_name(&entry_lookup, "META-INF/com.apple.ibooks.display-options.xml")
            .or_else(|| {
                resolve_raw_zip_name(&entry_lookup, "META-INF/com.kobobooks.display-options.xml")
            })
            .and_then(|raw| read_zip_entry_limited(&mut archive, &raw, MAX_CONTAINER_BYTES).ok())
            .and_then(|bytes| decode_xml_text(&bytes).ok());

    let opf_meta = scan_opf_meta_tags(&cleaned_opf);
    let is_fixed_layout = detect_fixed_layout_from_meta(&opf_meta, display_options_xml.as_deref());
    let ibooks_binding = opf_meta.ibooks_binding;
    let package_dir = detect_package_dir_in_opf(&cleaned_opf);
    let reading_direction = detect_reading_direction_in_opf(&cleaned_opf);
    let title = extract_title_from_cleaned_opf(&cleaned_opf);
    let fixed_viewport = if is_fixed_layout {
        detect_fixed_viewport(&mut archive, &entry_lookup, &opf_path, &cleaned_opf, &opf_meta)
    } else {
        None
    };

    Ok((
        EpubOpenInfo {
            title,
            is_fixed_layout,
            ibooks_binding,
            reading_direction,
            package_dir,
            fixed_viewport,
            entries,
        },
        archive,
        entry_lookup,
    ))
}

fn begin_epub_open(state: &EpubState, doc_id: u32) -> bool {
    if !try_advance_doc_id_for_open(&state.active_doc_id, doc_id) {
        return false;
    }
    state
        .pending_uploads
        .cleanup_up_to(doc_id.saturating_sub(1));
    if let Ok(mut guard) = state.active_archive.lock() {
        *guard = None;
    }
    true
}

async fn open_disk_path_in_state(
    state: &EpubState,
    doc_id: u32,
    disk_path: PathBuf,
    temp_guard: Option<Arc<TempFileGuard>>,
) -> Result<EpubOpenInfo, String> {
    let active_doc_id = Arc::clone(&state.active_doc_id);
    let active_archive = Arc::clone(&state.active_archive);

    tauri::async_runtime::spawn_blocking(move || {
        open_epub_path_in_parts(&active_doc_id, &active_archive, doc_id, disk_path, temp_guard)
    })
    .await
    .map_err(|err| format!("EPUB open task failed: {err}"))?
}

fn open_epub_path_in_parts(
    active_doc_id: &AtomicU32,
    active_archive: &Mutex<Option<ActiveEpubArchive>>,
    doc_id: u32,
    path: PathBuf,
    temp_guard: Option<Arc<TempFileGuard>>,
) -> Result<EpubOpenInfo, String> {
    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        drop(temp_guard);
        return Err("EPUB opening was cancelled.".to_string());
    }

    let (info, reader, entry_lookup) = open_epub_archive_from_path(&path)?;
    let fingerprint = crate::book_io::compute_file_fingerprint(&path).ok();

    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        drop(reader);
        drop(temp_guard);
        return Err("EPUB opening was cancelled.".to_string());
    }

    let mut guard = active_archive
        .lock()
        .map_err(|_| "EPUB archive state lock poisoned.".to_string())?;
    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        drop(reader);
        drop(temp_guard);
        return Err("EPUB opening was cancelled.".to_string());
    }

    *guard = Some(ActiveEpubArchive {
        doc_id,
        path,
        fingerprint,
        readers: vec![reader],
        entry_lookup,
        temp_guard,
    });

    Ok(info)
}

#[cfg(test)]
fn open_epub_path_in_state(
    state: &EpubState,
    doc_id: u32,
    path: PathBuf,
    temp_guard: Option<Arc<TempFileGuard>>,
) -> Result<EpubOpenInfo, String> {
    open_epub_path_in_parts(
        &state.active_doc_id,
        &state.active_archive,
        doc_id,
        path,
        temp_guard,
    )
}

fn read_entry_bytes_from_parts(
    active_doc_id: &AtomicU32,
    active_archive: &Mutex<Option<ActiveEpubArchive>>,
    doc_id: u32,
    name: &str,
) -> Result<Vec<u8>, String> {
    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        return Ok(Vec::new());
    }

    // Check out a pooled ZipArchive reader (plus TempFileGuard clone) and release the lock
    // immediately so concurrent reads do not block each other or book-closing cleanup.
    let (path, temp_guard, raw_name, pooled_reader) = {
        let mut guard = active_archive
            .lock()
            .map_err(|_| "EPUB archive state lock poisoned.".to_string())?;
        let Some(active) = guard.as_mut() else {
            return Ok(Vec::new());
        };
        if active.doc_id != doc_id || doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Ok(Vec::new());
        }
        let Some(raw_name) = resolve_raw_zip_name(&active.entry_lookup, name) else {
            return Err(format!("EPUB entry not found: {name}"));
        };
        (
            active.path.clone(),
            active.temp_guard.clone(),
            raw_name,
            active.readers.pop(),
        )
    };

    let mut reader = match pooled_reader {
        Some(existing) => existing,
        None => {
            let file =
                File::open(&path).map_err(|err| format!("Could not reopen EPUB archive: {err}"))?;
            ZipArchive::new(file)
                .map_err(|err| format!("Could not inspect EPUB archive: {err}"))?
        }
    };

    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        drop(reader);
        drop(temp_guard);
        return Ok(Vec::new());
    }

    let read_res = read_zip_entry_limited(&mut reader, &raw_name, MAX_EPUB_ENTRY_BYTES);

    if doc_id == active_doc_id.load(Ordering::SeqCst)
        && let Ok(mut guard) = active_archive.lock()
        && let Some(active) = guard.as_mut()
        && active.doc_id == doc_id
        && active.readers.len() < MAX_POOLED_READERS
    {
        active.readers.push(reader);
        return read_res;
    }

    // Ensure the File handle inside `reader` closes before `temp_guard` can delete a temp file.
    drop(reader);
    drop(temp_guard);

    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        return Ok(Vec::new());
    }

    read_res
}

#[cfg(test)]
pub(crate) fn read_entry_bytes(
    state: &EpubState,
    doc_id: u32,
    name: &str,
) -> Result<Vec<u8>, String> {
    read_entry_bytes_from_parts(&state.active_doc_id, &state.active_archive, doc_id, name)
}

pub(crate) fn close_epub_internal(state: &EpubState, doc_id: u32) -> bool {
    if !try_advance_doc_id_for_close(&state.active_doc_id, doc_id) {
        return false;
    }
    state.pending_uploads.cleanup_up_to(doc_id);
    if let Ok(mut guard) = state.active_archive.lock()
        && guard.as_ref().is_some_and(|active| active.doc_id <= doc_id)
    {
        *guard = None;
    }
    true
}

/// Tries to open an EPUB straight from disk if its filename and byte size match a local folder.
/// Returns `Ok(None)` when the frontend should stream raw binary chunks to a temporary file.
#[tauri::command]
pub async fn epub_open_file(
    state: State<'_, EpubState>,
    doc_id: u32,
    name: String,
    size: u64,
    fingerprint: String,
) -> Result<Option<EpubOpenInfo>, String> {
    if !begin_epub_open(&state, doc_id) {
        return Err("EPUB opening was cancelled.".to_string());
    }

    let matched = tauri::async_runtime::spawn_blocking(move || {
        find_matching_file_on_disk(&name, size, "epub", &fingerprint)
    })
    .await
    .map_err(|err| format!("EPUB disk lookup failed: {err}"))?;

    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Err("EPUB opening was cancelled.".to_string());
    }

    if let Some(disk_path) = matched {
        let info = open_disk_path_in_state(&state, doc_id, disk_path, None).await?;
        return Ok(Some(info));
    }

    let pending_uploads = Arc::clone(&state.pending_uploads);
    let active_doc_id = Arc::clone(&state.active_doc_id);
    tauri::async_runtime::spawn_blocking(move || {
        pending_uploads.create_upload(doc_id, &active_doc_id)
    })
    .await
    .map_err(|err| format!("EPUB upload setup task failed: {err}"))??;

    Ok(None)
}

/// Opens the EPUB passed at app startup directly from disk without copying chunks.
#[tauri::command]
pub async fn epub_open_startup_file(
    state: State<'_, EpubState>,
    startup_state: State<'_, crate::startup::StartupState>,
    doc_id: u32,
) -> Result<EpubOpenInfo, String> {
    let Some(disk_path) = startup_state.get_path() else {
        return Err("No startup EPUB file is pending.".to_string());
    };

    if !begin_epub_open(&state, doc_id) {
        return Err("EPUB opening was cancelled.".to_string());
    }

    open_disk_path_in_state(&state, doc_id, disk_path, None).await
}

/// Appends one raw binary file chunk (never JSON byte arrays) to a pending streamed EPUB.
#[tauri::command]
pub fn epub_append_stream_chunk(
    state: State<'_, EpubState>,
    request: Request<'_>,
) -> Result<(), String> {
    let doc_id = request
        .headers()
        .get("x-doc-id")
        .and_then(|val| val.to_str().ok())
        .and_then(|val| val.parse::<u32>().ok())
        .ok_or_else(|| "Missing x-doc-id header on EPUB chunk.".to_string())?;

    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(());
    }

    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw binary EPUB chunk.".to_string());
    };

    state
        .pending_uploads
        .append_chunk(doc_id, &state.active_doc_id, bytes)
}

/// Flushes a streamed temporary EPUB file and opens its ZIP index in Rust.
#[tauri::command]
pub async fn epub_finish_stream_open(
    state: State<'_, EpubState>,
    doc_id: u32,
) -> Result<EpubOpenInfo, String> {
    let pending_uploads = Arc::clone(&state.pending_uploads);
    let active_doc_id = Arc::clone(&state.active_doc_id);
    let (temp_path, temp_guard) = tauri::async_runtime::spawn_blocking(move || {
        pending_uploads.finish_upload(doc_id, &active_doc_id)
    })
    .await
    .map_err(|err| format!("EPUB upload finish task failed: {err}"))??;

    open_disk_path_in_state(&state, doc_id, temp_path, Some(temp_guard)).await
}

/// Extracts one EPUB archive entry on demand as raw binary bytes.
#[tauri::command]
pub async fn epub_read_entry(
    state: State<'_, EpubState>,
    doc_id: u32,
    name: String,
) -> Result<Response, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(Response::new(Vec::new()));
    }

    let active_doc_id = Arc::clone(&state.active_doc_id);
    let active_archive = Arc::clone(&state.active_archive);

    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read_entry_bytes_from_parts(&active_doc_id, &active_archive, doc_id, &name)
    })
    .await
    .map_err(|err| format!("EPUB entry read task failed: {err}"))??;

    Ok(Response::new(bytes))
}

/// Decodes, optionally crops (left/right spread half), and downscales one EPUB image entry
/// in Rust into a small JPEG thumbnail.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn epub_render_thumbnail(
    state: State<'_, EpubState>,
    thumb_state: State<'_, crate::thumbnails::ThumbnailState>,
    doc_id: u32,
    entry_path: String,
    max_dim: Option<u32>,
    crop: Option<String>,
    viewport_width: Option<u32>,
    viewport_height: Option<u32>,
) -> Result<Response, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(Response::new(Vec::new()));
    }

    let thumb_crop = crate::thumbnails::ThumbCrop::from_opt(crop.as_deref());
    let viewport = match (viewport_width, viewport_height) {
        (Some(w), Some(h)) if w > 0 && h > 0 => Some((w, h)),
        _ => None,
    };
    let cap = crate::thumbnails::clamp_thumb_max_dim(
        max_dim.unwrap_or(crate::thumbnails::DEFAULT_THUMB_MAX_DIM),
    );
    let norm_path = normalize_entry_name(&entry_path);
    let fp = {
        let guard = state
            .active_archive
            .lock()
            .map_err(|_| "EPUB archive state lock poisoned.".to_string())?;
        let Some(active) = guard.as_ref() else {
            return Ok(Response::new(Vec::new()));
        };
        if active.doc_id != doc_id {
            return Ok(Response::new(Vec::new()));
        }
        active.fingerprint.clone()
    };

    let hash = crate::thumbnails::fnv1a_64_hex(&norm_path);
    let vp_tag = match viewport {
        Some((vw, vh)) => format!("_v{vw}x{vh}"),
        None => String::new(),
    };
    let ram_key = format!("e2_{hash}_{}{vp_tag}_m{cap}", thumb_crop.tag());
    let disk_name = format!("{ram_key}.jpg");
    if let Some(cached) = thumb_state.get_cached("epub", doc_id, &ram_key, fp.as_deref(), &disk_name)
    {
        return Ok(Response::new(cached));
    }

    let active_doc_id = Arc::clone(&state.active_doc_id);
    let active_archive = Arc::clone(&state.active_archive);
    let decode_gate = thumb_state.decode_gate();
    let jpeg = tauri::async_runtime::spawn_blocking(move || {
        let _permit = decode_gate.acquire()?;
        if doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Ok(Vec::new());
        }
        let raw = read_entry_bytes_from_parts(&active_doc_id, &active_archive, doc_id, &norm_path)?;
        if raw.is_empty() || doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Ok(Vec::new());
        }
        crate::thumbnails::decode_and_resize_to_jpeg_with_viewport(&raw, cap, thumb_crop, viewport)
    })
    .await
    .map_err(|err| format!("EPUB thumbnail task failed: {err}"))??;

    if jpeg.is_empty() || doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(Response::new(Vec::new()));
    }

    thumb_state.store_cached("epub", doc_id, ram_key, fp, disk_name, jpeg.clone());
    Ok(Response::new(jpeg))
}

/// Closes the active EPUB archive, clears pooled ZIP readers, and removes any temporary file.
#[tauri::command]
pub fn epub_close(
    app: tauri::AppHandle,
    state: State<'_, EpubState>,
    thumb_state: State<'_, crate::thumbnails::ThumbnailState>,
    doc_id: u32,
) -> Result<(), String> {
    let closed = close_epub_internal(&state, doc_id);
    thumb_state.clear_format_doc("epub", doc_id);
    if closed {
        crate::epub_capture::destroy_capture_window(&app);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;
    use std::sync::atomic::AtomicU64;
    use std::time::{Duration, Instant};
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    static EPUB_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let seq = EPUB_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "setsuha-epub-test-{}-{seq}-{label}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_test_epub(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).expect("create test epub");
        let mut writer = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, data) in entries {
            writer.start_file(*name, opts).expect("start zip entry");
            writer.write_all(data).expect("write zip entry");
        }
        writer.finish().expect("finish zip");
    }

    #[test]
    fn rejects_corrupted_and_invalid_epubs() {
        let dir = TempDirGuard::new("invalid");

        // 1. Empty file
        let empty_path = dir.0.join("empty.epub");
        fs::write(&empty_path, b"").unwrap();
        assert!(open_epub_archive_from_path(&empty_path).is_err());

        // 2. Non-ZIP garbage bytes
        let garbage_path = dir.0.join("garbage.epub");
        fs::write(&garbage_path, b"not a zip archive at all").unwrap();
        assert!(open_epub_archive_from_path(&garbage_path).is_err());

        // 3. Valid ZIP missing META-INF/container.xml
        let no_container_path = dir.0.join("no-container.epub");
        write_test_epub(
            &no_container_path,
            &[("mimetype", b"application/epub+zip"), ("ch1.xhtml", b"<html/>")],
        );
        let err_no_container =
            open_epub_archive_from_path(&no_container_path).expect_err("missing container should fail");
        assert!(err_no_container.contains("container.xml"));

        // 4. container.xml pointing to missing .opf
        let missing_opf_path = dir.0.join("missing-opf.epub");
        let container_xml = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;
        write_test_epub(
            &missing_opf_path,
            &[("META-INF/container.xml", container_xml)],
        );
        let err_missing_opf =
            open_epub_archive_from_path(&missing_opf_path).expect_err("missing opf should fail");
        assert!(err_missing_opf.contains("OEBPS/content.opf"));

        // 5. Corrupt non-OPF content inside content.opf
        let corrupt_opf_path = dir.0.join("corrupt-opf.epub");
        write_test_epub(
            &corrupt_opf_path,
            &[
                ("META-INF/container.xml", container_xml),
                ("OEBPS/content.opf", b"<not-an-opf>broken</not-an-opf>"),
            ],
        );
        let err_corrupt_opf =
            open_epub_archive_from_path(&corrupt_opf_path).expect_err("corrupt opf should fail");
        assert!(err_corrupt_opf.contains("required EPUB structure"));
    }

    #[test]
    fn detects_reflowable_and_fixed_layout_and_extracts_entries() {
        let dir = TempDirGuard::new("layout");
        let container_xml = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;

        // Reflowable EPUB
        let reflow_path = dir.0.join("reflowable.epub");
        let reflow_opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Reflowable &amp; Simple</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>"#;
        write_test_epub(
            &reflow_path,
            &[
                ("META-INF/container.xml", container_xml),
                ("OEBPS/content.opf", reflow_opf),
                ("OEBPS/Text/ch1.xhtml", b"<html><body>Hello world</body></html>"),
            ],
        );

        let state = EpubState::new();
        assert!(begin_epub_open(&state, 1));
        let reflow_info = open_epub_path_in_state(&state, 1, reflow_path, None)
            .expect("open reflowable epub");
        assert!(!reflow_info.is_fixed_layout);
        assert_eq!(reflow_info.title.as_deref(), Some("Reflowable & Simple"));
        let ch1 = read_entry_bytes(&state, 1, "OEBPS/Text/ch1.xhtml").expect("read chapter");
        assert_eq!(ch1, b"<html><body>Hello world</body></html>");

        // Fixed-layout EPUB (`rendition:layout` = `pre-paginated`)
        let fxl_path = dir.0.join("fixed.epub");
        let fxl_opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Fixed Design Book</dc:title>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="p1" href="Text/p1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="p1"/></spine>
</package>"#;
        write_test_epub(
            &fxl_path,
            &[
                ("META-INF/container.xml", container_xml),
                ("OEBPS/content.opf", fxl_opf),
                ("OEBPS/Text/p1.xhtml", b"<html><body>Page 1</body></html>"),
            ],
        );

        assert!(begin_epub_open(&state, 2));
        let fxl_info =
            open_epub_path_in_state(&state, 2, fxl_path, None).expect("open fixed-layout epub");
        assert!(fxl_info.is_fixed_layout);
        assert_eq!(fxl_info.title.as_deref(), Some("Fixed Design Book"));
        assert_eq!(
            read_entry_bytes(&state, 2, "OEBPS/Text/p1.xhtml").expect("read page 1"),
            b"<html><body>Page 1</body></html>"
        );

        // Edge case unit check: commented-out pre-paginated tag must NOT mark a reflowable book fixed-layout.
        let commented_opf = r#"<package><metadata><!-- <meta property="rendition:layout">pre-paginated</meta> --></metadata><manifest/><spine/></package>"#;
        assert!(!detect_fixed_layout_in_opf(commented_opf, None));

        close_epub_internal(&state, 2);
    }

    #[test]
    fn cancels_and_cleans_up_on_book_switch_and_close() {
        let dir = TempDirGuard::new("cleanup");
        let container_xml = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;
        let opf = br#"<?xml version="1.0"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Book A</dc:title></metadata>
  <manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="c1"/></spine>
</package>"#;

        let temp_epub = dir.0.join("streamed-temp.epub");
        write_test_epub(
            &temp_epub,
            &[
                ("META-INF/container.xml", container_xml),
                ("content.opf", opf),
                ("c1.xhtml", b"<html>Chapter 1</html>"),
            ],
        );
        assert!(temp_epub.exists());

        let state = EpubState::new();
        assert!(begin_epub_open(&state, 10));
        let guard = Some(Arc::new(TempFileGuard::new(temp_epub.clone())));
        open_epub_path_in_state(&state, 10, temp_epub.clone(), guard).expect("open temp epub");

        // Stale doc_id (older than active 10) is ignored cleanly.
        assert!(!begin_epub_open(&state, 9));
        assert_eq!(
            read_entry_bytes(&state, 9, "c1.xhtml").expect("stale read returns empty"),
            Vec::<u8>::new()
        );

        // Active doc_id 10 reads properly.
        assert_eq!(
            read_entry_bytes(&state, 10, "c1.xhtml").expect("active read"),
            b"<html>Chapter 1</html>"
        );

        // Closing an older doc_id must NOT disturb active doc_id 10.
        close_epub_internal(&state, 9);
        assert!(state.active_archive.lock().unwrap().is_some());
        assert!(temp_epub.exists());

        // Closing doc_id 10 drops pooled ZIP handles and removes the temp file from disk.
        close_epub_internal(&state, 10);
        assert!(state.active_archive.lock().unwrap().is_none());
        assert!(!temp_epub.exists(), "temp streamed epub must be removed on close");

        // Any read after close returns empty without error.
        assert_eq!(
            read_entry_bytes(&state, 10, "c1.xhtml").expect("read after close"),
            Vec::<u8>::new()
        );
    }

    fn find_sample_epub_by_layout(env_var: &str, want_fixed_layout: bool) -> Option<(PathBuf, EpubOpenInfo)> {
        let candidates = if let Some(raw) = std::env::var_os(env_var) {
            let p = PathBuf::from(raw);
            if p.is_file() { vec![p] } else { Vec::new() }
        } else {
            crate::book_io::list_sample_test_files("epub", 1024 * 1024)
        };
        for path in candidates {
            let state = EpubState::new();
            if !begin_epub_open(&state, 1) {
                continue;
            }
            if let Ok(info) = open_epub_path_in_state(&state, 1, path.clone(), None) {
                let matches = info.is_fixed_layout == want_fixed_layout;
                close_epub_internal(&state, 1);
                if matches {
                    return Some((path, info));
                }
            } else {
                close_epub_internal(&state, 1);
            }
        }
        None
    }

    fn first_matching_entry(entries: &[EpubZipEntry], exts: &[&str], skip_nav: bool) -> Option<String> {
        entries.iter().find_map(|entry| {
            let lower = entry.filename.to_ascii_lowercase();
            if skip_nav && lower.contains("nav") {
                return None;
            }
            exts.iter()
                .any(|ext| lower.ends_with(ext))
                .then(|| entry.filename.clone())
        })
    }

    #[test]
    #[ignore = "opens reflowable EPUB in test-files/; run with cargo test -- --ignored"]
    fn opens_and_reads_reflowable_sample_epub() {
        let Some((epub_path, _)) = find_sample_epub_by_layout("SETSUHA_TEST_EPUB_REFLOW", false) else {
            return;
        };

        let started = Instant::now();
        let state = EpubState::new();
        assert!(begin_epub_open(&state, 1));
        let info = open_epub_path_in_state(&state, 1, epub_path, None)
            .expect("open reflowable sample EPUB");

        assert!(!info.is_fixed_layout, "sample EPUB must be detected as reflowable");
        assert_eq!(info.ibooks_binding, None);
        assert_eq!(info.fixed_viewport, None);
        assert!(!info.entries.is_empty());

        let sample_xhtml = first_matching_entry(&info.entries, &[".xhtml", ".html", ".htm"], true)
            .or_else(|| first_matching_entry(&info.entries, &[".xhtml", ".html", ".htm"], false))
            .expect("reflowable EPUB should contain an HTML/XHTML entry");
        let xhtml_bytes = read_entry_bytes(&state, 1, &sample_xhtml)
            .expect("read sample chapter entry");
        assert!(!xhtml_bytes.is_empty());

        if let Some(sample_img) = first_matching_entry(&info.entries, &[".png", ".jpg", ".jpeg", ".webp"], false) {
            let img_bytes = read_entry_bytes(&state, 1, &sample_img).expect("read sample image");
            assert!(!img_bytes.is_empty());
        }

        let elapsed = started.elapsed();
        close_epub_internal(&state, 1);
        let limit_ms = if cfg!(debug_assertions) { 1_500 } else { 500 };
        assert!(
            elapsed < Duration::from_millis(limit_ms),
            "expected open + sample reads under {limit_ms} ms, took {elapsed:?}"
        );
    }

    #[test]
    #[ignore = "opens fixed-layout EPUB in test-files/; run with cargo test -- --ignored"]
    fn opens_and_streams_fixed_layout_sample_epub_with_low_ram() {
        let Some((epub_path, _)) = find_sample_epub_by_layout("SETSUHA_TEST_EPUB_FXL", true) else {
            return;
        };

        let mem_before = crate::memory::measure_process_tree_memory()
            .map(|m| m.app_ram_bytes)
            .unwrap_or(0);
        let started = Instant::now();
        let state = EpubState::new();
        assert!(begin_epub_open(&state, 1));
        let info = open_epub_path_in_state(&state, 1, epub_path, None)
            .expect("open fixed-layout sample EPUB");

        assert!(
            info.is_fixed_layout,
            "sample EPUB must be detected as fixed-layout (pre-paginated)"
        );
        let viewport = info.fixed_viewport.expect("fixed-layout EPUB should detect viewport");
        assert!(viewport.width > 0.0 && viewport.height > 0.0);
        assert!(!info.entries.is_empty());

        let mut sampled = 0usize;
        for ext_group in [&[".xhtml", ".html"][..], &[".png", ".jpg", ".jpeg", ".webp"][..]] {
            if let Some(entry_name) = first_matching_entry(&info.entries, ext_group, false) {
                let bytes = read_entry_bytes(&state, 1, &entry_name).expect("read FXL entry");
                assert!(!bytes.is_empty(), "expected non-empty entry {entry_name}");
                sampled += 1;
            }
        }
        assert!(sampled > 0, "expected at least one sampled FXL entry");

        let mem_during = crate::memory::measure_process_tree_memory()
            .map(|m| m.app_ram_bytes)
            .unwrap_or(0);
        let ram_delta = mem_during.saturating_sub(mem_before);
        let elapsed = started.elapsed();

        close_epub_internal(&state, 1);

        assert!(
            ram_delta < 150 * 1024 * 1024,
            "expected Rust RAM delta < 150 MB when streaming FXL EPUB, got {} MB",
            ram_delta / (1024 * 1024)
        );
        let limit_ms = if cfg!(debug_assertions) { 2_500 } else { 1_000 };
        assert!(
            elapsed < Duration::from_millis(limit_ms),
            "expected open + sample reads under {limit_ms} ms, took {elapsed:?}"
        );
    }

    #[test]
    fn detects_fixed_viewport_from_opf_or_content_skipping_cover_and_nav() {
        let dir = TempDirGuard::new("fxl-viewport");
        let container_xml = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;

        // 1. OPF-level rendition:viewport takes priority directly.
        let opf_direct = r#"<package><metadata><meta property="rendition:layout">pre-paginated</meta><meta property="rendition:viewport">width=1440, height=1920</meta></metadata><manifest/><spine/></package>"#;
        assert_eq!(
            extract_viewport_from_opf(opf_direct),
            Some(EpubViewportDims {
                width: 1440.0,
                height: 1920.0,
            })
        );

        // 2. HTML <meta name="viewport"> (including spaces around `=`) and SVG viewBox extraction.
        assert_eq!(
            extract_viewport_from_markup(
                r#"<html><head><meta name="viewport" content="width=2362, height=2952"/></head></html>"#
            ),
            Some(EpubViewportDims {
                width: 2362.0,
                height: 2952.0,
            })
        );
        assert_eq!(
            parse_viewport_content("width = 1440px ; height = 1920px"),
            Some(EpubViewportDims {
                width: 1440.0,
                height: 1920.0,
            })
        );
        assert_eq!(
            parse_viewport_content("width = 1200 height =1600"),
            Some(EpubViewportDims {
                width: 1200.0,
                height: 1600.0,
            })
        );
        assert_eq!(
            extract_viewport_from_markup(r#"<svg viewBox="0 0 1200 1600"></svg>"#),
            Some(EpubViewportDims {
                width: 1200.0,
                height: 1600.0,
            })
        );

        // 3. Skipping cover (index 0) and nav.xhtml (properties="nav") returns interior content dims.
        let mixed_path = dir.0.join("mixed-fxl.epub");
        let mixed_opf = br#"<?xml version="1.0"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Mixed FXL</dc:title>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="cover" href="Text/cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="nav" href="Text/nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
    <item id="p1" href="Text/p1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="cover"/>
    <itemref idref="nav"/>
    <itemref idref="p1"/>
  </spine>
</package>"#;
        write_test_epub(
            &mixed_path,
            &[
                ("META-INF/container.xml", container_xml),
                ("OEBPS/content.opf", mixed_opf),
                (
                    "OEBPS/Text/cover.xhtml",
                    br#"<html><head><meta name="viewport" content="width=1800, height=2400"/></head></html>"#,
                ),
                (
                    "OEBPS/Text/nav.xhtml",
                    br#"<html><head><title>Nav without viewport</title></head><body>TOC</body></html>"#,
                ),
                (
                    "OEBPS/Text/p1.xhtml",
                    br#"<html><head><meta name="viewport" content="width=2362, height=2952"/></head></html>"#,
                ),
            ],
        );
        let (mixed_info, _, _) = open_epub_archive_from_path(&mixed_path).expect("open mixed fxl");
        assert!(mixed_info.is_fixed_layout);
        assert_eq!(
            mixed_info.fixed_viewport,
            Some(EpubViewportDims {
                width: 2362.0,
                height: 2952.0,
            })
        );

        // 4. Single-page book falls back cleanly to cover (spine index 0).
        let single_path = dir.0.join("single-fxl.epub");
        let single_opf = br#"<?xml version="1.0"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Single FXL</dc:title>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="cover" href="cover.svg" media-type="image/svg+xml"/>
  </manifest>
  <spine>
    <itemref idref="cover"/>
  </spine>
</package>"#;
        write_test_epub(
            &single_path,
            &[
                ("META-INF/container.xml", container_xml),
                ("OEBPS/content.opf", single_opf),
                (
                    "OEBPS/cover.svg",
                    br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000"/>"#,
                ),
            ],
        );
        let (single_info, _, _) = open_epub_archive_from_path(&single_path).expect("open single fxl");
        assert_eq!(
            single_info.fixed_viewport,
            Some(EpubViewportDims {
                width: 1600.0,
                height: 1000.0,
            })
        );
    }

    #[test]
    fn detects_ibooks_binding_metadata_from_opf() {
        let with_true = r#"<package><metadata>
            <meta property="rendition:layout">pre-paginated</meta>
            <meta property="ibooks:binding">true</meta>
        </metadata></package>"#;
        assert_eq!(detect_ibooks_binding_in_opf(with_true), Some(true));

        let with_false_ws = r#"<package><metadata>
            <meta property="ibooks:binding">  FALSE </meta>
        </metadata></package>"#;
        assert_eq!(detect_ibooks_binding_in_opf(with_false_ws), Some(false));

        let with_self_closing = r#"<package><metadata>
            <meta name="ibooks:binding" content="false"/>
        </metadata></package>"#;
        assert_eq!(detect_ibooks_binding_in_opf(with_self_closing), Some(false));

        let with_comment_and_refines = r##"<package><metadata>
            <!-- <meta property="ibooks:binding">false</meta> -->
            <meta refines="#cover" property="ibooks:binding">false</meta>
        </metadata></package>"##;
        assert_eq!(detect_ibooks_binding_in_opf(with_comment_and_refines), None);

        let absent = r#"<package><metadata><dc:title>No Binding</dc:title></metadata></package>"#;
        assert_eq!(detect_ibooks_binding_in_opf(absent), None);
    }

    #[test]
    fn stale_epub_close_does_not_cancel_newer_doc_or_delete_pending_upload() {
        let dir = TempDirGuard::new("stale-close");
        let container_xml = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;
        let opf = br#"<?xml version="1.0"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Book 10</dc:title></metadata>
  <manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="c1"/></spine>
</package>"#;

        let epub_path = dir.0.join("book10.epub");
        write_test_epub(
            &epub_path,
            &[
                ("META-INF/container.xml", container_xml),
                ("content.opf", opf),
                ("c1.xhtml", b"<html><body>Active Book</body></html>"),
            ],
        );

        let state = EpubState::new();
        assert!(begin_epub_open(&state, 10));
        open_epub_path_in_state(&state, 10, epub_path, None).expect("open doc 10");

        let upload_path = state
            .pending_uploads
            .create_upload(10, &state.active_doc_id)
            .expect("create pending upload");
        assert!(upload_path.exists());

        // Stale close for doc 9 must leave doc 10's archive and pending upload intact.
        close_epub_internal(&state, 9);
        assert_eq!(state.active_doc_id.load(Ordering::SeqCst), 10);
        assert!(state.active_archive.lock().unwrap().is_some());
        assert!(state.pending_uploads.has_upload(10));
        assert!(upload_path.exists());
        assert_eq!(
            read_entry_bytes(&state, 10, "c1.xhtml").expect("doc 10 still readable"),
            b"<html><body>Active Book</body></html>"
        );

        // Closing doc 10 clears the active archive and deletes doc 10's pending upload.
        close_epub_internal(&state, 10);
        assert_eq!(state.active_doc_id.load(Ordering::SeqCst), 11);
        assert!(state.active_archive.lock().unwrap().is_none());
        assert!(!state.pending_uploads.has_upload(10));
        assert!(!upload_path.exists());
    }

    #[test]
    fn rejects_zip_encrypted_and_drm_epubs_but_allows_font_obfuscation() {
        let dir = TempDirGuard::new("drm-and-zip-enc");
        let container_xml = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;
        let opf = br#"<?xml version="1.0"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Book</dc:title></metadata>
  <manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="c1"/></spine>
</package>"#;

        // 1. ZIP-level encrypted entry must be rejected with a password-protected error.
        let zip_enc_path = dir.0.join("zip-encrypted.epub");
        write_test_epub(
            &zip_enc_path,
            &[
                ("META-INF/container.xml", container_xml),
                ("OEBPS/content.opf", opf),
                ("OEBPS/c1.xhtml", b"<html><body>Secret</body></html>"),
            ],
        );
        let mut raw_zip = fs::read(&zip_enc_path).unwrap();
        assert_eq!(&raw_zip[0..4], b"PK\x03\x04");
        raw_zip[6] |= 0x01; // Local file header GP bit 0 (encrypted)
        if let Some(cd_pos) = raw_zip.windows(4).position(|w| w == b"PK\x01\x02") {
            raw_zip[cd_pos + 8] |= 0x01; // Central directory GP bit 0 (encrypted)
        }
        fs::write(&zip_enc_path, raw_zip).unwrap();

        let err_zip_enc =
            open_epub_archive_from_path(&zip_enc_path).expect_err("ZIP-encrypted EPUB must fail");
        assert!(err_zip_enc.contains("password-protected"));

        // 2. DRM META-INF/encryption.xml (e.g. AES / ADEPT / prefixed or unprefixed) must be rejected.
        for encryption_xml in [
            br#"<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>"#.as_slice(),
            br#"<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://ns.adobe.com/adept"/></enc:EncryptedData></encryption>"#.as_slice(),
        ] {
            let drm_path = dir.0.join("drm.epub");
            write_test_epub(
                &drm_path,
                &[
                    ("META-INF/container.xml", container_xml),
                    ("META-INF/encryption.xml", encryption_xml),
                    ("OEBPS/content.opf", opf),
                    ("OEBPS/c1.xhtml", b"<html><body>DRM</body></html>"),
                ],
            );
            let err_drm =
                open_epub_archive_from_path(&drm_path).expect_err("DRM EPUB must be rejected");
            assert_eq!(err_drm, "This EPUB is DRM-protected and cannot be opened.");
        }

        // 3. IDPF and Adobe font obfuscation algorithms in META-INF/encryption.xml must open cleanly.
        let obfuscated_path = dir.0.join("font-obfuscated.epub");
        let font_obfuscation_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/Fonts/a.otf"/></enc:CipherData>
  </enc:EncryptedData>
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://ns.adobe.com/pdf/enc#RC"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/Fonts/b.ttf"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>"#;
        write_test_epub(
            &obfuscated_path,
            &[
                ("META-INF/container.xml", container_xml),
                ("META-INF/encryption.xml", font_obfuscation_xml),
                ("OEBPS/content.opf", opf),
                ("OEBPS/c1.xhtml", b"<html><body>Open Font</body></html>"),
            ],
        );
        let (info, _, _) = open_epub_archive_from_path(&obfuscated_path)
            .expect("font-obfuscated EPUB must open cleanly");
        assert_eq!(info.title.as_deref(), Some("Book"));
    }

    #[test]
    fn parse_viewport_content_handles_non_ascii_suffixes_without_panicking() {
        assert_eq!(parse_viewport_content("width=800€, height=600✓"), None);
        assert_eq!(parse_viewport_content("width=€px, height=600px"), None);
        assert_eq!(
            parse_viewport_content("width=800px, height=600PX"),
            Some(EpubViewportDims {
                width: 800.0,
                height: 600.0,
            })
        );
    }

    #[test]
    fn detects_reading_direction_and_package_dir_from_opf() {
        assert_eq!(
            detect_reading_direction_in_opf(
                r#"<package><metadata/><manifest/><spine page-progression-direction="rtl"/></package>"#
            ),
            Some("rtl".to_string())
        );
        // Explicit spine direction overrides package dir.
        assert_eq!(
            detect_reading_direction_in_opf(
                r#"<package dir="rtl"><metadata/><manifest/><spine page-progression-direction="ltr"/></package>"#
            ),
            Some("ltr".to_string())
        );
        // "default" spine progression falls back to package dir="rtl".
        assert_eq!(
            detect_reading_direction_in_opf(
                r#"<package dir="rtl"><metadata/><manifest/><spine page-progression-direction="default"/></package>"#
            ),
            Some("rtl".to_string())
        );
        assert_eq!(
            detect_reading_direction_in_opf(
                r#"<package dir="RTL"><metadata/><manifest/><spine/></package>"#
            ),
            Some("rtl".to_string())
        );
        assert_eq!(
            detect_package_dir_in_opf(
                r#"<package dir="rtl"><metadata/><manifest/><spine/></package>"#
            ),
            Some("rtl".to_string())
        );
        // Commented-out package/spine tags are stripped before scanning.
        let commented = strip_xml_comments(
            r#"<!-- <package dir="rtl"><spine page-progression-direction="rtl"/></package> --><package><metadata/><manifest/><spine/></package>"#,
        );
        assert_eq!(detect_reading_direction_in_opf(&commented), None);
    }
}
