// Persistent compressed SSD disk cache for Fit-mode rendered PDF pages.
// Pages are stored as LZ4-compressed `.pgz` files inside the OS app cache directory
// (`MAX_DISK_CACHE_BYTES = 1 GiB`) so reopening heavy PDFs skips PDFium decoding.

use crate::pdf::{FitCacheKey, HEADER_SIZE_BYTES};
use lz4_flex::block::{compress, decompress, get_maximum_output_size};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};

pub(crate) const MAX_DISK_CACHE_BYTES: u64 = 1024 * 1024 * 1024;
const DISK_CACHE_MAGIC: &[u8; 8] = b"PGFIT03\0";
const MAX_PACKET_BYTES: usize = 256 * 1024 * 1024;
const WRITES_BETWEEN_PRUNE: usize = 64;
const WRITER_QUEUE_CAPACITY: usize = 8;
const TOUCH_MTIME_AGE: Duration = Duration::from_secs(3600);

static TMP_FILE_SEQ: AtomicU64 = AtomicU64::new(1);

enum CacheWriteCmd {
    Store {
        fingerprint: String,
        key: FitCacheKey,
        packet: Arc<Vec<u8>>,
        is_slow: bool,
    },
    EvictPage {
        fingerprint: String,
        page_index: u32,
    },
    #[cfg(test)]
    Sync(mpsc::Sender<()>),
    Shutdown,
}

/// Manages asynchronous compressed `.pgz` writes and 1 GiB LRU cleanup on disk.
pub(crate) struct PdfDiskCache {
    root_dir: Option<PathBuf>,
    max_bytes: u64,
    tx: Option<SyncSender<CacheWriteCmd>>,
    writer_handle: Option<JoinHandle<()>>,
}

impl PdfDiskCache {
    pub fn new(root_dir: Option<PathBuf>) -> Self {
        Self::with_limit(root_dir, MAX_DISK_CACHE_BYTES)
    }

    pub fn with_limit(root_dir: Option<PathBuf>, max_bytes: u64) -> Self {
        let Some(dir) = root_dir.filter(|p| !p.as_os_str().is_empty()) else {
            return Self {
                root_dir: None,
                max_bytes,
                tx: None,
                writer_handle: None,
            };
        };

        if fs::create_dir_all(&dir).is_err() {
            return Self {
                root_dir: None,
                max_bytes,
                tx: None,
                writer_handle: None,
            };
        }

        let (tx, rx) = mpsc::sync_channel::<CacheWriteCmd>(WRITER_QUEUE_CAPACITY);
        let thread_dir = dir.clone();
        let writer_handle = std::thread::Builder::new()
            .name("setsuha-cache-writer".to_string())
            .spawn(move || disk_cache_writer_loop(thread_dir, max_bytes, rx))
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

    /// Reads and decompresses a cached Fit page packet + `is_slow` marker from disk.
    pub fn load_fit(&self, fingerprint: &str, key: FitCacheKey) -> Option<(Vec<u8>, bool)> {
        let path = self.entry_path(fingerprint, key)?;
        let file = File::open(&path).ok()?;
        let modified = file.metadata().and_then(|m| m.modified()).ok();
        let decoded = read_pgz_file(file);

        if decoded.is_some() {
            // Refresh LRU timestamp at most once per hour so normal page flips do zero writes.
            if let Some(mtime) = modified
                && mtime
                    .elapsed()
                    .map(|age| age >= TOUCH_MTIME_AGE)
                    .unwrap_or(false)
                && let Ok(touch_file) = fs::OpenOptions::new().write(true).open(&path)
            {
                let _ = touch_file.set_modified(SystemTime::now());
            }
            decoded
        } else {
            let _ = fs::remove_file(&path);
            None
        }
    }

    /// Queues asynchronous compression + atomic disk write without blocking page rendering.
    pub fn store_fit(
        &self,
        fingerprint: String,
        key: FitCacheKey,
        packet: Arc<Vec<u8>>,
        is_slow: bool,
    ) {
        if self.max_bytes == 0 || packet.len() < HEADER_SIZE_BYTES || packet.len() > MAX_PACKET_BYTES
        {
            return;
        }
        if let Some(tx) = &self.tx {
            let _ = tx.try_send(CacheWriteCmd::Store {
                fingerprint,
                key,
                packet,
                is_slow,
            });
        }
    }

    /// Deletes all cached Fit variants for one page when the user triggers Reload.
    pub fn evict_page(&self, fingerprint: &str, page_index: u32) {
        if let Some(root) = &self.root_dir {
            remove_page_files(root, fingerprint, page_index);
        }
        // Route through the writer channel too so queued pre-reload writes cannot overwrite evicted pages.
        if let Some(tx) = &self.tx {
            let _ = tx.send(CacheWriteCmd::EvictPage {
                fingerprint: fingerprint.to_string(),
                page_index,
            });
        }
    }

    fn entry_path(&self, fingerprint: &str, key: FitCacheKey) -> Option<PathBuf> {
        let root = self.root_dir.as_ref()?;
        if !is_safe_fingerprint(fingerprint) {
            return None;
        }
        Some(root.join(fingerprint).join(format_entry_filename(key)))
    }

    /// Reads the first valid cached Fit packet for `page_index` (any layout/size) for thumbnail downscaling.
    pub fn load_any_fit_for_page(&self, fingerprint: &str, page_index: u32) -> Option<Vec<u8>> {
        let root = self.root_dir.as_ref()?;
        if !is_safe_fingerprint(fingerprint) {
            return None;
        }
        let doc_dir = root.join(fingerprint);
        let entries = fs::read_dir(&doc_dir).ok()?;
        let prefix = format!("p{page_index}_");
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            if !name_str.starts_with(&prefix) || !name_str.ends_with(".pgz") {
                continue;
            }
            if let Ok(file) = File::open(entry.path())
                && let Some((packet, _)) = read_pgz_file(file)
            {
                return Some(packet);
            }
        }
        None
    }

    /// Returns true if an LZ4-compressed `PGFIT03` Fit entry already exists on disk.
    pub(crate) fn has_fit_entry(&self, fingerprint: &str, key: FitCacheKey) -> bool {
        let Some(path) = self.entry_path(fingerprint, key) else {
            return false;
        };
        let Ok(mut file) = File::open(&path) else {
            return false;
        };
        let mut magic = [0u8; 8];
        file.read_exact(&mut magic).is_ok() && &magic == DISK_CACHE_MAGIC
    }

    #[cfg(test)]
    fn sync_writer(&self) {
        if let Some(tx) = &self.tx {
            let (done_tx, done_rx) = mpsc::channel();
            let _ = tx.send(CacheWriteCmd::Sync(done_tx));
            let _ = done_rx.recv();
        }
    }
}

impl Drop for PdfDiskCache {
    fn drop(&mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(CacheWriteCmd::Shutdown);
        }
        if let Some(handle) = self.writer_handle.take() {
            let _ = handle.join();
        }
    }
}

/// Moves the legacy `pdf-fit-v1` disk cache directory once from `com.snowysteki.pagelight`
/// into `current_cache_root` when Setsuha does not have a cache folder yet.
pub(crate) fn migrate_legacy_fit_cache_if_needed(current_cache_root: &Path) {
    let Some(legacy_cache_root) = crate::storage::legacy_sibling_dir(current_cache_root) else {
        return;
    };
    migrate_legacy_fit_cache_between(&legacy_cache_root, current_cache_root);
}

fn migrate_legacy_fit_cache_between(legacy_cache_root: &Path, current_cache_root: &Path) {
    let legacy_fit = legacy_cache_root.join("pdf-fit-v1");
    let current_fit = current_cache_root.join("pdf-fit-v1");
    if current_fit.exists() || !legacy_fit.is_dir() {
        return;
    }
    if fs::create_dir_all(current_cache_root).is_ok() {
        let _ = fs::rename(&legacy_fit, &current_fit);
    }
}

fn is_safe_fingerprint(fingerprint: &str) -> bool {
    !fingerprint.is_empty() && fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
}

fn remove_page_files(root_dir: &Path, fingerprint: &str, page_index: u32) {
    if !is_safe_fingerprint(fingerprint) {
        return;
    }
    let doc_dir = root_dir.join(fingerprint);
    let Ok(entries) = fs::read_dir(&doc_dir) else {
        return;
    };
    let prefix = format!("p{page_index}_");
    for entry in entries.flatten() {
        if let Some(name) = entry.file_name().to_str()
            && name.starts_with(&prefix)
            && name.ends_with(".pgz")
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn format_entry_filename(key: FitCacheKey) -> String {
    let mode_tag = if key.layout_mode == crate::pdf::FIT_LAYOUT_SPREAD {
        "d"
    } else {
        "s"
    };
    format!(
        "p{}_{}_w{}_h{}_d{}.pgz",
        key.page_index, mode_tag, key.fit_w_tenths, key.fit_h_tenths, key.dpr_hundredths
    )
}

fn read_pgz_file(mut file: File) -> Option<(Vec<u8>, bool)> {
    let mut hdr = [0u8; 13];
    file.read_exact(&mut hdr).ok()?;
    if &hdr[0..8] != DISK_CACHE_MAGIC {
        return None;
    }

    let is_slow = (hdr[8] & 1) != 0;
    let expected_len = u32::from_le_bytes(hdr[9..13].try_into().ok()?) as usize;
    if !(HEADER_SIZE_BYTES..=MAX_PACKET_BYTES).contains(&expected_len) {
        return None;
    }

    let max_compressed = get_maximum_output_size(expected_len);
    if let Ok(meta) = file.metadata()
        && (meta.len() < 14 || meta.len() > 13u64.saturating_add(max_compressed as u64))
    {
        return None;
    }

    let mut compressed = Vec::new();
    file.take((max_compressed as u64).saturating_add(1))
        .read_to_end(&mut compressed)
        .ok()?;
    if compressed.is_empty() || compressed.len() > max_compressed {
        return None;
    }

    let packet = decompress(&compressed, expected_len).ok()?;
    if packet.len() != expected_len || !is_valid_render_packet(&packet) {
        return None;
    }

    Some((packet, is_slow))
}

fn is_valid_render_packet(packet: &[u8]) -> bool {
    if packet.len() < HEADER_SIZE_BYTES {
        return false;
    }
    let width = u32::from_le_bytes(packet[0..4].try_into().unwrap()) as usize;
    let height = u32::from_le_bytes(packet[4..8].try_into().unwrap()) as usize;
    width
        .checked_mul(height)
        .and_then(|px| px.checked_mul(4))
        .and_then(|bytes| bytes.checked_add(HEADER_SIZE_BYTES))
        == Some(packet.len())
}

fn write_pgz_atomic(
    root_dir: &Path,
    fingerprint: &str,
    key: FitCacheKey,
    packet: &[u8],
    is_slow: bool,
) -> std::io::Result<()> {
    if !is_safe_fingerprint(fingerprint) || !is_valid_render_packet(packet) {
        return Ok(());
    }

    let compressed = compress(packet);
    let doc_dir = root_dir.join(fingerprint);
    fs::create_dir_all(&doc_dir)?;

    let final_path = doc_dir.join(format_entry_filename(key));
    let seq = TMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = doc_dir.join(format!(".tmp.{}.{seq}", std::process::id()));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        let mut hdr = [0u8; 13];
        hdr[0..8].copy_from_slice(DISK_CACHE_MAGIC);
        hdr[8] = u8::from(is_slow);
        hdr[9..13].copy_from_slice(&(packet.len() as u32).to_le_bytes());

        file.write_all(&hdr)?;
        file.write_all(&compressed)?;
        file.flush()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, &final_path) {
        // On Windows `rename` succeeds when overwriting normal files, but retry after
        // removing an existing file in case another handle raced or swapped attributes.
        let _ = fs::remove_file(&final_path);
        if fs::rename(&tmp_path, &final_path).is_err() {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
    }

    Ok(())
}

fn disk_cache_writer_loop(
    root_dir: PathBuf,
    max_bytes: u64,
    rx: mpsc::Receiver<CacheWriteCmd>,
) {
    // Enforce cap on startup off the main UI thread so leftover temp files or old books clean up.
    prune_disk_cache_to_limit(&root_dir, max_bytes);
    let mut writes_since_prune = 0usize;

    while let Ok(cmd) = rx.recv() {
        match cmd {
            CacheWriteCmd::Store {
                fingerprint,
                key,
                packet,
                is_slow,
            } => {
                if write_pgz_atomic(&root_dir, &fingerprint, key, &packet, is_slow).is_ok() {
                    writes_since_prune += 1;
                    if writes_since_prune >= WRITES_BETWEEN_PRUNE {
                        writes_since_prune = 0;
                        prune_disk_cache_to_limit(&root_dir, max_bytes);
                    }
                }
            }
            CacheWriteCmd::EvictPage {
                fingerprint,
                page_index,
            } => {
                remove_page_files(&root_dir, &fingerprint, page_index);
            }
            #[cfg(test)]
            CacheWriteCmd::Sync(done_tx) => {
                let _ = done_tx.send(());
            }
            CacheWriteCmd::Shutdown => break,
        }
    }
}

fn prune_disk_cache_to_limit(root_dir: &Path, max_bytes: u64) {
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
        let mut kept_any = false;
        for file_entry in files.flatten() {
            let file_path = file_entry.path();
            let Some(name) = file_entry.file_name().to_str().map(|s| s.to_string()) else {
                continue;
            };
            if name.starts_with(".tmp.") {
                if crate::book_io::should_remove_orphan_dot_tmp(&name) {
                    let _ = fs::remove_file(&file_path);
                } else {
                    kept_any = true;
                }
                continue;
            }
            if !name.ends_with(".pgz") {
                kept_any = true;
                continue;
            }
            let Ok(meta) = file_entry.metadata() else {
                continue;
            };
            let len = meta.len();
            let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            total_bytes = total_bytes.saturating_add(len);
            entries.push((file_path, len, modified));
            kept_any = true;
        }
        if !kept_any {
            let _ = fs::remove_dir(&doc_path);
        }
    }

    if total_bytes <= max_bytes {
        return;
    }

    entries.sort_by_key(|(_, _, modified)| *modified);
    for (path, len, _) in entries {
        if total_bytes <= max_bytes {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total_bytes = total_bytes.saturating_sub(len);
            if let Some(parent) = path.parent()
                && fs::read_dir(parent)
                    .map(|mut d| d.next().is_none())
                    .unwrap_or(false)
            {
                let _ = fs::remove_dir(parent);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    fn make_temp_cache_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "setsuha-cache-test-{tag}-{}-{}",
            std::process::id(),
            TMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_test_packet(w: u32, h: u32, fill: u8) -> Vec<u8> {
        let mut pkt = vec![0u8; HEADER_SIZE_BYTES + (w as usize) * (h as usize) * 4];
        pkt[0..4].copy_from_slice(&w.to_le_bytes());
        pkt[4..8].copy_from_slice(&h.to_le_bytes());
        for (i, byte) in pkt[HEADER_SIZE_BYTES..].iter_mut().enumerate() {
            *byte = fill.wrapping_add((i % 13) as u8);
        }
        pkt
    }

    #[test]
    fn rejects_corrupted_pgz_headers_legacy_magic_and_oversized_lz4_streams() {
        let dir = make_temp_cache_dir("corrupt-pgz");
        let fp = "0123456789abcdef0123456789abcdef".to_string();
        let doc_dir = dir.join(&fp);
        // Wait for the background startup prune to finish before creating doc_dir so it
        // cannot delete doc_dir while it is temporarily empty between test writes.
        let cache = PdfDiskCache::with_limit(Some(dir.clone()), 10 * 1024 * 1024);
        cache.sync_writer();
        fs::create_dir_all(&doc_dir).unwrap();

        let key = FitCacheKey {
            page_index: 2,
            layout_mode: crate::pdf::FIT_LAYOUT_SINGLE,
            fit_w_tenths: 8000,
            fit_h_tenths: 6000,
            dpr_hundredths: 100,
        };
        let path = doc_dir.join(format_entry_filename(key));

        // 1. Bad magic bytes -> returns None and deletes corrupt file.
        fs::write(&path, b"BADMAGIC1234567890").unwrap();
        assert!(cache.load_fit(&fp, key).is_none());
        assert!(!path.exists());

        // 2. Legacy `PGFIT01\0` and `PGFIT02\0` entries -> `has_fit_entry` skips and `load_fit` removes.
        for legacy_magic in [b"PGFIT01\0", b"PGFIT02\0"] {
            let mut legacy = Vec::new();
            legacy.extend_from_slice(legacy_magic);
            legacy.extend_from_slice(&[0, 96, 0, 0, 0, 1, 2, 3, 4]);
            fs::write(&path, &legacy).unwrap();
            assert!(!cache.has_fit_entry(&fp, key));
            assert!(cache.load_fit(&fp, key).is_none());
            assert!(!path.exists(), "legacy cache file should be removed");
        }

        // 3. Declared length below HEADER_SIZE_BYTES or above MAX_PACKET_BYTES -> rejected.
        for bad_len in [16u32, (MAX_PACKET_BYTES as u32) + 4] {
            let mut raw = Vec::new();
            raw.extend_from_slice(DISK_CACHE_MAGIC);
            raw.push(0);
            raw.extend_from_slice(&bad_len.to_le_bytes());
            fs::write(&path, &raw).unwrap();
            assert!(cache.load_fit(&fp, key).is_none());
            assert!(!path.exists());
        }

        // 4. Valid PGFIT03 header claiming 100 bytes followed by an oversized LZ4 payload (16 KB) -> rejected.
        let claimed_packet = make_test_packet(4, 4, 7);
        assert_eq!(claimed_packet.len(), HEADER_SIZE_BYTES + 4 * 4 * 4);
        let mut raw = Vec::new();
        raw.extend_from_slice(DISK_CACHE_MAGIC);
        raw.push(0);
        raw.extend_from_slice(&(claimed_packet.len() as u32).to_le_bytes());
        raw.extend_from_slice(&compress(&[0xAB; 16 * 1024]));
        fs::write(&path, &raw).unwrap();

        assert!(cache.load_fit(&fp, key).is_none());
        assert!(!path.exists(), "oversized LZ4 stream file should be removed");

        // 5. Valid PGFIT03 header claiming 100 bytes followed by a truncated 16-byte LZ4 payload -> rejected.
        let mut short_raw = Vec::new();
        short_raw.extend_from_slice(DISK_CACHE_MAGIC);
        short_raw.push(0);
        short_raw.extend_from_slice(&(claimed_packet.len() as u32).to_le_bytes());
        short_raw.extend_from_slice(&compress(&[0xAB; 16]));
        fs::write(&path, &short_raw).unwrap();

        assert!(cache.load_fit(&fp, key).is_none());
        assert!(!path.exists(), "truncated LZ4 stream file should be removed");

        drop(cache);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn evict_page_purges_queued_writes_through_writer_channel() {
        let dir = make_temp_cache_dir("evict-channel");
        let fp = "abcdefabcdefabcdefabcdefabcdefab".to_string();
        let key = FitCacheKey {
            page_index: 9,
            layout_mode: crate::pdf::FIT_LAYOUT_SINGLE,
            fit_w_tenths: 9000,
            fit_h_tenths: 7000,
            dpr_hundredths: 125,
        };
        let packet = make_test_packet(200, 150, 5);
        let stored_path = dir.join(&fp).join(format_entry_filename(key));

        {
            let cache = PdfDiskCache::with_limit(Some(dir.clone()), 10 * 1024 * 1024);
            cache.store_fit(fp.clone(), key, Arc::new(packet), false);
            cache.evict_page(&fp, 9);
        } // Drop flushes Store followed by EvictPage on the writer thread.

        assert!(
            !stored_path.exists(),
            "queued Store before evict_page must not remain on disk"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_cache_compresses_roundtrips_and_evicts_pages() {
        let dir = make_temp_cache_dir("roundtrip");
        let fp = "0123456789abcdef0123456789abcdef".to_string();
        let key = FitCacheKey {
            page_index: 5,
            layout_mode: crate::pdf::FIT_LAYOUT_SINGLE,
            fit_w_tenths: 10200,
            fit_h_tenths: 5700,
            dpr_hundredths: 150,
        };
        let packet = make_test_packet(320, 200, 42);

        {
            let cache = PdfDiskCache::with_limit(Some(dir.clone()), 10 * 1024 * 1024);
            cache.store_fit(fp.clone(), key, Arc::new(packet.clone()), true);
        } // Drop flushes async writer cleanly before inspecting files.

        let stored_path = dir.join(&fp).join(format_entry_filename(key));
        let disk_len = fs::metadata(&stored_path).unwrap().len() as usize;
        assert!(disk_len < packet.len() / 2);

        let cache = PdfDiskCache::with_limit(Some(dir.clone()), 10 * 1024 * 1024);
        assert!(cache.has_fit_entry(&fp, key));
        let (loaded, is_slow) = cache.load_fit(&fp, key).expect("disk cache hit");
        assert!(is_slow);
        assert_eq!(loaded, packet);

        cache.evict_page(&fp, 5);
        assert!(!cache.has_fit_entry(&fp, key));
        assert!(cache.load_fit(&fp, key).is_none());
        drop(cache);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_cache_prunes_oldest_entries_above_limit() {
        let dir = make_temp_cache_dir("prune");
        let fp = "abcdef0123456789abcdef0123456789";

        let pkt1 = make_test_packet(200, 200, 1);
        let pkt2 = make_test_packet(200, 200, 2);
        let pkt3 = make_test_packet(200, 200, 3);

        let key1 = FitCacheKey {
            page_index: 1,
            layout_mode: crate::pdf::FIT_LAYOUT_SINGLE,
            fit_w_tenths: 8000,
            fit_h_tenths: 6000,
            dpr_hundredths: 100,
        };
        let key2 = FitCacheKey {
            page_index: 2,
            layout_mode: crate::pdf::FIT_LAYOUT_SINGLE,
            fit_w_tenths: 8000,
            fit_h_tenths: 6000,
            dpr_hundredths: 100,
        };
        let key3 = FitCacheKey {
            page_index: 3,
            layout_mode: crate::pdf::FIT_LAYOUT_SINGLE,
            fit_w_tenths: 8000,
            fit_h_tenths: 6000,
            dpr_hundredths: 100,
        };

        write_pgz_atomic(&dir, fp, key1, &pkt1, false).unwrap();
        write_pgz_atomic(&dir, fp, key2, &pkt2, false).unwrap();
        write_pgz_atomic(&dir, fp, key3, &pkt3, false).unwrap();

        let p1 = dir.join(fp).join(format_entry_filename(key1));
        let p2 = dir.join(fp).join(format_entry_filename(key2));
        let p3 = dir.join(fp).join(format_entry_filename(key3));

        let size1 = fs::metadata(&p1).unwrap().len();
        let size3 = fs::metadata(&p3).unwrap().len();
        File::options().write(true).open(&p1).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(10)).unwrap();
        File::options().write(true).open(&p2).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(20)).unwrap();
        File::options().write(true).open(&p3).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(30)).unwrap();

        // Cap sized between 1 and 2 entries so oldest two get pruned and newest survives.
        prune_disk_cache_to_limit(&dir, size3.max(1));

        assert!(!p1.exists(), "oldest entry should be evicted ({size1} bytes)");
        assert!(!p2.exists(), "second oldest entry should be evicted");
        assert!(p3.exists(), "newest entry should remain under cap");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_cache_separates_single_and_spread_keys_and_evicts_both() {
        let dir = make_temp_cache_dir("modes");
        let fp = "fedcba9876543210fedcba9876543210".to_string();
        let single_key = FitCacheKey {
            page_index: 4,
            layout_mode: crate::pdf::FIT_LAYOUT_SINGLE,
            fit_w_tenths: 5000,
            fit_h_tenths: 7000,
            dpr_hundredths: 125,
        };
        let spread_key = FitCacheKey {
            page_index: 4,
            layout_mode: crate::pdf::FIT_LAYOUT_SPREAD,
            fit_w_tenths: 5000,
            fit_h_tenths: 7000,
            dpr_hundredths: 125,
        };
        assert_ne!(
            format_entry_filename(single_key),
            format_entry_filename(spread_key)
        );

        let single_pkt = make_test_packet(160, 200, 11);
        let spread_pkt = make_test_packet(160, 200, 99);

        {
            let cache = PdfDiskCache::with_limit(Some(dir.clone()), 10 * 1024 * 1024);
            cache.store_fit(fp.clone(), single_key, Arc::new(single_pkt.clone()), false);
            cache.store_fit(fp.clone(), spread_key, Arc::new(spread_pkt.clone()), true);
        }

        let cache = PdfDiskCache::with_limit(Some(dir.clone()), 10 * 1024 * 1024);
        let (loaded_single, slow_single) = cache.load_fit(&fp, single_key).expect("single hit");
        let (loaded_spread, slow_spread) = cache.load_fit(&fp, spread_key).expect("spread hit");
        assert_eq!(loaded_single, single_pkt);
        assert!(!slow_single);
        assert_eq!(loaded_spread, spread_pkt);
        assert!(slow_spread);

        cache.evict_page(&fp, 4);
        assert!(cache.load_fit(&fp, single_key).is_none());
        assert!(cache.load_fit(&fp, spread_key).is_none());
        drop(cache);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrate_legacy_fit_cache_moves_when_target_missing_and_preserves_existing() {
        let root = make_temp_cache_dir("migrate-fit");
        let legacy_root = root.join("com.snowysteki.pagelight");
        let current_root = root.join("com.snowysteki.setsuha");
        let legacy_fit = legacy_root.join("pdf-fit-v1");
        let current_fit = current_root.join("pdf-fit-v1");

        let fp = "0123456789abcdef0123456789abcdef";
        let key = FitCacheKey {
            page_index: 0,
            layout_mode: crate::pdf::FIT_LAYOUT_SINGLE,
            fit_w_tenths: 8000,
            fit_h_tenths: 6000,
            dpr_hundredths: 100,
        };
        let pkt = make_test_packet(64, 64, 9);
        write_pgz_atomic(&legacy_fit, fp, key, &pkt, false).expect("seed legacy pgz");

        migrate_legacy_fit_cache_if_needed(&current_root);

        assert!(!legacy_fit.exists(), "legacy fit dir should have moved");
        let moved_cache = PdfDiskCache::with_limit(Some(current_fit.clone()), 10 * 1024 * 1024);
        let (loaded, is_slow) = moved_cache.load_fit(fp, key).expect("migrated entry readable");
        assert!(!is_slow);
        assert_eq!(loaded, pkt);
        drop(moved_cache);

        // If a new legacy dir appears while current_fit already exists, keep current_fit intact.
        let other_pkt = make_test_packet(32, 32, 3);
        write_pgz_atomic(&legacy_fit, fp, key, &other_pkt, true).expect("seed second legacy pgz");
        migrate_legacy_fit_cache_if_needed(&current_root);

        assert!(legacy_fit.exists(), "existing Setsuha cache should not be replaced");
        let kept_cache = PdfDiskCache::with_limit(Some(current_fit), 10 * 1024 * 1024);
        let (kept_loaded, kept_slow) = kept_cache.load_fit(fp, key).expect("kept entry readable");
        assert!(!kept_slow);
        assert_eq!(kept_loaded, pkt);
        drop(kept_cache);

        let _ = fs::remove_dir_all(&root);
    }
}
