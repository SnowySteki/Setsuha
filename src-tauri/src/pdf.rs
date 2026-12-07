// Native PDF engine powered by PDFium (pdfium-render + pdfium.dll).
// Foreground renders, metadata, and zooms run on one dedicated priority worker thread,
// while background Fit-page pre-renders run in parallel `--pdf-worker` helper processes.

use crate::book_io::{
    compute_file_fingerprint, find_matching_file_on_disk, try_advance_doc_id_for_close,
    try_advance_doc_id_for_open, PendingUploadStore, TempFileGuard,
};
use crate::memory::{classify_system_ram, SystemRamTier};
use crate::pdf_cache::PdfDiskCache;
use crate::pdf_worker::BgWorkerPool;
use pdfium_render::prelude::*;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::State;

const MAX_FULL_PAGE_DIMENSION: i32 = 16_384;
// Matches the 256 MiB packet ceiling in `pdf_worker.rs` and `pdf_cache.rs` (64M RGBA pixels = ~244 MiB).
const MAX_FULL_PAGE_PIXELS: usize = 64_000_000;
const MAX_MASTER_PIXELS: f32 = 24_000_000.0;
const MAX_PATCH_PIXELS: usize = 16_000_000;
const MAX_PDF_PAGE_TEXT_SPANS: usize = 16_000;
const MAX_PDF_PAGE_LINKS: usize = 2_000;
const DEFAULT_FALLBACK_PAGE_PTS: f32 = 612.0;
const MAX_PAGE_DIM_PTS: f32 = 100_000.0;
const MAX_METADATA_CACHE_PAGES: usize = 200;
const MAX_PDF_TOC_DEPTH: usize = 12;
const MAX_PDF_TOC_ITEMS: usize = 4_000;
const MAX_PDF_TOC_TITLE_CHARS: usize = 300;
const MAX_PDF_SEARCH_QUERY_CHARS: usize = 200;
const MAX_PDF_SEARCH_MATCHES: usize = 2_000;
const PDF_SEARCH_BATCH_PAGES: u32 = 16;
const MAX_PDF_PAGE_IMAGE_RECTS: usize = 256;
const MAX_EXTRACTED_IMAGE_PIXELS: usize = 36_000_000;
const MIN_FIT_ZOOM: f32 = 0.05;
const MAX_FIT_ZOOM: f32 = 8.0;
const MIN_MANUAL_ZOOM: f32 = 0.25;
const MAX_MANUAL_ZOOM: f32 = 4.0;
pub(crate) const HEADER_SIZE_BYTES: usize = 36;
const MAX_OPEN_PAGES: usize = 4;
const MAX_FG_BATCH_QUEUE: usize = 8;
const MAX_METADATA_QUEUE: usize = 8;
const DEFAULT_MAX_MASTER_BITMAPS: usize = 2;
const DEFAULT_MASTER_CACHE_BYTES: usize = 160 * 1024 * 1024;
const DEFAULT_FIT_CACHE_BYTES: usize = 96 * 1024 * 1024;
const SLOW_PAGE_THRESHOLD_MS: u128 = 60;
pub(crate) const FIT_LAYOUT_SINGLE: u8 = 0;
pub(crate) const FIT_LAYOUT_SPREAD: u8 = 1;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageDimensions {
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfOpenInfo {
    pub page_count: u32,
    pub first_page_dims: PageDimensions,
    pub page_dims: Vec<PageDimensions>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfTextSpan {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfLinkRect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub target_page: Option<u32>,
    pub uri: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfImageRect {
    pub object_index: u32,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInteractiveMetadata {
    pub page_index: u32,
    pub spans: Vec<PdfTextSpan>,
    pub links: Vec<PdfLinkRect>,
    pub images: Vec<PdfImageRect>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfTocItem {
    pub title: String,
    pub page_index: Option<u32>,
    pub children: Vec<PdfTocItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchRect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchMatch {
    pub page_index: u32,
    pub rects: Vec<PdfSearchRect>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchResult {
    pub matches: Vec<PdfSearchMatch>,
    pub truncated: bool,
}

/// Coordinated Rust and WebView2 cache limits scaled to installed system RAM.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfCacheBudget {
    pub system_ram_bytes: u64,
    pub bg_concurrency: u32,
    pub rust_fit_cache_bytes: usize,
    pub rust_master_cache_bytes: usize,
    pub rust_max_master_bitmaps: usize,
    pub webview_fit_cache_bytes: usize,
    pub webview_max_fit_pages: u32,
    pub webview_zoom_cache_bytes: usize,
    pub webview_max_zoom_renders: u32,
    pub webview_max_single_page_pixels: u32,
    pub webview_total_cache_bytes: usize,
}

/// Scales Rust and WebView2 PDF cache caps to system RAM within safe min/max ceilings.
pub(crate) fn compute_pdf_cache_budget(
    system_ram_bytes: Option<u64>,
    bg_concurrency: u32,
) -> PdfCacheBudget {
    let (ram, tier) = classify_system_ram(system_ram_bytes);

    match tier {
        SystemRamTier::Low => {
            // <= 10 GiB (8 GB systems): 192 MB Rust + 192 MB WebView2 = 384 MB max combined cache.
            // Keep base full-page zoom cap at 24 MP (96 MB RGBA) and sharpen deeper zoom via viewport patches.
            PdfCacheBudget {
                system_ram_bytes: ram,
                bg_concurrency,
                rust_fit_cache_bytes: 48 * 1024 * 1024,
                rust_master_cache_bytes: 144 * 1024 * 1024,
                rust_max_master_bitmaps: 1,
                webview_fit_cache_bytes: 160 * 1024 * 1024,
                webview_max_fit_pages: 36,
                webview_zoom_cache_bytes: 128 * 1024 * 1024,
                webview_max_zoom_renders: 4,
                webview_max_single_page_pixels: 24_000_000,
                webview_total_cache_bytes: 192 * 1024 * 1024,
            }
        }
        SystemRamTier::High => {
            // >= 24 GiB (32 GB+ systems): 384 MB Rust + 512 MB WebView2 = 896 MB max combined cache.
            PdfCacheBudget {
                system_ram_bytes: ram,
                bg_concurrency,
                rust_fit_cache_bytes: 128 * 1024 * 1024,
                rust_master_cache_bytes: 256 * 1024 * 1024,
                rust_max_master_bitmaps: 2,
                webview_fit_cache_bytes: 420 * 1024 * 1024,
                webview_max_fit_pages: 96,
                webview_zoom_cache_bytes: 220 * 1024 * 1024,
                webview_max_zoom_renders: 8,
                webview_max_single_page_pixels: 36_000_000,
                webview_total_cache_bytes: 512 * 1024 * 1024,
            }
        }
        SystemRamTier::Medium => {
            // 10–24 GiB (16 GB systems and fallback): 256 MB Rust + 320 MB WebView2 = 576 MB max combined cache.
            PdfCacheBudget {
                system_ram_bytes: ram,
                bg_concurrency,
                rust_fit_cache_bytes: DEFAULT_FIT_CACHE_BYTES,
                rust_master_cache_bytes: DEFAULT_MASTER_CACHE_BYTES,
                rust_max_master_bitmaps: DEFAULT_MAX_MASTER_BITMAPS,
                webview_fit_cache_bytes: 256 * 1024 * 1024,
                webview_max_fit_pages: 60,
                webview_zoom_cache_bytes: 160 * 1024 * 1024,
                webview_max_zoom_renders: 6,
                webview_max_single_page_pixels: 36_000_000,
                webview_total_cache_bytes: 320 * 1024 * 1024,
            }
        }
    }
}

struct OpenCommand {
    doc_id: u32,
    path: PathBuf,
    temp_guard: Option<Arc<TempFileGuard>>,
    reply: Option<SyncSender<Result<PdfOpenInfo, String>>>,
}

struct RenderRequest {
    doc_id: u32,
    job_id: u64,
    page_index: u32,
    css_scale: f32,
    fit_width: Option<f32>,
    fit_height: Option<f32>,
    layout_mode: u8,
    dpr: f32,
    is_foreground: bool,
    force_reload: bool,
    clip: Option<[f32; 4]>,
    reply: SyncSender<Result<Vec<u8>, String>>,
}

struct MetadataRequest {
    doc_id: u32,
    page_index: u32,
    reply: SyncSender<Result<Option<PageInteractiveMetadata>, String>>,
}

struct TocRequest {
    doc_id: u32,
    reply: SyncSender<Result<Option<Vec<PdfTocItem>>, String>>,
}

struct SearchRequest {
    doc_id: u32,
    search_id: u64,
    query: String,
    max_matches: usize,
    reply: SyncSender<Result<Option<PdfSearchResult>, String>>,
}

struct ImageExtractRequest {
    doc_id: u32,
    page_index: u32,
    object_index: u32,
    reply: SyncSender<Result<Vec<u8>, String>>,
}

struct ThumbRequest {
    doc_id: u32,
    page_index: u32,
    max_dim: u32,
    reply: SyncSender<Result<Vec<u8>, String>>,
}

struct InProgressPdfSearch {
    doc_id: u32,
    search_id: u64,
    query: String,
    max_matches: usize,
    next_page: u32,
    matches: Vec<PdfSearchMatch>,
    truncated: bool,
    reply: SyncSender<Result<Option<PdfSearchResult>, String>>,
}

#[derive(Default)]
struct WorkerQueue {
    shutdown: bool,
    pending_open: Option<OpenCommand>,
    pending_close_doc_id: Option<u32>,
    fg_renders: VecDeque<RenderRequest>,
    metadata_requests: VecDeque<MetadataRequest>,
    pending_toc: Option<TocRequest>,
    pending_search: Option<SearchRequest>,
    pending_image_extract: Option<ImageExtractRequest>,
    bg_render: Option<RenderRequest>,
    pending_thumbs: VecDeque<ThumbRequest>,
}

#[derive(Default)]
struct SearchWatermark {
    doc_id: u32,
    latest_started_id: u64,
    cancelled_up_to_id: u64,
}

#[derive(Default)]
struct PdfSearchGate {
    inner: Mutex<SearchWatermark>,
}

impl PdfSearchGate {
    fn reset_for_doc(&self, doc_id: u32) {
        let mut guard = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        if doc_id > guard.doc_id {
            guard.doc_id = doc_id;
            guard.latest_started_id = 0;
            guard.cancelled_up_to_id = 0;
        }
    }

    fn start_search(&self, doc_id: u32, search_id: u64) -> bool {
        let mut guard = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        if doc_id < guard.doc_id {
            return false;
        }
        if doc_id > guard.doc_id {
            guard.doc_id = doc_id;
            guard.latest_started_id = 0;
            guard.cancelled_up_to_id = 0;
        }
        if search_id <= guard.cancelled_up_to_id || search_id < guard.latest_started_id {
            return false;
        }
        guard.latest_started_id = search_id;
        true
    }

    fn cancel_up_to(&self, doc_id: u32, search_id: u64) {
        let mut guard = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        if doc_id < guard.doc_id {
            return;
        }
        if doc_id > guard.doc_id {
            guard.doc_id = doc_id;
            guard.latest_started_id = 0;
            guard.cancelled_up_to_id = 0;
        }
        guard.cancelled_up_to_id = guard.cancelled_up_to_id.max(search_id);
    }

    fn is_cancelled(&self, doc_id: u32, search_id: u64) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        if doc_id < guard.doc_id {
            return true;
        }
        if doc_id == guard.doc_id {
            return search_id < guard.latest_started_id || search_id <= guard.cancelled_up_to_id;
        }
        false
    }
}

pub struct PdfState {
    active_doc_id: Arc<AtomicU32>,
    latest_fg_job_id: Arc<AtomicU64>,
    search_gate: Arc<PdfSearchGate>,
    queue_pair: Arc<(Mutex<WorkerQueue>, Condvar)>,
    shared_cache: Arc<Mutex<SharedDocCache>>,
    disk_cache: Arc<PdfDiskCache>,
    bg_pool: Arc<BgWorkerPool>,
    cache_budget: PdfCacheBudget,
    pending_uploads: Arc<PendingUploadStore>,
    worker_handle: Option<std::thread::JoinHandle<()>>,
}

impl Default for PdfState {
    fn default() -> Self {
        Self::new()
    }
}

impl PdfState {
    /// Starts the dedicated priority PDFium worker thread without persistent disk caching.
    pub fn new() -> Self {
        Self::with_cache_dir(None)
    }

    /// Starts the dedicated priority PDFium worker thread with an optional `.pgz` SSD cache folder.
    pub fn with_cache_dir(cache_dir: Option<PathBuf>) -> Self {
        let active_doc_id = Arc::new(AtomicU32::new(0));
        let latest_fg_job_id = Arc::new(AtomicU64::new(0));
        let search_gate = Arc::new(PdfSearchGate::default());
        let queue_pair = Arc::new((Mutex::new(WorkerQueue::default()), Condvar::new()));
        let disk_cache = Arc::new(PdfDiskCache::new(cache_dir));
        let bg_pool = Arc::new(BgWorkerPool::new());
        let cache_budget = compute_pdf_cache_budget(
            crate::memory::detect_system_ram_bytes(),
            bg_pool.concurrency() as u32,
        );
        let shared_cache = Arc::new(Mutex::new(SharedDocCache::with_max_bytes(
            cache_budget.rust_fit_cache_bytes,
        )));

        let thread_doc_id = Arc::clone(&active_doc_id);
        let thread_job_id = Arc::clone(&latest_fg_job_id);
        let thread_search_gate = Arc::clone(&search_gate);
        let thread_pair = Arc::clone(&queue_pair);
        let thread_cache = Arc::clone(&shared_cache);
        let thread_disk_cache = Arc::clone(&disk_cache);

        let worker_handle = std::thread::Builder::new()
            .name("setsuha-pdfium".to_string())
            .spawn(move || {
                pdf_worker_loop(
                    thread_doc_id,
                    thread_job_id,
                    thread_search_gate,
                    thread_pair,
                    thread_cache,
                    thread_disk_cache,
                    cache_budget,
                );
            })
            .expect("failed to spawn PDFium worker thread");

        Self {
            active_doc_id,
            latest_fg_job_id,
            search_gate,
            queue_pair,
            shared_cache,
            disk_cache,
            bg_pool,
            cache_budget,
            pending_uploads: Arc::new(PendingUploadStore::new("pdf", "PDF", "pdf")),
            worker_handle: Some(worker_handle),
        }
    }
    pub fn shutdown(&self) {
        self.active_doc_id.store(u32::MAX, Ordering::SeqCst);
        self.pending_uploads.cleanup_all();
        self.bg_pool.shutdown();

        let (lock, condvar) = &*self.queue_pair;
        if let Ok(mut queue) = lock.lock() {
            queue.shutdown = true;
            clear_stale_queue_requests(&mut queue);
            condvar.notify_all();
        }
    }
}

impl Drop for PdfState {
    fn drop(&mut self) {
        self.shutdown();
        if let Some(handle) = self.worker_handle.take() {
            let _ = handle.join();
        }
    }
}

/// Loads pdfium.dll from next to the executable, app resources, or system library folders.
pub(crate) fn bind_pdfium() -> Result<Pdfium, String> {
    let lib_name = Pdfium::pdfium_platform_library_name();
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(exe_path) = std::env::current_exe()
        && let Some(exe_dir) = exe_path.parent()
    {
        candidates.push(exe_dir.join(&lib_name));
        candidates.push(exe_dir.join("resources").join(&lib_name));
        for ancestor in exe_dir.ancestors().skip(1).take(4) {
            candidates.push(ancestor.join(&lib_name));
            candidates.push(ancestor.join("src-tauri").join(&lib_name));
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join(&lib_name));
        candidates.push(cwd.join("src-tauri").join(&lib_name));
    }

    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(&lib_name));

    for path in candidates {
        if path.is_file()
            && let Ok(bindings) = Pdfium::bind_to_library(&path)
        {
            return Ok(Pdfium::new(bindings));
        }
    }

    Pdfium::bind_to_system_library()
        .map(Pdfium::new)
        .map_err(|err| format!("Could not load PDFium library ({lib_name:?}): {err}"))
}

fn sanitize_page_dim_axis(val: f32) -> f32 {
    if val.is_finite() && val > 0.0 {
        val.clamp(1.0, MAX_PAGE_DIM_PTS)
    } else {
        DEFAULT_FALLBACK_PAGE_PTS
    }
}

fn sanitize_page_dimensions(width: f32, height: f32) -> PageDimensions {
    PageDimensions {
        width: sanitize_page_dim_axis(width),
        height: sanitize_page_dim_axis(height),
    }
}

fn read_page_dimensions(page: &PdfPage<'_>) -> PageDimensions {
    sanitize_page_dimensions(page.width().value, page.height().value)
}

fn read_open_info(doc: &PdfDocument<'_>) -> Result<PdfOpenInfo, String> {
    let raw_count = doc.pages().len();
    let page_count = raw_count as u32;
    if page_count == 0 {
        return Err("This PDF file does not contain any pages.".to_string());
    }

    let pages = doc.pages();
    let first_page_dims = match pages.page_size(0) {
        Ok(rect) => sanitize_page_dimensions(rect.width().value, rect.height().value),
        Err(_) => {
            let first_page = pages
                .get(0)
                .map_err(|err| format!("Could not read page 1: {err}"))?;
            read_page_dimensions(&first_page)
        }
    };

    let mut page_dims = Vec::with_capacity(page_count as usize);
    page_dims.push(first_page_dims.clone());
    for idx in 1..raw_count {
        let dims = match pages.page_size(idx) {
            Ok(rect) => sanitize_page_dimensions(rect.width().value, rect.height().value),
            Err(_) => first_page_dims.clone(),
        };
        page_dims.push(dims);
    }

    let title = doc
        .metadata()
        .get(PdfDocumentMetadataTagType::Title)
        .map(|tag| tag.value().trim().to_string())
        .filter(|value| !value.is_empty());

    Ok(PdfOpenInfo {
        page_count,
        first_page_dims,
        page_dims,
        title,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FitCacheKey {
    pub(crate) page_index: u32,
    pub(crate) layout_mode: u8,
    pub(crate) fit_w_tenths: u32,
    pub(crate) fit_h_tenths: u32,
    pub(crate) dpr_hundredths: u32,
}

struct CachedFitPacket {
    key: FitCacheKey,
    packet: Arc<Vec<u8>>,
}

/// Thread-safe Fit-page packet cache shared across the foreground priority thread,
/// Tauri async commands, and parallel background `--pdf-worker` helper results.
struct SharedDocCache {
    doc_id: u32,
    doc_fingerprint: Option<String>,
    fit_packets: VecDeque<CachedFitPacket>,
    fit_cache_bytes: usize,
    max_fit_cache_bytes: usize,
    slow_pages: HashMap<u32, bool>,
}

impl Default for SharedDocCache {
    fn default() -> Self {
        Self::with_max_bytes(DEFAULT_FIT_CACHE_BYTES)
    }
}

impl SharedDocCache {
    fn with_max_bytes(max_fit_cache_bytes: usize) -> Self {
        Self {
            doc_id: 0,
            doc_fingerprint: None,
            fit_packets: VecDeque::new(),
            fit_cache_bytes: 0,
            max_fit_cache_bytes,
            slow_pages: HashMap::new(),
        }
    }

    fn reset_for_doc_with_fingerprint(&mut self, doc_id: u32, fingerprint: Option<String>) {
        self.doc_id = doc_id;
        self.doc_fingerprint = fingerprint;
        self.fit_packets.clear();
        self.fit_cache_bytes = 0;
        self.slow_pages.clear();
    }

    fn close_doc(&mut self, doc_id: u32) {
        if doc_id >= self.doc_id {
            self.reset_for_doc_with_fingerprint(0, None);
        }
    }

    fn fingerprint(&self, doc_id: u32) -> Option<String> {
        if self.doc_id == doc_id {
            self.doc_fingerprint.clone()
        } else {
            None
        }
    }

    fn contains_fit(&self, doc_id: u32, key: FitCacheKey) -> bool {
        self.doc_id == doc_id && self.fit_packets.iter().any(|entry| entry.key == key)
    }

    fn get_any_fit_for_page(&self, doc_id: u32, page_index: u32) -> Option<Arc<Vec<u8>>> {
        if self.doc_id != doc_id {
            return None;
        }
        self.fit_packets
            .iter()
            .rev()
            .find(|entry| entry.key.page_index == page_index)
            .map(|entry| Arc::clone(&entry.packet))
    }

    fn get_fit(&mut self, doc_id: u32, key: FitCacheKey) -> Option<Vec<u8>> {
        if self.doc_id != doc_id {
            return None;
        }
        let pos = self.fit_packets.iter().position(|entry| entry.key == key)?;
        if pos + 1 < self.fit_packets.len()
            && let Some(entry) = self.fit_packets.remove(pos)
        {
            self.fit_packets.push_back(entry);
        }
        self.fit_packets.back().map(|entry| entry.packet.as_ref().clone())
    }

    fn insert_fit(&mut self, doc_id: u32, key: FitCacheKey, packet: Arc<Vec<u8>>, is_slow: bool) {
        if self.doc_id != doc_id {
            return;
        }
        if is_slow {
            self.slow_pages.insert(key.page_index, true);
        }

        let mut i = 0;
        while i < self.fit_packets.len() {
            if self.fit_packets[i].key.page_index == key.page_index {
                if let Some(removed) = self.fit_packets.remove(i) {
                    self.fit_cache_bytes =
                        self.fit_cache_bytes.saturating_sub(removed.packet.len());
                }
            } else {
                i += 1;
            }
        }

        let size = packet.len();
        if size > self.max_fit_cache_bytes {
            return;
        }

        while self.fit_cache_bytes + size > self.max_fit_cache_bytes {
            if let Some(oldest) = self.fit_packets.pop_front() {
                self.fit_cache_bytes = self.fit_cache_bytes.saturating_sub(oldest.packet.len());
            } else {
                break;
            }
        }

        self.fit_cache_bytes += size;
        self.fit_packets.push_back(CachedFitPacket { key, packet });
    }

    fn is_slow_page(&self, doc_id: u32, page_index: u32) -> bool {
        self.doc_id == doc_id && self.slow_pages.get(&page_index).copied().unwrap_or(false)
    }

    fn mark_slow_page(&mut self, doc_id: u32, page_index: u32) {
        if self.doc_id == doc_id {
            self.slow_pages.insert(page_index, true);
        }
    }

    fn evict_page(&mut self, doc_id: u32, page_index: u32) {
        if self.doc_id != doc_id {
            return;
        }
        self.slow_pages.remove(&page_index);
        let mut i = 0;
        while i < self.fit_packets.len() {
            if self.fit_packets[i].key.page_index == page_index {
                if let Some(removed) = self.fit_packets.remove(i) {
                    self.fit_cache_bytes =
                        self.fit_cache_bytes.saturating_sub(removed.packet.len());
                }
            } else {
                i += 1;
            }
        }
    }
}

struct MasterPageBitmap {
    page_index: u32,
    width: u32,
    height: u32,
    page_dims: PageDimensions,
    rgba: Vec<u8>,
}

struct ComputedRenderLayout {
    dims: PageDimensions,
    effective_css_scale: f32,
    render_scale: f32,
    full_w: i32,
    full_h: i32,
    bitmap_w: i32,
    bitmap_h: i32,
    px0: i32,
    py0: i32,
}

fn clean_dpr(dpr: f32) -> f32 {
    if dpr.is_finite() && dpr > 0.0 {
        dpr.clamp(0.5, 4.0)
    } else {
        1.0
    }
}

fn parse_layout_mode(mode: Option<&str>) -> u8 {
    match mode {
        Some("spread") => FIT_LAYOUT_SPREAD,
        _ => FIT_LAYOUT_SINGLE,
    }
}

fn make_fit_cache_key(
    page_index: u32,
    layout_mode: u8,
    fw: f32,
    fh: f32,
    dpr: f32,
) -> FitCacheKey {
    FitCacheKey {
        page_index,
        layout_mode,
        fit_w_tenths: (fw * 10.0).round().max(1.0) as u32,
        fit_h_tenths: (fh * 10.0).round().max(1.0) as u32,
        dpr_hundredths: (clean_dpr(dpr) * 100.0).round().max(50.0) as u32,
    }
}

fn sanitize_clip_rect(clip: Option<[f32; 4]>) -> Option<[f32; 4]> {
    let [x0, y0, x1, y1] = clip?;
    let cx0 = if x0.is_finite() { x0.clamp(0.0, 1.0) } else { 0.0 };
    let cy0 = if y0.is_finite() { y0.clamp(0.0, 1.0) } else { 0.0 };
    let cx1 = if x1.is_finite() { x1.clamp(cx0, 1.0) } else { 1.0 };
    let cy1 = if y1.is_finite() { y1.clamp(cy0, 1.0) } else { 1.0 };
    Some([cx0, cy0, cx1, cy1])
}

fn validate_packet_pixel_bytes(
    bitmap_w: i32,
    bitmap_h: i32,
    is_clipped: bool,
) -> Result<usize, String> {
    let max_pixels = if is_clipped {
        MAX_PATCH_PIXELS
    } else {
        MAX_FULL_PAGE_PIXELS
    };
    let pixel_count = usize::try_from(bitmap_w)
        .ok()
        .and_then(|w| usize::try_from(bitmap_h).ok().map(|h| (w, h)))
        .filter(|&(w, h)| {
            if is_clipped {
                true
            } else {
                w <= MAX_FULL_PAGE_DIMENSION as usize && h <= MAX_FULL_PAGE_DIMENSION as usize
            }
        })
        .and_then(|(w, h)| w.checked_mul(h))
        .filter(|&px| px > 0 && px <= max_pixels)
        .ok_or_else(|| "Requested PDF bitmap size exceeds safety limits.".to_string())?;
    pixel_count
        .checked_mul(4)
        .ok_or_else(|| "Requested PDF bitmap size overflowed memory limits.".to_string())
}

fn compute_render_layout_params(
    dims: PageDimensions,
    css_scale: f32,
    fit_width: Option<f32>,
    fit_height: Option<f32>,
    dpr: f32,
    clip: Option<[f32; 4]>,
) -> ComputedRenderLayout {
    let dims = sanitize_page_dimensions(dims.width, dims.height);
    let clip = sanitize_clip_rect(clip);
    let safe_css_scale = if css_scale.is_finite() {
        css_scale
    } else {
        1.0
    };

    let effective_css_scale = match (fit_width, fit_height) {
        (Some(avail_w), Some(avail_h))
            if avail_w.is_finite()
                && avail_w > 0.0
                && avail_h.is_finite()
                && avail_h > 0.0 =>
        {
            (avail_w / dims.width)
                .min(avail_h / dims.height)
                .clamp(MIN_FIT_ZOOM, MAX_FIT_ZOOM)
        }
        _ => safe_css_scale.clamp(MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM),
    };

    let dpr = clean_dpr(dpr);
    let mut render_scale = effective_css_scale * dpr;

    let compute_box = |scale: f32| -> (i32, i32, i32, i32, i32, i32) {
        let full_w_f = (f64::from(dims.width) * f64::from(scale))
            .round()
            .clamp(1.0, 1_000_000_000.0);
        let full_h_f = (f64::from(dims.height) * f64::from(scale))
            .round()
            .clamp(1.0, 1_000_000_000.0);
        let full_w = full_w_f as i32;
        let full_h = full_h_f as i32;

        if let Some([x0, y0, x1, y1]) = clip {
            let cx0 = (f64::from(x0) * full_w_f).floor() as i32;
            let cy0 = (f64::from(y0) * full_h_f).floor() as i32;
            let cx1 = (f64::from(x1) * full_w_f).ceil() as i32;
            let cy1 = (f64::from(y1) * full_h_f).ceil() as i32;

            let clamped_x0 = cx0.clamp(0, full_w - 1);
            let clamped_y0 = cy0.clamp(0, full_h - 1);
            let clamped_x1 = cx1.clamp(clamped_x0 + 1, full_w);
            let clamped_y1 = cy1.clamp(clamped_y0 + 1, full_h);

            (
                full_w,
                full_h,
                clamped_x1 - clamped_x0,
                clamped_y1 - clamped_y0,
                clamped_x0,
                clamped_y0,
            )
        } else {
            (full_w, full_h, full_w, full_h, 0, 0)
        }
    };

    if let Some([x0, y0, x1, y1]) = clip {
        let max_pixels = MAX_PATCH_PIXELS as f64;
        let clip_frac_w = f64::from(x1 - x0).max(1e-6);
        let clip_frac_h = f64::from(y1 - y0).max(1e-6);
        let estimated_pixels = (f64::from(dims.width) * f64::from(render_scale) * clip_frac_w)
            * (f64::from(dims.height) * f64::from(render_scale) * clip_frac_h);
        if !estimated_pixels.is_finite() || estimated_pixels > max_pixels {
            let factor = (max_pixels / estimated_pixels).sqrt();
            if factor.is_finite() && factor > 0.0 {
                render_scale = (f64::from(render_scale) * factor) as f32;
            }
        }
    } else {
        // Bound full-page renders by both WebGL2's max texture axis and the 64 MP (~256 MiB) packet cap.
        let max_dim = f64::from(MAX_FULL_PAGE_DIMENSION);
        let max_pixels = MAX_FULL_PAGE_PIXELS as f64;
        let est_w = f64::from(dims.width) * f64::from(render_scale);
        let est_h = f64::from(dims.height) * f64::from(render_scale);
        let max_est = est_w.max(est_h);
        let est_pixels = est_w * est_h;
        let mut factor = 1.0_f64;
        if !max_est.is_finite() || !est_pixels.is_finite() || max_est <= 0.0 || est_pixels <= 0.0 {
            factor = 0.001;
        } else {
            if max_est > max_dim {
                factor = factor.min((max_dim / max_est) * 0.999);
            }
            if est_pixels > max_pixels {
                factor = factor.min((max_pixels / est_pixels).sqrt() * 0.999);
            }
        }
        if factor < 1.0 && factor.is_finite() && factor > 0.0 {
            render_scale = (f64::from(render_scale) * factor) as f32;
        }
    }

    let (mut full_w, mut full_h, mut bitmap_w, mut bitmap_h, mut px0, mut py0) =
        compute_box(render_scale);

    // Rounding (`round`/`ceil`/`floor`) can push `bitmap_w * bitmap_h` (or full-page axes) slightly
    // over the limit; shrink once or twice so packets always satisfy `validate_packet_pixel_bytes`.
    if clip.is_some() {
        let actual_pixels = (bitmap_w as u64).saturating_mul(bitmap_h as u64);
        if actual_pixels > MAX_PATCH_PIXELS as u64 {
            let shrink = ((MAX_PATCH_PIXELS as f64 / actual_pixels as f64).sqrt() * 0.999) as f32;
            render_scale *= shrink.max(0.001);
            (full_w, full_h, bitmap_w, bitmap_h, px0, py0) = compute_box(render_scale);
        }
    } else {
        for _ in 0..3 {
            let actual_pixels = (bitmap_w as u64).saturating_mul(bitmap_h as u64);
            let over_dim = bitmap_w > MAX_FULL_PAGE_DIMENSION || bitmap_h > MAX_FULL_PAGE_DIMENSION;
            let over_px = actual_pixels > MAX_FULL_PAGE_PIXELS as u64;
            if !over_dim && !over_px {
                break;
            }
            let dim_shrink = if over_dim {
                (f64::from(MAX_FULL_PAGE_DIMENSION)
                    / f64::from(bitmap_w.max(bitmap_h).max(1)))
                    * 0.999
            } else {
                1.0
            };
            let px_shrink = if over_px {
                (MAX_FULL_PAGE_PIXELS as f64 / actual_pixels.max(1) as f64).sqrt() * 0.999
            } else {
                1.0
            };
            let shrink = dim_shrink.min(px_shrink) as f32;
            render_scale *= shrink.max(0.001);
            (full_w, full_h, bitmap_w, bitmap_h, px0, py0) = compute_box(render_scale);
        }
    }

    ComputedRenderLayout {
        dims,
        effective_css_scale,
        render_scale,
        full_w,
        full_h,
        bitmap_w,
        bitmap_h,
        px0,
        py0,
    }
}

fn compute_render_layout(dims: PageDimensions, req: &RenderRequest) -> ComputedRenderLayout {
    compute_render_layout_params(
        dims,
        req.css_scale,
        req.fit_width,
        req.fit_height,
        req.dpr,
        req.clip,
    )
}

struct PacketHeader<'a> {
    actual_w: u32,
    actual_h: u32,
    full_w: u32,
    full_h: u32,
    dims: &'a PageDimensions,
    effective_css_scale: f32,
    px0: i32,
    py0: i32,
}

struct MasterSampleSpec {
    bitmap_w: u32,
    bitmap_h: u32,
    full_w: u32,
    full_h: u32,
    px0: i32,
    py0: i32,
    effective_css_scale: f32,
}

fn write_packet_header(dst: &mut Vec<u8>, header: PacketHeader<'_>) {
    let encoded_px0 = u32::try_from(header.px0.max(0)).unwrap_or(0);
    let encoded_py0 = u32::try_from(header.py0.max(0)).unwrap_or(0);
    dst.extend_from_slice(&header.actual_w.to_le_bytes());
    dst.extend_from_slice(&header.actual_h.to_le_bytes());
    dst.extend_from_slice(&header.full_w.to_le_bytes());
    dst.extend_from_slice(&header.full_h.to_le_bytes());
    dst.extend_from_slice(&header.dims.width.to_le_bytes());
    dst.extend_from_slice(&header.dims.height.to_le_bytes());
    dst.extend_from_slice(&header.effective_css_scale.to_le_bytes());
    dst.extend_from_slice(&encoded_px0.to_le_bytes());
    dst.extend_from_slice(&encoded_py0.to_le_bytes());
}

fn build_packet_bytes(header: PacketHeader<'_>, rgba: &[u8]) -> Vec<u8> {
    let mut packet = Vec::with_capacity(HEADER_SIZE_BYTES + rgba.len());
    write_packet_header(&mut packet, header);
    packet.extend_from_slice(rgba);
    packet
}

/// Resamples a full page or viewport patch from a decoded master bitmap using
/// fixed-point bilinear interpolation so zoom/pan avoids re-decoding heavy images.
fn sample_from_master_bitmap(master: &MasterPageBitmap, spec: &MasterSampleSpec) -> Vec<u8> {
    if spec.bitmap_w == master.width
        && spec.bitmap_h == master.height
        && spec.full_w == master.width
        && spec.full_h == master.height
        && spec.px0 == 0
        && spec.py0 == 0
    {
        return build_packet_bytes(
            PacketHeader {
                actual_w: spec.bitmap_w,
                actual_h: spec.bitmap_h,
                full_w: spec.full_w,
                full_h: spec.full_h,
                dims: &master.page_dims,
                effective_css_scale: spec.effective_css_scale,
                px0: spec.px0,
                py0: spec.py0,
            },
            &master.rgba,
        );
    }

    let out_w = spec.bitmap_w as usize;
    let out_h = spec.bitmap_h as usize;
    let src_w = master.width as usize;
    let src_h = master.height as usize;
    let mut packet = Vec::with_capacity(HEADER_SIZE_BYTES + out_w * out_h * 4);
    write_packet_header(
        &mut packet,
        PacketHeader {
            actual_w: spec.bitmap_w,
            actual_h: spec.bitmap_h,
            full_w: spec.full_w,
            full_h: spec.full_h,
            dims: &master.page_dims,
            effective_css_scale: spec.effective_css_scale,
            px0: spec.px0,
            py0: spec.py0,
        },
    );
    packet.resize(HEADER_SIZE_BYTES + out_w * out_h * 4, 0);

    let scale_x = master.width as f32 / spec.full_w.max(1) as f32;
    let scale_y = master.height as f32 / spec.full_h.max(1) as f32;
    let max_sx = src_w.saturating_sub(1);
    let max_sy = src_h.saturating_sub(1);

    let mut x_coords: Vec<(usize, usize, u32)> = Vec::with_capacity(out_w);
    for ox in 0..out_w {
        let fx = ((spec.px0 as f32 + ox as f32 + 0.5) * scale_x - 0.5).clamp(0.0, max_sx as f32);
        let x0 = fx.floor() as usize;
        let x1 = (x0 + 1).min(max_sx);
        let wx = ((fx - x0 as f32) * 256.0).round() as u32;
        x_coords.push((x0 * 4, x1 * 4, wx));
    }

    let row_stride_src = src_w * 4;
    let row_stride_out = out_w * 4;
    let src = &master.rgba;
    let x_coords_ref = &x_coords;
    let dst_pixels = &mut packet[HEADER_SIZE_BYTES..];
    let py0 = spec.py0;

    let render_band = |start_oy: usize, band: &mut [u8]| {
        for (local_oy, dst_row) in band.chunks_exact_mut(row_stride_out).enumerate() {
            let oy = start_oy + local_oy;
            let fy = ((py0 as f32 + oy as f32 + 0.5) * scale_y - 0.5).clamp(0.0, max_sy as f32);
            let y0 = fy.floor() as usize;
            let y1 = (y0 + 1).min(max_sy);
            let wy = ((fy - y0 as f32) * 256.0).round() as u32;
            let inv_wy = 256 - wy;

            let row0 = &src[y0 * row_stride_src..(y0 + 1) * row_stride_src];
            let row1 = &src[y1 * row_stride_src..(y1 + 1) * row_stride_src];

            for (dst_px, &(x0_off, x1_off, wx)) in
                dst_row.as_chunks_mut::<4>().0.iter_mut().zip(x_coords_ref)
            {
                let inv_wx = 256 - wx;
                let w00 = inv_wx * inv_wy;
                let w10 = wx * inv_wy;
                let w01 = inv_wx * wy;
                let w11 = wx * wy;

                let p00 = &row0[x0_off..x0_off + 4];
                let p10 = &row0[x1_off..x1_off + 4];
                let p01 = &row1[x0_off..x0_off + 4];
                let p11 = &row1[x1_off..x1_off + 4];

                dst_px[0] = ((p00[0] as u32 * w00
                    + p10[0] as u32 * w10
                    + p01[0] as u32 * w01
                    + p11[0] as u32 * w11
                    + 32_768)
                    >> 16) as u8;
                dst_px[1] = ((p00[1] as u32 * w00
                    + p10[1] as u32 * w10
                    + p01[1] as u32 * w01
                    + p11[1] as u32 * w11
                    + 32_768)
                    >> 16) as u8;
                dst_px[2] = ((p00[2] as u32 * w00
                    + p10[2] as u32 * w10
                    + p01[2] as u32 * w01
                    + p11[2] as u32 * w11
                    + 32_768)
                    >> 16) as u8;
                dst_px[3] = ((p00[3] as u32 * w00
                    + p10[3] as u32 * w10
                    + p01[3] as u32 * w01
                    + p11[3] as u32 * w11
                    + 32_768)
                    >> 16) as u8;
            }
        }
    };

    let threads = if out_w.saturating_mul(out_h) >= 250_000 {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 8)
            .min(out_h)
    } else {
        1
    };

    if threads <= 1 {
        render_band(0, dst_pixels);
    } else {
        let rows_per_band = out_h.div_ceil(threads);
        let bytes_per_band = rows_per_band * row_stride_out;
        std::thread::scope(|scope| {
            for (band_idx, band) in dst_pixels.chunks_mut(bytes_per_band).enumerate() {
                let start_oy = band_idx * rows_per_band;
                scope.spawn(move || render_band(start_oy, band));
            }
        });
    }

    packet
}

/// Renders a full page or a clipped 1:1 device-pixel viewport patch into a
/// 36-byte header + RGBA pixel buffer, returning both the packet and PDFium render duration.
fn render_page_to_packet_timed(
    page: &PdfPage<'_>,
    page_index: u32,
    clip: Option<[f32; 4]>,
    layout: &ComputedRenderLayout,
) -> Result<(Vec<u8>, Duration), String> {
    let config = if clip.is_some() {
        // PDFium fits `FPDF_RenderPageBitmap` onto exact integer `(full_w, full_h)` pixels,
        // so match those exact x/y scale factors to align patches with full renders to the subpixel.
        let exact_scale_x = layout.full_w as f32 / layout.dims.width;
        let exact_scale_y = layout.full_h as f32 / layout.dims.height;

        // PDFium transforms coordinates using [x, y, 1] * M_translate * M_scale,
        // so translating by -offset_points before scaling shifts the rendered crop
        // cleanly by (-px0, -py0) device pixels.
        PdfRenderConfig::new()
            .set_fixed_size(layout.bitmap_w, layout.bitmap_h)
            .scale_page_width_by_factor(exact_scale_x)
            .scale_page_height_by_factor(exact_scale_y)
            .translate(
                PdfPoints::new(-(layout.px0 as f32) / exact_scale_x),
                PdfPoints::new(-(layout.py0 as f32) / exact_scale_y),
            )
            .map_err(|err| format!("Could not build zoom viewport matrix: {err}"))?
    } else {
        PdfRenderConfig::new()
            .set_fixed_size(layout.full_w, layout.full_h)
            .scale_page_by_factor(layout.render_scale)
    };

    let pixel_bytes =
        validate_packet_pixel_bytes(layout.bitmap_w, layout.bitmap_h, clip.is_some())?;
    let mut packet = Vec::with_capacity(HEADER_SIZE_BYTES + pixel_bytes);
    write_packet_header(
        &mut packet,
        PacketHeader {
            actual_w: layout.bitmap_w as u32,
            actual_h: layout.bitmap_h as u32,
            full_w: layout.full_w as u32,
            full_h: layout.full_h as u32,
            dims: &layout.dims,
            effective_css_scale: layout.effective_css_scale,
            px0: layout.px0,
            py0: layout.py0,
        },
    );
    packet.resize(HEADER_SIZE_BYTES + pixel_bytes, 0);

    let started = Instant::now();
    {
        // Safety: `packet[HEADER_SIZE_BYTES..]` is an initialized buffer of exact byte
        // length `4 * bitmap_w * bitmap_h` for `BGRA` (stride = `bitmap_w * 4`), and
        // `PdfRenderConfig::new()` enables `FPDF_REVERSE_BYTE_ORDER` so PDFium writes RGBA
        // pixels straight into the packet without an intermediate bitmap or byte copy.
        let mut bitmap = unsafe {
            PdfBitmap::from_bytes(
                layout.bitmap_w,
                layout.bitmap_h,
                PdfBitmapFormat::BGRA,
                &mut packet[HEADER_SIZE_BYTES..],
                page.bindings(),
            )
        }
        .map_err(|err| format!("Could not wrap PDFium bitmap on page {}: {err}", page_index + 1))?;

        page.render_into_bitmap_with_config(&mut bitmap, &config)
            .map_err(|err| format!("PDFium render failed on page {}: {err}", page_index + 1))?;
    }
    let elapsed = started.elapsed();

    Ok((packet, elapsed))
}

/// Renders one Fit page inside a helper worker process without touching the priority cache.
pub(crate) fn render_fit_packet_on_doc(
    doc: &PdfDocument<'_>,
    page_index: u32,
    fit_width: f32,
    fit_height: f32,
    dpr: f32,
) -> Result<(Vec<u8>, bool), String> {
    let idx = u16::try_from(page_index).map_err(|_| "Page number out of range.".to_string())?;
    let page = doc
        .pages()
        .get(idx)
        .map_err(|err| format!("Could not load page {}: {err}", page_index + 1))?;
    let dims = read_page_dimensions(&page);
    let layout = compute_render_layout_params(
        dims,
        1.0,
        Some(fit_width),
        Some(fit_height),
        dpr,
        None,
    );
    let (packet, elapsed) = render_page_to_packet_timed(&page, page_index, None, &layout)?;
    let is_slow = elapsed >= Duration::from_millis(SLOW_PAGE_THRESHOLD_MS as u64);
    Ok((packet, is_slow))
}

/// Renders one small JPEG thumbnail inside PDFium without retaining `PdfPage` handles.
pub(crate) fn render_thumb_jpeg_on_doc(
    doc: &PdfDocument<'_>,
    page_index: u32,
    max_dim: u32,
) -> Result<Vec<u8>, String> {
    let idx = u16::try_from(page_index).map_err(|_| "Page number out of range.".to_string())?;
    let page = doc
        .pages()
        .get(idx)
        .map_err(|err| format!("Could not load page {}: {err}", page_index + 1))?;
    let dims = read_page_dimensions(&page);
    let cap = crate::thumbnails::clamp_thumb_max_dim(max_dim);
    let aspect = (dims.width / dims.height).clamp(0.05, 20.0);
    let (tw, th) = if dims.width >= dims.height {
        (cap, ((cap as f32 / aspect).round() as u32).clamp(1, cap))
    } else {
        (((cap as f32 * aspect).round() as u32).clamp(1, cap), cap)
    };

    let pixel_bytes = (tw as usize) * (th as usize) * 4;
    let mut rgba = vec![0u8; pixel_bytes];
    let config = PdfRenderConfig::new().set_fixed_size(tw as i32, th as i32);
    {
        // Safety: `rgba` is sized exactly `4 * tw * th` for BGRA with `FPDF_REVERSE_BYTE_ORDER`.
        let mut bitmap = unsafe {
            PdfBitmap::from_bytes(
                tw as i32,
                th as i32,
                PdfBitmapFormat::BGRA,
                &mut rgba,
                page.bindings(),
            )
        }
        .map_err(|err| format!("Could not wrap PDFium thumbnail bitmap on page {}: {err}", page_index + 1))?;

        page.render_into_bitmap_with_config(&mut bitmap, &config)
            .map_err(|err| format!("PDFium thumbnail render failed on page {}: {err}", page_index + 1))?;
    }

    crate::thumbnails::downscale_rgba_to_jpeg(&rgba, tw, th, cap)
}

fn packet_to_thumb_jpeg(packet: &[u8], max_dim: u32) -> Result<Vec<u8>, String> {
    if packet.len() < HEADER_SIZE_BYTES {
        return Err("PDF Fit packet is truncated.".to_string());
    }
    let width = u32::from_le_bytes(packet[0..4].try_into().unwrap());
    let height = u32::from_le_bytes(packet[4..8].try_into().unwrap());
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .and_then(|bytes| bytes.checked_add(HEADER_SIZE_BYTES));
    if expected != Some(packet.len()) {
        return Err("PDF Fit packet size mismatch.".to_string());
    }
    crate::thumbnails::downscale_rgba_to_jpeg(&packet[HEADER_SIZE_BYTES..], width, height, max_dim)
}

/// Renders one zoomed full page inside a helper worker process without touching SSD or master caches.
pub(crate) fn render_zoom_packet_on_doc(
    doc: &PdfDocument<'_>,
    page_index: u32,
    css_scale: f32,
    dpr: f32,
) -> Result<(Vec<u8>, bool), String> {
    let idx = u16::try_from(page_index).map_err(|_| "Page number out of range.".to_string())?;
    let page = doc
        .pages()
        .get(idx)
        .map_err(|err| format!("Could not load page {}: {err}", page_index + 1))?;
    let dims = read_page_dimensions(&page);
    let layout = compute_render_layout_params(dims, css_scale, None, None, dpr, None);
    let (packet, elapsed) = render_page_to_packet_timed(&page, page_index, None, &layout)?;
    let is_slow = elapsed >= Duration::from_millis(SLOW_PAGE_THRESHOLD_MS as u64);
    Ok((packet, is_slow))
}

#[cfg(test)]
fn render_page_to_packet(page: &PdfPage<'_>, req: &RenderRequest) -> Result<Vec<u8>, String> {
    let layout = compute_render_layout(read_page_dimensions(page), req);
    render_page_to_packet_timed(page, req.page_index, req.clip, &layout).map(|(pkt, _)| pkt)
}

/// Converts a PDF page rectangle (points) into normalized top-left 0..1 coordinates
/// matching the rendered page orientation and crop box.
fn normalize_pdf_rect(page: &PdfPage<'_>, rect: PdfRect, norm_config: &PdfRenderConfig) -> Option<(f32, f32, f32, f32)> {
    const UNIT_SIZE: f32 = 10_000.0;
    let (x0, y0) = page.points_to_pixels(rect.left(), rect.top(), norm_config).ok()?;
    let (x1, y1) = page.points_to_pixels(rect.right(), rect.bottom(), norm_config).ok()?;

    let nx0 = (x0.min(x1) as f32 / UNIT_SIZE).clamp(0.0, 1.0);
    let ny0 = (y0.min(y1) as f32 / UNIT_SIZE).clamp(0.0, 1.0);
    let nx1 = (x0.max(x1) as f32 / UNIT_SIZE).clamp(nx0, 1.0);
    let ny1 = (y0.max(y1) as f32 / UNIT_SIZE).clamp(ny0, 1.0);

    let width = nx1 - nx0;
    let height = ny1 - ny0;
    if width <= 0.0 || height <= 0.0 {
        return None;
    }

    Some((nx0, ny0, width, height))
}

/// Extracts selectable text segments and clickable links for a single page.
fn extract_page_metadata(page: &PdfPage<'_>, page_index: u32) -> PageInteractiveMetadata {
    let norm_config = PdfRenderConfig::new().set_fixed_size(10_000, 10_000);
    let mut spans = Vec::new();

    if let Ok(page_text) = page.text() {
        for segment in page_text.segments().iter() {
            if spans.len() >= MAX_PDF_PAGE_TEXT_SPANS {
                break;
            }
            let text = segment.text();
            if text.trim().is_empty() {
                continue;
            }
            if let Some((x, y, width, height)) = normalize_pdf_rect(page, segment.bounds(), &norm_config) {
                spans.push(PdfTextSpan {
                    text,
                    x,
                    y,
                    width,
                    height,
                });
            }
        }
    }

    let mut links = Vec::new();
    for link in page.links().iter() {
        if links.len() >= MAX_PDF_PAGE_LINKS {
            break;
        }
        let Ok(rect) = link.rect() else {
            continue;
        };
        let Some((x, y, width, height)) = normalize_pdf_rect(page, rect, &norm_config) else {
            continue;
        };

        let mut target_page: Option<u32> = None;
        let mut uri: Option<String> = None;

        if let Some(action) = link.action() {
            match action {
                PdfAction::LocalDestination(local) => {
                    target_page = local
                        .destination()
                        .ok()
                        .and_then(|dest| dest.page_index().ok())
                        .map(|idx| idx as u32);
                }
                PdfAction::Uri(uri_action) => {
                    uri = uri_action.uri().ok().filter(|val| !val.trim().is_empty());
                }
                _ => {}
            }
        }

        if target_page.is_none()
            && let Some(dest) = link.destination()
        {
            target_page = dest.page_index().ok().map(|idx| idx as u32);
        }

        if target_page.is_some() || uri.is_some() {
            links.push(PdfLinkRect {
                x,
                y,
                width,
                height,
                target_page,
                uri,
            });
        }
    }

    let mut images = Vec::new();
    for (object_index, obj) in page.objects().iter().enumerate() {
        if images.len() >= MAX_PDF_PAGE_IMAGE_RECTS {
            break;
        }
        let PdfPageObject::Image(ref img) = obj else {
            continue;
        };
        let Ok(bounds) = img.bounds() else {
            continue;
        };
        let Some((x, y, width, height)) = normalize_pdf_rect(page, bounds.to_rect(), &norm_config) else {
            continue;
        };
        if let Ok(idx_u32) = u32::try_from(object_index) {
            images.push(PdfImageRect {
                object_index: idx_u32,
                x,
                y,
                width,
                height,
            });
        }
    }

    PageInteractiveMetadata {
        page_index,
        spans,
        links,
        images,
    }
}

#[derive(Debug, Clone)]
struct RawPdfTocNode {
    title: Option<String>,
    page_index: Option<u32>,
    children: Vec<RawPdfTocNode>,
}

fn sanitize_toc_title(raw: Option<&str>, max_chars: usize) -> String {
    let Some(text) = raw else {
        return String::new();
    };
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return String::new();
    }
    let char_count = collapsed.chars().count();
    if char_count <= max_chars {
        return collapsed;
    }
    let keep = max_chars.saturating_sub(1).max(1);
    let mut out: String = collapsed.chars().take(keep).collect();
    out.push('…');
    out
}

fn normalize_pdf_toc_nodes(
    raw_nodes: &[RawPdfTocNode],
    page_count: u32,
    max_depth: usize,
    max_items: usize,
    max_title_chars: usize,
) -> Vec<PdfTocItem> {
    if raw_nodes.is_empty() || max_depth == 0 || max_items == 0 {
        return Vec::new();
    }

    fn walk(
        nodes: &[RawPdfTocNode],
        depth: usize,
        emitted: &mut usize,
        page_count: u32,
        max_depth: usize,
        max_items: usize,
        max_title_chars: usize,
    ) -> Vec<PdfTocItem> {
        if depth >= max_depth || *emitted >= max_items {
            return Vec::new();
        }
        let mut out = Vec::new();
        for node in nodes {
            if *emitted >= max_items {
                break;
            }
            let title = sanitize_toc_title(node.title.as_deref(), max_title_chars);
            let page_index = node.page_index.filter(|&idx| idx < page_count);
            // Reserve a slot before descending so emitted count never exceeds `max_items`.
            *emitted += 1;
            let children = if depth + 1 < max_depth {
                walk(
                    &node.children,
                    depth + 1,
                    emitted,
                    page_count,
                    max_depth,
                    max_items,
                    max_title_chars,
                )
            } else {
                Vec::new()
            };
            if title.is_empty() && page_index.is_none() && children.is_empty() {
                *emitted -= 1;
                continue;
            }
            out.push(PdfTocItem {
                title: if title.is_empty() {
                    "Untitled".to_string()
                } else {
                    title
                },
                page_index,
                children,
            });
        }
        out
    }

    let mut emitted = 0usize;
    walk(
        raw_nodes,
        0,
        &mut emitted,
        page_count,
        max_depth,
        max_items,
        max_title_chars,
    )
}

fn resolve_bookmark_page_index(bookmark: &PdfBookmark<'_>) -> Option<u32> {
    if let Some(dest) = bookmark.destination()
        && let Ok(idx) = dest.page_index()
    {
        return Some(u32::from(idx));
    }
    if let Some(PdfAction::LocalDestination(local)) = bookmark.action()
        && let Ok(dest) = local.destination()
        && let Ok(idx) = dest.page_index()
    {
        return Some(u32::from(idx));
    }
    None
}

fn truncate_raw_toc_title(raw: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let mut out = String::new();
    let mut count = 0usize;
    let mut pending_space = false;

    for ch in raw.chars() {
        if ch.is_whitespace() {
            if !out.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if pending_space {
            if count >= max_chars {
                if max_chars > 1 {
                    out.pop();
                }
                out.push('…');
                return out;
            }
            out.push(' ');
            count += 1;
            pending_space = false;
        }
        if count >= max_chars {
            if max_chars > 1 {
                out.pop();
            }
            out.push('…');
            return out;
        }
        out.push(ch);
        count += 1;
    }

    out
}

fn collect_bookmark_siblings(
    first: Option<PdfBookmark<'_>>,
    depth: usize,
    visited: &mut usize,
    max_depth: usize,
    max_visited: usize,
    max_title_chars: usize,
) -> Vec<RawPdfTocNode> {
    if depth >= max_depth || *visited >= max_visited {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut current = first;
    while let Some(bookmark) = current {
        if *visited >= max_visited {
            break;
        }
        *visited += 1;
        let children = if depth + 1 < max_depth {
            collect_bookmark_siblings(
                bookmark.first_child(),
                depth + 1,
                visited,
                max_depth,
                max_visited,
                max_title_chars,
            )
        } else {
            Vec::new()
        };
        out.push(RawPdfTocNode {
            title: bookmark
                .title()
                .map(|title| truncate_raw_toc_title(&title, max_title_chars)),
            page_index: resolve_bookmark_page_index(&bookmark),
            children,
        });
        current = bookmark.next_sibling();
    }
    out
}

fn extract_pdf_toc(doc: &PdfDocument<'_>, page_count: u32) -> Vec<PdfTocItem> {
    let mut visited = 0usize;
    // Allow visiting up to 2x `MAX_PDF_TOC_ITEMS` raw bookmarks so empty separator items don't
    // crowd out real chapters, while still bounding malformed or cyclic bookmark trees.
    let raw = collect_bookmark_siblings(
        doc.bookmarks().root(),
        0,
        &mut visited,
        MAX_PDF_TOC_DEPTH,
        MAX_PDF_TOC_ITEMS * 2,
        MAX_PDF_TOC_TITLE_CHARS,
    );
    normalize_pdf_toc_nodes(
        &raw,
        page_count,
        MAX_PDF_TOC_DEPTH,
        MAX_PDF_TOC_ITEMS,
        MAX_PDF_TOC_TITLE_CHARS,
    )
}

struct MetadataLruCache {
    entries: VecDeque<(u32, PageInteractiveMetadata)>,
    max_pages: usize,
}

impl MetadataLruCache {
    fn new(max_pages: usize) -> Self {
        Self {
            entries: VecDeque::new(),
            max_pages,
        }
    }

    fn get(&mut self, page_index: u32) -> Option<PageInteractiveMetadata> {
        let pos = self.entries.iter().position(|(idx, _)| *idx == page_index)?;
        if pos + 1 < self.entries.len()
            && let Some(entry) = self.entries.remove(pos)
        {
            self.entries.push_back(entry);
        }
        self.entries.back().map(|(_, meta)| meta.clone())
    }

    fn insert(&mut self, page_index: u32, meta: PageInteractiveMetadata) {
        self.entries.retain(|(idx, _)| *idx != page_index);
        if self.max_pages == 0 {
            return;
        }
        while self.entries.len() >= self.max_pages {
            self.entries.pop_front();
        }
        self.entries.push_back((page_index, meta));
    }

    fn remove(&mut self, page_index: u32) {
        self.entries.retain(|(idx, _)| *idx != page_index);
    }

    fn clear(&mut self) {
        self.entries.clear();
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }
}

enum WorkerTask {
    Shutdown,
    Open(OpenCommand),
    Close(u32),
    ForegroundRender(RenderRequest),
    Metadata(MetadataRequest),
    Toc(TocRequest),
    StartSearch(SearchRequest),
    ContinueSearch,
    ExtractImage(ImageExtractRequest),
    BackgroundRender(RenderRequest),
    ThumbRender(ThumbRequest),
}

struct ActiveDoc<'a> {
    doc: Option<PdfDocument<'a>>,
    doc_id: u32,
    page_count: u32,
    temp_guard: Option<Arc<TempFileGuard>>,
    open_pages: VecDeque<(u16, PdfPage<'a>)>,
    metadata_cache: MetadataLruCache,
    toc_cache: Option<Vec<PdfTocItem>>,
    master_bitmaps: VecDeque<MasterPageBitmap>,
    max_master_bitmaps: usize,
    max_master_cache_bytes: usize,
    shared_cache: Arc<Mutex<SharedDocCache>>,
    disk_cache: Arc<PdfDiskCache>,
}

impl<'a> ActiveDoc<'a> {
    fn with_caches(
        shared_cache: Arc<Mutex<SharedDocCache>>,
        disk_cache: Arc<PdfDiskCache>,
        max_master_bitmaps: usize,
        max_master_cache_bytes: usize,
    ) -> Self {
        Self {
            doc: None,
            doc_id: 0,
            page_count: 0,
            temp_guard: None,
            open_pages: VecDeque::new(),
            metadata_cache: MetadataLruCache::new(MAX_METADATA_CACHE_PAGES),
            toc_cache: None,
            master_bitmaps: VecDeque::new(),
            max_master_bitmaps,
            max_master_cache_bytes,
            shared_cache,
            disk_cache,
        }
    }
}

impl<'a> Default for ActiveDoc<'a> {
    fn default() -> Self {
        Self::with_caches(
            Arc::new(Mutex::new(SharedDocCache::default())),
            Arc::new(PdfDiskCache::new(None)),
            DEFAULT_MAX_MASTER_BITMAPS,
            DEFAULT_MASTER_CACHE_BYTES,
        )
    }
}

fn take_next_task(
    queue_pair: &(Mutex<WorkerQueue>, Condvar),
    has_active_search: bool,
) -> WorkerTask {
    let (lock, condvar) = queue_pair;
    let mut queue = lock.lock().expect("PDFium worker queue lock poisoned");

    loop {
        if queue.shutdown {
            return WorkerTask::Shutdown;
        }
        if let Some(open_cmd) = queue.pending_open.take() {
            return WorkerTask::Open(open_cmd);
        }
        if let Some(close_doc_id) = queue.pending_close_doc_id.take() {
            return WorkerTask::Close(close_doc_id);
        }
        if let Some(fg_req) = queue.fg_renders.pop_front() {
            return WorkerTask::ForegroundRender(fg_req);
        }
        if let Some(meta_req) = queue.metadata_requests.pop_front() {
            return WorkerTask::Metadata(meta_req);
        }
        if let Some(toc_req) = queue.pending_toc.take() {
            return WorkerTask::Toc(toc_req);
        }
        if let Some(extract_req) = queue.pending_image_extract.take() {
            return WorkerTask::ExtractImage(extract_req);
        }
        if let Some(search_req) = queue.pending_search.take() {
            return WorkerTask::StartSearch(search_req);
        }
        if has_active_search {
            return WorkerTask::ContinueSearch;
        }
        if let Some(bg_req) = queue.bg_render.take() {
            return WorkerTask::BackgroundRender(bg_req);
        }
        if let Some(thumb_req) = queue.pending_thumbs.pop_front() {
            return WorkerTask::ThumbRender(thumb_req);
        }

        queue = condvar.wait(queue).expect("PDFium worker condvar wait poisoned");
    }
}

fn close_active_doc(active: &mut ActiveDoc<'_>) {
    // Always close open PdfPage handles before dropping PdfDocument.
    active.open_pages.clear();
    active.doc = None;
    let prev_doc_id = active.doc_id;
    active.doc_id = 0;
    active.page_count = 0;
    active.temp_guard = None;
    active.metadata_cache.clear();
    active.toc_cache = None;
    active.master_bitmaps.clear();
    if prev_doc_id != 0
        && let Ok(mut cache) = active.shared_cache.lock()
    {
        cache.close_doc(prev_doc_id);
    }
}

fn get_or_load_page<'a, 'b>(
    doc: &'b PdfDocument<'a>,
    open_pages: &'b mut VecDeque<(u16, PdfPage<'a>)>,
    page_index: u16,
) -> Result<&'b PdfPage<'a>, String> {
    if let Some(pos) = open_pages.iter().position(|(idx, _)| *idx == page_index) {
        if pos + 1 < open_pages.len()
            && let Some(entry) = open_pages.remove(pos)
        {
            open_pages.push_back(entry);
        }
        return Ok(&open_pages.back().expect("open_pages non-empty").1);
    }

    let page = doc
        .pages()
        .get(page_index)
        .map_err(|err| format!("Could not load page {}: {err}", page_index + 1))?;

    while open_pages.len() >= MAX_OPEN_PAGES {
        open_pages.pop_front();
    }
    open_pages.push_back((page_index, page));
    Ok(&open_pages.back().expect("open_pages just pushed").1)
}

fn should_cache_full_render_as_master(
    pixel_count: u64,
    raw_bytes: usize,
    max_master_bitmaps: usize,
    max_master_cache_bytes: usize,
) -> bool {
    max_master_bitmaps > 0
        && pixel_count >= 500_000
        && pixel_count <= MAX_MASTER_PIXELS as u64
        && raw_bytes <= max_master_cache_bytes
}

fn store_master_bitmap(active: &mut ActiveDoc<'_>, master: MasterPageBitmap) {
    active
        .master_bitmaps
        .retain(|m| m.page_index != master.page_index);
    if active.max_master_bitmaps == 0 || master.rgba.len() > active.max_master_cache_bytes {
        return;
    }

    let mut total_bytes: usize = active.master_bitmaps.iter().map(|m| m.rgba.len()).sum();
    while active.master_bitmaps.len() >= active.max_master_bitmaps
        || total_bytes + master.rgba.len() > active.max_master_cache_bytes
    {
        if let Some(oldest) = active.master_bitmaps.pop_front() {
            total_bytes = total_bytes.saturating_sub(oldest.rgba.len());
        } else {
            break;
        }
    }
    active.master_bitmaps.push_back(master);
}

fn render_master_bitmap_for_page(
    page: &PdfPage<'_>,
    page_index: u32,
    dims: &PageDimensions,
    target_full_w: i32,
    target_full_h: i32,
) -> Result<MasterPageBitmap, String> {
    let safe_dims = sanitize_page_dimensions(dims.width, dims.height);
    let base_pixels = (f64::from(safe_dims.width) * f64::from(safe_dims.height)).max(1.0);
    let req_pixels = f64::from(target_full_w.max(1)) * f64::from(target_full_h.max(1));
    let target_pixels = req_pixels.max(base_pixels).min(f64::from(MAX_MASTER_PIXELS));
    let max_scale = (target_pixels / base_pixels).sqrt() as f32;
    let master_w = (safe_dims.width * max_scale).floor().max(1.0) as i32;
    let master_h = (safe_dims.height * max_scale).floor().max(1.0) as i32;

    let cfg = PdfRenderConfig::new()
        .set_fixed_size(master_w, master_h)
        .scale_page_by_factor(max_scale);

    let pixel_bytes = validate_packet_pixel_bytes(master_w, master_h, false)?;
    let mut rgba = vec![0u8; pixel_bytes];

    {
        // Safety: `rgba` is allocated with exact size `4 * master_w * master_h` for `BGRA`,
        // and `PdfRenderConfig::new()` enables `FPDF_REVERSE_BYTE_ORDER` so PDFium writes RGBA directly.
        let mut bitmap = unsafe {
            PdfBitmap::from_bytes(
                master_w,
                master_h,
                PdfBitmapFormat::BGRA,
                &mut rgba,
                page.bindings(),
            )
        }
        .map_err(|err| format!("Could not wrap master bitmap on page {}: {err}", page_index + 1))?;

        page.render_into_bitmap_with_config(&mut bitmap, &cfg)
            .map_err(|err| format!("PDFium render failed on page {}: {err}", page_index + 1))?;
    }

    let actual_w = master_w.max(1) as u32;
    let actual_h = master_h.max(1) as u32;

    Ok(MasterPageBitmap {
        page_index,
        width: actual_w,
        height: actual_h,
        page_dims: safe_dims,
        rgba,
    })
}

fn evict_page_from_caches(active: &mut ActiveDoc<'_>, page_index: u32, page_idx_u16: u16) {
    active.open_pages.retain(|(idx, _)| *idx != page_idx_u16);
    active.metadata_cache.remove(page_index);
    active
        .master_bitmaps
        .retain(|m| m.page_index != page_index);
    if let Ok(mut cache) = active.shared_cache.lock() {
        cache.evict_page(active.doc_id, page_index);
    }
}

fn is_render_superseded_before_start(
    req: &RenderRequest,
    current_doc_id: u32,
    active_doc_id: &AtomicU32,
    latest_fg_job_id: &AtomicU64,
) -> bool {
    if req.doc_id != current_doc_id || req.doc_id != active_doc_id.load(Ordering::SeqCst) {
        return true;
    }
    if req.is_foreground && req.job_id < latest_fg_job_id.load(Ordering::SeqCst) {
        return true;
    }
    false
}

fn handle_open_command<'a>(
    pdfium: Option<&'a Pdfium>,
    active: &mut ActiveDoc<'a>,
    active_doc_id: &AtomicU32,
    cmd: OpenCommand,
) {
    close_active_doc(active);

    if cmd.doc_id != active_doc_id.load(Ordering::SeqCst) {
        if let Some(reply) = cmd.reply {
            let _ = reply.send(Err("PDF opening was cancelled.".to_string()));
        }
        return;
    }

    let Some(pdfium_ref) = pdfium else {
        if let Some(reply) = cmd.reply {
            let _ = reply.send(Err(
                "PDFium library (pdfium.dll) could not be loaded.".to_string(),
            ));
        }
        return;
    };

    match pdfium_ref.load_pdf_from_file(&cmd.path, None) {
        Ok(doc) => {
            if cmd.doc_id != active_doc_id.load(Ordering::SeqCst) {
                drop(doc);
                if let Some(reply) = cmd.reply {
                    let _ = reply.send(Err("PDF opening was cancelled.".to_string()));
                }
                return;
            }
            match read_open_info(&doc) {
                Ok(info) => {
                    if cmd.doc_id != active_doc_id.load(Ordering::SeqCst) {
                        drop(doc);
                        if let Some(reply) = cmd.reply {
                            let _ = reply.send(Err("PDF opening was cancelled.".to_string()));
                        }
                        return;
                    }
                    let fingerprint = compute_file_fingerprint(&cmd.path).ok();
                    active.doc = Some(doc);
                    active.doc_id = cmd.doc_id;
                    active.page_count = info.page_count;
                    active.toc_cache = None;
                    active.temp_guard = cmd.temp_guard;
                    if let Ok(mut cache) = active.shared_cache.lock() {
                        cache.reset_for_doc_with_fingerprint(cmd.doc_id, fingerprint);
                    }
                    if let Some(reply) = cmd.reply {
                        let _ = reply.send(Ok(info));
                    }
                }
                Err(err) => {
                    drop(doc);
                    if let Some(reply) = cmd.reply {
                        let _ = reply.send(Err(err));
                    }
                }
            }
        }
        Err(err) => {
            if let Some(reply) = cmd.reply {
                let msg = if err.to_string().to_lowercase().contains("password") {
                    "This PDF is password-protected, which Setsuha does not support yet."
                        .to_string()
                } else {
                    format!("Could not open PDF file: {err}")
                };
                let _ = reply.send(Err(msg));
            }
        }
    }
}

fn render_page_with_cache(
    active: &mut ActiveDoc<'_>,
    req: &RenderRequest,
    page_index: u16,
) -> Result<Vec<u8>, String> {
    if req.force_reload {
        evict_page_from_caches(active, req.page_index, page_index);
    } else if req.clip.is_none()
        && let (Some(fw), Some(fh)) = (req.fit_width, req.fit_height)
    {
        let fit_key = make_fit_cache_key(req.page_index, req.layout_mode, fw, fh, req.dpr);
        if let Ok(mut cache) = active.shared_cache.lock()
            && let Some(cached) = cache.get_fit(active.doc_id, fit_key)
        {
            return Ok(cached);
        }
    }

    let layout = {
        let Some(doc) = active.doc.as_ref() else {
            return Ok(Vec::new());
        };
        let page = get_or_load_page(doc, &mut active.open_pages, page_index)?;
        let dims = read_page_dimensions(page);
        compute_render_layout(dims, req)
    };

    let was_slow = active
        .shared_cache
        .lock()
        .map(|cache| cache.is_slow_page(active.doc_id, req.page_index))
        .unwrap_or(false);

    if req.fit_width.is_none() {
        // Only resample from a cached master bitmap if it has enough resolution for this
        // zoom level (or is already rendered at the 24 MP master ceiling).
        if let Some(pos) = active.master_bitmaps.iter().position(|m| {
            m.page_index == req.page_index
                && ((m.width + 1 >= layout.full_w as u32 && m.height + 1 >= layout.full_h as u32)
                    || ((m.width as f32) * (m.height as f32) >= MAX_MASTER_PIXELS * 0.99))
        }) {
            if pos + 1 < active.master_bitmaps.len()
                && let Some(entry) = active.master_bitmaps.remove(pos)
            {
                active.master_bitmaps.push_back(entry);
            }
            let master = active
                .master_bitmaps
                .back()
                .expect("master_bitmaps non-empty");
            return Ok(sample_from_master_bitmap(
                master,
                &MasterSampleSpec {
                    bitmap_w: layout.bitmap_w as u32,
                    bitmap_h: layout.bitmap_h as u32,
                    full_w: layout.full_w as u32,
                    full_h: layout.full_h as u32,
                    px0: layout.px0,
                    py0: layout.py0,
                    effective_css_scale: layout.effective_css_scale,
                },
            ));
        }

        // Only build a master bitmap (up to 24 MP) when serving clipped extreme-zoom viewport
        // patches on a slow page. Normal full-page zooms render just the requested tier directly
        // so moderate zooms avoid paying unnecessary decode latency and RAM.
        if req.clip.is_some() && was_slow {
            let master = {
                let Some(doc) = active.doc.as_ref() else {
                    return Ok(Vec::new());
                };
                let page = get_or_load_page(doc, &mut active.open_pages, page_index)?;
                render_master_bitmap_for_page(
                    page,
                    req.page_index,
                    &layout.dims,
                    layout.full_w,
                    layout.full_h,
                )?
            };
            let packet = sample_from_master_bitmap(
                &master,
                &MasterSampleSpec {
                    bitmap_w: layout.bitmap_w as u32,
                    bitmap_h: layout.bitmap_h as u32,
                    full_w: layout.full_w as u32,
                    full_h: layout.full_h as u32,
                    px0: layout.px0,
                    py0: layout.py0,
                    effective_css_scale: layout.effective_css_scale,
                },
            );
            store_master_bitmap(active, master);
            return Ok(packet);
        }
    }

    let (packet, elapsed) = {
        let Some(doc) = active.doc.as_ref() else {
            return Ok(Vec::new());
        };
        let page = get_or_load_page(doc, &mut active.open_pages, page_index)?;
        render_page_to_packet_timed(page, req.page_index, req.clip, &layout)?
    };

    let is_slow = was_slow || elapsed >= Duration::from_millis(SLOW_PAGE_THRESHOLD_MS as u64);
    if is_slow {
        if let Ok(mut cache) = active.shared_cache.lock() {
            cache.mark_slow_page(active.doc_id, req.page_index);
        }
        let pixel_count = (layout.bitmap_w as u64) * (layout.bitmap_h as u64);
        let raw_bytes = packet.len().saturating_sub(HEADER_SIZE_BYTES);
        if req.clip.is_none()
            && req.fit_width.is_none()
            && should_cache_full_render_as_master(
                pixel_count,
                raw_bytes,
                active.max_master_bitmaps,
                active.max_master_cache_bytes,
            )
        {
            let master = MasterPageBitmap {
                page_index: req.page_index,
                width: layout.bitmap_w as u32,
                height: layout.bitmap_h as u32,
                page_dims: layout.dims.clone(),
                rgba: packet[HEADER_SIZE_BYTES..].to_vec(),
            };
            store_master_bitmap(active, master);
        }
    }

    if req.clip.is_none()
        && let (Some(fw), Some(fh)) = (req.fit_width, req.fit_height)
    {
        let fit_key = make_fit_cache_key(req.page_index, req.layout_mode, fw, fh, req.dpr);
        let shared_pkt = Arc::new(packet.clone());
        let doc_fp = active.shared_cache.lock().ok().and_then(|mut cache| {
            let fp = cache.fingerprint(active.doc_id);
            cache.insert_fit(active.doc_id, fit_key, Arc::clone(&shared_pkt), is_slow);
            fp
        });
        if let Some(fp) = doc_fp {
            active
                .disk_cache
                .store_fit(fp, fit_key, shared_pkt, is_slow);
        }
    }

    Ok(packet)
}

fn handle_render_request(
    active: &mut ActiveDoc<'_>,
    req: RenderRequest,
    active_doc_id: &AtomicU32,
    latest_fg_job_id: &AtomicU64,
) {
    if is_render_superseded_before_start(&req, active.doc_id, active_doc_id, latest_fg_job_id) {
        let _ = req.reply.send(Ok(Vec::new()));
        return;
    }

    if active.doc.is_none() {
        let _ = req.reply.send(Ok(Vec::new()));
        return;
    }

    let page_index = match u16::try_from(req.page_index) {
        Ok(idx) => idx,
        Err(_) => {
            let _ = req.reply.send(Err("Page number out of range.".to_string()));
            return;
        }
    };

    let result = render_page_with_cache(active, &req, page_index);

    // Drop superseded foreground zoom/patch buffers before copying them over IPC
    // when the user has already jumped to another zoom level or page.
    let superseded_fg_zoom = req.is_foreground
        && req.fit_width.is_none()
        && req.job_id < latest_fg_job_id.load(Ordering::SeqCst);

    // Once PDFium finishes drawing a Fit page for the active document, always return
    // the packet even if the user already turned the page so it stays cached in RAM.
    if req.doc_id != active.doc_id
        || req.doc_id != active_doc_id.load(Ordering::SeqCst)
        || superseded_fg_zoom
    {
        let _ = req.reply.send(Ok(Vec::new()));
    } else {
        let _ = req.reply.send(result);
    }
}

fn handle_metadata_request(
    active: &mut ActiveDoc<'_>,
    req: MetadataRequest,
    active_doc_id: &AtomicU32,
) {
    if req.doc_id != active.doc_id || req.doc_id != active_doc_id.load(Ordering::SeqCst) {
        let _ = req.reply.send(Ok(None));
        return;
    }

    if active.doc.is_none() {
        let _ = req.reply.send(Ok(None));
        return;
    }

    if let Some(cached) = active.metadata_cache.get(req.page_index) {
        let _ = req.reply.send(Ok(Some(cached)));
        return;
    }

    let result = match u16::try_from(req.page_index) {
        Ok(idx) => {
            let meta_res = {
                let doc = active.doc.as_ref().expect("checked doc is some");
                get_or_load_page(doc, &mut active.open_pages, idx)
                    .map(|page| extract_page_metadata(page, req.page_index))
            };
            match meta_res {
                Ok(meta) => {
                    active.metadata_cache.insert(req.page_index, meta.clone());
                    Ok(Some(meta))
                }
                Err(err) => Err(format!(
                    "Could not load page {} metadata: {err}",
                    req.page_index + 1
                )),
            }
        }
        Err(_) => Err("Page number out of range.".to_string()),
    };

    let _ = req.reply.send(result);
}

fn handle_toc_request(
    active: &mut ActiveDoc<'_>,
    req: TocRequest,
    active_doc_id: &AtomicU32,
) {
    if req.doc_id != active.doc_id || req.doc_id != active_doc_id.load(Ordering::SeqCst) {
        let _ = req.reply.send(Ok(None));
        return;
    }

    let Some(doc) = active.doc.as_ref() else {
        let _ = req.reply.send(Ok(None));
        return;
    };

    if let Some(cached) = active.toc_cache.as_ref() {
        let _ = req.reply.send(Ok(Some(cached.clone())));
        return;
    }

    let toc = extract_pdf_toc(doc, active.page_count);
    if req.doc_id != active.doc_id || req.doc_id != active_doc_id.load(Ordering::SeqCst) {
        let _ = req.reply.send(Ok(None));
        return;
    }
    active.toc_cache = Some(toc.clone());
    let _ = req.reply.send(Ok(Some(toc)));
}

#[derive(Debug, PartialEq, Eq)]
enum BitmapPacketError {
    ExceedsPixelBudget,
    Invalid,
}

fn normalize_bitmap_bytes_to_rgba(
    width: usize,
    height: usize,
    is_gray: bool,
    raw: Vec<u8>,
) -> Result<Vec<u8>, BitmapPacketError> {
    let pixel_count = width
        .checked_mul(height)
        .ok_or(BitmapPacketError::Invalid)?;
    if pixel_count == 0 {
        return Err(BitmapPacketError::Invalid);
    }
    if pixel_count > MAX_EXTRACTED_IMAGE_PIXELS {
        return Err(BitmapPacketError::ExceedsPixelBudget);
    }

    let expected_rgba_len = pixel_count
        .checked_mul(4)
        .ok_or(BitmapPacketError::Invalid)?;
    // Always check 4 Bpp RGBA first so grayscale bitmaps whose `as_rgba_bytes()` already
    // returns 4 Bpp are never mis-expanded as 1-byte rows.
    if raw.len() == expected_rgba_len {
        return Ok(raw);
    }

    if is_gray {
        let mut expanded = Vec::with_capacity(expected_rgba_len);
        if raw.len() == pixel_count {
            for &g in &raw {
                expanded.extend_from_slice(&[g, g, g, 255]);
            }
            return Ok(expanded);
        }
        if raw.len() > pixel_count && raw.len().is_multiple_of(height) {
            let stride = raw.len() / height;
            if stride >= width {
                for y in 0..height {
                    for &g in &raw[y * stride..y * stride + width] {
                        expanded.extend_from_slice(&[g, g, g, 255]);
                    }
                }
                return Ok(expanded);
            }
        }
    }

    Err(BitmapPacketError::Invalid)
}

fn bitmap_to_tight_rgba_packet(bitmap: &PdfBitmap<'_>) -> Result<Vec<u8>, BitmapPacketError> {
    let width = bitmap.width();
    let height = bitmap.height();
    if width <= 0 || height <= 0 {
        return Err(BitmapPacketError::Invalid);
    }
    let w_usize = width as usize;
    let h_usize = height as usize;
    let pixel_count = w_usize
        .checked_mul(h_usize)
        .ok_or(BitmapPacketError::Invalid)?;
    if pixel_count > MAX_EXTRACTED_IMAGE_PIXELS {
        return Err(BitmapPacketError::ExceedsPixelBudget);
    }

    let format = bitmap.format().unwrap_or_default();
    let raw = bitmap.as_rgba_bytes();
    let rgba = normalize_bitmap_bytes_to_rgba(
        w_usize,
        h_usize,
        matches!(format, PdfBitmapFormat::Gray),
        raw,
    )?;

    let mut out = Vec::with_capacity(8 + rgba.len());
    out.extend_from_slice(&(width as u32).to_le_bytes());
    out.extend_from_slice(&(height as u32).to_le_bytes());
    out.extend_from_slice(&rgba);
    Ok(out)
}

fn handle_image_extract_request(
    active: &mut ActiveDoc<'_>,
    req: ImageExtractRequest,
    active_doc_id: &AtomicU32,
) {
    if req.doc_id != active.doc_id || req.doc_id != active_doc_id.load(Ordering::SeqCst) {
        let _ = req.reply.send(Ok(Vec::new()));
        return;
    }

    let Some(doc) = active.doc.as_ref() else {
        let _ = req.reply.send(Ok(Vec::new()));
        return;
    };

    let Ok(page_idx_u16) = u16::try_from(req.page_index) else {
        let _ = req.reply.send(Err("Page number out of range.".to_string()));
        return;
    };
    let page = match get_or_load_page(doc, &mut active.open_pages, page_idx_u16) {
        Ok(page) => page,
        Err(err) => {
            let _ = req.reply.send(Err(err));
            return;
        }
    };

    let obj = match page.objects().get(req.object_index as usize) {
        Ok(obj) => obj,
        Err(_) => {
            let _ = req.reply.send(Err("PDF image object not found.".to_string()));
            return;
        }
    };

    let PdfPageObject::Image(ref img) = obj else {
        let _ = req.reply.send(Err("Selected PDF object is not an image.".to_string()));
        return;
    };

    // Prefer PDFium's processed bitmap (preserves masks/filters), then raw bitmap, then cropped render.
    let mut skip_raw_bitmap = false;
    if let Ok(bitmap) = img.get_processed_bitmap(doc) {
        match bitmap_to_tight_rgba_packet(&bitmap) {
            Ok(packet) => {
                let _ = req.reply.send(Ok(packet));
                return;
            }
            Err(BitmapPacketError::ExceedsPixelBudget) => {
                // Raw bitmap has the same oversized dimensions; go straight to cropped page render.
                skip_raw_bitmap = true;
            }
            Err(BitmapPacketError::Invalid) => {}
        }
    }

    if !skip_raw_bitmap
        && let Ok(bitmap) = img.get_raw_bitmap()
        && let Ok(packet) = bitmap_to_tight_rgba_packet(&bitmap)
    {
        let _ = req.reply.send(Ok(packet));
        return;
    }

    let norm_config = PdfRenderConfig::new().set_fixed_size(10_000, 10_000);
    let Ok(bounds) = img.bounds() else {
        let _ = req.reply.send(Err("Could not read PDF image bounds.".to_string()));
        return;
    };
    let Some((x, y, width, height)) = normalize_pdf_rect(page, bounds.to_rect(), &norm_config) else {
        let _ = req.reply.send(Err("PDF image has invalid bounds.".to_string()));
        return;
    };
    let clip = [
        x,
        y,
        (x + width).min(1.0),
        (y + height).min(1.0),
    ];
    let dims = read_page_dimensions(page);
    let layout = compute_render_layout_params(dims, 2.0, None, None, 1.0, Some(clip));
    match render_page_to_packet_timed(page, req.page_index, Some(clip), &layout) {
        Ok((packet, _)) if packet.len() > HEADER_SIZE_BYTES => {
            let actual_w = u32::from_le_bytes(packet[0..4].try_into().unwrap());
            let actual_h = u32::from_le_bytes(packet[4..8].try_into().unwrap());
            let mut out = Vec::with_capacity(8 + (packet.len() - HEADER_SIZE_BYTES));
            out.extend_from_slice(&actual_w.to_le_bytes());
            out.extend_from_slice(&actual_h.to_le_bytes());
            out.extend_from_slice(&packet[HEADER_SIZE_BYTES..]);
            let _ = req.reply.send(Ok(out));
        }
        Ok(_) => {
            let _ = req.reply.send(Err("PDF image render produced no pixels.".to_string()));
        }
        Err(err) => {
            let _ = req.reply.send(Err(err));
        }
    }
}

fn normalize_pdf_search_query(raw: &str, max_chars: usize) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    let safe_max = max_chars.max(1);
    if collapsed.chars().count() <= safe_max {
        return Some(collapsed);
    }
    let truncated: String = collapsed.chars().take(safe_max).collect();
    let trimmed = truncated.trim_end().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn clamp_pdf_search_max_matches(requested: Option<u32>) -> usize {
    requested
        .map(|val| (val as usize).clamp(1, MAX_PDF_SEARCH_MATCHES))
        .unwrap_or(MAX_PDF_SEARCH_MATCHES)
}

fn is_pdf_search_cancelled(
    req_doc_id: u32,
    current_doc_id: u32,
    active_doc_id: &AtomicU32,
    req_search_id: u64,
    search_gate: &PdfSearchGate,
) -> bool {
    req_doc_id != current_doc_id
        || req_doc_id != active_doc_id.load(Ordering::SeqCst)
        || search_gate.is_cancelled(req_doc_id, req_search_id)
}

fn search_page_text_matches(
    page: &PdfPage<'_>,
    page_index: u32,
    query: &str,
    max_matches: usize,
    out: &mut Vec<PdfSearchMatch>,
) -> bool {
    let Ok(page_text) = page.text() else {
        return false;
    };
    let options = PdfSearchOptions::new();
    let Ok(search) = page_text.search(query, &options) else {
        return false;
    };
    let norm_config = PdfRenderConfig::new().set_fixed_size(10_000, 10_000);

    for segments in search.iter(PdfSearchDirection::SearchForward) {
        let mut rects = Vec::new();
        for segment in segments.iter() {
            if let Some((x, y, width, height)) =
                normalize_pdf_rect(page, segment.bounds(), &norm_config)
            {
                rects.push(PdfSearchRect {
                    x,
                    y,
                    width,
                    height,
                });
            }
        }
        if rects.is_empty() {
            continue;
        }
        if out.len() >= max_matches {
            return true;
        }
        out.push(PdfSearchMatch { page_index, rects });
    }
    false
}

fn finish_in_progress_search(search: InProgressPdfSearch, cancelled: bool) {
    if cancelled {
        let _ = search.reply.send(Ok(None));
    } else {
        let _ = search.reply.send(Ok(Some(PdfSearchResult {
            matches: search.matches,
            truncated: search.truncated,
        })));
    }
}

fn step_in_progress_search(
    active: &ActiveDoc<'_>,
    active_doc_id: &AtomicU32,
    search_gate: &PdfSearchGate,
    search_slot: &mut Option<InProgressPdfSearch>,
) {
    let Some(mut search) = search_slot.take() else {
        return;
    };

    let Some(doc) = active.doc.as_ref() else {
        finish_in_progress_search(search, true);
        return;
    };

    let mut processed = 0u32;
    while search.next_page < active.page_count && processed < PDF_SEARCH_BATCH_PAGES {
        if is_pdf_search_cancelled(
            search.doc_id,
            active.doc_id,
            active_doc_id,
            search.search_id,
            search_gate,
        ) {
            finish_in_progress_search(search, true);
            return;
        }

        let page_index = search.next_page;
        search.next_page += 1;
        processed += 1;

        let Ok(idx_u16) = u16::try_from(page_index) else {
            break;
        };

        // Reuse an already-open page handle if cached, otherwise load a temporary
        // `PdfPage` that drops right away so scanning large PDFs never bloats `open_pages`.
        let truncated = if let Some((_, cached_page)) =
            active.open_pages.iter().find(|(idx, _)| *idx == idx_u16)
        {
            search_page_text_matches(
                cached_page,
                page_index,
                &search.query,
                search.max_matches,
                &mut search.matches,
            )
        } else if let Ok(temp_page) = doc.pages().get(idx_u16) {
            search_page_text_matches(
                &temp_page,
                page_index,
                &search.query,
                search.max_matches,
                &mut search.matches,
            )
        } else {
            false
        };

        if truncated {
            search.truncated = true;
            break;
        }
    }

    if is_pdf_search_cancelled(
        search.doc_id,
        active.doc_id,
        active_doc_id,
        search.search_id,
        search_gate,
    ) {
        finish_in_progress_search(search, true);
        return;
    }

    if search.truncated || search.next_page >= active.page_count {
        finish_in_progress_search(search, false);
        return;
    }

    *search_slot = Some(search);
}

fn clear_stale_queue_requests_with_error(queue: &mut WorkerQueue, open_error: &str) {
    if let Some(prev) = queue.pending_open.take()
        && let Some(reply) = prev.reply
    {
        let _ = reply.send(Err(open_error.to_string()));
    }
    while let Some(fg) = queue.fg_renders.pop_front() {
        let _ = fg.reply.send(Ok(Vec::new()));
    }
    while let Some(meta) = queue.metadata_requests.pop_front() {
        let _ = meta.reply.send(Ok(None));
    }
    if let Some(toc) = queue.pending_toc.take() {
        let _ = toc.reply.send(Ok(None));
    }
    if let Some(search) = queue.pending_search.take() {
        let _ = search.reply.send(Ok(None));
    }
    if let Some(extract) = queue.pending_image_extract.take() {
        let _ = extract.reply.send(Ok(Vec::new()));
    }
    if let Some(bg) = queue.bg_render.take() {
        let _ = bg.reply.send(Ok(Vec::new()));
    }
    while let Some(thumb) = queue.pending_thumbs.pop_front() {
        let _ = thumb.reply.send(Ok(Vec::new()));
    }
}

fn clear_stale_queue_requests(queue: &mut WorkerQueue) {
    clear_stale_queue_requests_with_error(queue, "PDF opening was cancelled.");
}

fn clear_queue_requests_up_to(queue: &mut WorkerQueue, max_doc_id: u32) {
    if queue
        .pending_open
        .as_ref()
        .is_some_and(|cmd| cmd.doc_id <= max_doc_id)
        && let Some(prev) = queue.pending_open.take()
        && let Some(reply) = prev.reply
    {
        let _ = reply.send(Err("PDF opening was cancelled.".to_string()));
    }

    let mut fg_i = 0;
    while fg_i < queue.fg_renders.len() {
        if queue.fg_renders[fg_i].doc_id <= max_doc_id {
            if let Some(stale) = queue.fg_renders.remove(fg_i) {
                let _ = stale.reply.send(Ok(Vec::new()));
            }
        } else {
            fg_i += 1;
        }
    }

    let mut meta_i = 0;
    while meta_i < queue.metadata_requests.len() {
        if queue.metadata_requests[meta_i].doc_id <= max_doc_id {
            if let Some(stale) = queue.metadata_requests.remove(meta_i) {
                let _ = stale.reply.send(Ok(None));
            }
        } else {
            meta_i += 1;
        }
    }

    if queue
        .pending_toc
        .as_ref()
        .is_some_and(|req| req.doc_id <= max_doc_id)
        && let Some(toc) = queue.pending_toc.take()
    {
        let _ = toc.reply.send(Ok(None));
    }

    if queue
        .pending_search
        .as_ref()
        .is_some_and(|req| req.doc_id <= max_doc_id)
        && let Some(search) = queue.pending_search.take()
    {
        let _ = search.reply.send(Ok(None));
    }

    if queue
        .pending_image_extract
        .as_ref()
        .is_some_and(|req| req.doc_id <= max_doc_id)
        && let Some(extract) = queue.pending_image_extract.take()
    {
        let _ = extract.reply.send(Ok(Vec::new()));
    }

    if queue
        .bg_render
        .as_ref()
        .is_some_and(|req| req.doc_id <= max_doc_id)
        && let Some(bg) = queue.bg_render.take()
    {
        let _ = bg.reply.send(Ok(Vec::new()));
    }

    let mut thumb_i = 0;
    while thumb_i < queue.pending_thumbs.len() {
        if queue.pending_thumbs[thumb_i].doc_id <= max_doc_id {
            if let Some(stale) = queue.pending_thumbs.remove(thumb_i) {
                let _ = stale.reply.send(Ok(Vec::new()));
            }
        } else {
            thumb_i += 1;
        }
    }
}

fn enqueue_fg_render(queue: &mut WorkerQueue, req: RenderRequest) {
    let mut i = 0;
    while i < queue.fg_renders.len() {
        let existing = &queue.fg_renders[i];
        if existing.doc_id != req.doc_id
            || existing.job_id != req.job_id
            || existing.page_index == req.page_index
        {
            if let Some(stale) = queue.fg_renders.remove(i) {
                let _ = stale.reply.send(Ok(Vec::new()));
            }
        } else {
            i += 1;
        }
    }
    while queue.fg_renders.len() >= MAX_FG_BATCH_QUEUE {
        if let Some(stale) = queue.fg_renders.pop_front() {
            let _ = stale.reply.send(Ok(Vec::new()));
        }
    }
    queue.fg_renders.push_back(req);
}

fn enqueue_metadata_request(queue: &mut WorkerQueue, req: MetadataRequest) {
    let mut i = 0;
    while i < queue.metadata_requests.len() {
        let existing = &queue.metadata_requests[i];
        if existing.doc_id != req.doc_id || existing.page_index == req.page_index {
            if let Some(stale) = queue.metadata_requests.remove(i) {
                let _ = stale.reply.send(Ok(None));
            }
        } else {
            i += 1;
        }
    }
    while queue.metadata_requests.len() >= MAX_METADATA_QUEUE {
        if let Some(stale) = queue.metadata_requests.pop_front() {
            let _ = stale.reply.send(Ok(None));
        }
    }
    queue.metadata_requests.push_back(req);
}

struct WorkerExitGuard<'a>(&'a (Mutex<WorkerQueue>, Condvar));

impl Drop for WorkerExitGuard<'_> {
    fn drop(&mut self) {
        let mut queue = self.0 .0.lock().unwrap_or_else(|e| e.into_inner());
        queue.shutdown = true;
        clear_stale_queue_requests_with_error(&mut queue, "PDFium worker stopped unexpectedly.");
        self.0 .1.notify_all();
    }
}

fn pdf_worker_loop(
    active_doc_id: Arc<AtomicU32>,
    latest_fg_job_id: Arc<AtomicU64>,
    search_gate: Arc<PdfSearchGate>,
    queue_pair: Arc<(Mutex<WorkerQueue>, Condvar)>,
    shared_cache: Arc<Mutex<SharedDocCache>>,
    disk_cache: Arc<PdfDiskCache>,
    cache_budget: PdfCacheBudget,
) {
    // Guarantees all queued callers unblock with an error even if PDFium initialization
    // or rendering panics on the worker thread.
    let _exit_guard = WorkerExitGuard(&queue_pair);

    let pdfium = match bind_pdfium() {
        Ok(instance) => Some(instance),
        Err(err) => {
            eprintln!("Setsuha PDFium init error: {err}");
            None
        }
    };

    let mut active = ActiveDoc::with_caches(
        shared_cache,
        disk_cache,
        cache_budget.rust_max_master_bitmaps,
        cache_budget.rust_master_cache_bytes,
    );
    let mut in_progress_search: Option<InProgressPdfSearch> = None;

    loop {
        match take_next_task(&queue_pair, in_progress_search.is_some()) {
            WorkerTask::Shutdown => {
                if let Some(prev) = in_progress_search.take() {
                    finish_in_progress_search(prev, true);
                }
                close_active_doc(&mut active);
                break;
            }
            WorkerTask::Open(cmd) => {
                if let Some(prev) = in_progress_search.take() {
                    finish_in_progress_search(prev, true);
                }
                handle_open_command(pdfium.as_ref(), &mut active, &active_doc_id, cmd);
            }
            WorkerTask::Close(close_id) => {
                if let Some(prev) = in_progress_search.as_ref()
                    && close_id >= prev.doc_id
                    && let Some(cancelled) = in_progress_search.take()
                {
                    finish_in_progress_search(cancelled, true);
                }
                if close_id >= active.doc_id {
                    close_active_doc(&mut active);
                }
            }
            WorkerTask::ForegroundRender(req) | WorkerTask::BackgroundRender(req) => {
                handle_render_request(&mut active, req, &active_doc_id, &latest_fg_job_id);
            }
            WorkerTask::ThumbRender(req) => {
                if req.doc_id != active.doc_id || req.doc_id != active_doc_id.load(Ordering::SeqCst)
                {
                    let _ = req.reply.send(Ok(Vec::new()));
                } else if let Some(doc) = active.doc.as_ref() {
                    let res = render_thumb_jpeg_on_doc(doc, req.page_index, req.max_dim);
                    if req.doc_id != active.doc_id
                        || req.doc_id != active_doc_id.load(Ordering::SeqCst)
                    {
                        let _ = req.reply.send(Ok(Vec::new()));
                    } else {
                        let _ = req.reply.send(res);
                    }
                } else {
                    let _ = req.reply.send(Ok(Vec::new()));
                }
            }
            WorkerTask::Metadata(req) => {
                handle_metadata_request(&mut active, req, &active_doc_id);
            }
            WorkerTask::Toc(req) => {
                handle_toc_request(&mut active, req, &active_doc_id);
            }
            WorkerTask::ExtractImage(req) => {
                handle_image_extract_request(&mut active, req, &active_doc_id);
            }
            WorkerTask::StartSearch(req) => {
                if let Some(prev) = in_progress_search.take() {
                    finish_in_progress_search(prev, true);
                }
                if is_pdf_search_cancelled(
                    req.doc_id,
                    active.doc_id,
                    &active_doc_id,
                    req.search_id,
                    &search_gate,
                ) || active.doc.is_none()
                {
                    let _ = req.reply.send(Ok(None));
                    continue;
                }
                if req.query.is_empty() || active.page_count == 0 {
                    let _ = req.reply.send(Ok(Some(PdfSearchResult {
                        matches: Vec::new(),
                        truncated: false,
                    })));
                    continue;
                }
                in_progress_search = Some(InProgressPdfSearch {
                    doc_id: req.doc_id,
                    search_id: req.search_id,
                    query: req.query,
                    max_matches: req.max_matches,
                    next_page: 0,
                    matches: Vec::new(),
                    truncated: false,
                    reply: req.reply,
                });
                step_in_progress_search(
                    &active,
                    &active_doc_id,
                    &search_gate,
                    &mut in_progress_search,
                );
            }
            WorkerTask::ContinueSearch => {
                step_in_progress_search(
                    &active,
                    &active_doc_id,
                    &search_gate,
                    &mut in_progress_search,
                );
            }
        }
    }
}

fn enqueue_open_command_locked(
    queue: &mut WorkerQueue,
    active_doc_id: &AtomicU32,
    doc_id: u32,
    path: PathBuf,
    temp_guard: Option<Arc<TempFileGuard>>,
    reply_tx: mpsc::SyncSender<Result<PdfOpenInfo, String>>,
) -> bool {
    if queue.shutdown {
        let _ = reply_tx.send(Err("PDF worker is no longer running.".to_string()));
        return false;
    }
    if doc_id != active_doc_id.load(Ordering::SeqCst) {
        let _ = reply_tx.send(Err("PDF opening was cancelled.".to_string()));
        return false;
    }
    clear_stale_queue_requests(queue);
    queue.pending_open = Some(OpenCommand {
        doc_id,
        path,
        temp_guard,
        reply: Some(reply_tx),
    });
    true
}

fn enqueue_open_command(
    state: &PdfState,
    doc_id: u32,
    path: PathBuf,
    temp_guard: Option<Arc<TempFileGuard>>,
) -> mpsc::Receiver<Result<PdfOpenInfo, String>> {
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);

    let (lock, condvar) = &*state.queue_pair;
    match lock.lock() {
        Ok(mut queue) => {
            if enqueue_open_command_locked(
                &mut queue,
                &state.active_doc_id,
                doc_id,
                path,
                temp_guard,
                reply_tx,
            ) {
                condvar.notify_all();
            }
        }
        Err(_) => {
            let _ = reply_tx.send(Err("PDF worker queue is unavailable.".to_string()));
        }
    }

    reply_rx
}

fn begin_document_open_sync(state: &PdfState, doc_id: u32) -> bool {
    if !try_advance_doc_id_for_open(&state.active_doc_id, doc_id) {
        return false;
    }
    state.search_gate.reset_for_doc(doc_id);
    state
        .pending_uploads
        .cleanup_up_to(doc_id.saturating_sub(1));
    true
}

async fn begin_document_open(state: &PdfState, doc_id: u32) -> bool {
    if !begin_document_open_sync(state, doc_id) {
        return false;
    }
    let bg_pool = Arc::clone(&state.bg_pool);
    let prev_doc_id = doc_id.saturating_sub(1);
    let _ = tauri::async_runtime::spawn_blocking(move || {
        bg_pool.clear_active_doc(prev_doc_id);
    })
    .await;
    doc_id == state.active_doc_id.load(Ordering::SeqCst)
}

async fn open_disk_path_in_state(
    state: &PdfState,
    doc_id: u32,
    disk_path: PathBuf,
    temp_guard: Option<Arc<TempFileGuard>>,
) -> Result<PdfOpenInfo, String> {
    let rx = enqueue_open_command(state, doc_id, disk_path.clone(), temp_guard.clone());
    let info = tauri::async_runtime::spawn_blocking(move || {
        rx.recv().unwrap_or_else(|_| Err("PDF worker stopped.".to_string()))
    })
    .await
    .map_err(|err| format!("PDF open task failed: {err}"))??;

    if doc_id == state.active_doc_id.load(Ordering::SeqCst) {
        let bg_pool = Arc::clone(&state.bg_pool);
        let active_doc_id = Arc::clone(&state.active_doc_id);
        let _ = tauri::async_runtime::spawn_blocking(move || {
            if doc_id == active_doc_id.load(Ordering::SeqCst) {
                bg_pool.set_active_doc(doc_id, disk_path, temp_guard);
            }
        })
        .await;
    }
    Ok(info)
}

/// Tries to open a PDF straight from disk if its filename and byte size match a local folder.
/// Returns `Ok(None)` when the frontend should stream raw binary chunks to a temporary file.
#[tauri::command]
pub async fn pdf_open_file(
    state: State<'_, PdfState>,
    doc_id: u32,
    name: String,
    size: u64,
    fingerprint: String,
) -> Result<Option<PdfOpenInfo>, String> {
    if !begin_document_open(&state, doc_id).await {
        return Err("PDF opening was cancelled.".to_string());
    }

    let matched = tauri::async_runtime::spawn_blocking(move || {
        find_matching_file_on_disk(&name, size, "pdf", &fingerprint)
    })
    .await
    .map_err(|err| format!("PDF disk lookup failed: {err}"))?;

    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Err("PDF opening was cancelled.".to_string());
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
    .map_err(|err| format!("PDF upload setup task failed: {err}"))??;

    Ok(None)
}

/// Appends one raw binary file chunk (never JSON byte arrays) to a pending streamed PDF.
#[tauri::command]
pub fn pdf_append_stream_chunk(
    state: State<'_, PdfState>,
    request: Request<'_>,
) -> Result<(), String> {
    let doc_id = request
        .headers()
        .get("x-doc-id")
        .and_then(|val| val.to_str().ok())
        .and_then(|val| val.parse::<u32>().ok())
        .ok_or_else(|| "Missing x-doc-id header on PDF chunk.".to_string())?;

    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(());
    }

    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw binary PDF chunk.".to_string());
    };

    state
        .pending_uploads
        .append_chunk(doc_id, &state.active_doc_id, bytes)
}

/// Flushes a streamed temporary PDF file and opens it in PDFium.
#[tauri::command]
pub async fn pdf_finish_stream_open(
    state: State<'_, PdfState>,
    doc_id: u32,
) -> Result<PdfOpenInfo, String> {
    let pending_uploads = Arc::clone(&state.pending_uploads);
    let active_doc_id = Arc::clone(&state.active_doc_id);
    let (temp_path, temp_guard) = tauri::async_runtime::spawn_blocking(move || {
        pending_uploads.finish_upload(doc_id, &active_doc_id)
    })
    .await
    .map_err(|err| format!("PDF upload finish task failed: {err}"))??;

    open_disk_path_in_state(&state, doc_id, temp_path, Some(temp_guard)).await
}

/// Opens the PDF passed at app startup directly from disk without copying chunks.
#[tauri::command]
pub async fn pdf_open_startup_file(
    state: State<'_, PdfState>,
    startup_state: State<'_, crate::startup::StartupState>,
    doc_id: u32,
) -> Result<PdfOpenInfo, String> {
    let Some(disk_path) = startup_state.get_path() else {
        return Err("No startup PDF file is pending.".to_string());
    };

    if !begin_document_open(&state, doc_id).await {
        return Err("PDF opening was cancelled.".to_string());
    }
    open_disk_path_in_state(&state, doc_id, disk_path, None).await
}

/// Returns the coordinated Rust + WebView2 PDF cache budget and background worker concurrency.
#[tauri::command]
pub fn pdf_get_cache_budget(state: State<'_, PdfState>) -> PdfCacheBudget {
    state.cache_budget
}

/// Renders one page (or a cropped viewport rectangle) and returns a raw binary packet.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pdf_render_page(
    state: State<'_, PdfState>,
    thumb_state: State<'_, crate::thumbnails::ThumbnailState>,
    doc_id: u32,
    job_id: u64,
    page_index: u32,
    css_scale: f32,
    fit_width: Option<f32>,
    fit_height: Option<f32>,
    layout_mode: Option<String>,
    dpr: f32,
    is_foreground: bool,
    force_reload: Option<bool>,
    clip_x0: Option<f32>,
    clip_y0: Option<f32>,
    clip_x1: Option<f32>,
    clip_y1: Option<f32>,
) -> Result<Response, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(Response::new(Vec::new()));
    }

    if is_foreground {
        state.latest_fg_job_id.fetch_max(job_id, Ordering::SeqCst);
    }

    let layout_mode_code = parse_layout_mode(layout_mode.as_deref());
    let force_reload = force_reload.unwrap_or(false);
    let clip = match (clip_x0, clip_y0, clip_x1, clip_y1) {
        (Some(x0), Some(y0), Some(x1), Some(y1)) => Some([x0, y0, x1, y1]),
        _ => None,
    };

    let (fit_lookup_key, doc_fingerprint) = if force_reload {
        let fp = state
            .shared_cache
            .lock()
            .ok()
            .and_then(|mut cache| {
                cache.evict_page(doc_id, page_index);
                cache.fingerprint(doc_id)
            });
        let thumb_prefix = format!("p{page_index}_");
        let thumb_state_bg = thumb_state.inner().clone();
        let disk_cache = Arc::clone(&state.disk_cache);
        let fp_for_bg = fp.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            thumb_state_bg.evict_format_prefix("pdf", doc_id, fp_for_bg.as_deref(), &thumb_prefix);
            if let Some(fp_str) = fp_for_bg {
                disk_cache.evict_page(&fp_str, page_index);
            }
        })
        .await;
        (None, fp)
    } else if clip.is_none() {
        if let (Some(fw), Some(fh)) = (fit_width, fit_height) {
            let fit_key = make_fit_cache_key(page_index, layout_mode_code, fw, fh, dpr);
            let mut fp = None;
            if let Ok(mut cache) = state.shared_cache.lock() {
                if let Some(cached) = cache.get_fit(doc_id, fit_key) {
                    return Ok(Response::new(cached));
                }
                fp = cache.fingerprint(doc_id);
            }
            (Some(fit_key), fp)
        } else {
            (None, None)
        }
    } else {
        (None, None)
    };

    // Fit pages check the persistent compressed SSD cache (for both foreground and background
    // requests) and, on background cache misses, decode in parallel `--pdf-worker` processes.
    if let (Some(fit_key), Some(fw), Some(fh)) = (fit_lookup_key, fit_width, fit_height) {
        let should_run_off_worker =
            doc_fingerprint.is_some() || (!is_foreground && state.bg_pool.is_supported());
        if should_run_off_worker {
            let disk_cache = Arc::clone(&state.disk_cache);
            let bg_pool = Arc::clone(&state.bg_pool);
            let active_doc_id = Arc::clone(&state.active_doc_id);
            let fp = doc_fingerprint.clone();
            let off_worker_res = tauri::async_runtime::spawn_blocking(move || {
                if let Some(ref fp_str) = fp
                    && let Some((packet, is_slow)) = disk_cache.load_fit(fp_str, fit_key)
                {
                    return Ok(Some((packet, is_slow, true)));
                }
                if !is_foreground && bg_pool.is_supported() {
                    return bg_pool
                        .render_fit_page(doc_id, page_index, fw, fh, dpr)
                        .map(|opt| opt.map(|(packet, is_slow)| (packet, is_slow, false)));
                }
                Ok(None)
            })
            .await
            .map_err(|err| format!("PDF cache/worker task failed: {err}"))?;

            match off_worker_res {
                Ok(Some((packet, is_slow, from_disk))) => {
                    if doc_id != active_doc_id.load(Ordering::SeqCst) {
                        return Ok(Response::new(Vec::new()));
                    }
                    let shared_pkt = Arc::new(packet.clone());
                    if let Ok(mut cache) = state.shared_cache.lock() {
                        cache.insert_fit(doc_id, fit_key, Arc::clone(&shared_pkt), is_slow);
                    }
                    if !from_disk
                        && let Some(fp_str) = doc_fingerprint.clone()
                    {
                        state.disk_cache.store_fit(
                            fp_str,
                            fit_key,
                            shared_pkt,
                            is_slow,
                        );
                    }
                    return Ok(Response::new(packet));
                }
                Ok(None) | Err(_) => {
                    if doc_id != active_doc_id.load(Ordering::SeqCst) {
                        return Ok(Response::new(Vec::new()));
                    }
                }
            }
        }
    }

    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    let req = RenderRequest {
        doc_id,
        job_id,
        page_index,
        css_scale,
        fit_width,
        fit_height,
        layout_mode: layout_mode_code,
        dpr,
        is_foreground,
        force_reload,
        clip,
        reply: reply_tx,
    };

    {
        let (lock, condvar) = &*state.queue_pair;
        match lock.lock() {
            Ok(mut queue) => {
                if queue.shutdown {
                    return Ok(Response::new(Vec::new()));
                }
                if is_foreground {
                    enqueue_fg_render(&mut queue, req);
                } else if let Some(prev) = queue.bg_render.replace(req) {
                    let _ = prev.reply.send(Ok(Vec::new()));
                }
                condvar.notify_all();
            }
            Err(_) => return Ok(Response::new(Vec::new())),
        }
    }

    let packet = tauri::async_runtime::spawn_blocking(move || {
        reply_rx.recv().unwrap_or_else(|_| Ok(Vec::new()))
    })
    .await
    .map_err(|err| format!("PDF render task failed: {err}"))??;

    Ok(Response::new(packet))
}

/// Pre-renders a cold Fit page into Rust RAM and the `.pgz` SSD cache using the
/// parallel `--pdf-worker` pool without sending pixel bytes over Tauri IPC.
#[tauri::command]
pub async fn pdf_warm_fit_page(
    state: State<'_, PdfState>,
    doc_id: u32,
    page_index: u32,
    fit_width: f32,
    fit_height: f32,
    layout_mode: Option<String>,
    dpr: f32,
) -> Result<bool, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) || !state.bg_pool.is_supported() {
        return Ok(false);
    }

    let layout_mode_code = parse_layout_mode(layout_mode.as_deref());
    let fit_key = make_fit_cache_key(page_index, layout_mode_code, fit_width, fit_height, dpr);

    let doc_fingerprint = {
        let Ok(cache) = state.shared_cache.lock() else {
            return Ok(false);
        };
        if cache.contains_fit(doc_id, fit_key) {
            return Ok(false);
        }
        cache.fingerprint(doc_id)
    };

    let disk_cache = Arc::clone(&state.disk_cache);
    let bg_pool = Arc::clone(&state.bg_pool);
    let active_doc_id = Arc::clone(&state.active_doc_id);
    let fp = doc_fingerprint.clone();

    let rendered = tauri::async_runtime::spawn_blocking(move || {
        if doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Ok(None);
        }
        if let Some(ref fp_str) = fp
            && disk_cache.has_fit_entry(fp_str, fit_key)
        {
            return Ok(None);
        }
        bg_pool.render_fit_page(doc_id, page_index, fit_width, fit_height, dpr)
    })
    .await
    .map_err(|err| format!("PDF warm worker task failed: {err}"))?;

    match rendered {
        Ok(Some((packet, is_slow))) => {
            if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
                return Ok(false);
            }
            let shared_pkt = Arc::new(packet);
            if let Ok(mut cache) = state.shared_cache.lock() {
                cache.insert_fit(doc_id, fit_key, Arc::clone(&shared_pkt), is_slow);
            }
            if let Some(fp_str) = doc_fingerprint {
                state
                    .disk_cache
                    .store_fit(fp_str, fit_key, shared_pkt, is_slow);
            }
            Ok(true)
        }
        Ok(None) | Err(_) => Ok(false),
    }
}

/// Best-effort background zoom pre-render for the active page via `--pdf-worker`
/// so zooming into Fit->400% hits GPU VRAM immediately without blocking page turns.
#[tauri::command]
pub async fn pdf_prerender_zoom_page(
    state: State<'_, PdfState>,
    doc_id: u32,
    page_index: u32,
    css_scale: f32,
    dpr: f32,
) -> Result<Response, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst)
        || !state.bg_pool.is_supported()
        || !css_scale.is_finite()
        || css_scale <= 0.0
    {
        return Ok(Response::new(Vec::new()));
    }

    let bg_pool = Arc::clone(&state.bg_pool);
    let active_doc_id = Arc::clone(&state.active_doc_id);
    let rendered = tauri::async_runtime::spawn_blocking(move || {
        if doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Ok(None);
        }
        bg_pool.render_zoom_page(doc_id, page_index, css_scale, dpr)
    })
    .await
    .map_err(|err| format!("PDF zoom pre-render worker task failed: {err}"))?;

    match rendered {
        Ok(Some((packet, is_slow))) => {
            if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
                return Ok(Response::new(Vec::new()));
            }
            if is_slow && let Ok(mut cache) = state.shared_cache.lock() {
                cache.mark_slow_page(doc_id, page_index);
            }
            Ok(Response::new(packet))
        }
        Ok(None) | Err(_) => Ok(Response::new(Vec::new())),
    }
}

/// Extracts normalized text span rectangles and link regions on the priority worker.
/// Returns `Ok(None)` if superseded or closed so empty fallback data is never cached.
#[tauri::command]
pub async fn pdf_get_page_metadata(
    state: State<'_, PdfState>,
    doc_id: u32,
    page_index: u32,
) -> Result<Option<PageInteractiveMetadata>, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(None);
    }

    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    let req = MetadataRequest {
        doc_id,
        page_index,
        reply: reply_tx,
    };

    {
        let (lock, condvar) = &*state.queue_pair;
        match lock.lock() {
            Ok(mut queue) => {
                if queue.shutdown {
                    return Ok(None);
                }
                enqueue_metadata_request(&mut queue, req);
                condvar.notify_all();
            }
            Err(_) => return Ok(None),
        }
    }

    tauri::async_runtime::spawn_blocking(move || reply_rx.recv().unwrap_or(Ok(None)))
        .await
        .map_err(|err| format!("PDF metadata task failed: {err}"))?
}

/// Extracts bounded document outline bookmarks for the active PDF.
/// Returns `Ok(None)` if `doc_id` is stale or closed.
#[tauri::command]
pub async fn pdf_get_toc(
    state: State<'_, PdfState>,
    doc_id: u32,
) -> Result<Option<Vec<PdfTocItem>>, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(None);
    }

    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    let req = TocRequest {
        doc_id,
        reply: reply_tx,
    };

    {
        let (lock, condvar) = &*state.queue_pair;
        match lock.lock() {
            Ok(mut queue) => {
                if queue.shutdown || doc_id != state.active_doc_id.load(Ordering::SeqCst) {
                    return Ok(None);
                }
                if let Some(prev) = queue.pending_toc.take() {
                    let _ = prev.reply.send(Ok(None));
                }
                queue.pending_toc = Some(req);
                condvar.notify_all();
            }
            Err(_) => return Ok(None),
        }
    }

    tauri::async_runtime::spawn_blocking(move || reply_rx.recv().unwrap_or(Ok(None)))
        .await
        .map_err(|err| format!("PDF TOC task failed: {err}"))?
}

/// Searches text across all pages of the active PDF off the UI thread.
/// Returns `Ok(None)` if cancelled or superseded by a newer `search_id` or `doc_id`.
#[tauri::command]
pub async fn pdf_search_text(
    state: State<'_, PdfState>,
    doc_id: u32,
    search_id: u64,
    query: String,
    max_matches: Option<u32>,
) -> Result<Option<PdfSearchResult>, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(None);
    }

    if !state.search_gate.start_search(doc_id, search_id) {
        return Ok(None);
    }

    let Some(norm_query) = normalize_pdf_search_query(&query, MAX_PDF_SEARCH_QUERY_CHARS) else {
        return Ok(Some(PdfSearchResult {
            matches: Vec::new(),
            truncated: false,
        }));
    };
    let capped_max = clamp_pdf_search_max_matches(max_matches);

    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    let req = SearchRequest {
        doc_id,
        search_id,
        query: norm_query,
        max_matches: capped_max,
        reply: reply_tx,
    };

    {
        let (lock, condvar) = &*state.queue_pair;
        match lock.lock() {
            Ok(mut queue) => {
                if queue.shutdown
                    || doc_id != state.active_doc_id.load(Ordering::SeqCst)
                    || state.search_gate.is_cancelled(doc_id, search_id)
                {
                    return Ok(None);
                }
                if let Some(prev) = queue.pending_search.take() {
                    let _ = prev.reply.send(Ok(None));
                }
                queue.pending_search = Some(req);
                condvar.notify_all();
            }
            Err(_) => return Ok(None),
        }
    }

    tauri::async_runtime::spawn_blocking(move || reply_rx.recv().unwrap_or(Ok(None)))
        .await
        .map_err(|err| format!("PDF search task failed: {err}"))?
}

fn cancel_pdf_search_sync(state: &PdfState, doc_id: u32, search_id: u64) {
    state.search_gate.cancel_up_to(doc_id, search_id);
    let (lock, condvar) = &*state.queue_pair;
    if let Ok(mut queue) = lock.lock()
        && queue
            .pending_search
            .as_ref()
            .is_some_and(|req| req.doc_id <= doc_id && req.search_id <= search_id)
        && let Some(prev) = queue.pending_search.take()
    {
        let _ = prev.reply.send(Ok(None));
        condvar.notify_all();
    }
}

/// Cancels any queued or in-progress PDF text search up to `search_id`.
#[tauri::command]
pub fn pdf_cancel_search(state: State<'_, PdfState>, doc_id: u32, search_id: u64) {
    cancel_pdf_search_sync(&state, doc_id, search_id);
}

/// Extracts one embedded PDF image object (or its cropped page fallback) as `[width_le, height_le, rgba...]`.
#[tauri::command]
pub async fn pdf_extract_page_image(
    state: State<'_, PdfState>,
    doc_id: u32,
    page_index: u32,
    object_index: u32,
) -> Result<Response, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(Response::new(Vec::new()));
    }

    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    let req = ImageExtractRequest {
        doc_id,
        page_index,
        object_index,
        reply: reply_tx,
    };

    {
        let (lock, condvar) = &*state.queue_pair;
        match lock.lock() {
            Ok(mut queue) => {
                if queue.shutdown || doc_id != state.active_doc_id.load(Ordering::SeqCst) {
                    return Ok(Response::new(Vec::new()));
                }
                if let Some(prev) = queue.pending_image_extract.take() {
                    let _ = prev.reply.send(Ok(Vec::new()));
                }
                queue.pending_image_extract = Some(req);
                condvar.notify_all();
            }
            Err(_) => return Ok(Response::new(Vec::new())),
        }
    }

    let bytes = tauri::async_runtime::spawn_blocking(move || reply_rx.recv().unwrap_or(Ok(Vec::new())))
        .await
        .map_err(|err| format!("PDF image extraction task failed: {err}"))??;
    Ok(Response::new(bytes))
}

/// Generates or returns a cached low-res JPEG thumbnail for one PDF page without blocking
/// foreground turns or bloating `open_pages`.
#[tauri::command]
pub async fn pdf_render_thumbnail(
    state: State<'_, PdfState>,
    thumb_state: State<'_, crate::thumbnails::ThumbnailState>,
    doc_id: u32,
    page_index: u32,
    max_dim: Option<u32>,
) -> Result<Response, String> {
    if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(Response::new(Vec::new()));
    }

    let cap = crate::thumbnails::clamp_thumb_max_dim(
        max_dim.unwrap_or(crate::thumbnails::DEFAULT_THUMB_MAX_DIM),
    );
    let fp = state
        .shared_cache
        .lock()
        .ok()
        .and_then(|cache| cache.fingerprint(doc_id));
    let ram_key = format!("p{page_index}_m{cap}");
    let disk_name = format!("{ram_key}.jpg");

    if let Some(cached) = thumb_state.get_cached("pdf", doc_id, &ram_key, fp.as_deref(), &disk_name)
    {
        return Ok(Response::new(cached));
    }

    let cached_fit_pkt = state
        .shared_cache
        .lock()
        .ok()
        .and_then(|cache| cache.get_any_fit_for_page(doc_id, page_index));

    let decode_gate = thumb_state.decode_gate();
    if let Some(pkt) = cached_fit_pkt {
        let active_doc_id = Arc::clone(&state.active_doc_id);
        let jpeg = tauri::async_runtime::spawn_blocking(move || {
            let _permit = decode_gate.acquire()?;
            if doc_id != active_doc_id.load(Ordering::SeqCst) {
                return Ok(Vec::new());
            }
            packet_to_thumb_jpeg(&pkt, cap)
        })
        .await
        .map_err(|err| format!("PDF thumbnail downscale task failed: {err}"))??;

        if !jpeg.is_empty() && doc_id == state.active_doc_id.load(Ordering::SeqCst) {
            thumb_state.store_cached("pdf", doc_id, ram_key, fp, disk_name, jpeg.clone());
            return Ok(Response::new(jpeg));
        }
        return Ok(Response::new(Vec::new()));
    }

    let disk_cache = Arc::clone(&state.disk_cache);
    let bg_pool = Arc::clone(&state.bg_pool);
    let active_doc_id = Arc::clone(&state.active_doc_id);
    let fp_clone = fp.clone();

    let off_worker_jpeg = tauri::async_runtime::spawn_blocking(move || {
        let _permit = decode_gate.acquire()?;
        if doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Ok(None);
        }
        if let Some(ref fp_str) = fp_clone
            && let Some(pkt) = disk_cache.load_any_fit_for_page(fp_str, page_index)
        {
            return packet_to_thumb_jpeg(&pkt, cap).map(Some);
        }
        if bg_pool.is_supported() {
            return bg_pool.render_thumb_page(doc_id, page_index, cap);
        }
        Ok(None)
    })
    .await
    .map_err(|err| format!("PDF thumbnail worker task failed: {err}"))?;

    match off_worker_jpeg {
        Ok(Some(jpeg)) if !jpeg.is_empty() => {
            if doc_id == state.active_doc_id.load(Ordering::SeqCst) {
                thumb_state.store_cached("pdf", doc_id, ram_key, fp, disk_name, jpeg.clone());
                return Ok(Response::new(jpeg));
            }
            return Ok(Response::new(Vec::new()));
        }
        Ok(_) | Err(_) => {
            if doc_id != state.active_doc_id.load(Ordering::SeqCst) {
                return Ok(Response::new(Vec::new()));
            }
        }
    }

    // Fallback when `--pdf-worker` helper spawning is unavailable (e.g. dev/test or non-bundle):
    // queue at lowest priority on the main PDFium thread without retaining `open_pages`.
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    let req = ThumbRequest {
        doc_id,
        page_index,
        max_dim: cap,
        reply: reply_tx,
    };
    {
        let (lock, condvar) = &*state.queue_pair;
        match lock.lock() {
            Ok(mut queue) => {
                if queue.shutdown || doc_id != state.active_doc_id.load(Ordering::SeqCst) {
                    return Ok(Response::new(Vec::new()));
                }
                while queue.pending_thumbs.len() >= 12 {
                    if let Some(stale) = queue.pending_thumbs.pop_front() {
                        let _ = stale.reply.send(Ok(Vec::new()));
                    }
                }
                queue.pending_thumbs.push_back(req);
                condvar.notify_all();
            }
            Err(_) => return Ok(Response::new(Vec::new())),
        }
    }

    let jpeg = tauri::async_runtime::spawn_blocking(move || reply_rx.recv().unwrap_or(Ok(Vec::new())))
        .await
        .map_err(|err| format!("PDF thumbnail fallback task failed: {err}"))??;

    if jpeg.is_empty() || doc_id != state.active_doc_id.load(Ordering::SeqCst) {
        return Ok(Response::new(Vec::new()));
    }
    thumb_state.store_cached("pdf", doc_id, ram_key, fp, disk_name, jpeg.clone());
    Ok(Response::new(jpeg))
}

fn record_pending_close(queue: &mut WorkerQueue, doc_id: u32) {
    clear_queue_requests_up_to(queue, doc_id);
    let next_close = queue
        .pending_close_doc_id
        .map_or(doc_id, |prev| prev.max(doc_id));
    queue.pending_close_doc_id = Some(next_close);
}

fn close_pdf_state_sync(state: &PdfState, doc_id: u32) -> bool {
    if !try_advance_doc_id_for_close(&state.active_doc_id, doc_id) {
        return false;
    }

    state.pending_uploads.cleanup_up_to(doc_id);
    if let Ok(mut cache) = state.shared_cache.lock() {
        cache.close_doc(doc_id);
    }

    let (lock, condvar) = &*state.queue_pair;
    if let Ok(mut queue) = lock.lock() {
        record_pending_close(&mut queue, doc_id);
        condvar.notify_all();
    }

    true
}

/// Closes the active PDF document and removes any temporary streamed file.
#[tauri::command]
pub async fn pdf_close(
    state: State<'_, PdfState>,
    thumb_state: State<'_, crate::thumbnails::ThumbnailState>,
    doc_id: u32,
) -> Result<(), String> {
    if !close_pdf_state_sync(&state, doc_id) {
        thumb_state.clear_format_doc("pdf", doc_id);
        return Ok(());
    }
    thumb_state.clear_format_doc("pdf", doc_id);

    let bg_pool = Arc::clone(&state.bg_pool);
    let _ = tauri::async_runtime::spawn_blocking(move || {
        bg_pool.clear_active_doc(doc_id);
    })
    .await;

    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::fs;

    // PDFium bindings are process-global single-threaded, so serialize unit tests that bind PDFium.
    pub(crate) static TEST_PDFIUM_LOCK: Mutex<()> = Mutex::new(());

    fn decode_packet_header(packet: &[u8]) -> (u32, u32, u32, u32, u32, u32, &[u8]) {
        assert!(packet.len() >= HEADER_SIZE_BYTES);
        let width = u32::from_le_bytes(packet[0..4].try_into().unwrap());
        let height = u32::from_le_bytes(packet[4..8].try_into().unwrap());
        let full_w = u32::from_le_bytes(packet[8..12].try_into().unwrap());
        let full_h = u32::from_le_bytes(packet[12..16].try_into().unwrap());
        let px0 = u32::from_le_bytes(packet[28..32].try_into().unwrap());
        let py0 = u32::from_le_bytes(packet[32..36].try_into().unwrap());
        (width, height, full_w, full_h, px0, py0, &packet[HEADER_SIZE_BYTES..])
    }

    fn find_sample_pdf() -> Option<PathBuf> {
        crate::book_io::find_sample_test_file("SETSUHA_TEST_PDF", "pdf", 10 * 1024 * 1024)
    }

    #[test]
    #[ignore = "opens large PDF in test-files/; run with cargo test -- --ignored"]
    fn viewport_patch_matches_full_render_and_metadata_works() {
        let _pdfium_guard = TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let Some(sample_pdf) = find_sample_pdf() else {
            return;
        };

        let started = Instant::now();
        let (fw, fh, full_packet, p_fw, p_fh, pw, ph, px0, py0, patch_packet, meta) = {
            let pdfium = bind_pdfium().expect("pdfium.dll must load in test");
            let doc = pdfium
                .load_pdf_from_file(&sample_pdf, None)
                .expect("open 556 MB test PDF");
            let page = doc.pages().get(5).expect("load page 6");

            let (dummy_tx, _dummy_rx) = mpsc::sync_channel(1);
            let full_req = RenderRequest {
                doc_id: 1,
                job_id: 1,
                page_index: 5,
                css_scale: 1.5,
                fit_width: None,
                fit_height: None,
                layout_mode: FIT_LAYOUT_SINGLE,
                dpr: 1.0,
                is_foreground: true,
                force_reload: false,
                clip: None,
                reply: dummy_tx,
            };
            let full_packet = render_page_to_packet(&page, &full_req).expect("full render");
            let (fw, fh, _, _, _, _, _) = decode_packet_header(&full_packet);

            let (dummy_tx2, _dummy_rx2) = mpsc::sync_channel(1);
            let patch_req = RenderRequest {
                doc_id: 1,
                job_id: 2,
                page_index: 5,
                css_scale: 1.5,
                fit_width: None,
                fit_height: None,
                layout_mode: FIT_LAYOUT_SINGLE,
                dpr: 1.0,
                is_foreground: true,
                force_reload: false,
                clip: Some([0.2, 0.25, 0.7, 0.75]),
                reply: dummy_tx2,
            };
            let patch_packet = render_page_to_packet(&page, &patch_req).expect("patch render");
            let (pw, ph, p_fw, p_fh, px0, py0, _) = decode_packet_header(&patch_packet);
            let meta = extract_page_metadata(&page, 5);
            (
                fw,
                fh,
                full_packet,
                p_fw,
                p_fh,
                pw,
                ph,
                px0,
                py0,
                patch_packet,
                meta,
            )
        };
        let elapsed = started.elapsed();

        let full_rgba = &full_packet[HEADER_SIZE_BYTES..];
        let patch_rgba = &patch_packet[HEADER_SIZE_BYTES..];

        assert_eq!((p_fw, p_fh), (fw, fh));
        assert!(pw > 0 && ph > 0);

        // Compare rendered interior pixels against the full render.
        // PDFium's progressive bitmap resampler crops embedded raster images to the
        // target bitmap's clip boundary, which slightly alters bilinear/bicubic weights
        // within a few pixels of x=0/y=0; outside that thin clip edge, pixels match exactly.
        let mut interior_mismatches = 0usize;
        for y in 0..ph as usize {
            for x in 0..pw as usize {
                let edge_dist = x
                    .min(y)
                    .min((pw as usize - 1).saturating_sub(x))
                    .min((ph as usize - 1).saturating_sub(y));
                if edge_dist < 8 {
                    continue;
                }
                let fx = px0 as usize + x;
                let fy = py0 as usize + y;
                let p_off = (y * pw as usize + x) * 4;
                let f_off = (fy * fw as usize + fx) * 4;
                let max_diff = patch_rgba[p_off..p_off + 3]
                    .iter()
                    .zip(&full_rgba[f_off..f_off + 3])
                    .map(|(a, b)| a.abs_diff(*b))
                    .max()
                    .unwrap_or(0);
                if max_diff > 2 {
                    interior_mismatches += 1;
                }
            }
        }

        assert_eq!(
            interior_mismatches, 0,
            "viewport patch had {interior_mismatches} interior pixel mismatches against full render"
        );

        assert!(
            !meta.spans.is_empty(),
            "expected extracted text spans on page 6"
        );
        let limit_ms = if cfg!(debug_assertions) { 5_000 } else { 1_500 };
        assert!(
            elapsed < Duration::from_millis(limit_ms),
            "expected full+patch+metadata check under {limit_ms} ms, took {elapsed:?}"
        );
    }

    #[test]
    #[ignore = "opens large PDF in test-files/; run with cargo test -- --ignored"]
    fn priority_worker_renders_and_extracts_metadata() {
        let _pdfium_guard = TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let Some(sample_pdf) = find_sample_pdf() else {
            return;
        };

        let started = Instant::now();
        let state = PdfState::new();
        let doc_id = 1u32;
        state.active_doc_id.store(doc_id, Ordering::SeqCst);

        let open_rx = enqueue_open_command(&state, doc_id, sample_pdf, None);
        let open_info = open_rx
            .recv()
            .expect("worker replied to open")
            .expect("open succeeded");
        assert!(open_info.page_count >= 10);

        let (fg_tx, fg_rx) = mpsc::sync_channel(1);
        let (bg_tx, bg_rx) = mpsc::sync_channel(1);
        let (meta_tx, meta_rx) = mpsc::sync_channel(1);

        state.latest_fg_job_id.store(100, Ordering::SeqCst);
        {
            let (lock, condvar) = &*state.queue_pair;
            let mut queue = lock.lock().unwrap();
            enqueue_fg_render(
                &mut queue,
                RenderRequest {
                    doc_id,
                    job_id: 100,
                    page_index: 5,
                    css_scale: 1.0,
                    fit_width: Some(800.0),
                    fit_height: Some(600.0),
                    layout_mode: FIT_LAYOUT_SINGLE,
                    dpr: 1.0,
                    is_foreground: true,
                    force_reload: false,
                    clip: None,
                    reply: fg_tx,
                },
            );
            queue.bg_render = Some(RenderRequest {
                doc_id,
                job_id: 101,
                page_index: 6,
                css_scale: 1.0,
                fit_width: Some(800.0),
                fit_height: Some(600.0),
                layout_mode: FIT_LAYOUT_SINGLE,
                dpr: 1.0,
                is_foreground: false,
                force_reload: false,
                clip: None,
                reply: bg_tx,
            });
            enqueue_metadata_request(
                &mut queue,
                MetadataRequest {
                    doc_id,
                    page_index: 5,
                    reply: meta_tx,
                },
            );
            condvar.notify_all();
        }

        let fg_bytes = fg_rx.recv().unwrap().expect("fg render ok");
        let bg_bytes = bg_rx.recv().unwrap().expect("bg render ok");
        let meta = meta_rx
            .recv()
            .unwrap()
            .expect("metadata ok")
            .expect("metadata present");

        assert!(fg_bytes.len() > HEADER_SIZE_BYTES);
        assert!(bg_bytes.len() > HEADER_SIZE_BYTES);
        assert_eq!(meta.page_index, 5);
        assert!(!meta.spans.is_empty());

        let elapsed = started.elapsed();
        pdf_close_internal(&state, doc_id);
        let limit_ms = if cfg!(debug_assertions) { 5_000 } else { 1_500 };
        assert!(
            elapsed < Duration::from_millis(limit_ms),
            "expected priority worker open+render+metadata under {limit_ms} ms, took {elapsed:?}"
        );
    }

    #[test]
    #[ignore = "opens large PDF in test-files/; run with cargo test -- --ignored"]
    fn master_bitmap_and_fit_cache_accelerate_repeat_renders() {
        let _pdfium_guard = TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let Some(sample_pdf) = find_sample_pdf() else {
            return;
        };

        let pdfium = bind_pdfium().expect("pdfium.dll must load in test");
        let result: Result<(), String> = {
            let doc = pdfium
                .load_pdf_from_file(&sample_pdf, None)
                .expect("open 556 MB test PDF");

            let mut active = ActiveDoc {
                doc: Some(doc),
                doc_id: 1,
                ..ActiveDoc::default()
            };
            active
                .shared_cache
                .lock()
                .unwrap()
                .reset_for_doc_with_fingerprint(1, None);

        let make_req = |job_id: u64,
                        css_scale: f32,
                        fit_width: Option<f32>,
                        fit_height: Option<f32>,
                        clip: Option<[f32; 4]>,
                        force_reload: bool| {
            let (tx, _rx) = mpsc::sync_channel(1);
            RenderRequest {
                doc_id: 1,
                job_id,
                page_index: 5,
                css_scale,
                fit_width,
                fit_height,
                layout_mode: FIT_LAYOUT_SINGLE,
                dpr: 1.0,
                is_foreground: true,
                force_reload,
                clip,
                reply: tx,
            }
        };

        // Always close the PDF document before asserting so test assertions cannot
        // unwind while `PdfiumThreadMarshall`'s mutex guard is live.
            let inner: Result<(), String> = (|| {
            // 1. Fit render populates Rust shared fit_packets cache and slow_pages marker.
            let fit_req = make_req(1, 1.0, Some(800.0), Some(600.0), None, false);
            let fit_pkt_1 = render_page_with_cache(&mut active, &fit_req, 5)?;
            if active.shared_cache.lock().unwrap().fit_packets.len() != 1 {
                return Err("expected 1 cached fit packet".to_string());
            }

            // 2. Second identical Fit render hits Rust fit_packets cache in milliseconds.
            let fast_hit_limit_ms = if cfg!(debug_assertions) { 200 } else { 50 };
            let fit_hit_start = Instant::now();
            let fit_pkt_2 = render_page_with_cache(&mut active, &fit_req, 5)?;
            if fit_hit_start.elapsed() >= Duration::from_millis(fast_hit_limit_ms) {
                return Err(format!(
                    "expected cached Fit hit under {fast_hit_limit_ms} ms, took {:?}",
                    fit_hit_start.elapsed()
                ));
            }
            if fit_pkt_1.len() != fit_pkt_2.len() {
                return Err("fit packet lengths differed".to_string());
            }

            // 3. First moderate zoom (2.0x) renders exact requested size directly (no 36 MP spike)
            //    and caches that bitmap in master_bitmaps for fast zooming back down.
            let zoom_req = make_req(2, 2.0, None, None, None, false);
            let zoom_pkt = render_page_with_cache(&mut active, &zoom_req, 5)?;
            if zoom_pkt.len() <= HEADER_SIZE_BYTES || active.master_bitmaps.len() != 1 {
                return Err("expected 2.0x render to store 1 master bitmap".to_string());
            }

            // 4a. Zooming within cached master resolution (1.5x) resamples without PDFium decode.
            let resample_start = Instant::now();
            let down_req = make_req(3, 1.5, None, None, None, false);
            let down_pkt = render_page_with_cache(&mut active, &down_req, 5)?;
            if down_pkt.len() <= HEADER_SIZE_BYTES
                || resample_start.elapsed() >= Duration::from_millis(fast_hit_limit_ms)
            {
                return Err(format!(
                    "expected down-zoom resampling under {fast_hit_limit_ms} ms, took {:?}",
                    resample_start.elapsed()
                ));
            }

            // 4b. Clipped extreme-zoom patch builds the 36 MP master once on first clip,
            //     then follow-up pan clips resample cleanly under 120 ms without re-decoding.
            let first_patch_req = make_req(4, 3.0, None, None, Some([0.2, 0.2, 0.7, 0.7]), false);
            let _ = render_page_with_cache(&mut active, &first_patch_req, 5)?;
            let pan_start = Instant::now();
            let patch_req = make_req(5, 3.0, None, None, Some([0.25, 0.25, 0.75, 0.75]), false);
            let patch_pkt = render_page_with_cache(&mut active, &patch_req, 5)?;
            let (pw, ph, _, _, _, _, patch_rgba) = decode_packet_header(&patch_pkt);
            if pw == 0 || ph == 0 || patch_rgba.len() != (pw as usize) * (ph as usize) * 4 {
                return Err("unexpected patch packet dimensions".to_string());
            }
            if pan_start.elapsed() >= Duration::from_millis(120) {
                return Err(format!(
                    "expected master-bitmap pan resampling under 120 ms, took {:?}",
                    pan_start.elapsed()
                ));
            }

            // 5. Smaller cached master bitmaps (e.g. 200%) upgrade cleanly for 400% zoom.
            active.master_bitmaps.clear();
            active.shared_cache.lock().unwrap().mark_slow_page(1, 5);
            active.master_bitmaps.push_back(MasterPageBitmap {
                page_index: 5,
                width: 1134,
                height: 1417,
                page_dims: PageDimensions {
                    width: 566.929,
                    height: 708.661,
                },
                rgba: vec![255; 1134 * 1417 * 4],
            });
            let (fit_w, fit_h, _, _, _, _, _) = decode_packet_header(&fit_pkt_1);
            let high_tier_req = make_req(6, 4.0, None, None, None, false);
            let high_tier_pkt = render_page_with_cache(&mut active, &high_tier_req, 5)?;
            let (hw, hh, _, _, _, _, _) = decode_packet_header(&high_tier_pkt);
            let upgraded_w = active
                .master_bitmaps
                .back()
                .ok_or_else(|| "missing upgraded master".to_string())?
                .width;
            if hw <= fit_w || hh <= fit_h || upgraded_w < hw {
                return Err(format!(
                    "unexpected upgraded 400% dimensions ({hw}x{hh} vs fit {fit_w}x{fit_h}, master w={upgraded_w})"
                ));
            }

            // 6. Force reload clears cached page state and re-renders cleanly.
            let reload_req = make_req(7, 1.0, Some(800.0), Some(600.0), None, true);
            let reload_pkt = render_page_with_cache(&mut active, &reload_req, 5)?;
            if reload_pkt.len() != fit_pkt_1.len() {
                return Err("force reload fit packet length differed".to_string());
            }

            Ok(())
        })();

            close_active_doc(&mut active);
            inner
        };
        drop(pdfium);
        result.unwrap();
    }

    #[test]
    #[ignore = "opens large PDF in test-files/; run with cargo test -- --ignored"]
    fn disk_cache_persists_real_pdf_fit_render_across_sessions() {
        let _pdfium_guard = TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let Some(sample_pdf) = find_sample_pdf() else {
            return;
        };

        let cache_dir = std::env::temp_dir().join(format!(
            "setsuha-pdf-persist-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&cache_dir);

        let fit_key = make_fit_cache_key(5, FIT_LAYOUT_SINGLE, 1020.0, 570.0, 1.5);
        let first_bytes: Vec<u8>;
        let fp: String;

        {
            let state1 = PdfState::with_cache_dir(Some(cache_dir.clone()));
            let doc_id = 1u32;
            state1.active_doc_id.store(doc_id, Ordering::SeqCst);
            let open_rx = enqueue_open_command(&state1, doc_id, sample_pdf.clone(), None);
            let _ = open_rx.recv().unwrap().unwrap();
            fp = state1
                .shared_cache
                .lock()
                .unwrap()
                .fingerprint(doc_id)
                .expect("fingerprint computed on open");

            let (tx, rx) = mpsc::sync_channel(1);
            state1.latest_fg_job_id.store(1, Ordering::SeqCst);
            {
                let (lock, condvar) = &*state1.queue_pair;
                let mut queue = lock.lock().unwrap();
                enqueue_fg_render(
                    &mut queue,
                    RenderRequest {
                        doc_id,
                        job_id: 1,
                        page_index: 5,
                        css_scale: 1.0,
                        fit_width: Some(1020.0),
                        fit_height: Some(570.0),
                        layout_mode: FIT_LAYOUT_SINGLE,
                        dpr: 1.5,
                        is_foreground: true,
                        force_reload: false,
                        clip: None,
                        reply: tx,
                    },
                );
                condvar.notify_all();
            }
            first_bytes = rx.recv().unwrap().unwrap();
            pdf_close_internal(&state1, doc_id);
        } // Dropping `state1` flushes the async writer thread to disk cleanly.

        let state2 = PdfState::with_cache_dir(Some(cache_dir.clone()));
        let t_hit = Instant::now();
        let (cached_bytes, is_slow) = state2
            .disk_cache
            .load_fit(&fp, fit_key)
            .expect("second session hits compressed .pgz cache");
        let elapsed = t_hit.elapsed();
        drop(state2);

        let _ = fs::remove_dir_all(&cache_dir);
        assert_eq!(cached_bytes, first_bytes);
        assert!(is_slow);
        assert!(
            elapsed < Duration::from_millis(80),
            "expected SSD .pgz hit under 80 ms, took {elapsed:?}"
        );
    }

    #[test]
    fn cache_budget_scales_across_ram_tiers_and_enforces_caps() {
        let low = compute_pdf_cache_budget(Some(8 * 1024 * 1024 * 1024), 4);
        assert_eq!(
            low.rust_fit_cache_bytes + low.rust_master_cache_bytes,
            192 * 1024 * 1024
        );
        assert_eq!(low.webview_total_cache_bytes, 192 * 1024 * 1024);
        assert_eq!(low.webview_max_single_page_pixels, 24_000_000);
        assert!(low.webview_zoom_cache_bytes >= (low.webview_max_single_page_pixels as usize) * 4);
        assert_eq!(low.rust_max_master_bitmaps, 1);

        let mid = compute_pdf_cache_budget(Some(16 * 1024 * 1024 * 1024), 4);
        assert_eq!(
            mid.rust_fit_cache_bytes + mid.rust_master_cache_bytes,
            256 * 1024 * 1024
        );
        assert_eq!(mid.webview_total_cache_bytes, 320 * 1024 * 1024);
        assert_eq!(mid.webview_max_single_page_pixels, 36_000_000);
        assert!(mid.webview_zoom_cache_bytes >= (mid.webview_max_single_page_pixels as usize) * 4);
        assert_eq!(mid.rust_max_master_bitmaps, 2);
        assert_eq!(
            compute_pdf_cache_budget(None, 4).webview_total_cache_bytes,
            320 * 1024 * 1024
        );

        let high = compute_pdf_cache_budget(Some(32 * 1024 * 1024 * 1024), 6);
        assert_eq!(
            high.rust_fit_cache_bytes + high.rust_master_cache_bytes,
            384 * 1024 * 1024
        );
        assert_eq!(high.webview_total_cache_bytes, 512 * 1024 * 1024);
        assert_eq!(high.webview_max_single_page_pixels, 36_000_000);
        assert!(high.webview_zoom_cache_bytes >= (high.webview_max_single_page_pixels as usize) * 4);
        assert_eq!(high.rust_max_master_bitmaps, 2);

        // SharedDocCache enforces byte budget with LRU eviction.
        let mut fit_cache = SharedDocCache::with_max_bytes(1024);
        fit_cache.reset_for_doc_with_fingerprint(1, None);
        for page in 0..3u32 {
            let key = make_fit_cache_key(page, FIT_LAYOUT_SINGLE, 800.0, 600.0, 1.0);
            fit_cache.insert_fit(1, key, Arc::new(vec![page as u8; 400]), false);
        }
        assert!(fit_cache.fit_cache_bytes <= 1024);
        assert_eq!(fit_cache.fit_cache_bytes, 800);
        assert!(fit_cache
            .get_fit(
                1,
                make_fit_cache_key(0, FIT_LAYOUT_SINGLE, 800.0, 600.0, 1.0)
            )
            .is_none());
        assert!(fit_cache
            .get_fit(
                1,
                make_fit_cache_key(1, FIT_LAYOUT_SINGLE, 800.0, 600.0, 1.0)
            )
            .is_some());
        assert!(fit_cache
            .get_fit(
                1,
                make_fit_cache_key(2, FIT_LAYOUT_SINGLE, 800.0, 600.0, 1.0)
            )
            .is_some());

        // MasterPageBitmap cache enforces both bitmap count and byte caps.
        let mut active = ActiveDoc::with_caches(
            Arc::new(Mutex::new(SharedDocCache::with_max_bytes(1024))),
            Arc::new(PdfDiskCache::new(None)),
            2,
            1000,
        );
        for page in 0..3u32 {
            store_master_bitmap(
                &mut active,
                MasterPageBitmap {
                    page_index: page,
                    width: 10,
                    height: 10,
                    page_dims: PageDimensions {
                        width: 100.0,
                        height: 100.0,
                    },
                    rgba: vec![page as u8; 400],
                },
            );
        }
        assert_eq!(active.master_bitmaps.len(), 2);
        let master_bytes: usize = active.master_bitmaps.iter().map(|m| m.rgba.len()).sum();
        assert_eq!(master_bytes, 800);

        store_master_bitmap(
            &mut active,
            MasterPageBitmap {
                page_index: 3,
                width: 10,
                height: 10,
                page_dims: PageDimensions {
                    width: 100.0,
                    height: 100.0,
                },
                rgba: vec![3; 700],
            },
        );
        assert_eq!(active.master_bitmaps.len(), 1);
        assert_eq!(active.master_bitmaps[0].page_index, 3);

        // Giant uncapped 400% full-page renders skip cloning into master_bitmaps, while moderate zooms fit.
        assert!(should_cache_full_render_as_master(
            7_200_000,
            7_200_000 * 4,
            2,
            256 * 1024 * 1024,
        ));
        assert!(!should_cache_full_render_as_master(
            499_999,
            499_999 * 4,
            2,
            256 * 1024 * 1024,
        ));
        assert!(!should_cache_full_render_as_master(
            51_460_000,
            51_460_000 * 4,
            2,
            256 * 1024 * 1024,
        ));
        assert!(!should_cache_full_render_as_master(
            20_000_000,
            80_000_000,
            2,
            64 * 1024 * 1024,
        ));
        assert!(!should_cache_full_render_as_master(
            7_200_000,
            7_200_000 * 4,
            0,
            256 * 1024 * 1024,
        ));
    }

    struct TestFitRender {
        job_id: u64,
        page_index: u32,
        layout_mode: u8,
        fw: f32,
        fh: f32,
        dpr: f32,
    }

    fn render_fit_through_caches(
        state: &PdfState,
        doc_id: u32,
        req: TestFitRender,
    ) -> (Vec<u8>, &'static str) {
        let fit_key = make_fit_cache_key(req.page_index, req.layout_mode, req.fw, req.fh, req.dpr);
        let fp = {
            let mut cache = state.shared_cache.lock().unwrap();
            if let Some(pkt) = cache.get_fit(doc_id, fit_key) {
                return (pkt, "ram");
            }
            cache.fingerprint(doc_id)
        };

        if let Some(ref fp_str) = fp
            && let Some((pkt, is_slow)) = state.disk_cache.load_fit(fp_str, fit_key)
        {
            state
                .shared_cache
                .lock()
                .unwrap()
                .insert_fit(doc_id, fit_key, Arc::new(pkt.clone()), is_slow);
            return (pkt, "ssd");
        }

        let (tx, rx) = mpsc::sync_channel(1);
        state.latest_fg_job_id.fetch_max(req.job_id, Ordering::SeqCst);
        {
            let (lock, condvar) = &*state.queue_pair;
            let mut queue = lock.lock().unwrap();
            enqueue_fg_render(
                &mut queue,
                RenderRequest {
                    doc_id,
                    job_id: req.job_id,
                    page_index: req.page_index,
                    css_scale: 1.0,
                    fit_width: Some(req.fw),
                    fit_height: Some(req.fh),
                    layout_mode: req.layout_mode,
                    dpr: req.dpr,
                    is_foreground: true,
                    force_reload: false,
                    clip: None,
                    reply: tx,
                },
            );
            condvar.notify_all();
        }
        let pkt = rx.recv().unwrap().unwrap();
        (pkt, "pdfium")
    }

    #[test]
    fn shared_fit_cache_replaces_mode_without_doubling_ram_and_prevents_collision() {
        let mut cache = SharedDocCache::with_max_bytes(4096);
        cache.reset_for_doc_with_fingerprint(1, None);

        let single_key = make_fit_cache_key(3, FIT_LAYOUT_SINGLE, 800.0, 600.0, 1.5);
        let spread_key = make_fit_cache_key(3, FIT_LAYOUT_SPREAD, 800.0, 600.0, 1.5);
        assert_ne!(single_key, spread_key);

        cache.insert_fit(1, single_key, Arc::new(vec![11; 500]), false);
        assert_eq!(cache.fit_cache_bytes, 500);
        assert_eq!(cache.fit_packets.len(), 1);
        assert!(cache.get_fit(1, spread_key).is_none());

        // Switching mode for the same page replaces the RAM entry instead of doubling RAM.
        cache.insert_fit(1, spread_key, Arc::new(vec![22; 450]), false);
        assert_eq!(cache.fit_cache_bytes, 450);
        assert_eq!(cache.fit_packets.len(), 1);
        assert!(cache.get_fit(1, single_key).is_none());
        assert_eq!(cache.get_fit(1, spread_key), Some(vec![22; 450]));
    }

    #[test]
    fn shared_fit_cache_contains_fit_checks_doc_key_and_eviction() {
        let mut cache = SharedDocCache::with_max_bytes(4096);
        cache.reset_for_doc_with_fingerprint(1, None);

        let key = make_fit_cache_key(3, FIT_LAYOUT_SINGLE, 800.0, 600.0, 1.5);
        let other_key = make_fit_cache_key(4, FIT_LAYOUT_SINGLE, 800.0, 600.0, 1.5);

        assert!(!cache.contains_fit(1, key));

        cache.insert_fit(1, key, Arc::new(vec![11; 256]), false);
        assert!(cache.contains_fit(1, key));
        assert!(!cache.contains_fit(2, key));
        assert!(!cache.contains_fit(1, other_key));

        cache.evict_page(1, 3);
        assert!(!cache.contains_fit(1, key));

        cache.insert_fit(1, key, Arc::new(vec![11; 256]), false);
        assert!(cache.contains_fit(1, key));
        cache.close_doc(1);
        assert!(!cache.contains_fit(1, key));
    }

    #[test]
    fn worker_queue_keeps_two_page_spread_batch_without_cancelling() {
        let mut queue = WorkerQueue::default();
        let (tx1, rx1) = mpsc::sync_channel(1);
        let (tx2, rx2) = mpsc::sync_channel(1);

        let make_fg = |job_id: u64, page_index: u32, reply: SyncSender<Result<Vec<u8>, String>>| RenderRequest {
            doc_id: 1,
            job_id,
            page_index,
            css_scale: 1.0,
            fit_width: Some(500.0),
            fit_height: Some(600.0),
            layout_mode: FIT_LAYOUT_SPREAD,
            dpr: 1.0,
            is_foreground: true,
            force_reload: false,
            clip: None,
            reply,
        };

        enqueue_fg_render(&mut queue, make_fg(10, 1, tx1));
        enqueue_fg_render(&mut queue, make_fg(10, 2, tx2));
        assert_eq!(queue.fg_renders.len(), 2);
        assert_eq!(queue.fg_renders[0].page_index, 1);
        assert_eq!(queue.fg_renders[1].page_index, 2);

        // A newer spread turn cancels both stale pages cleanly.
        let (tx3, _rx3) = mpsc::sync_channel(1);
        enqueue_fg_render(&mut queue, make_fg(11, 3, tx3));
        assert_eq!(queue.fg_renders.len(), 1);
        assert_eq!(queue.fg_renders[0].page_index, 3);
        assert!(rx1.try_recv().unwrap().unwrap().is_empty());
        assert!(rx2.try_recv().unwrap().unwrap().is_empty());

        // Metadata queue keeps up to 2 pages for a spread without dropping the first.
        let (mtx1, mrx1) = mpsc::sync_channel(1);
        let (mtx2, mrx2) = mpsc::sync_channel(1);
        enqueue_metadata_request(
            &mut queue,
            MetadataRequest {
                doc_id: 1,
                page_index: 1,
                reply: mtx1,
            },
        );
        enqueue_metadata_request(
            &mut queue,
            MetadataRequest {
                doc_id: 1,
                page_index: 2,
                reply: mtx2,
            },
        );
        assert_eq!(queue.metadata_requests.len(), 2);
        assert!(mrx1.try_recv().is_err());
        assert!(mrx2.try_recv().is_err());
    }

    #[test]
    #[ignore = "opens large PDF in test-files/; run with cargo test -- --ignored"]
    fn coordinated_cache_budget_bounds_ram_and_keeps_page_turns_fast() {
        let _pdfium_guard = TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let Some(sample_pdf) = find_sample_pdf() else {
            return;
        };

        let cache_dir = std::env::temp_dir().join(format!(
            "setsuha-pdf-budget-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&cache_dir);

        let state = PdfState::with_cache_dir(Some(cache_dir.clone()));
        let doc_id = 1u32;
        state.active_doc_id.store(doc_id, Ordering::SeqCst);
        let open_rx = enqueue_open_command(&state, doc_id, sample_pdf, None);
        let open_info = open_rx.recv().unwrap().unwrap();
        assert!(open_info.page_count >= 32);

        let fp = state
            .shared_cache
            .lock()
            .unwrap()
            .fingerprint(doc_id)
            .expect("fingerprint computed on open");

        let fw = 1020.0f32;
        let fh = 570.0f32;
        let dpr = 1.5f32;
        let pages_to_render = 32u32;

        let cold_start = Instant::now();
        let mut raw_total_bytes = 0usize;
        for page_index in 0..pages_to_render {
            let (pkt, source) = render_fit_through_caches(
                &state,
                doc_id,
                TestFitRender {
                    job_id: u64::from(page_index + 1),
                    page_index,
                    layout_mode: FIT_LAYOUT_SINGLE,
                    fw,
                    fh,
                    dpr,
                },
            );
            assert!(!pkt.is_empty());
            assert_eq!(source, "pdfium");
            raw_total_bytes += pkt.len();
        }
        let cold_elapsed = cold_start.elapsed();

        let (fit_bytes_cached, cached_pages) = {
            let cache = state.shared_cache.lock().unwrap();
            (cache.fit_cache_bytes, cache.fit_packets.len())
        };
        assert!(
            raw_total_bytes > state.cache_budget.rust_fit_cache_bytes,
            "test must generate more packets ({raw_total_bytes} B) than rust_fit_cache_bytes ({} B)",
            state.cache_budget.rust_fit_cache_bytes
        );
        assert!(
            fit_bytes_cached <= state.cache_budget.rust_fit_cache_bytes,
            "Rust Fit cache ({fit_bytes_cached} B) exceeded budget ({} B)",
            state.cache_budget.rust_fit_cache_bytes
        );
        assert!(
            cached_pages < pages_to_render as usize,
            "expected oldest Fit pages to evict from Rust RAM ({cached_pages} < {pages_to_render})"
        );

        // Wait up to 5 s for async `.pgz` writer to flush both page 0 and the last page onto disk.
        let page0_key = make_fit_cache_key(0, FIT_LAYOUT_SINGLE, fw, fh, dpr);
        let last_key = make_fit_cache_key(pages_to_render - 1, FIT_LAYOUT_SINGLE, fw, fh, dpr);
        let wait_start = Instant::now();
        while !state.disk_cache.has_fit_entry(&fp, page0_key)
            || !state.disk_cache.has_fit_entry(&fp, last_key)
        {
            assert!(
                wait_start.elapsed() < Duration::from_secs(5),
                "timed out waiting for .pgz disk cache writes"
            );
            std::thread::sleep(Duration::from_millis(10));
        }

        // Hot nearby page (still in Rust RAM cache).
        let hot_start = Instant::now();
        let (hot_pkt, hot_source) = render_fit_through_caches(
            &state,
            doc_id,
            TestFitRender {
                job_id: 100,
                page_index: pages_to_render - 1,
                layout_mode: FIT_LAYOUT_SINGLE,
                fw,
                fh,
                dpr,
            },
        );
        let hot_elapsed = hot_start.elapsed();
        assert_eq!(hot_source, "ram");
        assert!(!hot_pkt.is_empty());

        // Evicted earlier page (reloaded from `.pgz` SSD disk cache without PDFium decode).
        let warm_start = Instant::now();
        let (warm_pkt, warm_source) = render_fit_through_caches(
            &state,
            doc_id,
            TestFitRender {
                job_id: 101,
                page_index: 0,
                layout_mode: FIT_LAYOUT_SINGLE,
                fw,
                fh,
                dpr,
            },
        );
        let warm_elapsed = warm_start.elapsed();
        assert_eq!(warm_source, "ssd");
        assert!(!warm_pkt.is_empty());

        let active_mem =
            crate::memory::measure_process_tree_memory().expect("Windows process memory stats");
        let budget = state.cache_budget;
        pdf_close_internal(&state, doc_id);
        drop(state);
        let _ = fs::remove_dir_all(&cache_dir);
        let closed_mem =
            crate::memory::measure_process_tree_memory().expect("Windows process memory stats");

        println!(
            "[PdfBudgetTest] tier_sys_ram={:.1}GB rust_fit_cap={}MB rust_fit_used={:.1}MB ({}/{} pages) cold_avg={:.1}ms hot_ram={:.2}ms warm_pgz={:.2}ms active_app_ram={:.1}MB active_ws={:.1}MB closed_app_ram={:.1}MB",
            budget.system_ram_bytes as f64 / (1024.0 * 1024.0 * 1024.0),
            budget.rust_fit_cache_bytes / (1024 * 1024),
            fit_bytes_cached as f64 / (1024.0 * 1024.0),
            cached_pages,
            pages_to_render,
            cold_elapsed.as_secs_f64() * 1000.0 / pages_to_render as f64,
            hot_elapsed.as_secs_f64() * 1000.0,
            warm_elapsed.as_secs_f64() * 1000.0,
            active_mem.app_ram_bytes as f64 / (1024.0 * 1024.0),
            active_mem.working_set_bytes as f64 / (1024.0 * 1024.0),
            closed_mem.app_ram_bytes as f64 / (1024.0 * 1024.0),
        );

        let hot_limit_ms = if cfg!(debug_assertions) { 20 } else { 5 };
        assert!(
            hot_elapsed < Duration::from_millis(hot_limit_ms),
            "expected hot Rust RAM turn under {hot_limit_ms} ms, took {hot_elapsed:?}"
        );

        let warm_limit_ms = if cfg!(debug_assertions) { 80 } else { 45 };
        assert!(
            warm_elapsed < Duration::from_millis(warm_limit_ms),
            "expected evicted .pgz SSD reload under {warm_limit_ms} ms, took {warm_elapsed:?}"
        );

        assert!(
            active_mem.app_ram_bytes < 750 * 1024 * 1024,
            "expected active app private RAM under 750 MB, measured {:.1} MB",
            active_mem.app_ram_bytes as f64 / (1024.0 * 1024.0)
        );
        assert!(
            closed_mem.app_ram_bytes < 250 * 1024 * 1024,
            "expected closed app private RAM under 250 MB, measured {:.1} MB",
            closed_mem.app_ram_bytes as f64 / (1024.0 * 1024.0)
        );
    }

    #[test]
    #[ignore = "opens large PDF in test-files/; run with cargo test -- --ignored"]
    fn spread_fit_cache_and_batch_render_stay_bounded() {
        let _pdfium_guard = TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let Some(sample_pdf) = find_sample_pdf() else {
            return;
        };

        let cache_dir = std::env::temp_dir().join(format!(
            "setsuha-pdf-spread-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&cache_dir);

        let state = PdfState::with_cache_dir(Some(cache_dir.clone()));
        let doc_id = 1u32;
        state.active_doc_id.store(doc_id, Ordering::SeqCst);
        let open_rx = enqueue_open_command(&state, doc_id, sample_pdf, None);
        let open_info = open_rx.recv().unwrap().unwrap();
        assert!(open_info.page_count >= 24);

        let fp = state
            .shared_cache
            .lock()
            .unwrap()
            .fingerprint(doc_id)
            .expect("fingerprint computed on open");

        // 1. Concurrent 2-page spread batch + dual metadata requests complete without cancelling.
        let (fg1_tx, fg1_rx) = mpsc::sync_channel(1);
        let (fg2_tx, fg2_rx) = mpsc::sync_channel(1);
        let (m1_tx, m1_rx) = mpsc::sync_channel(1);
        let (m2_tx, m2_rx) = mpsc::sync_channel(1);
        state.latest_fg_job_id.fetch_max(10, Ordering::SeqCst);
        {
            let (lock, condvar) = &*state.queue_pair;
            let mut queue = lock.lock().unwrap();
            for (page_index, tx) in [(1u32, fg1_tx), (2u32, fg2_tx)] {
                enqueue_fg_render(
                    &mut queue,
                    RenderRequest {
                        doc_id,
                        job_id: 10,
                        page_index,
                        css_scale: 1.0,
                        fit_width: Some(506.0),
                        fit_height: Some(570.0),
                        layout_mode: FIT_LAYOUT_SPREAD,
                        dpr: 1.5,
                        is_foreground: true,
                        force_reload: false,
                        clip: None,
                        reply: tx,
                    },
                );
            }
            for (page_index, tx) in [(1u32, m1_tx), (2u32, m2_tx)] {
                enqueue_metadata_request(
                    &mut queue,
                    MetadataRequest {
                        doc_id,
                        page_index,
                        reply: tx,
                    },
                );
            }
            condvar.notify_all();
        }
        let pkt1 = fg1_rx.recv().unwrap().unwrap();
        let pkt2 = fg2_rx.recv().unwrap().unwrap();
        let meta1 = m1_rx.recv().unwrap().unwrap().expect("page 2 metadata");
        let meta2 = m2_rx.recv().unwrap().unwrap().expect("page 3 metadata");
        assert!(pkt1.len() > HEADER_SIZE_BYTES);
        assert!(pkt2.len() > HEADER_SIZE_BYTES);
        assert_eq!(meta1.page_index, 1);
        assert_eq!(meta2.page_index, 2);

        // 2. Single vs Spread keys with identical bounds never collide on disk and replace in RAM.
        let fw = 506.0f32;
        let fh = 570.0f32;
        let dpr = 1.5f32;
        let (single_p5, src_s) = render_fit_through_caches(
            &state,
            doc_id,
            TestFitRender {
                job_id: 20,
                page_index: 5,
                layout_mode: FIT_LAYOUT_SINGLE,
                fw,
                fh,
                dpr,
            },
        );
        assert_eq!(src_s, "pdfium");
        let (spread_p5, src_d) = render_fit_through_caches(
            &state,
            doc_id,
            TestFitRender {
                job_id: 21,
                page_index: 5,
                layout_mode: FIT_LAYOUT_SPREAD,
                fw,
                fh,
                dpr,
            },
        );
        assert_eq!(src_d, "pdfium");
        assert_eq!(single_p5.len(), spread_p5.len());

        let single_key = make_fit_cache_key(5, FIT_LAYOUT_SINGLE, fw, fh, dpr);
        let spread_key = make_fit_cache_key(5, FIT_LAYOUT_SPREAD, fw, fh, dpr);
        let wait_start = Instant::now();
        while !state.disk_cache.has_fit_entry(&fp, single_key)
            || !state.disk_cache.has_fit_entry(&fp, spread_key)
        {
            assert!(
                wait_start.elapsed() < Duration::from_secs(5),
                "timed out waiting for single/spread .pgz writes"
            );
            std::thread::sleep(Duration::from_millis(10));
        }

        // 3. Toggling 20 pages between Single and Spread stays strictly bounded in Rust RAM.
        for page_index in 0..20u32 {
            let _ = render_fit_through_caches(
                &state,
                doc_id,
                TestFitRender {
                    job_id: 100 + u64::from(page_index),
                    page_index,
                    layout_mode: FIT_LAYOUT_SINGLE,
                    fw: 1020.0,
                    fh: 570.0,
                    dpr: 1.5,
                },
            );
            let _ = render_fit_through_caches(
                &state,
                doc_id,
                TestFitRender {
                    job_id: 200 + u64::from(page_index),
                    page_index,
                    layout_mode: FIT_LAYOUT_SPREAD,
                    fw: 506.0,
                    fh: 570.0,
                    dpr: 1.5,
                },
            );
        }

        let (fit_bytes_cached, count_p5) = {
            let cache = state.shared_cache.lock().unwrap();
            let count = cache
                .fit_packets
                .iter()
                .filter(|entry| entry.key.page_index == 5)
                .count();
            (cache.fit_cache_bytes, count)
        };
        assert!(count_p5 <= 1, "expected at most 1 RAM fit packet per page");
        assert!(
            fit_bytes_cached <= state.cache_budget.rust_fit_cache_bytes,
            "Rust Fit cache ({fit_bytes_cached} B) exceeded budget ({} B)",
            state.cache_budget.rust_fit_cache_bytes
        );

        pdf_close_internal(&state, doc_id);
        drop(state);
        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    #[ignore = "opens large PDF in test-files/; run with cargo test -- --ignored"]
    fn reads_all_page_dimensions_upfront_on_real_pdf() {
        let _pdfium_guard = TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let Some(sample_pdf) = find_sample_pdf() else {
            return;
        };

        let (info, elapsed) = {
            let pdfium = bind_pdfium().expect("pdfium.dll must load in test");
            let doc = pdfium
                .load_pdf_from_file(&sample_pdf, None)
                .expect("open sample PDF");

            let started = Instant::now();
            let info = read_open_info(&doc).expect("read_open_info");
            (info, started.elapsed())
        };
        drop(_pdfium_guard);

        assert!(info.page_count > 0);
        assert_eq!(info.page_dims.len(), info.page_count as usize);
        for dims in &info.page_dims {
            assert!(dims.width > 0.0 && dims.height > 0.0);
        }

        let portrait_count = info
            .page_dims
            .iter()
            .filter(|dims| dims.width < dims.height)
            .count();
        let landscape_count = info
            .page_dims
            .iter()
            .filter(|dims| dims.width > dims.height)
            .count();
        println!(
            "[PdfPageDimsTest] pages={} landscape={} portrait={} elapsed={:.2}ms",
            info.page_count,
            landscape_count,
            portrait_count,
            elapsed.as_secs_f64() * 1000.0
        );

        assert!(
            elapsed < Duration::from_millis(200),
            "read_open_info took {elapsed:?}, expected < 200 ms"
        );
    }

    #[test]
    fn stale_pdf_close_does_not_cancel_newer_doc_or_delete_pending_upload() {
        let state = PdfState::new();
        assert!(begin_document_open_sync(&state, 10));

        let upload_path = state
            .pending_uploads
            .create_upload(10, &state.active_doc_id)
            .expect("create pending upload for doc 10");
        assert!(upload_path.exists());
        state
            .shared_cache
            .lock()
            .unwrap()
            .reset_for_doc_with_fingerprint(10, Some("0123456789abcdef0123456789abcdef".to_string()));

        // Stale close for doc 9 must be ignored without touching doc 10's state or upload.
        assert!(!close_pdf_state_sync(&state, 9));
        assert_eq!(state.active_doc_id.load(Ordering::SeqCst), 10);
        assert!(state.pending_uploads.has_upload(10));
        assert!(upload_path.exists());
        assert!(state.shared_cache.lock().unwrap().fingerprint(10).is_some());

        // `pending_close_doc_id` monotonically preserves the highest closed doc_id.
        let mut queue = WorkerQueue::default();
        let (tx_new, rx_new) = mpsc::sync_channel(1);
        enqueue_fg_render(
            &mut queue,
            RenderRequest {
                doc_id: 10,
                job_id: 1,
                page_index: 0,
                css_scale: 1.0,
                fit_width: None,
                fit_height: None,
                layout_mode: FIT_LAYOUT_SINGLE,
                dpr: 1.0,
                is_foreground: true,
                force_reload: false,
                clip: None,
                reply: tx_new,
            },
        );
        record_pending_close(&mut queue, 10);
        assert_eq!(queue.pending_close_doc_id, Some(10));
        assert!(rx_new.try_recv().unwrap().unwrap().is_empty());
        record_pending_close(&mut queue, 7);
        assert_eq!(queue.pending_close_doc_id, Some(10));

        // Active close for doc 10 cleans up doc 10 cleanly.
        assert!(close_pdf_state_sync(&state, 10));
        assert_eq!(state.active_doc_id.load(Ordering::SeqCst), 11);
        assert!(!state.pending_uploads.has_upload(10));
        assert!(!upload_path.exists());
        assert!(state.shared_cache.lock().unwrap().fingerprint(10).is_none());
    }

    #[test]
    fn sanitizes_non_finite_dimensions_and_caps_clipped_patches() {
        let sanitized_nan = sanitize_page_dimensions(f32::NAN, -10.0);
        assert_eq!(sanitized_nan.width, DEFAULT_FALLBACK_PAGE_PTS);
        assert_eq!(sanitized_nan.height, DEFAULT_FALLBACK_PAGE_PTS);

        let sanitized_inf = sanitize_page_dimensions(f32::INFINITY, 250_000.0);
        assert_eq!(sanitized_inf.width, DEFAULT_FALLBACK_PAGE_PTS);
        assert_eq!(sanitized_inf.height, MAX_PAGE_DIM_PTS);

        let nan_layout = compute_render_layout_params(
            PageDimensions {
                width: f32::NAN,
                height: f32::INFINITY,
            },
            f32::NAN,
            Some(f32::INFINITY),
            Some(-1.0),
            f32::NAN,
            Some([f32::NAN, -2.0, 2.0, f32::INFINITY]),
        );
        assert!(nan_layout.dims.width.is_finite() && nan_layout.dims.width > 0.0);
        assert!(nan_layout.dims.height.is_finite() && nan_layout.dims.height > 0.0);
        assert!(nan_layout.effective_css_scale.is_finite() && nan_layout.effective_css_scale > 0.0);
        assert!(nan_layout.bitmap_w > 0 && nan_layout.bitmap_h > 0);
        let nan_px = (nan_layout.bitmap_w as usize) * (nan_layout.bitmap_h as usize);
        assert!(nan_px <= MAX_PATCH_PIXELS);

        // Oversized clipped viewport patch (10,000 x 10,000 at 4x * 2 DPR = 6.4B px) caps under 16 MP.
        let huge_clip_layout = compute_render_layout_params(
            PageDimensions {
                width: 10_000.0,
                height: 10_000.0,
            },
            4.0,
            None,
            None,
            2.0,
            Some([0.0, 0.0, 1.0, 1.0]),
        );
        let patch_pixels =
            (huge_clip_layout.bitmap_w as usize) * (huge_clip_layout.bitmap_h as usize);
        assert!(
            patch_pixels > 0 && patch_pixels <= MAX_PATCH_PIXELS,
            "expected clipped patch pixels <= {MAX_PATCH_PIXELS}, got {patch_pixels}"
        );
        assert!(
            validate_packet_pixel_bytes(huge_clip_layout.bitmap_w, huge_clip_layout.bitmap_h, true)
                .is_ok()
        );
        assert!(validate_packet_pixel_bytes(10_000, 10_000, true).is_err());

        // Normal 400% zoom on a wide 4K spread/landscape page (1134x709 @ dpr=2.0 -> 51.46 MP) stays uncapped.
        let wide_4x_layout = compute_render_layout_params(
            PageDimensions {
                width: 1134.0,
                height: 709.0,
            },
            4.0,
            None,
            None,
            2.0,
            None,
        );
        assert_eq!(wide_4x_layout.bitmap_w, 9072);
        assert_eq!(wide_4x_layout.bitmap_h, 5672);
        assert!(
            validate_packet_pixel_bytes(wide_4x_layout.bitmap_w, wide_4x_layout.bitmap_h, false)
                .is_ok()
        );

        // Extreme full-page dimensions still clamp safely to MAX_FULL_PAGE_DIMENSION per axis.
        let extreme_full_layout = compute_render_layout_params(
            PageDimensions {
                width: 100_000.0,
                height: 100_000.0,
            },
            4.0,
            None,
            None,
            2.0,
            None,
        );
        assert!(
            extreme_full_layout.bitmap_w <= MAX_FULL_PAGE_DIMENSION
                && extreme_full_layout.bitmap_h <= MAX_FULL_PAGE_DIMENSION
        );
        assert!(
            validate_packet_pixel_bytes(
                extreme_full_layout.bitmap_w,
                extreme_full_layout.bitmap_h,
                false
            )
            .is_ok()
        );

        // Unclipped renders enforce the 64 MP (~256 MiB) ceiling alongside per-axis bounds.
        assert!(validate_packet_pixel_bytes(8_000, 8_000, false).is_ok());
        assert!(validate_packet_pixel_bytes(8_001, 8_000, false).is_err());
        assert!(validate_packet_pixel_bytes(10_000, 10_000, false).is_err());

        let square_oversized = compute_render_layout_params(
            PageDimensions {
                width: 1_200.0,
                height: 1_200.0,
            },
            4.0,
            None,
            None,
            2.0,
            None,
        );
        let square_px = (square_oversized.bitmap_w as usize) * (square_oversized.bitmap_h as usize);
        assert!(
            square_px > 0 && square_px <= MAX_FULL_PAGE_PIXELS,
            "expected unclipped pixels <= {MAX_FULL_PAGE_PIXELS}, got {square_px}"
        );
        assert!(
            validate_packet_pixel_bytes(square_oversized.bitmap_w, square_oversized.bitmap_h, false)
                .is_ok()
        );
    }

    #[test]
    fn metadata_lru_cache_evicts_oldest_beyond_200_pages() {
        let mut cache = MetadataLruCache::new(MAX_METADATA_CACHE_PAGES);
        for page in 0..(MAX_METADATA_CACHE_PAGES as u32 + 5) {
            // Keep page 0 recently used halfway through so page 1..5 become the oldest entries.
            if page == 10 {
                assert!(cache.get(0).is_some());
            }
            cache.insert(
                page,
                PageInteractiveMetadata {
                    page_index: page,
                    spans: Vec::new(),
                    links: Vec::new(),
                    images: Vec::new(),
                },
            );
        }

        assert_eq!(cache.len(), MAX_METADATA_CACHE_PAGES);
        assert!(cache.get(0).is_some(), "recently accessed page 0 should remain");
        for evicted in 1..=5u32 {
            assert!(
                cache.get(evicted).is_none(),
                "oldest unaccessed page {evicted} should be evicted"
            );
        }
        assert!(cache.get(6).is_some());
        assert!(cache.get(MAX_METADATA_CACHE_PAGES as u32 + 4).is_some());
    }

    #[test]
    fn sample_from_master_bitmap_matches_multithreaded_bands() {
        let src_w = 240u32;
        let src_h = 240u32;
        let mut rgba = vec![0u8; (src_w * src_h * 4) as usize];
        for y in 0..src_h {
            for x in 0..src_w {
                let off = ((y * src_w + x) * 4) as usize;
                rgba[off] = ((x * 3 + y) % 256) as u8;
                rgba[off + 1] = ((x + y * 5) % 256) as u8;
                rgba[off + 2] = ((x * 7 + y * 2) % 256) as u8;
                rgba[off + 3] = 255;
            }
        }
        let master = MasterPageBitmap {
            page_index: 2,
            width: src_w,
            height: src_h,
            page_dims: PageDimensions {
                width: 240.0,
                height: 240.0,
            },
            rgba,
        };

        // 600x600 = 360,000 px exercises the multi-band scoped thread path (>= 250,000 px).
        let out_w = 600u32;
        let out_h = 600u32;
        let full_w = 1200u32;
        let full_h = 1200u32;
        let px0 = 150i32;
        let py0 = 200i32;
        let packet = sample_from_master_bitmap(
            &master,
            &MasterSampleSpec {
                bitmap_w: out_w,
                bitmap_h: out_h,
                full_w,
                full_h,
                px0,
                py0,
                effective_css_scale: 5.0,
            },
        );
        assert_eq!(packet.len(), HEADER_SIZE_BYTES + (out_w * out_h * 4) as usize);

        // Verify top, middle (cross-band), and bottom rows against independent reference math.
        let scale_x = src_w as f32 / full_w as f32;
        let scale_y = src_h as f32 / full_h as f32;
        let max_sx = (src_w - 1) as usize;
        let max_sy = (src_h - 1) as usize;
        let row_stride_src = (src_w * 4) as usize;
        let row_stride_out = (out_w * 4) as usize;
        let dst = &packet[HEADER_SIZE_BYTES..];

        for oy in [0usize, 149, 150, 299, 300, 599] {
            let fy = ((py0 as f32 + oy as f32 + 0.5) * scale_y - 0.5).clamp(0.0, max_sy as f32);
            let y0 = fy.floor() as usize;
            let y1 = (y0 + 1).min(max_sy);
            let wy = ((fy - y0 as f32) * 256.0).round() as u32;
            let inv_wy = 256 - wy;
            for ox in [0usize, 123, 599] {
                let fx = ((px0 as f32 + ox as f32 + 0.5) * scale_x - 0.5).clamp(0.0, max_sx as f32);
                let x0 = fx.floor() as usize;
                let x1 = (x0 + 1).min(max_sx);
                let wx = ((fx - x0 as f32) * 256.0).round() as u32;
                let inv_wx = 256 - wx;
                let p00 = &master.rgba[y0 * row_stride_src + x0 * 4..];
                let p10 = &master.rgba[y0 * row_stride_src + x1 * 4..];
                let p01 = &master.rgba[y1 * row_stride_src + x0 * 4..];
                let p11 = &master.rgba[y1 * row_stride_src + x1 * 4..];
                for c in 0..4 {
                    let expected = ((p00[c] as u32 * (inv_wx * inv_wy)
                        + p10[c] as u32 * (wx * inv_wy)
                        + p01[c] as u32 * (inv_wx * wy)
                        + p11[c] as u32 * (wx * wy)
                        + 32_768)
                        >> 16) as u8;
                    let actual = dst[oy * row_stride_out + ox * 4 + c];
                    assert_eq!(actual, expected, "mismatch at ({ox}, {oy}) ch {c}");
                }
            }
        }
    }

    #[test]
    fn stale_enqueue_open_command_returns_cancelled_without_touching_pending_open() {
        let active_doc_id = AtomicU32::new(10);
        let mut queue = WorkerQueue::default();
        let (active_tx, _active_rx) = mpsc::sync_channel(1);
        queue.pending_open = Some(OpenCommand {
            doc_id: 10,
            path: PathBuf::from("active.pdf"),
            temp_guard: None,
            reply: Some(active_tx),
        });

        let (stale_tx, stale_rx) = mpsc::sync_channel(1);
        let enqueued = enqueue_open_command_locked(
            &mut queue,
            &active_doc_id,
            9,
            PathBuf::from("stale.pdf"),
            None,
            stale_tx,
        );
        assert!(!enqueued);
        let err = stale_rx
            .recv()
            .expect("stale open reply")
            .expect_err("stale open must fail");
        assert!(err.contains("cancelled"));

        let pending = queue
            .pending_open
            .as_ref()
            .expect("existing active pending_open must stay intact");
        assert_eq!(pending.doc_id, 10);
        assert_eq!(pending.path, PathBuf::from("active.pdf"));

        // Also verify `enqueue_open_command` on a live `PdfState` returns cancelled immediately.
        let state = PdfState::new();
        assert!(begin_document_open_sync(&state, 10));
        let rx = enqueue_open_command(&state, 9, PathBuf::from("stale-live.pdf"), None);
        let live_err = rx
            .recv()
            .expect("live stale open reply")
            .expect_err("live stale open must fail");
        assert!(live_err.contains("cancelled"));
    }

    #[test]
    fn packet_header_encodes_u32_offsets_above_u16_max() {
        let mut packet = Vec::new();
        let dims = PageDimensions {
            width: 612.0,
            height: 792.0,
        };
        write_packet_header(
            &mut packet,
            PacketHeader {
                actual_w: 100,
                actual_h: 200,
                full_w: 160_000,
                full_h: 200_000,
                dims: &dims,
                effective_css_scale: 4.0,
                px0: 70_000,
                py0: 120_000,
            },
        );
        assert_eq!(packet.len(), HEADER_SIZE_BYTES);
        let (w, h, fw, fh, px0, py0, payload) = decode_packet_header(&packet);
        assert_eq!((w, h, fw, fh, px0, py0), (100, 200, 160_000, 200_000, 70_000, 120_000));
        assert!(payload.is_empty());
    }

    fn pdf_close_internal(state: &PdfState, doc_id: u32) {
        if close_pdf_state_sync(state, doc_id) {
            state.bg_pool.clear_active_doc(doc_id);
        }
    }

    #[test]
    fn normalize_pdf_toc_nodes_caps_depth_count_titles_and_page_bounds() {
        let raw = vec![
            RawPdfTocNode {
                title: Some("  Part\n  One  ".to_string()),
                page_index: Some(0),
                children: vec![
                    RawPdfTocNode {
                        title: None,
                        page_index: None,
                        children: Vec::new(),
                    },
                    RawPdfTocNode {
                        title: Some("   ".to_string()),
                        page_index: Some(3),
                        children: Vec::new(),
                    },
                    RawPdfTocNode {
                        title: Some("Out of bounds page".to_string()),
                        page_index: Some(50),
                        children: vec![RawPdfTocNode {
                            title: Some("Depth 3 clipped".to_string()),
                            page_index: Some(4),
                            children: Vec::new(),
                        }],
                    },
                ],
            },
            RawPdfTocNode {
                title: Some("X".repeat(40)),
                page_index: Some(5),
                children: Vec::new(),
            },
        ];

        let normalized = normalize_pdf_toc_nodes(&raw, 10, 2, 100, 12);
        assert_eq!(normalized.len(), 2);
        assert_eq!(normalized[0].title, "Part One");
        assert_eq!(normalized[0].page_index, Some(0));
        assert_eq!(normalized[0].children.len(), 2);
        assert_eq!(normalized[0].children[0].title, "Untitled");
        assert_eq!(normalized[0].children[0].page_index, Some(3));
        assert_eq!(normalized[0].children[1].page_index, None);
        assert!(normalized[0].children[1].children.is_empty());
        assert_eq!(normalized[1].title, format!("{}…", "X".repeat(11)));

        let many: Vec<RawPdfTocNode> = (0..25)
            .map(|i| RawPdfTocNode {
                title: Some(format!("Bookmark {i}")),
                page_index: Some(i),
                children: Vec::new(),
            })
            .collect();
        let capped = normalize_pdf_toc_nodes(&many, 50, 12, 7, 300);
        assert_eq!(capped.len(), 7);
    }

    #[test]
    fn stale_toc_request_and_close_clearing_do_not_leak_previous_doc() {
        let active_doc_id = AtomicU32::new(12);
        let mut queue = WorkerQueue::default();
        let (stale_tx, stale_rx) = mpsc::sync_channel(1);
        queue.pending_toc = Some(TocRequest {
            doc_id: 11,
            reply: stale_tx,
        });

        clear_queue_requests_up_to(&mut queue, 11);
        assert!(queue.pending_toc.is_none());
        assert_eq!(stale_rx.recv().expect("stale toc reply").expect("ok"), None);

        let state = PdfState::new();
        assert!(begin_document_open_sync(&state, 12));
        let (tx, rx) = mpsc::sync_channel(1);
        handle_toc_request(
            &mut ActiveDoc::default(),
            TocRequest {
                doc_id: 11,
                reply: tx,
            },
            &active_doc_id,
        );
        assert_eq!(rx.recv().expect("mismatched doc reply").expect("ok"), None);
        pdf_close_internal(&state, 12);
    }

    #[test]
    fn fg_and_metadata_queues_support_eight_batch_items_and_cancel_older_jobs() {
        let mut queue = WorkerQueue::default();
        let mut fg_rxs = Vec::new();
        for page_index in 0..8u32 {
            let (tx, rx) = mpsc::sync_channel(1);
            enqueue_fg_render(
                &mut queue,
                RenderRequest {
                    doc_id: 1,
                    job_id: 42,
                    page_index,
                    css_scale: 1.0,
                    fit_width: Some(800.0),
                    fit_height: Some(1000.0),
                    layout_mode: FIT_LAYOUT_SINGLE,
                    dpr: 2.0,
                    is_foreground: true,
                    force_reload: false,
                    clip: None,
                    reply: tx,
                },
            );
            fg_rxs.push(rx);
        }
        assert_eq!(queue.fg_renders.len(), 8);

        // Adding a 9th request in the same job_id evicts only the oldest queued slot cleanly.
        let (tx9, _rx9) = mpsc::sync_channel(1);
        enqueue_fg_render(
            &mut queue,
            RenderRequest {
                doc_id: 1,
                job_id: 42,
                page_index: 8,
                css_scale: 1.0,
                fit_width: Some(800.0),
                fit_height: Some(1000.0),
                layout_mode: FIT_LAYOUT_SINGLE,
                dpr: 2.0,
                is_foreground: true,
                force_reload: false,
                clip: None,
                reply: tx9,
            },
        );
        assert_eq!(queue.fg_renders.len(), 8);
        assert_eq!(fg_rxs[0].recv().expect("evicted 1st slot").expect("ok"), Vec::<u8>::new());

        // Starting a newer job_id cancels all remaining items of job_id 42 immediately.
        let (tx_new, _rx_new) = mpsc::sync_channel(1);
        enqueue_fg_render(
            &mut queue,
            RenderRequest {
                doc_id: 1,
                job_id: 43,
                page_index: 0,
                css_scale: 1.0,
                fit_width: Some(800.0),
                fit_height: Some(1000.0),
                layout_mode: FIT_LAYOUT_SINGLE,
                dpr: 2.0,
                is_foreground: true,
                force_reload: false,
                clip: None,
                reply: tx_new,
            },
        );
        assert_eq!(queue.fg_renders.len(), 1);
        for rx in fg_rxs.into_iter().skip(1) {
            assert_eq!(rx.recv().expect("cancelled job 42 slot").expect("ok"), Vec::<u8>::new());
        }

        // Metadata queue also retains up to 8 distinct pages before dropping the oldest.
        let mut meta_rxs = Vec::new();
        for page_index in 0..9u32 {
            let (tx, rx) = mpsc::sync_channel(1);
            enqueue_metadata_request(
                &mut queue,
                MetadataRequest {
                    doc_id: 1,
                    page_index,
                    reply: tx,
                },
            );
            meta_rxs.push(rx);
        }
        assert_eq!(queue.metadata_requests.len(), 8);
        assert!(meta_rxs[0].recv().expect("evicted 1st meta").expect("ok").is_none());
    }

    #[test]
    fn pdf_search_query_normalization_caps_and_cancellation_work() {
        assert_eq!(normalize_pdf_search_query("   ", 200), None);
        assert_eq!(
            normalize_pdf_search_query("  hello   \n\t world  ", 200),
            Some("hello world".to_string())
        );
        assert_eq!(
            normalize_pdf_search_query(&"a".repeat(250), 200),
            Some("a".repeat(200))
        );
        assert_eq!(
            normalize_pdf_search_query("hello world", 5),
            Some("hello".to_string())
        );

        assert_eq!(clamp_pdf_search_max_matches(None), MAX_PDF_SEARCH_MATCHES);
        assert_eq!(clamp_pdf_search_max_matches(Some(0)), 1);
        assert_eq!(clamp_pdf_search_max_matches(Some(25)), 25);
        assert_eq!(
            clamp_pdf_search_max_matches(Some(50_000)),
            MAX_PDF_SEARCH_MATCHES
        );

        let active_doc_id = AtomicU32::new(7);
        let search_gate = PdfSearchGate::default();
        assert!(search_gate.start_search(7, 4));
        assert!(!is_pdf_search_cancelled(7, 7, &active_doc_id, 4, &search_gate));
        assert!(is_pdf_search_cancelled(6, 7, &active_doc_id, 4, &search_gate));
        assert!(is_pdf_search_cancelled(7, 6, &active_doc_id, 4, &search_gate));
        assert!(is_pdf_search_cancelled(7, 7, &active_doc_id, 3, &search_gate));

        // Cancelling the exact active search_id cancels that in-progress search immediately.
        search_gate.cancel_up_to(7, 4);
        assert!(is_pdf_search_cancelled(7, 7, &active_doc_id, 4, &search_gate));
        assert!(!search_gate.start_search(7, 4));
        assert!(search_gate.start_search(7, 5));
        assert!(!is_pdf_search_cancelled(7, 7, &active_doc_id, 5, &search_gate));

        // Late cancel for an older search_id never cancels a newer active search.
        search_gate.cancel_up_to(7, 4);
        assert!(!is_pdf_search_cancelled(7, 7, &active_doc_id, 5, &search_gate));

        let mut queue = WorkerQueue::default();
        let (tx, rx) = mpsc::sync_channel(1);
        queue.pending_search = Some(SearchRequest {
            doc_id: 5,
            search_id: 2,
            query: "test".to_string(),
            max_matches: 100,
            reply: tx,
        });
        clear_queue_requests_up_to(&mut queue, 5);
        assert!(queue.pending_search.is_none());
        assert_eq!(rx.recv().expect("cancelled search reply").expect("ok"), None);

        // Live PdfState: pdf_cancel_search cancels queued and active searches of that exact ID,
        // and closing/reopening docs resets search watermarks per doc_id without drifting.
        let state = PdfState::new();
        assert!(begin_document_open_sync(&state, 1));
        assert!(state.search_gate.start_search(1, 1));
        let (q_tx, q_rx) = mpsc::sync_channel(1);
        {
            let mut q = state.queue_pair.0.lock().unwrap();
            q.pending_search = Some(SearchRequest {
                doc_id: 1,
                search_id: 1,
                query: "hello".to_string(),
                max_matches: 10,
                reply: q_tx,
            });
        }
        cancel_pdf_search_sync(&state, 1, 1);
        assert_eq!(q_rx.recv().expect("cancelled queued search").expect("ok"), None);
        assert!(is_pdf_search_cancelled(1, 1, &state.active_doc_id, 1, &state.search_gate));
        pdf_close_internal(&state, 1);

        assert!(begin_document_open_sync(&state, 3));
        // Even if JS reuses search_id = 1 after closing doc 1, doc 3 accepts search_id = 1 cleanly.
        assert!(state.search_gate.start_search(3, 1));
        assert!(!is_pdf_search_cancelled(3, 3, &state.active_doc_id, 1, &state.search_gate));
        pdf_close_internal(&state, 3);

        let (img_tx, img_rx) = mpsc::sync_channel(1);
        queue.pending_image_extract = Some(ImageExtractRequest {
            doc_id: 6,
            page_index: 0,
            object_index: 2,
            reply: img_tx,
        });
        clear_queue_requests_up_to(&mut queue, 6);
        assert!(queue.pending_image_extract.is_none());
        assert_eq!(
            img_rx.recv().expect("cancelled image extract").expect("ok"),
            Vec::<u8>::new()
        );
    }

    #[test]
    fn toc_raw_title_truncation_and_bitmap_normalization_are_bounded_and_safe() {
        assert_eq!(truncate_raw_toc_title("  abcde   ", 5), "abcde");
        assert_eq!(truncate_raw_toc_title("  abcdef  ", 5), "abcd…");
        assert_eq!(truncate_raw_toc_title("abc   de", 5), "abc …");
        let huge = format!("Chapter 1 {}", "X".repeat(10_000));
        let truncated = truncate_raw_toc_title(&huge, 300);
        assert_eq!(truncated.chars().count(), 300);
        assert!(truncated.ends_with('…'));

        // Grayscale bitmap that is already 4 Bpp RGBA must not be mis-expanded as 1 Bpp.
        let rgba_gray = vec![120, 120, 120, 255, 200, 200, 200, 255];
        assert_eq!(
            normalize_bitmap_bytes_to_rgba(2, 1, true, rgba_gray.clone()),
            Ok(rgba_gray)
        );

        // Tight 1-Bpp grayscale expands to RGBA.
        assert_eq!(
            normalize_bitmap_bytes_to_rgba(2, 1, true, vec![10, 250]),
            Ok(vec![10, 10, 10, 255, 250, 250, 250, 255])
        );

        // Strided 1-Bpp grayscale strips row padding cleanly.
        assert_eq!(
            normalize_bitmap_bytes_to_rgba(2, 2, true, vec![10, 20, 99, 99, 30, 40, 99, 99]),
            Ok(vec![
                10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255, 40, 40, 40, 255
            ])
        );

        // Oversized pixel count fails immediately with ExceedsPixelBudget.
        assert_eq!(
            normalize_bitmap_bytes_to_rgba(7_000, 7_000, false, Vec::new()),
            Err(BitmapPacketError::ExceedsPixelBudget)
        );
    }

    #[test]
    #[ignore = "opens large PDF in test-files/; run with cargo test -- --ignored"]
    fn pdf_search_finds_bounded_normalized_matches_on_real_pdf() {
        let _pdfium_guard = TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let Some(sample_pdf) = find_sample_pdf() else {
            return;
        };

        let started = Instant::now();
        let pdfium = bind_pdfium().expect("pdfium.dll must load in test");
        let doc = pdfium
            .load_pdf_from_file(&sample_pdf, None)
            .expect("open sample PDF");
        let page_count = doc.pages().len() as u32;

        let mut all_matches = Vec::new();
        for p in 0..page_count {
            let page = doc.pages().get(p as u16).expect("load page");
            if search_page_text_matches(&page, p, "e", 200, &mut all_matches) {
                break;
            }
        }
        assert!(
            !all_matches.is_empty(),
            "expected matches for 'e' in sample PDF"
        );
        for m in &all_matches {
            assert!(m.page_index < page_count);
            assert!(!m.rects.is_empty());
            for r in &m.rects {
                assert!(r.x >= 0.0 && r.x <= 1.0);
                assert!(r.y >= 0.0 && r.y <= 1.0);
                assert!(r.width > 0.0 && r.x + r.width <= 1.0001);
                assert!(r.height > 0.0 && r.y + r.height <= 1.0001);
            }
        }

        let mut capped_matches = Vec::new();
        let mut truncated = false;
        for p in 0..page_count {
            let page = doc.pages().get(p as u16).expect("load page");
            if search_page_text_matches(&page, p, "e", 5, &mut capped_matches) {
                truncated = true;
                break;
            }
        }
        assert_eq!(capped_matches.len(), 5);
        assert!(truncated, "expected cap of 5 matches to report truncated=true");

        let elapsed = started.elapsed();
        let limit_ms = if cfg!(debug_assertions) { 5_000 } else { 1_500 };
        assert!(
            elapsed < Duration::from_millis(limit_ms),
            "expected real PDF search under {limit_ms} ms, took {elapsed:?}"
        );
    }
}
