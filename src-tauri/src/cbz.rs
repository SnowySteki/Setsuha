// On-demand CBZ comic archive reader backed by Rust's `zip` crate.
// Large CBZ archives (such as 300+ MB manga volumes) stay on disk; only the requested
// page image is extracted per call as raw binary bytes and sent without JSON encoding.

use crate::book_io::{
    find_matching_file_on_disk, normalize_entry_name, try_advance_doc_id_for_close,
    try_advance_doc_id_for_open, PendingUploadStore, TempFileGuard,
};
use serde::Serialize;
use std::cmp::Ordering as CmpOrdering;
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::State;
use zip::ZipArchive;

const MAX_CBZ_ENTRY_BYTES: usize = 128 * 1024 * 1024;
const MAX_INITIAL_ENTRY_CAPACITY: usize = 4 * 1024 * 1024;
const MAX_POOLED_READERS: usize = 4;

const COMIC_IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CbzPageInfo {
    pub filename: String,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CbzOpenInfo {
    pub page_count: usize,
    pub pages: Vec<CbzPageInfo>,
}

#[derive(Debug, Clone)]
struct CbzPageRecord {
    zip_index: usize,
    filename: String,
    size: u64,
}

struct ActiveCbzArchive {
    doc_id: u32,
    path: PathBuf,
    fingerprint: Option<String>,
    // Keep readers before temp_guard so Rust drops every File handle before removing temp files.
    readers: Vec<ZipArchive<File>>,
    pages: Vec<CbzPageRecord>,
    temp_guard: Option<Arc<TempFileGuard>>,
}

pub struct CbzState {
    active_doc_id: Arc<AtomicU32>,
    active_archive: Arc<Mutex<Option<ActiveCbzArchive>>>,
    pending_uploads: Arc<PendingUploadStore>,
}

impl Default for CbzState {
    fn default() -> Self {
        Self::new()
    }
}

impl CbzState {
    pub fn new() -> Self {
        Self {
            active_doc_id: Arc::new(AtomicU32::new(0)),
            active_archive: Arc::new(Mutex::new(None)),
            pending_uploads: Arc::new(PendingUploadStore::new("cbz", "CBZ", "cbz")),
        }
    }
}

impl Drop for CbzState {
    fn drop(&mut self) {
        self.pending_uploads.cleanup_all();
        if let Ok(mut guard) = self.active_archive.lock() {
            *guard = None;
        }
    }
}

/// Returns `true` when a normalized ZIP path points to a readable, non-hidden comic image.
pub(crate) fn is_readable_cbz_image(normalized_path: &str) -> bool {
    if normalized_path.is_empty() || normalized_path.ends_with('/') {
        return false;
    }

    let mut file_name = "";
    for segment in normalized_path.split('/') {
        if segment.is_empty() {
            continue;
        }
        // Skip macOS resource-fork folders and hidden files/folders (like `.DS_Store`, `._001.jpg`).
        if segment.eq_ignore_ascii_case("__MACOSX") || segment.starts_with('.') {
            return false;
        }
        file_name = segment;
    }

    if file_name.is_empty() {
        return false;
    }

    let Some((stem, ext)) = file_name.rsplit_once('.') else {
        return false;
    };
    if stem.is_empty() || ext.is_empty() {
        return false;
    }

    COMIC_IMAGE_EXTENSIONS
        .iter()
        .any(|candidate| ext.eq_ignore_ascii_case(candidate))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NaturalToken<'a> {
    Number(&'a str),
    Char(char),
}

fn next_natural_token<'a>(input: &'a str, pos: &mut usize) -> Option<NaturalToken<'a>> {
    let rest = input.get(*pos..)?;
    let first = rest.chars().next()?;

    if first.is_ascii_digit() {
        let digit_len = rest
            .bytes()
            .take_while(|byte| byte.is_ascii_digit())
            .count();
        let digits = &rest[..digit_len];
        *pos += digit_len;
        // Trim leading zeros so `002` and `2` compare equal as numbers without overflowing u64.
        let trimmed = digits.trim_start_matches('0');
        return Some(NaturalToken::Number(trimmed));
    }

    *pos += first.len_utf8();
    let lower = first.to_lowercase().next().unwrap_or(first);
    Some(NaturalToken::Char(lower))
}

fn compare_natural_tokens(a: NaturalToken<'_>, b: NaturalToken<'_>) -> CmpOrdering {
    match (a, b) {
        (NaturalToken::Number(na), NaturalToken::Number(nb)) => {
            na.len().cmp(&nb.len()).then_with(|| na.cmp(nb))
        }
        (NaturalToken::Char(ca), NaturalToken::Char(cb)) => ca.cmp(&cb),
        // All ASCII digits sit between '/' (47) and ':' (58), so keeping numbers in that
        // exact band relative to non-digit characters guarantees strict transitivity.
        (NaturalToken::Number(_), NaturalToken::Char(cb)) => {
            if cb < '0' {
                CmpOrdering::Greater
            } else {
                CmpOrdering::Less
            }
        }
        (NaturalToken::Char(ca), NaturalToken::Number(_)) => {
            if ca < '0' {
                CmpOrdering::Less
            } else {
                CmpOrdering::Greater
            }
        }
    }
}

fn compare_natural_segment(a: &str, b: &str) -> CmpOrdering {
    let mut pos_a = 0;
    let mut pos_b = 0;

    loop {
        match (
            next_natural_token(a, &mut pos_a),
            next_natural_token(b, &mut pos_b),
        ) {
            (Some(tok_a), Some(tok_b)) => {
                let ord = compare_natural_tokens(tok_a, tok_b);
                if ord != CmpOrdering::Equal {
                    return ord;
                }
            }
            (None, Some(_)) => return CmpOrdering::Less,
            (Some(_), None) => return CmpOrdering::Greater,
            (None, None) => return CmpOrdering::Equal,
        }
    }
}

/// Compares normalized ZIP entry paths segment-by-segment in natural page order (`1, 2, ... 10`).
pub(crate) fn compare_natural_paths(a: &str, b: &str) -> CmpOrdering {
    let mut segs_a = a.split('/').filter(|seg| !seg.is_empty());
    let mut segs_b = b.split('/').filter(|seg| !seg.is_empty());

    loop {
        match (segs_a.next(), segs_b.next()) {
            (Some(sa), Some(sb)) => {
                let ord = compare_natural_segment(sa, sb);
                if ord != CmpOrdering::Equal {
                    return ord;
                }
            }
            (None, Some(_)) => return CmpOrdering::Less,
            (Some(_), None) => return CmpOrdering::Greater,
            (None, None) => break,
        }
    }

    // Deterministic tie-breaker when numeric padding or letter case differs (`01.jpg` vs `1.jpg`).
    a.cmp(b)
}

const HEADER_INITIAL_READ_BYTES: usize = 64;
const HEADER_CHUNK_BYTES: usize = 4096;
const HEADER_MAX_READ_BYTES: usize = 128 * 1024;

fn ensure_header_bytes<R: Read>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    eof: &mut bool,
    needed: usize,
) -> bool {
    let target = needed.min(HEADER_MAX_READ_BYTES);
    while buf.len() < target && !*eof {
        let prev_len = buf.len();
        let step = (target - prev_len).max(HEADER_CHUNK_BYTES).min(HEADER_MAX_READ_BYTES - prev_len);
        if step == 0 {
            *eof = true;
            break;
        }
        buf.resize(prev_len + step, 0);
        match reader.read(&mut buf[prev_len..]) {
            Ok(0) => {
                buf.truncate(prev_len);
                *eof = true;
            }
            Ok(n) => {
                buf.truncate(prev_len + n);
            }
            Err(_) => {
                buf.truncate(prev_len);
                *eof = true;
            }
        }
    }
    buf.len() >= needed
}

fn read_u16_endian(data: &[u8], offset: usize, little_endian: bool) -> Option<u16> {
    let bytes: [u8; 2] = data.get(offset..offset + 2)?.try_into().ok()?;
    Some(if little_endian {
        u16::from_le_bytes(bytes)
    } else {
        u16::from_be_bytes(bytes)
    })
}

fn read_u32_endian(data: &[u8], offset: usize, little_endian: bool) -> Option<u32> {
    let bytes: [u8; 4] = data.get(offset..offset + 4)?.try_into().ok()?;
    Some(if little_endian {
        u32::from_le_bytes(bytes)
    } else {
        u32::from_be_bytes(bytes)
    })
}

fn parse_exif_orientation(app1_payload: &[u8]) -> Option<u16> {
    if !app1_payload.starts_with(b"Exif\0\0") {
        return None;
    }
    let tiff = app1_payload.get(6..)?;
    let little_endian = match tiff.get(0..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    if read_u16_endian(tiff, 2, little_endian)? != 42 {
        return None;
    }
    let ifd0_offset = read_u32_endian(tiff, 4, little_endian)? as usize;
    let entry_count = read_u16_endian(tiff, ifd0_offset, little_endian)? as usize;
    let entries_start = ifd0_offset.checked_add(2)?;

    for idx in 0..entry_count.min(128) {
        let entry_offset = entries_start.checked_add(idx * 12)?;
        if entry_offset.checked_add(12)? > tiff.len() {
            break;
        }
        let tag = read_u16_endian(tiff, entry_offset, little_endian)?;
        if tag == 0x0112 {
            let field_type = read_u16_endian(tiff, entry_offset + 2, little_endian)?;
            let count = read_u32_endian(tiff, entry_offset + 4, little_endian)?;
            if field_type == 3 && count >= 1 {
                let orientation = read_u16_endian(tiff, entry_offset + 8, little_endian)?;
                if (1..=8).contains(&orientation) {
                    return Some(orientation);
                }
            }
            return None;
        }
    }
    None
}

fn parse_webp_dimensions(buf: &[u8]) -> Option<(u32, u32)> {
    if buf.len() < 25 || &buf[0..4] != b"RIFF" || &buf[8..12] != b"WEBP" {
        return None;
    }
    let chunk = &buf[12..16];
    let (w, h) = if chunk == b"VP8 " {
        if buf.len() < 30 || buf[23..26] != [0x9D, 0x01, 0x2A] {
            return None;
        }
        let raw_w = u16::from_le_bytes([buf[26], buf[27]]);
        let raw_h = u16::from_le_bytes([buf[28], buf[29]]);
        ((raw_w & 0x3FFF) as u32, (raw_h & 0x3FFF) as u32)
    } else if chunk == b"VP8L" {
        if buf.len() < 25 || buf[20] != 0x2F {
            return None;
        }
        let bits = u32::from_le_bytes([buf[21], buf[22], buf[23], buf[24]]);
        ((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1)
    } else if chunk == b"VP8X" {
        if buf.len() < 30 {
            return None;
        }
        let w = (u32::from(buf[24]) | (u32::from(buf[25]) << 8) | (u32::from(buf[26]) << 16)) + 1;
        let h = (u32::from(buf[27]) | (u32::from(buf[28]) << 8) | (u32::from(buf[29]) << 16)) + 1;
        (w, h)
    } else {
        return None;
    };
    (w > 0 && h > 0).then_some((w, h))
}

fn parse_jpeg_dimensions<R: Read>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    eof: &mut bool,
) -> Option<(u32, u32)> {
    let mut pos = 2usize;
    let mut exif_orientation: Option<u16> = None;

    loop {
        if !ensure_header_bytes(reader, buf, eof, pos + 1) {
            return None;
        }
        while buf.get(pos).copied() == Some(0xFF) {
            pos += 1;
            if !ensure_header_bytes(reader, buf, eof, pos + 1) {
                return None;
            }
        }
        let &marker = buf.get(pos)?;
        pos += 1;

        if marker == 0x00 || marker == 0x01 || marker == 0xD8 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        // Start of Scan or End of Image ends frame headers.
        if marker == 0xDA || marker == 0xD9 {
            return None;
        }

        if !ensure_header_bytes(reader, buf, eof, pos + 2) {
            return None;
        }
        let seg_len = u16::from_be_bytes([buf[pos], buf[pos + 1]]) as usize;
        if seg_len < 2 {
            return None;
        }
        let payload_len = seg_len - 2;
        let next_pos = pos.checked_add(seg_len)?;

        let is_sof = matches!(
            marker,
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
        );
        if is_sof {
            if !ensure_header_bytes(reader, buf, eof, pos + 7) {
                return None;
            }
            let h = u16::from_be_bytes([buf[pos + 3], buf[pos + 4]]) as u32;
            let w = u16::from_be_bytes([buf[pos + 5], buf[pos + 6]]) as u32;
            if w > 0 && h > 0 {
                return Some(if matches!(exif_orientation, Some(5..=8)) {
                    (h, w)
                } else {
                    (w, h)
                });
            }
            return None;
        }

        if marker == 0xE1
            && exif_orientation.is_none()
            && next_pos <= HEADER_MAX_READ_BYTES
            && ensure_header_bytes(reader, buf, eof, next_pos)
        {
            let payload_start = pos + 2;
            if let Some(payload) = buf.get(payload_start..payload_start + payload_len) {
                exif_orientation = parse_exif_orientation(payload);
            }
        }

        if next_pos >= HEADER_MAX_READ_BYTES {
            return None;
        }
        pos = next_pos;
    }
}

fn next_bmff_box(data: &[u8], offset: usize) -> Option<([u8; 4], usize, usize, usize)> {
    let size32 = read_u32_endian(data, offset, false)? as u64;
    let fourcc: [u8; 4] = data.get(offset + 4..offset + 8)?.try_into().ok()?;
    let (header_len, total_size) = if size32 == 1 {
        let ext: [u8; 8] = data.get(offset + 8..offset + 16)?.try_into().ok()?;
        (16usize, u64::from_be_bytes(ext))
    } else if size32 >= 8 {
        (8usize, size32)
    } else {
        return None;
    };
    if total_size < header_len as u64 {
        return None;
    }
    let payload_start = offset.checked_add(header_len)?;
    let box_end = (offset as u64).checked_add(total_size)?;
    let box_end_usize = usize::try_from(box_end).ok()?;
    if payload_start > box_end_usize || box_end_usize > data.len() {
        return None;
    }
    Some((fourcc, payload_start, box_end_usize, box_end_usize))
}

fn is_isobmff_image_brand(brand: &[u8]) -> bool {
    matches!(
        brand,
        b"avif" | b"avis" | b"heic" | b"heix" | b"mif1" | b"msf1" | b"miaf" | b"hevc" | b"hevx"
    )
}

fn parse_meta_box_dimensions(meta_payload: &[u8]) -> Option<(u32, u32)> {
    let mut cursor = meta_payload.get(4..).map(|_| 4usize)?;
    let mut primary_item_id: Option<u32> = None;
    let mut ispe_by_prop: HashMap<u16, (u32, u32)> = HashMap::new();
    let mut irot_swap_by_prop: HashMap<u16, bool> = HashMap::new();
    let mut item_props: HashMap<u32, Vec<u16>> = HashMap::new();
    let mut first_ispe: Option<(u32, u32)> = None;
    let mut any_irot_swap = false;

    while cursor + 8 <= meta_payload.len() {
        let Some((fourcc, p_start, p_end, box_end)) = next_bmff_box(meta_payload, cursor) else {
            break;
        };
        let body = &meta_payload[p_start..p_end];

        if &fourcc == b"pitm" {
            if let Some(&version) = body.first() {
                if version == 0 {
                    if let Some(id) = read_u16_endian(body, 4, false) {
                        primary_item_id = Some(u32::from(id));
                    }
                } else if let Some(id) = read_u32_endian(body, 4, false) {
                    primary_item_id = Some(id);
                }
            }
        } else if &fourcc == b"iprp" {
            let mut iprp_pos = 0usize;
            while iprp_pos + 8 <= body.len() {
                let Some((sub_cc, sp_start, sp_end, s_end)) = next_bmff_box(body, iprp_pos) else {
                    break;
                };
                let sub_body = &body[sp_start..sp_end];
                if &sub_cc == b"ipco" {
                    let mut prop_pos = 0usize;
                    let mut prop_idx = 1u16;
                    while prop_pos + 8 <= sub_body.len() {
                        let Some((p_cc, pp_start, pp_end, p_next)) =
                            next_bmff_box(sub_body, prop_pos)
                        else {
                            break;
                        };
                        let p_body = &sub_body[pp_start..pp_end];
                        if &p_cc == b"ispe" && p_body.len() >= 12 {
                            if let (Some(w), Some(h)) = (
                                read_u32_endian(p_body, 4, false),
                                read_u32_endian(p_body, 8, false),
                            ) && w > 0
                                && h > 0
                            {
                                ispe_by_prop.insert(prop_idx, (w, h));
                                if first_ispe.is_none() {
                                    first_ispe = Some((w, h));
                                }
                            }
                        } else if &p_cc == b"irot" && !p_body.is_empty() {
                            let angle = p_body[0] & 0x03;
                            let swaps = angle == 1 || angle == 3;
                            irot_swap_by_prop.insert(prop_idx, swaps);
                            if swaps {
                                any_irot_swap = true;
                            }
                        }
                        prop_idx = prop_idx.saturating_add(1);
                        prop_pos = p_next;
                    }
                } else if &sub_cc == b"ipma" && sub_body.len() >= 8 {
                    let version = sub_body[0];
                    let flags_low = sub_body[3];
                    let large_prop_idx = (flags_low & 1) != 0;
                    let entry_count = read_u32_endian(sub_body, 4, false).unwrap_or(0) as usize;
                    let mut cur = 8usize;
                    for _ in 0..entry_count.min(512) {
                        let item_id = if version < 1 {
                            let Some(id) = read_u16_endian(sub_body, cur, false) else {
                                break;
                            };
                            cur += 2;
                            u32::from(id)
                        } else {
                            let Some(id) = read_u32_endian(sub_body, cur, false) else {
                                break;
                            };
                            cur += 4;
                            id
                        };
                        let Some(&assoc_count) = sub_body.get(cur) else {
                            break;
                        };
                        cur += 1;
                        let mut assoc_list = Vec::with_capacity(usize::from(assoc_count));
                        for _ in 0..assoc_count {
                            if large_prop_idx {
                                let Some(raw) = read_u16_endian(sub_body, cur, false) else {
                                    cur = sub_body.len();
                                    break;
                                };
                                cur += 2;
                                assoc_list.push(raw & 0x7FFF);
                            } else {
                                let Some(&raw) = sub_body.get(cur) else {
                                    cur = sub_body.len();
                                    break;
                                };
                                cur += 1;
                                assoc_list.push(u16::from(raw & 0x7F));
                            }
                        }
                        item_props.insert(item_id, assoc_list);
                    }
                }
                iprp_pos = s_end;
            }
        }
        cursor = box_end;
    }

    if let Some(pid) = primary_item_id
        && let Some(props) = item_props.get(&pid)
        && let Some((w, h)) = props.iter().find_map(|p| ispe_by_prop.get(p).copied())
    {
        let swaps = props
            .iter()
            .filter_map(|p| irot_swap_by_prop.get(p).copied())
            .fold(false, |acc, s| acc ^ s);
        return Some(if swaps { (h, w) } else { (w, h) });
    }

    first_ispe.map(|(w, h)| if any_irot_swap { (h, w) } else { (w, h) })
}

fn parse_avif_dimensions<R: Read>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    eof: &mut bool,
) -> Option<(u32, u32)> {
    if buf.len() < 16 || &buf[4..8] != b"ftyp" {
        return None;
    }
    let ftyp_size = u32::from_be_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
    if !(16..=HEADER_MAX_READ_BYTES).contains(&ftyp_size) {
        return None;
    }
    if !ensure_header_bytes(reader, buf, eof, ftyp_size) {
        return None;
    }
    let has_image_brand = is_isobmff_image_brand(&buf[8..12])
        || buf[16..ftyp_size]
            .as_chunks::<4>()
            .0
            .iter()
            .any(|brand| is_isobmff_image_brand(brand));
    if !has_image_brand {
        return None;
    }

    let mut offset = ftyp_size;
    while offset < HEADER_MAX_READ_BYTES {
        if !ensure_header_bytes(reader, buf, eof, offset + 16) {
            return None;
        }
        let size32 = read_u32_endian(buf, offset, false)? as u64;
        let fourcc: [u8; 4] = buf.get(offset + 4..offset + 8)?.try_into().ok()?;
        let (header_len, total_size) = if size32 == 1 {
            let ext: [u8; 8] = buf.get(offset + 8..offset + 16)?.try_into().ok()?;
            (16usize, u64::from_be_bytes(ext))
        } else if size32 >= 8 {
            (8usize, size32)
        } else {
            return None;
        };
        // Reject malformed extended boxes whose declared size is smaller than their header,
        // preventing infinite loops (`total_size == 0`) or inverted slice bounds (`total_size < 16`).
        if total_size < header_len as u64 {
            return None;
        }
        if &fourcc == b"mdat" {
            return None;
        }
        let end_u64 = (offset as u64).checked_add(total_size)?;
        let Ok(end_usize) = usize::try_from(end_u64) else {
            return None;
        };
        if end_usize > HEADER_MAX_READ_BYTES {
            return None;
        }
        if !ensure_header_bytes(reader, buf, eof, end_usize) {
            return None;
        }
        if &fourcc == b"meta"
            && let Some(dims) = parse_meta_box_dimensions(&buf[offset + header_len..end_usize])
        {
            return Some(dims);
        }
        offset = end_usize;
    }
    None
}

/// Safely reads natural `(width, height)` pixel dimensions from an image stream's header
/// without decoding full image bitmaps. Returns `None` on unsupported or malformed headers.
pub(crate) fn read_image_dimensions_from_reader<R: Read>(reader: &mut R) -> Option<(u32, u32)> {
    let mut buf = Vec::with_capacity(HEADER_INITIAL_READ_BYTES);
    let mut eof = false;

    while buf.len() < HEADER_INITIAL_READ_BYTES && !eof {
        let prev = buf.len();
        buf.resize(HEADER_INITIAL_READ_BYTES, 0);
        match reader.read(&mut buf[prev..]) {
            Ok(0) => {
                buf.truncate(prev);
                eof = true;
            }
            Ok(n) => {
                buf.truncate(prev + n);
            }
            Err(_) => {
                buf.truncate(prev);
                eof = true;
            }
        }
    }

    if buf.len() < 8 {
        return None;
    }

    // 1. PNG (`IHDR` always starts at byte 12)
    if buf.len() >= 24 && buf.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) && &buf[12..16] == b"IHDR" {
        let w = u32::from_be_bytes([buf[16], buf[17], buf[18], buf[19]]);
        let h = u32::from_be_bytes([buf[20], buf[21], buf[22], buf[23]]);
        return (w > 0 && h > 0).then_some((w, h));
    }

    // 2. GIF (`GIF87a` / `GIF89a`)
    if buf.len() >= 10 && (&buf[0..6] == b"GIF87a" || &buf[0..6] == b"GIF89a") {
        let w = u32::from(u16::from_le_bytes([buf[6], buf[7]]));
        let h = u32::from(u16::from_le_bytes([buf[8], buf[9]]));
        return (w > 0 && h > 0).then_some((w, h));
    }

    // 3. BMP (`BITMAPCOREHEADER` 12 B or `BITMAPINFOHEADER`+ >= 40 B)
    if buf.len() >= 22 && &buf[0..2] == b"BM" {
        let dib_size = u32::from_le_bytes([buf[14], buf[15], buf[16], buf[17]]);
        if dib_size == 12 {
            let w = u32::from(u16::from_le_bytes([buf[18], buf[19]]));
            let h = u32::from(u16::from_le_bytes([buf[20], buf[21]]));
            return (w > 0 && h > 0).then_some((w, h));
        }
        if dib_size >= 40 && buf.len() >= 26 {
            let w = i32::from_le_bytes([buf[18], buf[19], buf[20], buf[21]]);
            let h = i32::from_le_bytes([buf[22], buf[23], buf[24], buf[25]]);
            if w > 0 && h != 0 {
                return Some((w as u32, h.unsigned_abs()));
            }
        }
        return None;
    }

    // 4. WebP (`VP8 `, `VP8L`, `VP8X`)
    if buf.len() >= 12 && &buf[0..4] == b"RIFF" && &buf[8..12] == b"WEBP" {
        return parse_webp_dimensions(&buf);
    }

    // 5. JPEG (SOF markers + optional EXIF Orientation transpose)
    if buf.starts_with(&[0xFF, 0xD8]) {
        return parse_jpeg_dimensions(reader, &mut buf, &mut eof);
    }

    // 6. AVIF / HEIF (`ftyp` + `meta`/`iprp`/`ipco`/`ispe` + `irot`)
    if buf.len() >= 12 && &buf[4..8] == b"ftyp" {
        return parse_avif_dimensions(reader, &mut buf, &mut eof);
    }

    None
}

type OpenedCbzArchive = (CbzOpenInfo, ZipArchive<File>, Vec<CbzPageRecord>);

fn scan_cbz_page_dimensions<F: FnMut() -> bool>(
    archive: &mut ZipArchive<File>,
    pages: &[CbzPageRecord],
    mut is_cancelled: F,
) -> Result<Vec<CbzPageInfo>, String> {
    let mut public_pages = Vec::with_capacity(pages.len());
    for page in pages {
        if is_cancelled() {
            return Err("CBZ opening was cancelled.".to_string());
        }
        let dims = archive
            .by_index(page.zip_index)
            .ok()
            .and_then(|mut entry| read_image_dimensions_from_reader(&mut entry));
        public_pages.push(CbzPageInfo {
            filename: page.filename.clone(),
            size: page.size,
            width: dims.map(|(w, _)| w),
            height: dims.map(|(_, h)| h),
        });
    }
    Ok(public_pages)
}

fn open_cbz_archive_from_path(
    path: &Path,
    active_doc_id: &AtomicU32,
    doc_id: u32,
) -> Result<OpenedCbzArchive, String> {
    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        return Err("CBZ opening was cancelled.".to_string());
    }

    let file = File::open(path).map_err(|err| format!("Could not open CBZ file: {err}"))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|err| format!("This file is corrupted or is not a valid CBZ archive: {err}"))?;

    if archive.is_empty() {
        return Err("This CBZ archive is empty and contains no comic pages.".to_string());
    }
    if archive.len() > crate::book_io::MAX_ARCHIVE_ENTRIES {
        return Err(format!(
            "This CBZ archive has too many entries ({} > {}).",
            archive.len(),
            crate::book_io::MAX_ARCHIVE_ENTRIES
        ));
    }

    let mut pages = Vec::with_capacity(archive.len());
    let mut saw_encrypted_image = false;

    for zip_index in 0..archive.len() {
        if doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Err("CBZ opening was cancelled.".to_string());
        }
        let entry = archive
            .by_index_raw(zip_index)
            .map_err(|err| format!("Corrupted CBZ ZIP directory: {err}"))?;
        let raw_name = entry.name().to_string();
        if entry.is_dir() || raw_name.ends_with('/') || raw_name.ends_with('\\') {
            continue;
        }

        let normalized = normalize_entry_name(&raw_name);
        if !is_readable_cbz_image(&normalized) {
            continue;
        }

        if entry.encrypted() {
            saw_encrypted_image = true;
            continue;
        }

        let size = entry.size();
        if size == 0 {
            continue;
        }

        pages.push(CbzPageRecord {
            zip_index,
            filename: normalized,
            size,
        });
    }

    if pages.is_empty() {
        if saw_encrypted_image {
            return Err("This CBZ archive is password-protected and cannot be opened.".to_string());
        }
        return Err("This CBZ archive does not contain any readable comic page images.".to_string());
    }

    pages.sort_by(|left, right| {
        compare_natural_paths(&left.filename, &right.filename)
            .then_with(|| left.zip_index.cmp(&right.zip_index))
    });

    let public_pages = scan_cbz_page_dimensions(&mut archive, &pages, || {
        doc_id != active_doc_id.load(Ordering::SeqCst)
    })?;

    Ok((
        CbzOpenInfo {
            page_count: pages.len(),
            pages: public_pages,
        },
        archive,
        pages,
    ))
}

fn read_cbz_entry_limited(
    archive: &mut ZipArchive<File>,
    zip_index: usize,
    page_index: usize,
    filename: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    let page_num = page_index + 1;
    let entry = archive
        .by_index(zip_index)
        .map_err(|err| format!("Could not read comic page {page_num} ({filename}): {err}"))?;

    if entry.size() > max_bytes as u64 {
        return Err(format!(
            "Comic page {page_num} ({filename}, {} bytes) exceeds the safety limit ({max_bytes} bytes).",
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
        .map_err(|err| format!("Comic page {page_num} ({filename}) is corrupted: {err}"))?;

    if bytes.len() > max_bytes {
        return Err(format!(
            "Comic page {page_num} ({filename}) exceeds the safety limit ({max_bytes} bytes)."
        ));
    }

    Ok(bytes)
}

fn begin_cbz_open(state: &CbzState, doc_id: u32) -> bool {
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
    state: &CbzState,
    doc_id: u32,
    disk_path: PathBuf,
    temp_guard: Option<Arc<TempFileGuard>>,
) -> Result<CbzOpenInfo, String> {
    let active_doc_id = Arc::clone(&state.active_doc_id);
    let active_archive = Arc::clone(&state.active_archive);

    tauri::async_runtime::spawn_blocking(move || {
        open_cbz_path_in_parts(&active_doc_id, &active_archive, doc_id, disk_path, temp_guard)
    })
    .await
    .map_err(|err| format!("CBZ open task failed: {err}"))?
}

fn open_cbz_path_in_parts(
    active_doc_id: &AtomicU32,
    active_archive: &Mutex<Option<ActiveCbzArchive>>,
    doc_id: u32,
    path: PathBuf,
    temp_guard: Option<Arc<TempFileGuard>>,
) -> Result<CbzOpenInfo, String> {
    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        drop(temp_guard);
        return Err("CBZ opening was cancelled.".to_string());
    }

    let (info, reader, pages) = open_cbz_archive_from_path(&path, active_doc_id, doc_id)?;
    let fingerprint = crate::book_io::compute_file_fingerprint(&path).ok();

    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        drop(reader);
        drop(temp_guard);
        return Err("CBZ opening was cancelled.".to_string());
    }

    let mut guard = active_archive
        .lock()
        .map_err(|_| "CBZ archive state lock poisoned.".to_string())?;
    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        drop(reader);
        drop(temp_guard);
        return Err("CBZ opening was cancelled.".to_string());
    }

    *guard = Some(ActiveCbzArchive {
        doc_id,
        path,
        fingerprint,
        readers: vec![reader],
        pages,
        temp_guard,
    });

    Ok(info)
}

#[cfg(test)]
fn open_cbz_path_in_state(
    state: &CbzState,
    doc_id: u32,
    path: PathBuf,
    temp_guard: Option<Arc<TempFileGuard>>,
) -> Result<CbzOpenInfo, String> {
    open_cbz_path_in_parts(
        &state.active_doc_id,
        &state.active_archive,
        doc_id,
        path,
        temp_guard,
    )
}

fn read_page_bytes_from_parts(
    active_doc_id: &AtomicU32,
    active_archive: &Mutex<Option<ActiveCbzArchive>>,
    doc_id: u32,
    page_index: usize,
) -> Result<Vec<u8>, String> {
    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        return Ok(Vec::new());
    }

    // Check out a pooled ZipArchive reader (plus TempFileGuard clone) and release the lock
    // immediately so concurrent reads do not block each other or book-closing cleanup.
    let (path, temp_guard, page_record, pooled_reader) = {
        let mut guard = active_archive
            .lock()
            .map_err(|_| "CBZ archive state lock poisoned.".to_string())?;
        let Some(active) = guard.as_mut() else {
            return Ok(Vec::new());
        };
        if active.doc_id != doc_id || doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Ok(Vec::new());
        }
        let Some(page_record) = active.pages.get(page_index).cloned() else {
            return Err(format!(
                "Comic page {} is out of range (1..={}).",
                page_index + 1,
                active.pages.len()
            ));
        };
        (
            active.path.clone(),
            active.temp_guard.clone(),
            page_record,
            active.readers.pop(),
        )
    };

    let mut reader = match pooled_reader {
        Some(existing) => existing,
        None => {
            let file =
                File::open(&path).map_err(|err| format!("Could not reopen CBZ archive: {err}"))?;
            ZipArchive::new(file)
                .map_err(|err| format!("Could not inspect CBZ archive: {err}"))?
        }
    };

    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        drop(reader);
        drop(temp_guard);
        return Ok(Vec::new());
    }

    let read_res = read_cbz_entry_limited(
        &mut reader,
        page_record.zip_index,
        page_index,
        &page_record.filename,
        MAX_CBZ_ENTRY_BYTES,
    );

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
pub(crate) fn read_page_bytes(
    state: &CbzState,
    doc_id: u32,
    page_index: usize,
) -> Result<Vec<u8>, String> {
    read_page_bytes_from_parts(&state.active_doc_id, &state.active_archive, doc_id, page_index)
}

pub(crate) fn close_cbz_internal(state: &CbzState, doc_id: u32) {
    if !try_advance_doc_id_for_close(&state.active_doc_id, doc_id) {
        return;
    }
    state.pending_uploads.cleanup_up_to(doc_id);
    if let Ok(mut guard) = state.active_archive.lock()
        && guard.as_ref().is_some_and(|active| active.doc_id <= doc_id)
    {
        *guard = None;
    }
}

/// Tries to open a CBZ straight from disk if its filename and byte size match a local folder.
/// Returns `Ok(None)` when the frontend should stream raw binary chunks to a temporary file.
#[tauri::command]
pub async fn cbz_open_file(
    state: State<'_, CbzState>,
    doc_id: u32,
    name: String,
    size: u64,
    fingerprint: String,
) -> Result<Option<CbzOpenInfo>, String> {
    if !begin_cbz_open(&state, doc_id) {
        return Err("CBZ opening was cancelled.".to_string());
    }

    let matched = tauri::async_runtime::spawn_blocking(move || {
        find_matching_file_on_disk(&name, size, "cbz", &fingerprint)
    })
    .await
    .map_err(|err| format!("CBZ disk lookup failed: {err}"))?;

    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Err("CBZ opening was cancelled.".to_string());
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
    .map_err(|err| format!("CBZ upload setup task failed: {err}"))??;

    Ok(None)
}

/// Opens the CBZ passed at app startup directly from disk without copying chunks.
#[tauri::command]
pub async fn cbz_open_startup_file(
    state: State<'_, CbzState>,
    startup_state: State<'_, crate::startup::StartupState>,
    doc_id: u32,
) -> Result<CbzOpenInfo, String> {
    let Some(disk_path) = startup_state.get_path() else {
        return Err("No startup CBZ file is pending.".to_string());
    };

    if !begin_cbz_open(&state, doc_id) {
        return Err("CBZ opening was cancelled.".to_string());
    }

    open_disk_path_in_state(&state, doc_id, disk_path, None).await
}

/// Appends one raw binary file chunk (never JSON byte arrays) to a pending streamed CBZ.
#[tauri::command]
pub fn cbz_append_stream_chunk(
    state: State<'_, CbzState>,
    request: Request<'_>,
) -> Result<(), String> {
    let doc_id = request
        .headers()
        .get("x-doc-id")
        .and_then(|val| val.to_str().ok())
        .and_then(|val| val.parse::<u32>().ok())
        .ok_or_else(|| "Missing x-doc-id header on CBZ chunk.".to_string())?;

    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(());
    }

    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw binary CBZ chunk.".to_string());
    };

    state
        .pending_uploads
        .append_chunk(doc_id, &state.active_doc_id, bytes)
}

/// Flushes a streamed temporary CBZ file and opens its sorted page list in Rust.
#[tauri::command]
pub async fn cbz_finish_stream_open(
    state: State<'_, CbzState>,
    doc_id: u32,
) -> Result<CbzOpenInfo, String> {
    let pending_uploads = Arc::clone(&state.pending_uploads);
    let active_doc_id = Arc::clone(&state.active_doc_id);
    let (temp_path, temp_guard) = tauri::async_runtime::spawn_blocking(move || {
        pending_uploads.finish_upload(doc_id, &active_doc_id)
    })
    .await
    .map_err(|err| format!("CBZ upload finish task failed: {err}"))??;

    open_disk_path_in_state(&state, doc_id, temp_path, Some(temp_guard)).await
}

/// Extracts one CBZ comic page image on demand as raw binary bytes.
#[tauri::command]
pub async fn cbz_read_page(
    state: State<'_, CbzState>,
    doc_id: u32,
    page_index: usize,
) -> Result<Response, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(Response::new(Vec::new()));
    }

    let active_doc_id = Arc::clone(&state.active_doc_id);
    let active_archive = Arc::clone(&state.active_archive);

    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read_page_bytes_from_parts(&active_doc_id, &active_archive, doc_id, page_index)
    })
    .await
    .map_err(|err| format!("CBZ page read task failed: {err}"))??;

    Ok(Response::new(bytes))
}

/// Decodes and downscales one CBZ comic page in Rust to a small JPEG thumbnail.
#[tauri::command]
pub async fn cbz_render_thumbnail(
    state: State<'_, CbzState>,
    thumb_state: State<'_, crate::thumbnails::ThumbnailState>,
    doc_id: u32,
    page_index: usize,
    max_dim: Option<u32>,
) -> Result<Response, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(Response::new(Vec::new()));
    }

    let cap = crate::thumbnails::clamp_thumb_max_dim(
        max_dim.unwrap_or(crate::thumbnails::DEFAULT_THUMB_MAX_DIM),
    );
    let (fp, valid_page) = {
        let guard = state
            .active_archive
            .lock()
            .map_err(|_| "CBZ archive state lock poisoned.".to_string())?;
        let Some(active) = guard.as_ref() else {
            return Ok(Response::new(Vec::new()));
        };
        if active.doc_id != doc_id {
            return Ok(Response::new(Vec::new()));
        }
        (active.fingerprint.clone(), page_index < active.pages.len())
    };
    if !valid_page {
        return Err("Comic page is out of range.".to_string());
    }

    let ram_key = format!("p{page_index}_m{cap}");
    let disk_name = format!("{ram_key}.jpg");
    if let Some(cached) = thumb_state.get_cached("cbz", doc_id, &ram_key, fp.as_deref(), &disk_name)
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
        let raw = read_page_bytes_from_parts(&active_doc_id, &active_archive, doc_id, page_index)?;
        if raw.is_empty() || doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Ok(Vec::new());
        }
        crate::thumbnails::decode_and_resize_to_jpeg(
            &raw,
            cap,
            crate::thumbnails::ThumbCrop::Full,
        )
    })
    .await
    .map_err(|err| format!("CBZ thumbnail task failed: {err}"))??;

    if jpeg.is_empty() || doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(Response::new(Vec::new()));
    }

    thumb_state.store_cached("cbz", doc_id, ram_key, fp, disk_name, jpeg.clone());
    Ok(Response::new(jpeg))
}

/// Closes the active CBZ archive, clears pooled ZIP readers, and removes any temporary file.
#[tauri::command]
pub fn cbz_close(
    state: State<'_, CbzState>,
    thumb_state: State<'_, crate::thumbnails::ThumbnailState>,
    doc_id: u32,
) -> Result<(), String> {
    close_cbz_internal(&state, doc_id);
    thumb_state.clear_format_doc("cbz", doc_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::{Cursor, Write};
    use std::sync::atomic::AtomicU64;
    use std::time::{Duration, Instant};
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    static CBZ_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let seq = CBZ_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "setsuha-cbz-test-{}-{seq}-{label}",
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

    fn write_test_cbz(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).expect("create test cbz");
        let mut writer = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, data) in entries {
            writer.start_file(*name, opts).expect("start zip entry");
            writer.write_all(data).expect("write zip entry");
        }
        writer.finish().expect("finish zip");
    }

    #[test]
    fn sorts_comic_pages_in_natural_order() {
        let mut names = vec![
            "ch10/page10.png",
            "ch2/page2.png",
            "ch1/page10.png",
            "ch1/page2.png",
            "ch1/page1.png",
            "ch1-bonus/page1.png",
            "ch2/page1.png",
            "ch10/page2.png",
            "000_cover.jpg",
        ];
        names.sort_by(|a, b| compare_natural_paths(a, b));

        assert_eq!(
            names,
            vec![
                "000_cover.jpg",
                "ch1/page1.png",
                "ch1/page2.png",
                "ch1/page10.png",
                "ch1-bonus/page1.png",
                "ch2/page1.png",
                "ch2/page2.png",
                "ch10/page2.png",
                "ch10/page10.png",
            ]
        );

        // Handles manga volume/chapter/spread naming and huge numbers without overflow.
        let mut manga = vec![
            "Series - c007 - p206.png",
            "Series - c001 - p004.png",
            "Series - c001 - p002-p003.png",
            "Series - c001 - p001.png",
            "Series - c001 - p000.jpg",
        ];
        manga.sort_by(|a, b| compare_natural_paths(a, b));
        assert_eq!(
            manga,
            vec![
                "Series - c001 - p000.jpg",
                "Series - c001 - p001.png",
                "Series - c001 - p002-p003.png",
                "Series - c001 - p004.png",
                "Series - c007 - p206.png",
            ]
        );

        assert_eq!(
            compare_natural_paths(
                "img_999999999999999999999.jpg",
                "img_1000000000000000000000.jpg"
            ),
            CmpOrdering::Less
        );
        // Zero-padding tie-breaker remains strict and deterministic.
        assert_ne!(
            compare_natural_paths("01.jpg", "1.jpg"),
            CmpOrdering::Equal
        );
    }

    #[test]
    fn skips_hidden_macos_and_non_image_entries() {
        let dir = TempDirGuard::new("filter");
        let cbz_path = dir.0.join("mixed.cbz");

        let file = File::create(&cbz_path).expect("create mixed cbz");
        let mut writer = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer.add_directory("Chapter 1/", opts).expect("dir");
        for (name, bytes) in [
            ("ComicInfo.xml", b"<ComicInfo/>".as_slice()),
            ("README.txt", b"notes".as_slice()),
            ("Thumbs.db", b"thumb".as_slice()),
            (".DS_Store", b"ds".as_slice()),
            ("._001.jpg", b"appledouble".as_slice()),
            ("__MACOSX/._002.png", b"appledouble2".as_slice()),
            ("sub/__MACOSX/003.png", b"nested macosx".as_slice()),
            (".hidden/004.jpg", b"hidden folder".as_slice()),
            ("zero.png", b"".as_slice()),
            ("Chapter 1\\10.WEBP", b"page10".as_slice()),
            ("Chapter 1/2.PNG", b"page2".as_slice()),
            ("Chapter 1/1.jpg", b"page1".as_slice()),
            ("Chapter 1/11.avif", b"page11".as_slice()),
        ] {
            writer.start_file(name, opts).expect("start file");
            writer.write_all(bytes).expect("write file");
        }
        writer.finish().expect("finish zip");

        let state = CbzState::new();
        assert!(begin_cbz_open(&state, 1));
        let info = open_cbz_path_in_state(&state, 1, cbz_path, None).expect("open mixed cbz");

        let filenames: Vec<&str> = info.pages.iter().map(|p| p.filename.as_str()).collect();
        assert_eq!(
            filenames,
            vec![
                "Chapter 1/1.jpg",
                "Chapter 1/2.PNG",
                "Chapter 1/10.WEBP",
                "Chapter 1/11.avif",
            ]
        );
        assert_eq!(info.page_count, 4);
        assert_eq!(read_page_bytes(&state, 1, 0).expect("page 1"), b"page1");
        assert_eq!(read_page_bytes(&state, 1, 2).expect("page 3"), b"page10");

        close_cbz_internal(&state, 1);
    }

    #[test]
    fn rejects_empty_corrupted_and_image_less_cbz_archives() {
        let dir = TempDirGuard::new("invalid");
        let active_doc_id = AtomicU32::new(1);

        // 1. Empty 0-byte file
        let empty_path = dir.0.join("empty.cbz");
        fs::write(&empty_path, b"").unwrap();
        assert!(open_cbz_archive_from_path(&empty_path, &active_doc_id, 1).is_err());

        // 2. Non-ZIP garbage bytes
        let garbage_path = dir.0.join("garbage.cbz");
        fs::write(&garbage_path, b"not a comic zip archive").unwrap();
        let err_garbage = open_cbz_archive_from_path(&garbage_path, &active_doc_id, 1)
            .expect_err("garbage file should fail");
        assert!(err_garbage.contains("corrupted") || err_garbage.contains("valid CBZ"));

        // 3. Valid empty ZIP archive (0 entries)
        let zero_entries_path = dir.0.join("zero-entries.cbz");
        write_test_cbz(&zero_entries_path, &[]);
        let err_zero = open_cbz_archive_from_path(&zero_entries_path, &active_doc_id, 1)
            .expect_err("empty zip should fail");
        assert!(err_zero.contains("empty"));

        // 4. Valid ZIP with only hidden/non-image entries
        let no_images_path = dir.0.join("no-images.cbz");
        write_test_cbz(
            &no_images_path,
            &[
                ("ComicInfo.xml", b"<ComicInfo/>"),
                ("notes.txt", b"hello"),
                ("__MACOSX/._01.jpg", b"apple"),
                (".DS_Store", b"ds"),
            ],
        );
        let err_no_images = open_cbz_archive_from_path(&no_images_path, &active_doc_id, 1)
            .expect_err("image-less zip should fail");
        assert!(err_no_images.contains("readable comic page images"));

        // 5. Truncated ZIP archive
        let truncated_path = dir.0.join("truncated.cbz");
        write_test_cbz(&truncated_path, &[("001.jpg", b"jpegdata123456789")]);
        let mut bytes = fs::read(&truncated_path).unwrap();
        bytes.truncate(bytes.len() / 2);
        fs::write(&truncated_path, bytes).unwrap();
        assert!(open_cbz_archive_from_path(&truncated_path, &active_doc_id, 1).is_err());
    }

    #[test]
    fn reports_corrupted_page_entry_clearly() {
        let dir = TempDirGuard::new("corrupt-page");
        let cbz_path = dir.0.join("corrupt-page.cbz");
        let payload = b"REALCOMICIMAGEBYTES_FOR_CRC_CHECK_1234567890";

        let file = File::create(&cbz_path).expect("create cbz");
        let mut writer = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        writer.start_file("001.png", opts).expect("start entry");
        writer.write_all(payload).expect("write entry");
        writer.finish().expect("finish zip");

        // Corrupt a byte inside the stored image payload while keeping the ZIP directory intact.
        let mut raw = fs::read(&cbz_path).expect("read cbz");
        let pos = raw
            .windows(payload.len())
            .position(|window| window == payload)
            .expect("locate stored payload");
        raw[pos + 5] ^= 0xFF;
        fs::write(&cbz_path, raw).expect("write corrupted cbz");

        let state = CbzState::new();
        assert!(begin_cbz_open(&state, 1));
        open_cbz_path_in_state(&state, 1, cbz_path, None).expect("directory opens");
        let err = read_page_bytes(&state, 1, 0).expect_err("CRC mismatch should fail");
        assert!(err.contains("page 1") && err.contains("001.png"));

        close_cbz_internal(&state, 1);
    }

    #[test]
    fn cancels_stale_reads_and_cleans_up_temp_files_on_switch_and_close() {
        let dir = TempDirGuard::new("cleanup");
        let temp_cbz = dir.0.join("streamed-temp.cbz");
        write_test_cbz(
            &temp_cbz,
            &[("01.jpg", b"image-one"), ("02.jpg", b"image-two")],
        );
        assert!(temp_cbz.exists());

        let state = CbzState::new();
        assert!(begin_cbz_open(&state, 10));
        let guard = Some(Arc::new(TempFileGuard::new(temp_cbz.clone())));
        open_cbz_path_in_state(&state, 10, temp_cbz.clone(), guard).expect("open temp cbz");

        // Stale doc_id (older than active 10) is ignored cleanly.
        assert!(!begin_cbz_open(&state, 9));
        assert_eq!(
            read_page_bytes(&state, 9, 0).expect("stale read returns empty"),
            Vec::<u8>::new()
        );

        // Out-of-range page returns a clear error.
        assert!(read_page_bytes(&state, 10, 5).is_err());

        // Active doc_id 10 reads properly.
        assert_eq!(
            read_page_bytes(&state, 10, 1).expect("active read"),
            b"image-two"
        );

        // Closing an older doc_id must NOT disturb active doc_id 10.
        close_cbz_internal(&state, 9);
        assert!(state.active_archive.lock().unwrap().is_some());
        assert!(temp_cbz.exists());

        // Closing doc_id 10 drops pooled ZIP handles and removes the temp file from disk.
        close_cbz_internal(&state, 10);
        assert!(state.active_archive.lock().unwrap().is_none());
        assert!(!temp_cbz.exists(), "temp streamed cbz must be removed on close");

        // Any read after close returns empty without error.
        assert_eq!(
            read_page_bytes(&state, 10, 0).expect("read after close"),
            Vec::<u8>::new()
        );
    }

    fn is_supported_image_magic(bytes: &[u8]) -> bool {
        bytes.starts_with(&[0xFF, 0xD8, 0xFF])
            || bytes.starts_with(&[0x89, b'P', b'N', b'G'])
            || bytes.starts_with(b"GIF87a")
            || bytes.starts_with(b"GIF89a")
            || bytes.starts_with(b"BM")
            || (bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
            || (bytes.len() >= 12 && &bytes[4..8] == b"ftyp")
    }

    #[test]
    #[ignore = "opens large CBZ archive in test-files/; run with cargo test -- --ignored"]
    fn opens_and_streams_large_sample_cbz_with_low_ram() {
        let Some(cbz_path) = crate::book_io::find_sample_test_file("SETSUHA_TEST_CBZ", "cbz", 10 * 1024 * 1024) else {
            return;
        };

        let mem_before = crate::memory::measure_process_tree_memory()
            .map(|m| m.app_ram_bytes)
            .unwrap_or(0);
        let started = Instant::now();
        let state = CbzState::new();
        assert!(begin_cbz_open(&state, 1));
        let info = open_cbz_path_in_state(&state, 1, cbz_path, None)
            .expect("open sample CBZ archive");

        assert!(info.page_count >= 3, "expected at least 3 pages in sample CBZ");
        assert!(!info.pages[0].filename.is_empty());
        assert!(!info.pages[info.page_count - 1].filename.is_empty());

        // Stream first, middle, and last pages on demand without loading the archive into RAM.
        for page_index in [0usize, info.page_count / 2, info.page_count - 1] {
            let img = read_page_bytes(&state, 1, page_index).expect("read CBZ page");
            assert!(
                is_supported_image_magic(&img),
                "expected valid image magic on page {}",
                page_index + 1
            );
        }

        let mem_during = crate::memory::measure_process_tree_memory()
            .map(|m| m.app_ram_bytes)
            .unwrap_or(0);
        let ram_delta = mem_during.saturating_sub(mem_before);
        let elapsed = started.elapsed();

        close_cbz_internal(&state, 1);

        assert!(
            ram_delta < 80 * 1024 * 1024,
            "expected Rust RAM delta < 80 MB when streaming CBZ, got {} MB",
            ram_delta / (1024 * 1024)
        );
        let limit_ms = if cfg!(debug_assertions) { 1_500 } else { 500 };
        assert!(
            elapsed < Duration::from_millis(limit_ms),
            "expected open + sample reads under {limit_ms} ms, took {elapsed:?}"
        );
    }

    fn make_bmff_box(fourcc: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let total = (8 + payload.len()) as u32;
        let mut out = Vec::with_capacity(total as usize);
        out.extend_from_slice(&total.to_be_bytes());
        out.extend_from_slice(fourcc);
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn reads_dimensions_across_image_formats_and_ignores_corrupt_headers() {
        use std::io::Cursor;

        // PNG 3450x2475
        let mut png = Vec::new();
        png.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        png.extend_from_slice(&13u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&3450u32.to_be_bytes());
        png.extend_from_slice(&2475u32.to_be_bytes());
        png.extend_from_slice(&[8, 6, 0, 0, 0]);
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&png)), Some((3450, 2475)));

        // GIF89a 1920x1080
        let mut gif = Vec::from(*b"GIF89a");
        gif.extend_from_slice(&1920u16.to_le_bytes());
        gif.extend_from_slice(&1080u16.to_le_bytes());
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&gif)), Some((1920, 1080)));

        // BMP BITMAPCOREHEADER 640x480
        let mut bmp_core = vec![0u8; 26];
        bmp_core[0..2].copy_from_slice(b"BM");
        bmp_core[14..18].copy_from_slice(&12u32.to_le_bytes());
        bmp_core[18..20].copy_from_slice(&640u16.to_le_bytes());
        bmp_core[20..22].copy_from_slice(&480u16.to_le_bytes());
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&bmp_core)), Some((640, 480)));

        // BMP BITMAPINFOHEADER top-down negative height 800x-1200 -> 800x1200
        let mut bmp_top_down = vec![0u8; 26];
        bmp_top_down[0..2].copy_from_slice(b"BM");
        bmp_top_down[14..18].copy_from_slice(&40u32.to_le_bytes());
        bmp_top_down[18..22].copy_from_slice(&800i32.to_le_bytes());
        bmp_top_down[22..26].copy_from_slice(&(-1200i32).to_le_bytes());
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&bmp_top_down)), Some((800, 1200)));

        // WebP VP8 lossy 1600x900
        let mut webp_vp8 = vec![0u8; 30];
        webp_vp8[0..4].copy_from_slice(b"RIFF");
        webp_vp8[8..16].copy_from_slice(b"WEBPVP8 ");
        webp_vp8[23..26].copy_from_slice(&[0x9D, 0x01, 0x2A]);
        webp_vp8[26..28].copy_from_slice(&1600u16.to_le_bytes());
        webp_vp8[28..30].copy_from_slice(&900u16.to_le_bytes());
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&webp_vp8)), Some((1600, 900)));

        // WebP VP8L lossless 2000x1400
        let mut webp_vp8l = vec![0u8; 25];
        webp_vp8l[0..4].copy_from_slice(b"RIFF");
        webp_vp8l[8..16].copy_from_slice(b"WEBPVP8L");
        webp_vp8l[20] = 0x2F;
        let bits = 1999u32 | (1399u32 << 14);
        webp_vp8l[21..25].copy_from_slice(&bits.to_le_bytes());
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&webp_vp8l)), Some((2000, 1400)));

        // WebP VP8X extended 2560x1440
        let mut webp_vp8x = vec![0u8; 30];
        webp_vp8x[0..4].copy_from_slice(b"RIFF");
        webp_vp8x[8..16].copy_from_slice(b"WEBPVP8X");
        let w_m1 = 2559u32;
        let h_m1 = 1439u32;
        webp_vp8x[24..27].copy_from_slice(&w_m1.to_le_bytes()[0..3]);
        webp_vp8x[27..30].copy_from_slice(&h_m1.to_le_bytes()[0..3]);
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&webp_vp8x)), Some((2560, 1440)));

        // JPEG standard SOF0 1200x1800
        let mut jpg_std = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x06, 0, 0, 0, 0, 0xFF, 0xC0, 0x00, 0x0B, 8];
        jpg_std.extend_from_slice(&1800u16.to_be_bytes());
        jpg_std.extend_from_slice(&1200u16.to_be_bytes());
        jpg_std.extend_from_slice(&[3, 1, 0x11, 0]);
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&jpg_std)), Some((1200, 1800)));

        // JPEG progressive SOF2 + EXIF 90-degree orientation (6) swapping 1800x1200 -> 1200x1800
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II");
        tiff.extend_from_slice(&42u16.to_le_bytes());
        tiff.extend_from_slice(&8u32.to_le_bytes());
        tiff.extend_from_slice(&1u16.to_le_bytes());
        tiff.extend_from_slice(&0x0112u16.to_le_bytes());
        tiff.extend_from_slice(&3u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&6u16.to_le_bytes());
        tiff.extend_from_slice(&0u16.to_le_bytes());
        let mut app1_payload = Vec::from(*b"Exif\0\0");
        app1_payload.extend_from_slice(&tiff);
        let app1_len = (app1_payload.len() + 2) as u16;
        let mut jpg_exif = vec![0xFF, 0xD8, 0xFF, 0xE1];
        jpg_exif.extend_from_slice(&app1_len.to_be_bytes());
        jpg_exif.extend_from_slice(&app1_payload);
        jpg_exif.extend_from_slice(&[0xFF, 0xC2, 0x00, 0x0B, 8]);
        jpg_exif.extend_from_slice(&1200u16.to_be_bytes());
        jpg_exif.extend_from_slice(&1800u16.to_be_bytes());
        jpg_exif.extend_from_slice(&[3, 1, 0x11, 0]);
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&jpg_exif)), Some((1200, 1800)));

        // AVIF with primary ispe (2000x1000) + irot 90 CCW -> 1000x2000
        let ftyp = make_bmff_box(b"ftyp", b"avif\0\0\0\0avifmif1");
        let pitm = make_bmff_box(b"pitm", &[0, 0, 0, 0, 0, 1]);
        let mut ispe_payload = vec![0u8; 12];
        ispe_payload[4..8].copy_from_slice(&2000u32.to_be_bytes());
        ispe_payload[8..12].copy_from_slice(&1000u32.to_be_bytes());
        let ispe = make_bmff_box(b"ispe", &ispe_payload);
        let irot = make_bmff_box(b"irot", &[1]);
        let mut ipco_body = Vec::new();
        ipco_body.extend_from_slice(&ispe);
        ipco_body.extend_from_slice(&irot);
        let ipco = make_bmff_box(b"ipco", &ipco_body);
        let ipma = make_bmff_box(b"ipma", &[0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 2, 1, 2]);
        let mut iprp_body = Vec::new();
        iprp_body.extend_from_slice(&ipco);
        iprp_body.extend_from_slice(&ipma);
        let iprp = make_bmff_box(b"iprp", &iprp_body);
        let mut meta_body = vec![0u8; 4];
        meta_body.extend_from_slice(&pitm);
        meta_body.extend_from_slice(&iprp);
        let meta = make_bmff_box(b"meta", &meta_body);
        let mut avif = Vec::new();
        avif.extend_from_slice(&ftyp);
        avif.extend_from_slice(&meta);
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&avif)), Some((1000, 2000)));

        // Truncated / malformed inputs must return None without panicking.
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(b"")), None);
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(&png[..18])), None);
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(b"\xFF\xD8\xFF\xE0\x00\x01")), None);
        assert_eq!(read_image_dimensions_from_reader(&mut Cursor::new(b"not an image at all")), None);
    }

    #[test]
    #[ignore = "opens large CBZ archive in test-files/; run with cargo test -- --ignored"]
    fn scans_page_dimensions_and_landscape_spreads_on_real_cbz() {
        let Some(cbz_path) = crate::book_io::find_sample_test_file("SETSUHA_TEST_CBZ", "cbz", 10 * 1024 * 1024) else {
            return;
        };

        let started = Instant::now();
        let state = CbzState::new();
        assert!(begin_cbz_open(&state, 1));
        let info = open_cbz_path_in_state(&state, 1, cbz_path, None)
            .expect("open sample CBZ archive");
        let elapsed = started.elapsed();

        assert!(info.page_count >= 3);
        for (idx, page) in info.pages.iter().enumerate() {
            let (w, h) = (
                page.width.expect("page width should be scanned"),
                page.height.expect("page height should be scanned"),
            );
            assert!(w > 0 && h > 0, "expected non-zero dims on page {idx}");
        }
        let limit_ms = if cfg!(debug_assertions) { 1_000 } else { 500 };
        assert!(
            elapsed < Duration::from_millis(limit_ms),
            "CBZ open + header scan took {elapsed:?}, expected < {limit_ms} ms"
        );

        close_cbz_internal(&state, 1);
    }

    #[test]
    fn stale_cbz_close_does_not_cancel_newer_doc_or_delete_pending_upload() {
        let dir = TempDirGuard::new("stale-close");
        let cbz_path = dir.0.join("comic10.cbz");
        write_test_cbz(&cbz_path, &[("01.jpg", b"page-one")]);

        let state = CbzState::new();
        assert!(begin_cbz_open(&state, 10));
        open_cbz_path_in_state(&state, 10, cbz_path, None).expect("open doc 10");

        let upload_path = state
            .pending_uploads
            .create_upload(10, &state.active_doc_id)
            .expect("create pending upload");
        assert!(upload_path.exists());

        // Stale close for doc 9 must not touch doc 10's archive or pending upload.
        close_cbz_internal(&state, 9);
        assert_eq!(state.active_doc_id.load(Ordering::SeqCst), 10);
        assert!(state.active_archive.lock().unwrap().is_some());
        assert!(state.pending_uploads.has_upload(10));
        assert!(upload_path.exists());
        assert_eq!(
            read_page_bytes(&state, 10, 0).expect("doc 10 still readable"),
            b"page-one"
        );

        // Active close for doc 10 clears archive and removes doc 10's pending upload.
        close_cbz_internal(&state, 10);
        assert_eq!(state.active_doc_id.load(Ordering::SeqCst), 11);
        assert!(state.active_archive.lock().unwrap().is_none());
        assert!(!state.pending_uploads.has_upload(10));
        assert!(!upload_path.exists());
    }

    #[test]
    fn aborts_cbz_header_scan_early_when_cancelled() {
        let dir = TempDirGuard::new("cancel-scan");
        let cbz_path = dir.0.join("multi.cbz");

        let mut png = Vec::new();
        png.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        png.extend_from_slice(&13u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&800u32.to_be_bytes());
        png.extend_from_slice(&1200u32.to_be_bytes());
        png.extend_from_slice(&[8, 6, 0, 0, 0]);

        write_test_cbz(
            &cbz_path,
            &[
                ("001.png", &png),
                ("002.png", &png),
                ("003.png", &png),
                ("004.png", &png),
                ("005.png", &png),
            ],
        );

        // 1. Pre-cancelled open aborts immediately.
        let newer_active = AtomicU32::new(2);
        let err_pre =
            open_cbz_archive_from_path(&cbz_path, &newer_active, 1).expect_err("stale open must cancel");
        assert!(err_pre.contains("cancelled"));

        // 2. Cancellation during dimension scan aborts immediately without scanning remaining pages.
        let file = File::open(&cbz_path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let pages: Vec<CbzPageRecord> = (0..5)
            .map(|idx| CbzPageRecord {
                zip_index: idx,
                filename: format!("00{}.png", idx + 1),
                size: png.len() as u64,
            })
            .collect();

        let mut checks = 0usize;
        let scan_err = scan_cbz_page_dimensions(&mut archive, &pages, || {
            checks += 1;
            checks >= 3
        })
        .expect_err("header scan should abort on cancellation");
        assert!(scan_err.contains("cancelled"));
        assert_eq!(checks, 3, "expected header scan to abort at page 3 instead of scanning all 5");
    }

    #[test]
    fn avif_rejects_malformed_extended_box_sizes_without_loop_or_panic() {
        let ftyp = make_bmff_box(b"ftyp", b"avif\0\0\0\0avifmif1");

        let make_ext_box = |fourcc: &[u8; 4], total_size: u64, trailing: &[u8]| {
            let mut out = ftyp.clone();
            out.extend_from_slice(&1u32.to_be_bytes());
            out.extend_from_slice(fourcc);
            out.extend_from_slice(&total_size.to_be_bytes());
            out.extend_from_slice(trailing);
            out
        };

        // `size32 == 1` with `total_size == 0` on `meta` must return None instead of slicing inverted bounds.
        let meta_zero = make_ext_box(b"meta", 0, &[0u8; 16]);
        assert_eq!(
            read_image_dimensions_from_reader(&mut Cursor::new(&meta_zero)),
            None
        );

        // `size32 == 1` with `total_size == 8` (< 16-byte extended header) on `meta` must return None.
        let meta_eight = make_ext_box(b"meta", 8, &[0u8; 16]);
        assert_eq!(
            read_image_dimensions_from_reader(&mut Cursor::new(&meta_eight)),
            None
        );

        // `size32 == 1` with `total_size == 0` on a non-`meta` box must return None instead of looping forever.
        let free_zero = make_ext_box(b"free", 0, &[0u8; 16]);
        assert_eq!(
            read_image_dimensions_from_reader(&mut Cursor::new(&free_zero)),
            None
        );
    }
}
