// Shared Rust thumbnail decoding, resizing, JPEG encoding, concurrency limiting,
// and coordinated RAM + SSD (`thumbs-v1`) caching across PDF, EPUB, and CBZ.

use crate::memory::ReaderMemoryBudget;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ImageDecoder, ImageReader, Limits, RgbImage};
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};

pub(crate) const DEFAULT_THUMB_MAX_DIM: u32 = 240;
pub(crate) const MIN_THUMB_MAX_DIM: u32 = 64;
pub(crate) const MAX_THUMB_MAX_DIM: u32 = 384;
const THUMB_JPEG_QUALITY: u8 = 82;
const MAX_THUMB_SOURCE_DIM: u32 = 32_768;
const MAX_THUMB_SOURCE_PIXELS: u64 = 100_000_000;
const MAX_THUMB_JPEG_BYTES: usize = 512 * 1024;
const WRITER_QUEUE_CAPACITY: usize = 16;
const WRITES_BETWEEN_PRUNE: usize = 64;
const TOUCH_MTIME_AGE: Duration = Duration::from_secs(3600);

static TMP_THUMB_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ThumbCrop {
    Full,
    Left,
    Right,
}

impl ThumbCrop {
    pub(crate) fn from_opt(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("left") => Self::Left,
            Some("right") => Self::Right,
            _ => Self::Full,
        }
    }

    pub(crate) fn tag(self) -> &'static str {
        match self {
            Self::Full => "f",
            Self::Left => "l",
            Self::Right => "r",
        }
    }
}

/// Clamps a requested thumbnail max dimension cleanly into `[64, 384]`.
pub(crate) fn clamp_thumb_max_dim(raw: u32) -> u32 {
    if raw == 0 {
        DEFAULT_THUMB_MAX_DIM
    } else {
        raw.clamp(MIN_THUMB_MAX_DIM, MAX_THUMB_MAX_DIM)
    }
}

/// Computes aspect-preserving thumbnail dimensions without upscaling small images.
pub(crate) fn compute_thumb_dimensions(src_w: u32, src_h: u32, max_dim: u32) -> (u32, u32) {
    let w = src_w.max(1);
    let h = src_h.max(1);
    let cap = clamp_thumb_max_dim(max_dim);
    let longest = w.max(h);
    if longest <= cap {
        return (w, h);
    }
    let scale = f64::from(cap) / f64::from(longest);
    let out_w = ((f64::from(w) * scale).round() as u32).clamp(1, cap);
    let out_h = ((f64::from(h) * scale).round() as u32).clamp(1, cap);
    (out_w, out_h)
}

/// Computes a deterministic 64-bit FNV-1a hex digest for safe disk cache filenames.
pub(crate) fn fnv1a_64_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in input.as_bytes() {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn encode_rgb_jpeg(rgb: &RgbImage) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(16 * 1024);
    let mut encoder = JpegEncoder::new_with_quality(&mut out, THUMB_JPEG_QUALITY);
    encoder
        .encode_image(rgb)
        .map_err(|err| format!("Could not encode thumbnail JPEG: {err}"))?;
    if out.len() > MAX_THUMB_JPEG_BYTES {
        return Err("Encoded thumbnail exceeded safety size limit.".to_string());
    }
    Ok(out)
}

fn rgba_to_rgb_white_bg(rgba: &[u8], width: u32, height: u32) -> Result<RgbImage, String> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Thumbnail dimensions overflowed.".to_string())?;
    if rgba.len() != expected {
        return Err("Invalid RGBA buffer length for thumbnail.".to_string());
    }
    let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
    for px in rgba.as_chunks::<4>().0 {
        let a = u32::from(px[3]);
        if a == 255 {
            rgb.push(px[0]);
            rgb.push(px[1]);
            rgb.push(px[2]);
        } else if a == 0 {
            rgb.extend_from_slice(&[255, 255, 255]);
        } else {
            let inv = 255 - a;
            rgb.push(((u32::from(px[0]) * a + 255 * inv + 127) / 255) as u8);
            rgb.push(((u32::from(px[1]) * a + 255 * inv + 127) / 255) as u8);
            rgb.push(((u32::from(px[2]) * a + 255 * inv + 127) / 255) as u8);
        }
    }
    RgbImage::from_raw(width, height, rgb)
        .ok_or_else(|| "Could not allocate thumbnail RGB buffer.".to_string())
}

/// Decodes a comic or EPUB image in Rust, applies EXIF orientation and optional half-spread
/// crop, resizes cleanly to `<= max_dim`, composites transparency onto white, and returns JPEG.
pub(crate) fn decode_and_resize_to_jpeg(
    raw_bytes: &[u8],
    max_dim: u32,
    crop: ThumbCrop,
) -> Result<Vec<u8>, String> {
    decode_and_resize_to_jpeg_with_viewport(raw_bytes, max_dim, crop, None)
}

/// Decodes an image in Rust and, when `viewport` (`(width, height)`) is supplied for a
/// fixed-layout EPUB page, only crops double-wide artwork that extends beyond the page viewport
/// so full-frame covers and portrait pages aligned via `left: 0` / `right: 0` stay intact.
pub(crate) fn decode_and_resize_to_jpeg_with_viewport(
    raw_bytes: &[u8],
    max_dim: u32,
    crop: ThumbCrop,
    viewport: Option<(u32, u32)>,
) -> Result<Vec<u8>, String> {
    if raw_bytes.is_empty() {
        return Err("Thumbnail image data is empty.".to_string());
    }

    let mut reader = ImageReader::new(Cursor::new(raw_bytes))
        .with_guessed_format()
        .map_err(|err| format!("Could not detect thumbnail image format: {err}"))?;

    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_THUMB_SOURCE_DIM);
    limits.max_image_height = Some(MAX_THUMB_SOURCE_DIM);
    limits.max_alloc = Some(MAX_THUMB_SOURCE_PIXELS * 4);
    reader.limits(limits);

    let mut decoder = reader
        .into_decoder()
        .map_err(|err| format!("Unsupported thumbnail image format: {err}"))?;
    let orientation = decoder
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);

    let mut img = DynamicImage::from_decoder(decoder)
        .map_err(|err| format!("Could not decode thumbnail image: {err}"))?;
    img.apply_orientation(orientation);

    let cropped = match (crop, viewport) {
        (ThumbCrop::Full, _) => img,
        (ThumbCrop::Left, Some((vw, vh))) if vw > 0 && vh > 0 => {
            if img.width() > vw || img.height() > vh {
                let cw = img.width().min(vw);
                let ch = img.height().min(vh);
                img.crop_imm(0, 0, cw, ch)
            } else {
                img
            }
        }
        (ThumbCrop::Right, Some((vw, vh))) if vw > 0 && vh > 0 => {
            if img.width() > vw || img.height() > vh {
                let cw = img.width().min(vw);
                let ch = img.height().min(vh);
                let x = img.width().saturating_sub(cw);
                img.crop_imm(x, 0, cw, ch)
            } else {
                img
            }
        }
        (ThumbCrop::Left, _) if img.width() >= 2 => {
            let half = img.width() / 2;
            img.crop_imm(0, 0, half, img.height())
        }
        (ThumbCrop::Right, _) if img.width() >= 2 => {
            let half = img.width() / 2;
            img.crop_imm(half, 0, img.width() - half, img.height())
        }
        (ThumbCrop::Left | ThumbCrop::Right, _) => img,
    };

    let (tw, th) = compute_thumb_dimensions(cropped.width(), cropped.height(), max_dim);
    let resized = if tw == cropped.width() && th == cropped.height() {
        cropped
    } else {
        cropped.resize_exact(tw, th, FilterType::Triangle)
    };

    let rgba = resized.to_rgba8();
    let rgb = rgba_to_rgb_white_bg(rgba.as_raw(), tw, th)?;
    encode_rgb_jpeg(&rgb)
}

/// Area-averages a raw RGBA buffer (such as a cached PDF Fit packet) directly into a
/// white-composited RGB JPEG thumbnail without cloning the full-resolution source buffer.
pub(crate) fn downscale_rgba_to_jpeg(
    rgba: &[u8],
    src_w: u32,
    src_h: u32,
    max_dim: u32,
) -> Result<Vec<u8>, String> {
    if src_w == 0 || src_h == 0 {
        return Err("Invalid source dimensions for thumbnail downscale.".to_string());
    }
    let expected = (src_w as usize)
        .checked_mul(src_h as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Source image dimensions overflowed.".to_string())?;
    if rgba.len() != expected {
        return Err("Invalid RGBA byte length for thumbnail downscale.".to_string());
    }

    let (dst_w, dst_h) = compute_thumb_dimensions(src_w, src_h, max_dim);
    if dst_w == src_w && dst_h == src_h {
        let rgb = rgba_to_rgb_white_bg(rgba, dst_w, dst_h)?;
        return encode_rgb_jpeg(&rgb);
    }

    let sw = src_w as usize;
    let sh = src_h as usize;
    let dw = dst_w as usize;
    let dh = dst_h as usize;
    let mut rgb = Vec::with_capacity(dw * dh * 3);

    for dy in 0..dh {
        let y0 = (dy * sh) / dh;
        let y1 = (((dy + 1) * sh) / dh).max(y0 + 1).min(sh);
        for dx in 0..dw {
            let x0 = (dx * sw) / dw;
            let x1 = (((dx + 1) * sw) / dw).max(x0 + 1).min(sw);

            let mut sum_r: u64 = 0;
            let mut sum_g: u64 = 0;
            let mut sum_b: u64 = 0;
            let mut count: u64 = 0;

            for sy in y0..y1 {
                let row_off = sy * sw * 4;
                for sx in x0..x1 {
                    let idx = row_off + sx * 4;
                    let a = u64::from(rgba[idx + 3]);
                    if a == 255 {
                        sum_r += u64::from(rgba[idx]);
                        sum_g += u64::from(rgba[idx + 1]);
                        sum_b += u64::from(rgba[idx + 2]);
                    } else if a == 0 {
                        sum_r += 255;
                        sum_g += 255;
                        sum_b += 255;
                    } else {
                        let inv = 255 - a;
                        sum_r += (u64::from(rgba[idx]) * a + 255 * inv + 127) / 255;
                        sum_g += (u64::from(rgba[idx + 1]) * a + 255 * inv + 127) / 255;
                        sum_b += (u64::from(rgba[idx + 2]) * a + 255 * inv + 127) / 255;
                    }
                    count += 1;
                }
            }

            let half = count / 2;
            rgb.push(((sum_r + half) / count) as u8);
            rgb.push(((sum_g + half) / count) as u8);
            rgb.push(((sum_b + half) / count) as u8);
        }
    }

    let img = RgbImage::from_raw(dst_w, dst_h, rgb)
        .ok_or_else(|| "Could not allocate downscaled thumbnail RGB buffer.".to_string())?;
    encode_rgb_jpeg(&img)
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct RamThumbKey {
    format: &'static str,
    doc_id: u32,
    key: String,
}

pub(crate) struct ThumbnailRamCache {
    max_bytes: usize,
    total_bytes: usize,
    latest_doc_by_format: HashMap<&'static str, u32>,
    order: VecDeque<RamThumbKey>,
    entries: HashMap<RamThumbKey, Vec<u8>>,
}

impl ThumbnailRamCache {
    pub(crate) fn new(max_bytes: usize) -> Self {
        Self {
            max_bytes,
            total_bytes: 0,
            latest_doc_by_format: HashMap::new(),
            order: VecDeque::new(),
            entries: HashMap::new(),
        }
    }

    pub(crate) fn get(&mut self, format: &'static str, doc_id: u32, key: &str) -> Option<Vec<u8>> {
        let k = RamThumbKey {
            format,
            doc_id,
            key: key.to_string(),
        };
        let bytes = self.entries.get(&k)?.clone();
        if let Some(pos) = self.order.iter().position(|existing| existing == &k)
            && pos + 1 < self.order.len()
            && let Some(moved) = self.order.remove(pos)
        {
            self.order.push_back(moved);
        }
        Some(bytes)
    }

    pub(crate) fn insert(
        &mut self,
        format: &'static str,
        doc_id: u32,
        key: String,
        bytes: Vec<u8>,
    ) {
        if self.max_bytes == 0 || bytes.len() > self.max_bytes {
            return;
        }
        let prev_latest = self.latest_doc_by_format.get(format).copied().unwrap_or(0);
        if doc_id < prev_latest {
            return;
        }
        if doc_id > prev_latest {
            self.clear_format_up_to(format, doc_id.saturating_sub(1));
            self.latest_doc_by_format.insert(format, doc_id);
        }

        let k = RamThumbKey {
            format,
            doc_id,
            key,
        };
        if let Some(old) = self.entries.remove(&k) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
            self.order.retain(|existing| existing != &k);
        }

        let size = bytes.len();
        while self.total_bytes + size > self.max_bytes {
            if let Some(oldest_key) = self.order.pop_front() {
                if let Some(removed) = self.entries.remove(&oldest_key) {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.len());
                }
            } else {
                break;
            }
        }

        self.total_bytes += size;
        self.order.push_back(k.clone());
        self.entries.insert(k, bytes);
    }

    pub(crate) fn clear_format_up_to(&mut self, format: &'static str, max_doc_id: u32) {
        let min_next = max_doc_id.saturating_add(1);
        let entry = self.latest_doc_by_format.entry(format).or_insert(0);
        if *entry < min_next {
            *entry = min_next;
        }
        self.order
            .retain(|k| !(k.format == format && k.doc_id <= max_doc_id));
        let mut removed_bytes = 0usize;
        self.entries.retain(|k, v| {
            let remove = k.format == format && k.doc_id <= max_doc_id;
            if remove {
                removed_bytes = removed_bytes.saturating_add(v.len());
            }
            !remove
        });
        self.total_bytes = self.total_bytes.saturating_sub(removed_bytes);
    }

    pub(crate) fn evict_prefix(&mut self, format: &'static str, doc_id: u32, key_prefix: &str) {
        self.order
            .retain(|k| !(k.format == format && k.doc_id == doc_id && k.key.starts_with(key_prefix)));
        let mut removed_bytes = 0usize;
        self.entries.retain(|k, v| {
            let remove = k.format == format && k.doc_id == doc_id && k.key.starts_with(key_prefix);
            if remove {
                removed_bytes = removed_bytes.saturating_add(v.len());
            }
            !remove
        });
        self.total_bytes = self.total_bytes.saturating_sub(removed_bytes);
    }

    #[cfg(test)]
    pub(crate) fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }
}

enum ThumbDiskCmd {
    Store {
        fingerprint: String,
        filename: String,
        bytes: Vec<u8>,
    },
    EvictPrefix {
        fingerprint: String,
        prefix: String,
    },
    Shutdown,
}

fn is_safe_hex_fingerprint(fingerprint: &str) -> bool {
    !fingerprint.is_empty() && fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_safe_thumb_filename(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.contains('/')
        && !name.contains('\\')
        && name.ends_with(".jpg")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
}

pub(crate) struct ThumbnailDiskCache {
    root_dir: Option<PathBuf>,
    max_bytes: u64,
    tx: Option<SyncSender<ThumbDiskCmd>>,
    writer_handle: Option<JoinHandle<()>>,
}

impl ThumbnailDiskCache {
    pub(crate) fn new(root_dir: Option<PathBuf>, max_bytes: u64) -> Self {
        let Some(dir) = root_dir.filter(|p| !p.as_os_str().is_empty()) else {
            return Self {
                root_dir: None,
                max_bytes,
                tx: None,
                writer_handle: None,
            };
        };

        if max_bytes == 0 || fs::create_dir_all(&dir).is_err() {
            return Self {
                root_dir: None,
                max_bytes,
                tx: None,
                writer_handle: None,
            };
        }

        let (tx, rx) = mpsc::sync_channel::<ThumbDiskCmd>(WRITER_QUEUE_CAPACITY);
        let thread_dir = dir.clone();
        let writer_handle = std::thread::Builder::new()
            .name("setsuha-thumb-writer".to_string())
            .spawn(move || thumb_disk_writer_loop(thread_dir, max_bytes, rx))
            .ok();

        let tx = if writer_handle.is_some() {
            Some(tx)
        } else {
            None
        };

        Self {
            root_dir: Some(dir),
            max_bytes,
            tx,
            writer_handle,
        }
    }

    fn entry_path(&self, fingerprint: &str, filename: &str) -> Option<PathBuf> {
        let root = self.root_dir.as_ref()?;
        if !is_safe_hex_fingerprint(fingerprint) || !is_safe_thumb_filename(filename) {
            return None;
        }
        Some(root.join(fingerprint).join(filename))
    }

    pub(crate) fn load(&self, fingerprint: &str, filename: &str) -> Option<Vec<u8>> {
        let path = self.entry_path(fingerprint, filename)?;
        let file = File::open(&path).ok()?;
        let modified = file.metadata().and_then(|m| m.modified()).ok();
        let mut bytes = Vec::new();
        file.take((MAX_THUMB_JPEG_BYTES as u64).saturating_add(1))
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() < 4 || bytes.len() > MAX_THUMB_JPEG_BYTES || bytes[0..2] != [0xFF, 0xD8] {
            let _ = fs::remove_file(&path);
            return None;
        }
        if let Some(mtime) = modified
            && mtime
                .elapsed()
                .map(|age| age >= TOUCH_MTIME_AGE)
                .unwrap_or(false)
            && let Ok(touch_file) = fs::OpenOptions::new().write(true).open(&path)
        {
            let _ = touch_file.set_modified(SystemTime::now());
        }
        Some(bytes)
    }

    pub(crate) fn store(&self, fingerprint: String, filename: String, bytes: Vec<u8>) {
        if self.max_bytes == 0
            || bytes.is_empty()
            || bytes.len() > MAX_THUMB_JPEG_BYTES
            || !is_safe_hex_fingerprint(&fingerprint)
            || !is_safe_thumb_filename(&filename)
        {
            return;
        }
        if let Some(tx) = &self.tx {
            let _ = tx.try_send(ThumbDiskCmd::Store {
                fingerprint,
                filename,
                bytes,
            });
        }
    }

    pub(crate) fn evict_prefix(&self, fingerprint: &str, prefix: &str) {
        if let Some(root) = &self.root_dir {
            remove_thumb_prefix_files(root, fingerprint, prefix);
        }
        if let Some(tx) = &self.tx {
            let _ = tx.send(ThumbDiskCmd::EvictPrefix {
                fingerprint: fingerprint.to_string(),
                prefix: prefix.to_string(),
            });
        }
    }
}

impl Drop for ThumbnailDiskCache {
    fn drop(&mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(ThumbDiskCmd::Shutdown);
        }
        if let Some(handle) = self.writer_handle.take() {
            let _ = handle.join();
        }
    }
}

fn remove_thumb_prefix_files(root_dir: &Path, fingerprint: &str, prefix: &str) {
    if !is_safe_hex_fingerprint(fingerprint) || prefix.is_empty() {
        return;
    }
    let doc_dir = root_dir.join(fingerprint);
    let Ok(entries) = fs::read_dir(&doc_dir) else {
        return;
    };
    for entry in entries.flatten() {
        if let Some(name) = entry.file_name().to_str()
            && name.starts_with(prefix)
            && name.ends_with(".jpg")
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn write_thumb_atomic(
    root_dir: &Path,
    fingerprint: &str,
    filename: &str,
    bytes: &[u8],
) -> std::io::Result<()> {
    if !is_safe_hex_fingerprint(fingerprint) || !is_safe_thumb_filename(filename) {
        return Ok(());
    }
    let doc_dir = root_dir.join(fingerprint);
    fs::create_dir_all(&doc_dir)?;

    let final_path = doc_dir.join(filename);
    let seq = TMP_THUMB_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = doc_dir.join(format!(".tmp.{}.{seq}", std::process::id()));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(bytes)?;
        file.flush()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, &final_path) {
        let _ = fs::remove_file(&final_path);
        if fs::rename(&tmp_path, &final_path).is_err() {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
    }

    Ok(())
}

fn thumb_disk_writer_loop(root_dir: PathBuf, max_bytes: u64, rx: mpsc::Receiver<ThumbDiskCmd>) {
    prune_thumb_disk_cache(&root_dir, max_bytes);
    let mut writes_since_prune = 0usize;

    while let Ok(cmd) = rx.recv() {
        match cmd {
            ThumbDiskCmd::Store {
                fingerprint,
                filename,
                bytes,
            } => {
                if write_thumb_atomic(&root_dir, &fingerprint, &filename, &bytes).is_ok() {
                    writes_since_prune += 1;
                    if writes_since_prune >= WRITES_BETWEEN_PRUNE {
                        writes_since_prune = 0;
                        prune_thumb_disk_cache(&root_dir, max_bytes);
                    }
                }
            }
            ThumbDiskCmd::EvictPrefix {
                fingerprint,
                prefix,
            } => {
                remove_thumb_prefix_files(&root_dir, &fingerprint, &prefix);
            }
            ThumbDiskCmd::Shutdown => break,
        }
    }
}

pub(crate) fn prune_thumb_disk_cache(root_dir: &Path, max_bytes: u64) {
    let Ok(doc_dirs) = fs::read_dir(root_dir) else {
        return;
    };

    let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for doc_entry in doc_dirs.flatten() {
        let doc_path = doc_entry.path();
        if !doc_path.is_dir() {
            continue;
        }
        let Ok(files) = fs::read_dir(&doc_path) else {
            continue;
        };
        let mut dir_empty = true;
        for file_entry in files.flatten() {
            let path = file_entry.path();
            let name = file_entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with(".tmp.") {
                if crate::book_io::should_remove_orphan_dot_tmp(&name_str) {
                    let _ = fs::remove_file(&path);
                } else {
                    dir_empty = false;
                }
                continue;
            }
            if !name_str.ends_with(".jpg") {
                dir_empty = false;
                continue;
            }
            let Ok(meta) = file_entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            dir_empty = false;
            let len = meta.len();
            let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            total_bytes = total_bytes.saturating_add(len);
            entries.push((path, len, mtime));
        }
        if dir_empty {
            let _ = fs::remove_dir(&doc_path);
        }
    }

    if total_bytes <= max_bytes {
        return;
    }

    entries.sort_by_key(|(_, _, mtime)| *mtime);
    for (path, len, _) in entries {
        if total_bytes <= max_bytes {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total_bytes = total_bytes.saturating_sub(len);
            if let Some(parent) = path.parent() {
                let _ = fs::remove_dir(parent);
            }
        }
    }
}

pub(crate) struct DecodeGate {
    max_concurrency: usize,
    gate: (Mutex<usize>, Condvar),
}

impl DecodeGate {
    fn new(max_concurrency: usize) -> Self {
        Self {
            max_concurrency: max_concurrency.max(1),
            gate: (Mutex::new(0), Condvar::new()),
        }
    }

    pub(crate) fn acquire(self: &Arc<Self>) -> Result<OwnedDecodePermit, String> {
        let (lock, condvar) = &self.gate;
        let mut active = lock
            .lock()
            .map_err(|_| "Thumbnail decode gate lock poisoned.".to_string())?;
        while *active >= self.max_concurrency {
            active = condvar
                .wait(active)
                .map_err(|_| "Thumbnail decode gate wait poisoned.".to_string())?;
        }
        *active += 1;
        Ok(OwnedDecodePermit {
            gate: Arc::clone(self),
        })
    }
}

pub(crate) struct OwnedDecodePermit {
    gate: Arc<DecodeGate>,
}

impl Drop for OwnedDecodePermit {
    fn drop(&mut self) {
        let (lock, condvar) = &self.gate.gate;
        if let Ok(mut active) = lock.lock() {
            *active = active.saturating_sub(1);
            condvar.notify_one();
        }
    }
}

/// Coordinates thumbnail RAM LRU, SSD cache, and bounded decode concurrency across formats.
#[derive(Clone)]
pub struct ThumbnailState {
    ram_cache: Arc<Mutex<ThumbnailRamCache>>,
    disk_cache: Arc<ThumbnailDiskCache>,
    decode_gate: Arc<DecodeGate>,
}

impl ThumbnailState {
    pub fn new(cache_dir: Option<PathBuf>, budget: &ReaderMemoryBudget) -> Self {
        Self {
            ram_cache: Arc::new(Mutex::new(ThumbnailRamCache::new(
                budget.thumbnail_rust_cache_bytes,
            ))),
            disk_cache: Arc::new(ThumbnailDiskCache::new(
                cache_dir,
                budget.thumbnail_disk_cache_bytes,
            )),
            decode_gate: Arc::new(DecodeGate::new(budget.thumbnail_concurrency as usize)),
        }
    }

    pub(crate) fn decode_gate(&self) -> Arc<DecodeGate> {
        Arc::clone(&self.decode_gate)
    }

    pub(crate) fn get_cached(
        &self,
        format: &'static str,
        doc_id: u32,
        ram_key: &str,
        fingerprint: Option<&str>,
        disk_filename: &str,
    ) -> Option<Vec<u8>> {
        if let Ok(mut ram) = self.ram_cache.lock()
            && let Some(bytes) = ram.get(format, doc_id, ram_key)
        {
            return Some(bytes);
        }
        if let Some(fp) = fingerprint
            && let Some(bytes) = self.disk_cache.load(fp, disk_filename)
        {
            if let Ok(mut ram) = self.ram_cache.lock() {
                ram.insert(format, doc_id, ram_key.to_string(), bytes.clone());
            }
            return Some(bytes);
        }
        None
    }

    pub(crate) fn store_cached(
        &self,
        format: &'static str,
        doc_id: u32,
        ram_key: String,
        fingerprint: Option<String>,
        disk_filename: String,
        bytes: Vec<u8>,
    ) {
        if let Some(fp) = fingerprint {
            self.disk_cache.store(fp, disk_filename, bytes.clone());
        }
        if let Ok(mut ram) = self.ram_cache.lock() {
            ram.insert(format, doc_id, ram_key, bytes);
        }
    }

    pub(crate) fn clear_format_doc(&self, format: &'static str, doc_id: u32) {
        if let Ok(mut ram) = self.ram_cache.lock() {
            ram.clear_format_up_to(format, doc_id);
        }
    }

    pub(crate) fn evict_format_prefix(
        &self,
        format: &'static str,
        doc_id: u32,
        fingerprint: Option<&str>,
        key_prefix: &str,
    ) {
        if let Ok(mut ram) = self.ram_cache.lock() {
            ram.evict_prefix(format, doc_id, key_prefix);
        }
        if let Some(fp) = fingerprint {
            self.disk_cache.evict_prefix(fp, key_prefix);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};

    struct TempThumbDir(PathBuf);

    impl TempThumbDir {
        fn new(label: &str) -> Self {
            let seq = TMP_THUMB_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "setsuha-thumb-test-{}-{seq}-{label}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("create temp thumb dir");
            Self(path)
        }
    }

    impl Drop for TempThumbDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn encode_rgba_png(w: u32, h: u32, left_color: [u8; 4], right_color: [u8; 4]) -> Vec<u8> {
        let mut img = RgbaImage::new(w, h);
        for y in 0..h {
            for x in 0..w {
                let px = if x < w / 2 { left_color } else { right_color };
                img.put_pixel(x, y, Rgba(px));
            }
        }
        let mut out = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .expect("encode test png");
        out
    }

    #[test]
    fn decodes_crops_and_downscales_preserving_aspect_and_alpha_on_white() {
        let png = encode_rgba_png(800, 400, [20, 40, 220, 255], [0, 0, 0, 0]);
        let full = decode_and_resize_to_jpeg(&png, 200, ThumbCrop::Full).expect("full thumb");
        let full_dec = ImageReader::new(Cursor::new(&full))
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap();
        assert_eq!((full_dec.width(), full_dec.height()), (200, 100));

        // Right half was transparent -> composited onto white, not black.
        let right = decode_and_resize_to_jpeg(&png, 200, ThumbCrop::Right).expect("right crop");
        let right_dec = ImageReader::new(Cursor::new(&right))
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap()
            .to_rgb8();
        assert_eq!((right_dec.width(), right_dec.height()), (200, 200));
        let center_px = right_dec.get_pixel(100, 100);
        assert!(center_px[0] > 245 && center_px[1] > 245 && center_px[2] > 245);

        // Corrupt image bytes fail cleanly without panicking.
        assert!(decode_and_resize_to_jpeg(b"not an image", 200, ThumbCrop::Full).is_err());
        assert!(decode_and_resize_to_jpeg(&[], 200, ThumbCrop::Full).is_err());
    }

    #[test]
    fn viewport_aware_crop_keeps_single_portrait_pages_intact_and_slices_wide_spreads() {
        // 1. Single-page portrait image matching viewport must NOT be cut in half even with ThumbCrop::Right.
        let single_png = encode_rgba_png(300, 400, [20, 40, 220, 255], [20, 40, 220, 255]);
        let single_thumb = decode_and_resize_to_jpeg_with_viewport(
            &single_png,
            200,
            ThumbCrop::Right,
            Some((300, 400)),
        )
        .expect("single portrait viewport thumb");
        let single_dec = ImageReader::new(Cursor::new(&single_thumb))
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap()
            .to_rgb8();
        assert_eq!((single_dec.width(), single_dec.height()), (150, 200));
        let single_px = single_dec.get_pixel(75, 100);
        assert!(single_px[2] > 180 && single_px[0] < 50);

        // 2. Double-wide spread (left blue, right transparent -> white) slices cleanly to viewport width.
        let spread_png = encode_rgba_png(600, 400, [20, 40, 220, 255], [0, 0, 0, 0]);
        let left_thumb = decode_and_resize_to_jpeg_with_viewport(
            &spread_png,
            200,
            ThumbCrop::Left,
            Some((300, 400)),
        )
        .expect("left spread slice");
        let left_dec = ImageReader::new(Cursor::new(&left_thumb))
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap()
            .to_rgb8();
        assert_eq!((left_dec.width(), left_dec.height()), (150, 200));
        let left_px = left_dec.get_pixel(75, 100);
        assert!(left_px[2] > 180 && left_px[0] < 50);

        let right_thumb = decode_and_resize_to_jpeg_with_viewport(
            &spread_png,
            200,
            ThumbCrop::Right,
            Some((300, 400)),
        )
        .expect("right spread slice");
        let right_dec = ImageReader::new(Cursor::new(&right_thumb))
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap()
            .to_rgb8();
        assert_eq!((right_dec.width(), right_dec.height()), (150, 200));
        let right_px = right_dec.get_pixel(75, 100);
        assert!(right_px[0] > 245 && right_px[1] > 245 && right_px[2] > 245);
    }

    #[test]
    fn downscales_raw_rgba_buffer_directly_with_white_background() {
        let mut rgba = vec![0u8; 400 * 200 * 4];
        for px in rgba.as_chunks_mut::<4>().0 {
            px.copy_from_slice(&[0, 0, 0, 0]);
        }
        let jpeg = downscale_rgba_to_jpeg(&rgba, 400, 200, 100).expect("rgba downscale");
        let dec = ImageReader::new(Cursor::new(&jpeg))
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap()
            .to_rgb8();
        assert_eq!((dec.width(), dec.height()), (100, 50));
        let px = dec.get_pixel(50, 25);
        assert!(px[0] > 245 && px[1] > 245 && px[2] > 245);
    }

    #[test]
    fn ram_lru_enforces_byte_cap_and_clears_on_doc_close() {
        let mut ram = ThumbnailRamCache::new(10);
        ram.insert("cbz", 1, "p0".to_string(), vec![1, 2, 3, 4]);
        ram.insert("cbz", 1, "p1".to_string(), vec![5, 6, 7, 8]);
        assert_eq!(ram.total_bytes(), 8);

        // Touch p0 so p1 becomes LRU.
        assert!(ram.get("cbz", 1, "p0").is_some());
        ram.insert("cbz", 1, "p2".to_string(), vec![9, 10, 11, 12]);
        assert_eq!(ram.total_bytes(), 8);
        assert!(ram.get("cbz", 1, "p0").is_some());
        assert!(ram.get("cbz", 1, "p1").is_none());
        assert!(ram.get("cbz", 1, "p2").is_some());

        ram.clear_format_up_to("cbz", 1);
        assert_eq!(ram.total_bytes(), 0);
        assert_eq!(ram.len(), 0);

        // Late inserts for closed doc_id <= 1 must be rejected, while doc_id 2 succeeds.
        ram.insert("cbz", 1, "late".to_string(), vec![1, 2, 3, 4]);
        assert_eq!(ram.len(), 0);
        assert!(ram.get("cbz", 1, "late").is_none());

        ram.insert("cbz", 2, "fresh".to_string(), vec![5, 6, 7, 8]);
        assert_eq!(ram.len(), 1);
        assert!(ram.get("cbz", 2, "fresh").is_some());
    }

    #[test]
    fn disk_cache_stores_loads_and_prunes_to_cap() {
        let dir = TempThumbDir::new("disk");
        let fp = "0123456789abcdef0123456789abcdef";
        let jpeg_a = vec![0xFF, 0xD8, 0xFF, 0xD9, 1, 2, 3, 4, 5, 6];
        let jpeg_b = vec![0xFF, 0xD8, 0xFF, 0xD9, 7, 8, 9, 10, 11, 12];
        let jpeg_c = vec![0xFF, 0xD8, 0xFF, 0xD9, 13, 14, 15, 16, 17, 18];

        {
            let cache = ThumbnailDiskCache::new(Some(dir.0.clone()), 22);
            cache.store(fp.to_string(), "p0_m240.jpg".to_string(), jpeg_a.clone());
            cache.store(fp.to_string(), "p1_m240.jpg".to_string(), jpeg_b.clone());
        }

        let cache2 = ThumbnailDiskCache::new(Some(dir.0.clone()), 22);
        assert_eq!(cache2.load(fp, "p0_m240.jpg"), Some(jpeg_a));
        assert_eq!(cache2.load(fp, "p1_m240.jpg"), Some(jpeg_b));

        write_thumb_atomic(&dir.0, fp, "p2_m240.jpg", &jpeg_c).unwrap();
        prune_thumb_disk_cache(&dir.0, 22);
        let remaining = fs::read_dir(dir.0.join(fp))
            .unwrap()
            .filter_map(Result::ok)
            .count();
        assert!(remaining <= 2);
    }

    #[test]
    fn prune_removes_dead_pid_tmp_files_but_keeps_live_ones() {
        let dir = TempThumbDir::new("tmp-prune");
        let fp = "0123456789abcdef0123456789abcdef";
        let subdir = dir.0.join(fp);
        fs::create_dir_all(&subdir).expect("create fingerprint subdir");

        let live_tmp = subdir.join(format!(".tmp.{}.1", std::process::id()));
        let dead_tmp = subdir.join(format!(".tmp.{}.1", u32::MAX));
        fs::write(&live_tmp, b"live-tmp").expect("write live tmp");
        fs::write(&dead_tmp, b"dead-tmp").expect("write dead tmp");

        prune_thumb_disk_cache(&dir.0, 1024 * 1024);

        assert!(live_tmp.exists());
        assert!(!dead_tmp.exists());
        assert!(subdir.exists());
    }

    #[test]
    #[ignore = "opens CBZ and EPUB samples in test-files/; run with cargo test -- --ignored"]
    fn generates_real_cbz_and_fxl_epub_thumbnails_bounded() {
        if let Some(cbz_path) = crate::book_io::find_sample_test_file("SETSUHA_TEST_CBZ", "cbz", 10 * 1024 * 1024) {
            let file = File::open(&cbz_path).expect("open sample CBZ");
            let mut archive = zip::ZipArchive::new(file).expect("read cbz zip");
            let mut image_names: Vec<String> = (0..archive.len())
                .filter_map(|i| {
                    let e = archive.by_index_raw(i).ok()?;
                    let name = e.name().to_string();
                    if !e.is_dir() && crate::cbz::is_readable_cbz_image(&name) {
                        Some(name)
                    } else {
                        None
                    }
                })
                .collect();
            image_names.sort_by(|a, b| crate::cbz::compare_natural_paths(a, b));
            assert!(image_names.len() >= 3);

            for idx in [0usize, 1, 2] {
                let mut raw = Vec::new();
                archive
                    .by_name(&image_names[idx])
                    .expect("open cbz image")
                    .read_to_end(&mut raw)
                    .expect("read cbz image");
                let jpeg = decode_and_resize_to_jpeg(&raw, DEFAULT_THUMB_MAX_DIM, ThumbCrop::Full)
                    .expect("encode cbz thumbnail");
                assert!(jpeg.starts_with(&[0xFF, 0xD8]));
                assert!(jpeg.len() <= 64 * 1024, "cbz thumb unexpectedly large: {}", jpeg.len());
                let dec = ImageReader::new(Cursor::new(&jpeg))
                    .with_guessed_format()
                    .unwrap()
                    .decode()
                    .unwrap();
                assert!(dec.width().max(dec.height()) <= DEFAULT_THUMB_MAX_DIM);
            }
        }

        if let Some(epub_path) = crate::book_io::find_sample_test_file("SETSUHA_TEST_EPUB_FXL", "epub", 10 * 1024 * 1024) {
            let file = File::open(&epub_path).expect("open sample EPUB");
            let mut archive = zip::ZipArchive::new(file).expect("read epub zip");
            let mut target_entry: Option<String> = None;
            for i in 0..archive.len() {
                if let Ok(e) = archive.by_index_raw(i) {
                    let n = e.name().to_string();
                    let lower = n.to_ascii_lowercase();
                    if (lower.ends_with(".png") || lower.ends_with(".jpg") || lower.ends_with(".jpeg"))
                        && e.size() > 20_000
                    {
                        target_entry = Some(n);
                        break;
                    }
                }
            }
            if let Some(entry_name) = target_entry {
                let mut raw = Vec::new();
                archive
                    .by_name(&entry_name)
                    .expect("open epub image")
                    .read_to_end(&mut raw)
                    .expect("read epub image");
                for crop in [ThumbCrop::Full, ThumbCrop::Left, ThumbCrop::Right] {
                    let jpeg = decode_and_resize_to_jpeg(&raw, DEFAULT_THUMB_MAX_DIM, crop)
                        .expect("encode epub thumbnail");
                    assert!(jpeg.starts_with(&[0xFF, 0xD8]));
                    assert!(jpeg.len() <= 64 * 1024);
                    let dec = ImageReader::new(Cursor::new(&jpeg))
                        .with_guessed_format()
                        .unwrap()
                        .decode()
                        .unwrap();
                    assert!(dec.width().max(dec.height()) <= DEFAULT_THUMB_MAX_DIM);
                }
            }
        }
    }

    #[test]
    #[ignore = "opens large PDF in test-files/; run with cargo test -- --ignored"]
    fn generates_real_pdf_thumbnails_bounded() {
        let _pdfium_guard = crate::pdf::tests::TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let Some(pdf_path) = crate::book_io::find_sample_test_file("SETSUHA_TEST_PDF", "pdf", 10 * 1024 * 1024) else {
            return;
        };

        let pdfium = crate::pdf::bind_pdfium().expect("pdfium.dll must load");
        let doc = pdfium
            .load_pdf_from_file(&pdf_path, None)
            .expect("open 556 MB test PDF");
        for page_idx in [0u32, 5] {
            let jpeg = crate::pdf::render_thumb_jpeg_on_doc(&doc, page_idx, DEFAULT_THUMB_MAX_DIM)
                .expect("render PDF thumbnail");
            assert!(jpeg.starts_with(&[0xFF, 0xD8]));
            assert!(jpeg.len() <= 64 * 1024, "pdf thumb unexpectedly large: {}", jpeg.len());
            let dec = ImageReader::new(Cursor::new(&jpeg))
                .with_guessed_format()
                .unwrap()
                .decode()
                .unwrap();
            assert!(dec.width().max(dec.height()) <= DEFAULT_THUMB_MAX_DIM);
        }
    }
}
