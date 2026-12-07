// Lazy, cloaked helper WebView2 capture module for pixel-identical reflowable EPUB page curls.
// Uses native OS WebView2 `ICoreWebView2::CapturePreview` on Windows behind a platform-abstracted
// interface (ready for macOS `WKWebView.takeSnapshot` later), returning bounded PNG bytes via
// raw binary `tauri::ipc::Response` while keeping the helper hidden from Taskbar, Alt+Tab, and focus.

use std::collections::hash_map::RandomState;
use std::hash::BuildHasher;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager, State, WebviewWindow};

pub(crate) const CAPTURE_WINDOW_LABEL: &str = "epub-capture";
pub(crate) const MAX_CAPTURE_DIM: u32 = 4096;
pub(crate) const MAX_CAPTURE_PIXELS: usize = 16_777_216;
pub(crate) const MAX_CAPTURE_PNG_BYTES: usize = 16 * 1024 * 1024;
#[cfg(target_os = "windows")]
const CAPTURE_TIMEOUT_MS: u64 = 2500;
const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
static TOKEN_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubCaptureEnsureResult {
    pub supported: bool,
    pub physical_width: u32,
    pub physical_height: u32,
    pub generation: u64,
    pub channel_token: String,
}

pub struct EpubCaptureState {
    generation: Arc<AtomicU64>,
    capture_lock: Arc<Mutex<()>>,
    lifecycle_lock: Arc<Mutex<()>>,
    main_closing: Arc<AtomicBool>,
    destroy_epoch: Arc<AtomicU64>,
    channel_token: Arc<Mutex<String>>,
}

impl Default for EpubCaptureState {
    fn default() -> Self {
        Self::new()
    }
}

impl EpubCaptureState {
    pub fn new() -> Self {
        Self {
            generation: Arc::new(AtomicU64::new(0)),
            capture_lock: Arc::new(Mutex::new(())),
            lifecycle_lock: Arc::new(Mutex::new(())),
            main_closing: Arc::new(AtomicBool::new(false)),
            destroy_epoch: Arc::new(AtomicU64::new(0)),
            channel_token: Arc::new(Mutex::new(String::new())),
        }
    }

    pub(crate) fn current_generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    pub(crate) fn advance_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub(crate) fn is_main_closing(&self) -> bool {
        self.main_closing.load(Ordering::Acquire)
    }

    /// Captures the destroy epoch the moment `epub_capture_ensure` is invoked so any close/destroy
    /// that lands while the ensure call is queued cancels helper creation.
    pub(crate) fn ensure_ticket(&self) -> u64 {
        self.destroy_epoch.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub(crate) fn current_destroy_epoch(&self) -> u64 {
        self.destroy_epoch.load(Ordering::Acquire)
    }

    pub(crate) fn bump_destroy_epoch(&self) -> u64 {
        self.destroy_epoch.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub(crate) fn mark_main_closing(&self) {
        self.main_closing.store(true, Ordering::Release);
        self.bump_destroy_epoch();
        self.advance_generation();
    }

    #[cfg(test)]
    pub(crate) fn should_abort_build(&self, start_epoch: u64, main_window_exists: bool) -> bool {
        ensure_invalidated(
            &self.main_closing,
            &self.destroy_epoch,
            start_epoch,
            main_window_exists,
        )
    }
}

pub(crate) fn generate_channel_token() -> String {
    let seq = TOKEN_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let a = RandomState::new().hash_one((std::process::id(), seq, nanos));
    let b = RandomState::new().hash_one((nanos.rotate_left(17), seq ^ 0x9e37_79b9_7f4a_7c15));
    format!("{a:016x}{b:016x}")
}

/// Validates physical capture dimensions against `[1, MAX_CAPTURE_DIM]` and `MAX_CAPTURE_PIXELS`.
pub(crate) fn validate_capture_dimensions(width: u32, height: u32) -> Result<(u32, u32), String> {
    if width == 0 || height == 0 {
        return Err("Capture dimensions must be positive.".to_string());
    }
    if width > MAX_CAPTURE_DIM || height > MAX_CAPTURE_DIM {
        return Err(format!(
            "Capture dimensions ({width}x{height}) exceed {MAX_CAPTURE_DIM}px maximum."
        ));
    }
    let pixels = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| "Capture pixel count overflow.".to_string())?;
    if pixels > MAX_CAPTURE_PIXELS {
        return Err(format!(
            "Capture pixel count ({pixels}) exceeds {MAX_CAPTURE_PIXELS}px maximum."
        ));
    }
    Ok((width, height))
}

/// Converts CSS viewport sheet size and DPR into clamped physical capture dimensions.
pub(crate) fn compute_helper_physical_size(
    css_width: f64,
    css_height: f64,
    dpr: f64,
) -> Result<(u32, u32), String> {
    if !css_width.is_finite()
        || !css_height.is_finite()
        || !dpr.is_finite()
        || css_width <= 0.0
        || css_height <= 0.0
        || dpr <= 0.0
    {
        return Err("Invalid capture sheet dimensions or DPR.".to_string());
    }
    let safe_dpr = dpr.clamp(0.5, 4.0);
    let raw_w = (css_width * safe_dpr).round();
    let raw_h = (css_height * safe_dpr).round();
    if !raw_w.is_finite() || !raw_h.is_finite() || raw_w < 1.0 || raw_h < 1.0 {
        return Err("Computed physical capture dimensions are invalid.".to_string());
    }
    let phys_w = raw_w.min(f64::from(u32::MAX)) as u32;
    let phys_h = raw_h.min(f64::from(u32::MAX)) as u32;
    validate_capture_dimensions(phys_w, phys_h)
}

/// Validates PNG signature, IHDR dimensions, and byte size bounds on captured screenshot bytes.
pub(crate) fn validate_capture_png_bytes(bytes: &[u8]) -> Result<(u32, u32), String> {
    if bytes.is_empty() {
        return Err("Captured PNG buffer is empty.".to_string());
    }
    if bytes.len() > MAX_CAPTURE_PNG_BYTES {
        return Err(format!(
            "Captured PNG size ({} bytes) exceeds {MAX_CAPTURE_PNG_BYTES} byte limit.",
            bytes.len()
        ));
    }
    // 8-byte PNG signature + 4-byte length + 4-byte "IHDR" + 13-byte IHDR body + 4-byte CRC = 33 bytes minimum.
    if bytes.len() < 33 {
        return Err("Captured PNG buffer is truncated.".to_string());
    }
    if &bytes[..8] != PNG_MAGIC {
        return Err("Captured buffer does not start with PNG magic bytes.".to_string());
    }
    let ihdr_len = u32::from_be_bytes(bytes[8..12].try_into().unwrap());
    if ihdr_len < 13 || &bytes[12..16] != b"IHDR" {
        return Err("Captured PNG is missing a valid IHDR chunk.".to_string());
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    validate_capture_dimensions(width, height)
}

fn ensure_invalidated(
    main_closing: &AtomicBool,
    destroy_epoch: &AtomicU64,
    start_epoch: u64,
    main_window_exists: bool,
) -> bool {
    main_closing.load(Ordering::Acquire)
        || destroy_epoch.load(Ordering::Acquire) != start_epoch
        || !main_window_exists
}

/// Destroys the hidden capture helper window immediately and invalidates in-flight captures.
/// Lock-free on `lifecycle_lock` so UI-thread CloseRequested/Destroyed events never deadlock
/// against `WebviewWindowBuilder::build()`.
pub(crate) fn destroy_capture_window(app: &AppHandle) {
    if let Some(state) = app.try_state::<EpubCaptureState>() {
        state.bump_destroy_epoch();
        state.advance_generation();
    }
    if let Some(win) = app.get_webview_window(CAPTURE_WINDOW_LABEL) {
        let _ = win.destroy();
    }
}

/// Marks the main window as closing and destroys any helper capture window.
pub(crate) fn mark_main_closing_and_destroy_capture_window(app: &AppHandle) {
    if let Some(state) = app.try_state::<EpubCaptureState>() {
        state.mark_main_closing();
    }
    if let Some(win) = app.get_webview_window(CAPTURE_WINDOW_LABEL) {
        let _ = win.destroy();
    }
}

fn resolve_main_monitor_origin(app: &AppHandle) -> (i32, i32) {
    if let Some(main_win) = app.get_webview_window("main") {
        if let Ok(Some(mon)) = main_win.current_monitor() {
            let pos = mon.position();
            return (pos.x, pos.y);
        }
        if let Ok(Some(mon)) = main_win.primary_monitor() {
            let pos = mon.position();
            return (pos.x, pos.y);
        }
    }
    (0, 0)
}

mod platform {
    use super::*;

    #[cfg(target_os = "windows")]
    pub(super) fn is_supported() -> bool {
        true
    }

    #[cfg(not(target_os = "windows"))]
    pub(super) fn is_supported() -> bool {
        false
    }

    #[cfg(target_os = "windows")]
    pub(super) fn configure_invisible_compositing_window(
        window: &WebviewWindow,
        origin_x: i32,
        origin_y: i32,
        phys_w: u32,
        phys_h: u32,
    ) -> Result<(), String> {
        use std::mem::size_of;
        use std::sync::mpsc;
        use std::time::Duration;
        use windows::Win32::Foundation::{HWND, RECT};
        use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK};
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE,
            HWND_BOTTOM, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOSENDCHANGING, SW_SHOWNOACTIVATE,
            WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
        };

        let raw_hwnd = window
            .hwnd()
            .map_err(|err| format!("Could not resolve capture window HWND: {err}"))?;
        let hwnd_raw_ptr = raw_hwnd.0 as isize;
        let (tx, rx) = mpsc::sync_channel::<Result<(), String>>(1);

        window
            .with_webview(move |webview| {
                let res = (|| -> Result<(), String> {
                    let hwnd = HWND(hwnd_raw_ptr as *mut std::ffi::c_void);
                    // SAFETY: `hwnd` belongs to the newly built helper window and we are on the main UI thread.
                    unsafe {
                        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                        let tool_bits =
                            (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0 | WS_EX_TRANSPARENT.0) as isize;
                        let app_bit = WS_EX_APPWINDOW.0 as isize;
                        let next_ex = (ex_style | tool_bits) & !app_bit;
                        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next_ex);

                        // Cloak BEFORE showing so Windows DWM never flashes the window on screen,
                        // in Taskbar, or in Alt+Tab while keeping Chromium actively compositing.
                        let cloak: u32 = 1;
                        DwmSetWindowAttribute(
                            hwnd,
                            DWMWA_CLOAK,
                            (&raw const cloak).cast(),
                            size_of::<u32>() as u32,
                        )
                        .map_err(|err| format!("DwmSetWindowAttribute(DWMWA_CLOAK) failed: {err}"))?;

                        SetWindowPos(
                            hwnd,
                            Some(HWND_BOTTOM),
                            origin_x,
                            origin_y,
                            phys_w as i32,
                            phys_h as i32,
                            SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_NOSENDCHANGING,
                        )
                        .map_err(|err| format!("SetWindowPos failed for capture helper: {err}"))?;

                        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);

                        let controller = webview.controller();
                        let _ = controller.SetIsVisible(true);
                        let _ = controller.SetBounds(RECT {
                            left: 0,
                            top: 0,
                            right: phys_w as i32,
                            bottom: phys_h as i32,
                        });
                        let _ = controller.NotifyParentWindowPositionChanged();
                    }
                    Ok(())
                })();
                let _ = tx.send(res);
            })
            .map_err(|err| format!("Failed to dispatch helper window setup: {err}"))?;

        rx.recv_timeout(Duration::from_millis(CAPTURE_TIMEOUT_MS))
            .map_err(|_| "Timed out configuring capture helper window.".to_string())?
    }

    #[cfg(not(target_os = "windows"))]
    pub(super) fn configure_invisible_compositing_window(
        _window: &WebviewWindow,
        _origin_x: i32,
        _origin_y: i32,
        _phys_w: u32,
        _phys_h: u32,
    ) -> Result<(), String> {
        Err("OS WebView capture is not implemented on this platform yet.".to_string())
    }

    #[cfg(target_os = "windows")]
    pub(super) fn capture_webview_png(window: &WebviewWindow) -> Result<Vec<u8>, String> {
        use std::sync::mpsc;
        use std::time::Duration;
        use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
        use webview2_com::CapturePreviewCompletedHandler;
        use windows::Win32::System::Com::{STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};
        use windows::Win32::UI::Shell::SHCreateMemStream;

        let (tx, rx) = mpsc::sync_channel::<Result<Vec<u8>, String>>(1);

        window
            .with_webview(move |webview| {
                let controller = webview.controller();
                // SAFETY: Running on the WebView2 STA UI thread via `with_webview`.
                unsafe {
                    let _ = controller.SetIsVisible(true);
                    let core = match controller.CoreWebView2() {
                        Ok(c) => c,
                        Err(err) => {
                            let _ = tx.send(Err(format!("CoreWebView2 unavailable: {err}")));
                            return;
                        }
                    };
                    let Some(stream) = SHCreateMemStream(None) else {
                        let _ = tx.send(Err("SHCreateMemStream failed.".to_string()));
                        return;
                    };

                    let stream_for_cb = stream.clone();
                    let tx_for_cb = tx.clone();
                    let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                        let outcome = (|| -> Result<Vec<u8>, String> {
                            result.map_err(|err| format!("CapturePreview completed with error: {err}"))?;
                            let mut stat = STATSTG::default();
                            stream_for_cb
                                .Stat(&mut stat, STATFLAG_NONAME)
                                .map_err(|err| format!("IStream::Stat failed: {err}"))?;
                            let total_u64 = stat.cbSize;
                            if total_u64 == 0 {
                                return Err("CapturePreview produced empty stream.".to_string());
                            }
                            if total_u64 > MAX_CAPTURE_PNG_BYTES as u64 {
                                return Err(format!(
                                    "CapturePreview stream ({total_u64} bytes) exceeds limit."
                                ));
                            }
                            let total_len = total_u64 as usize;
                            stream_for_cb
                                .Seek(0, STREAM_SEEK_SET, None)
                                .map_err(|err| format!("IStream::Seek failed: {err}"))?;

                            let mut buf = vec![0u8; total_len];
                            let mut offset = 0usize;
                            while offset < total_len {
                                let remaining = (total_len - offset).min(u32::MAX as usize) as u32;
                                let mut read_bytes: u32 = 0;
                                let hr = stream_for_cb.Read(
                                    buf[offset..].as_mut_ptr().cast(),
                                    remaining,
                                    Some(&mut read_bytes),
                                );
                                hr.ok()
                                    .map_err(|err| format!("IStream::Read failed: {err}"))?;
                                if read_bytes == 0 {
                                    break;
                                }
                                offset += read_bytes as usize;
                            }
                            buf.truncate(offset);
                            let _ = validate_capture_png_bytes(&buf)?;
                            Ok(buf)
                        })();
                        let _ = tx_for_cb.send(outcome);
                        Ok(())
                    }));

                    if let Err(err) = core.CapturePreview(
                        COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                        &stream,
                        &handler,
                    ) {
                        let _ = tx.send(Err(format!("ICoreWebView2::CapturePreview failed: {err}")));
                    }
                }
            })
            .map_err(|err| format!("Failed to dispatch CapturePreview: {err}"))?;

        let bytes = rx
            .recv_timeout(Duration::from_millis(CAPTURE_TIMEOUT_MS))
            .map_err(|_| "Timed out waiting for CapturePreview.".to_string())??;
        let _ = validate_capture_png_bytes(&bytes)?;
        Ok(bytes)
    }

    #[cfg(not(target_os = "windows"))]
    pub(super) fn capture_webview_png(_window: &WebviewWindow) -> Result<Vec<u8>, String> {
        // Future macOS implementation can call WKWebView::takeSnapshotWithConfiguration here.
        Err("OS WebView capture is not implemented on this platform yet.".to_string())
    }
}

/// Ensures the invisible helper WebView2 exists and matches the active sheet size and monitor DPI.
#[tauri::command]
pub async fn epub_capture_ensure(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, EpubCaptureState>,
    width_css: f64,
    height_css: f64,
    dpr: f64,
) -> Result<EpubCaptureEnsureResult, String> {
    let start_epoch = state.ensure_ticket();
    crate::book_io::ensure_main_window(&window)?;
    if !platform::is_supported() {
        return Ok(EpubCaptureEnsureResult {
            supported: false,
            physical_width: 0,
            physical_height: 0,
            generation: state.current_generation(),
            channel_token: String::new(),
        });
    }
    if state.is_main_closing() || app.get_webview_window("main").is_none() {
        return Err("Main window is closing.".to_string());
    }

    let (phys_w, phys_h) = compute_helper_physical_size(width_css, height_css, dpr)?;
    let (origin_x, origin_y) = resolve_main_monitor_origin(&app);
    let generation_arc = state.generation.clone();
    let lifecycle_lock = state.lifecycle_lock.clone();
    let main_closing_arc = state.main_closing.clone();
    let destroy_epoch_arc = state.destroy_epoch.clone();
    let channel_token_arc = state.channel_token.clone();
    let app_clone = app.clone();

    tauri::async_runtime::spawn_blocking(move || -> Result<EpubCaptureEnsureResult, String> {
        let _lifecycle_guard = lifecycle_lock.lock().unwrap_or_else(|e| e.into_inner());
        let is_invalidated = || {
            ensure_invalidated(
                &main_closing_arc,
                &destroy_epoch_arc,
                start_epoch,
                app_clone.get_webview_window("main").is_some(),
            )
        };
        if is_invalidated() {
            return Err("Capture helper invalidated before creation.".to_string());
        }

        let mut created_now = false;
        let (helper_window, token) = match app_clone.get_webview_window(CAPTURE_WINDOW_LABEL) {
            Some(existing) => {
                let stored_token = channel_token_arc
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                if stored_token.is_empty() {
                    let fresh = generate_channel_token();
                    *channel_token_arc.lock().unwrap_or_else(|e| e.into_inner()) = fresh.clone();
                    (existing, fresh)
                } else {
                    (existing, stored_token)
                }
            }
            None => {
                created_now = true;
                let fresh_token = generate_channel_token();
                *channel_token_arc.lock().unwrap_or_else(|e| e.into_inner()) = fresh_token.clone();
                let url_path = format!("epub-capture.html?ch={fresh_token}");
                let built = tauri::WebviewWindowBuilder::new(
                    &app_clone,
                    CAPTURE_WINDOW_LABEL,
                    tauri::WebviewUrl::App(url_path.into()),
                )
                .title("Setsuha Capture Helper")
                .inner_size(css_dim_for_builder(width_css), css_dim_for_builder(height_css))
                .visible(false)
                .decorations(false)
                .shadow(false)
                .skip_taskbar(true)
                .focused(false)
                .focusable(false)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .transparent(false)
                // Must match `main`'s `scrollBarStyle` in `tauri.conf.json` so WebView2 uses the same
                // environment options and shared user data directory without ERROR_INVALID_STATE.
                .scroll_bar_style(tauri::webview::ScrollBarStyle::FluentOverlay)
                .build()
                .map_err(|err| format!("Could not build capture helper WebView2: {err}"))?;
                (built, fresh_token)
            }
        };

        if is_invalidated() {
            let _ = helper_window.destroy();
            return Err("Capture helper invalidated during creation.".to_string());
        }

        if let Err(err) = platform::configure_invisible_compositing_window(
            &helper_window,
            origin_x,
            origin_y,
            phys_w,
            phys_h,
        ) {
            if created_now {
                let _ = helper_window.destroy();
            }
            return Err(err);
        }

        if is_invalidated() {
            let _ = helper_window.destroy();
            return Err("Capture helper invalidated during configuration.".to_string());
        }

        let generation = if created_now {
            generation_arc.fetch_add(1, Ordering::AcqRel) + 1
        } else {
            generation_arc.load(Ordering::Acquire)
        };

        Ok(EpubCaptureEnsureResult {
            supported: true,
            physical_width: phys_w,
            physical_height: phys_h,
            generation,
            channel_token: token,
        })
    })
    .await
    .map_err(|err| format!("Capture ensure worker failed: {err}"))?
}

fn css_dim_for_builder(dim: f64) -> f64 {
    if dim.is_finite() {
        dim.clamp(64.0, f64::from(MAX_CAPTURE_DIM))
    } else {
        800.0
    }
}

/// Captures the helper WebView2 surface as raw PNG bytes (`tauri::ipc::Response`, never JSON arrays).
#[tauri::command]
pub async fn epub_capture_screenshot(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, EpubCaptureState>,
    expected_generation: u64,
) -> Result<Response, String> {
    crate::book_io::ensure_main_window(&window)?;
    if !platform::is_supported() || state.is_main_closing() {
        return Ok(Response::new(Vec::new()));
    }
    let generation_arc = state.generation.clone();
    if generation_arc.load(Ordering::Acquire) != expected_generation {
        return Ok(Response::new(Vec::new()));
    }
    let lock_arc = state.capture_lock.clone();

    let png_bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let _guard = lock_arc.lock().unwrap_or_else(|e| e.into_inner());
        if generation_arc.load(Ordering::Acquire) != expected_generation {
            return Ok(Vec::new());
        }
        let Some(window) = app.get_webview_window(CAPTURE_WINDOW_LABEL) else {
            return Ok(Vec::new());
        };
        let bytes = platform::capture_webview_png(&window)?;
        if generation_arc.load(Ordering::Acquire) != expected_generation {
            return Ok(Vec::new());
        }
        Ok(bytes)
    })
    .await
    .map_err(|err| format!("Capture screenshot worker failed: {err}"))??;

    Ok(Response::new(png_bytes))
}

/// Destroys the helper WebView2 window immediately when Curl is turned off or book closes.
#[tauri::command]
pub fn epub_capture_destroy(window: tauri::Window, app: AppHandle) -> Result<(), String> {
    crate::book_io::ensure_main_window(&window)?;
    destroy_capture_window(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_synthetic_png(width: u32, height: u32, total_len: usize) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(total_len.max(33));
        bytes.extend_from_slice(PNG_MAGIC);
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
        bytes.extend_from_slice(&[0u8; 4]);
        while bytes.len() < total_len {
            bytes.push(0);
        }
        bytes
    }

    #[test]
    fn validate_capture_dimensions_enforces_bounds() {
        assert_eq!(validate_capture_dimensions(1, 1), Ok((1, 1)));
        assert_eq!(validate_capture_dimensions(3840, 2160), Ok((3840, 2160)));
        assert_eq!(validate_capture_dimensions(4096, 4096), Ok((4096, 4096)));

        assert!(validate_capture_dimensions(0, 100).is_err());
        assert!(validate_capture_dimensions(100, 0).is_err());
        assert!(validate_capture_dimensions(4097, 100).is_err());
        assert!(validate_capture_dimensions(100, 4097).is_err());
    }

    #[test]
    fn compute_helper_physical_size_handles_dpi_and_invalid_inputs() {
        assert_eq!(compute_helper_physical_size(1200.0, 800.0, 1.5), Ok((1800, 1200)));
        assert_eq!(compute_helper_physical_size(1920.0, 1080.0, 2.0), Ok((3840, 2160)));
        assert!(compute_helper_physical_size(0.0, 800.0, 1.0).is_err());
        assert!(compute_helper_physical_size(800.0, f64::NAN, 1.0).is_err());
        assert!(compute_helper_physical_size(3000.0, 3000.0, 2.0).is_err());
    }

    #[test]
    fn validate_capture_png_bytes_checks_magic_ihdr_dims_and_size() {
        let valid = make_synthetic_png(1280, 720, 64);
        assert_eq!(validate_capture_png_bytes(&valid), Ok((1280, 720)));

        assert!(validate_capture_png_bytes(&[]).is_err());
        assert!(validate_capture_png_bytes(&valid[..20]).is_err());

        let mut bad_magic = valid.clone();
        bad_magic[0] = b'X';
        assert!(validate_capture_png_bytes(&bad_magic).is_err());

        let mut bad_chunk = valid.clone();
        bad_chunk[12..16].copy_from_slice(b"NOPE");
        assert!(validate_capture_png_bytes(&bad_chunk).is_err());

        let too_wide = make_synthetic_png(4097, 100, 64);
        assert!(validate_capture_png_bytes(&too_wide).is_err());

        let oversized_payload = make_synthetic_png(1280, 720, MAX_CAPTURE_PNG_BYTES + 1);
        assert!(validate_capture_png_bytes(&oversized_payload).is_err());
    }

    #[test]
    fn capture_state_aborts_on_closing_epoch_bump_or_missing_main_window() {
        let state = EpubCaptureState::new();
        let epoch0 = state.current_destroy_epoch();
        assert!(!state.should_abort_build(epoch0, true));
        assert!(state.should_abort_build(epoch0, false));

        let epoch1 = state.bump_destroy_epoch();
        assert_ne!(epoch1, epoch0);
        assert!(state.should_abort_build(epoch0, true));
        assert!(!state.should_abort_build(epoch1, true));

        state.mark_main_closing();
        let epoch2 = state.current_destroy_epoch();
        assert!(state.is_main_closing());
        assert!(state.should_abort_build(epoch1, true));
        assert!(state.should_abort_build(epoch2, true));

        let t1 = generate_channel_token();
        let t2 = generate_channel_token();
        assert_eq!(t1.len(), 32);
        assert_ne!(t1, t2);
    }

    #[test]
    fn ensure_ticket_from_command_entry_is_invalidated_by_destroy_while_queued() {
        let state = EpubCaptureState::new();
        let ticket = state.ensure_ticket();
        assert!(!state.should_abort_build(ticket, true));

        // A close/destroy arriving while ensure is queued bumps the epoch and cancels it.
        state.bump_destroy_epoch();
        state.advance_generation();
        assert!(state.should_abort_build(ticket, true));

        // A subsequent ensure after the destroy takes a fresh ticket and proceeds normally.
        let fresh_ticket = state.ensure_ticket();
        assert_ne!(fresh_ticket, ticket);
        assert!(!state.should_abort_build(fresh_ticket, true));

        // Once the main window is closing, even a newly taken ticket aborts.
        state.mark_main_closing();
        assert!(state.should_abort_build(state.ensure_ticket(), true));
    }
}
