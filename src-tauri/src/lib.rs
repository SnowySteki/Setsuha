mod book_io;
mod cbz;
mod epub;
mod epub_capture;
mod fonts;
mod memory;
mod pdf;
mod pdf_cache;
mod pdf_worker;
mod startup;
mod storage;
mod system_actions;
mod thumbnails;

pub use pdf_worker::maybe_run_pdf_worker;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

const PORTABLE_MARKER_FILE: &str = "portable.txt";
const PORTABLE_DATA_DIR_NAME: &str = "data";

/// Returns `<exe_dir>/data` when a `portable.txt` marker file sits next to `setsuha.exe`.
/// Keeps settings, reading progress, disk caches, and WebView2 data inside that folder
/// without writing to Windows AppData.
fn resolve_portable_data_dir_from_exe_dir(exe_dir: &Path) -> Option<PathBuf> {
    if exe_dir.join(PORTABLE_MARKER_FILE).is_file() {
        Some(exe_dir.join(PORTABLE_DATA_DIR_NAME))
    } else {
        None
    }
}

fn resolve_portable_data_dir() -> Option<PathBuf> {
    let exe_path = std::env::current_exe().ok()?;
    let exe_dir = exe_path.parent()?;
    resolve_portable_data_dir_from_exe_dir(exe_dir)
}

struct WindowSizeState(Mutex<storage::SavedWindowSize>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PhysicalRect {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: u32,
    pub(crate) height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct MonitorBounds {
    pub(crate) frame: PhysicalRect,
    pub(crate) work_area: PhysicalRect,
    pub(crate) scale_factor: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CenteredWindowPlacement {
    pub(crate) logical_width: u32,
    pub(crate) logical_height: u32,
    pub(crate) physical_width: u32,
    pub(crate) physical_height: u32,
    pub(crate) physical_x: i32,
    pub(crate) physical_y: i32,
}

/// Checks whether `(x, y)` lies inside `[rect.x, rect.x + rect.width) × [rect.y, rect.y + rect.height)`.
pub(crate) fn rect_contains_point(rect: PhysicalRect, x: i32, y: i32) -> bool {
    let left = i64::from(rect.x);
    let top = i64::from(rect.y);
    let right = left + i64::from(rect.width);
    let bottom = top + i64::from(rect.height);
    let px = i64::from(x);
    let py = i64::from(y);
    px >= left && px < right && py >= top && py < bottom
}

/// Picks the monitor containing `cursor_pos`, falling back safely to `primary_index` or index `0`.
pub(crate) fn select_monitor_for_cursor(
    monitors: &[MonitorBounds],
    cursor_pos: Option<(i32, i32)>,
    primary_index: Option<usize>,
) -> Option<usize> {
    if monitors.is_empty() {
        return None;
    }
    if let Some((cx, cy)) = cursor_pos {
        if let Some(idx) = monitors.iter().position(|m| rect_contains_point(m.frame, cx, cy)) {
            return Some(idx);
        }
        if let Some(idx) = monitors
            .iter()
            .position(|m| rect_contains_point(m.work_area, cx, cy))
        {
            return Some(idx);
        }
    }
    primary_index
        .filter(|&idx| idx < monitors.len())
        .or(Some(0))
}

/// Clamps saved logical window dimensions to `monitor`'s work area and centers it in physical pixels.
pub(crate) fn compute_centered_window_placement(
    saved_width: u32,
    saved_height: u32,
    monitor: &MonitorBounds,
) -> CenteredWindowPlacement {
    let scale = if monitor.scale_factor.is_finite() && monitor.scale_factor > 0.0 {
        monitor.scale_factor
    } else {
        1.0
    };
    let work = monitor.work_area;
    let work_log_w = (f64::from(work.width) / scale).floor().max(0.0) as u32;
    let work_log_h = (f64::from(work.height) / scale).floor().max(0.0) as u32;
    let max_bounds = (work.width > 0 && work.height > 0).then_some((work_log_w, work_log_h));

    let (logical_width, logical_height) =
        storage::clamp_window_size(saved_width, saved_height, max_bounds);

    let mut physical_width = (f64::from(logical_width) * scale)
        .round()
        .clamp(1.0, f64::from(u32::MAX)) as u32;
    let mut physical_height = (f64::from(logical_height) * scale)
        .round()
        .clamp(1.0, f64::from(u32::MAX)) as u32;

    if work.width > 0 && logical_width <= work_log_w {
        physical_width = physical_width.min(work.width);
    }
    if work.height > 0 && logical_height <= work_log_h {
        physical_height = physical_height.min(work.height);
    }

    let offset_x = ((i64::from(work.width) - i64::from(physical_width)) / 2).max(0);
    let offset_y = ((i64::from(work.height) - i64::from(physical_height)) / 2).max(0);
    let physical_x =
        (i64::from(work.x) + offset_x).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32;
    let physical_y =
        (i64::from(work.y) + offset_y).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32;

    CenteredWindowPlacement {
        logical_width,
        logical_height,
        physical_width,
        physical_height,
        physical_x,
        physical_y,
    }
}

#[cfg(target_os = "windows")]
fn current_cursor_position() -> Option<(i32, i32)> {
    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetCursorPos(lp_point: *mut Point) -> i32;
    }
    let mut pt = Point { x: 0, y: 0 };
    // SAFETY: `pt` is a valid, aligned stack struct writable by Win32 `GetCursorPos`.
    let ok = unsafe { GetCursorPos(&mut pt) };
    (ok != 0).then_some((pt.x, pt.y))
}

#[cfg(not(target_os = "windows"))]
fn current_cursor_position() -> Option<(i32, i32)> {
    None
}

fn monitor_to_bounds(monitor: &tauri::Monitor) -> MonitorBounds {
    let pos = monitor.position();
    let size = monitor.size();
    let work = monitor.work_area();
    MonitorBounds {
        frame: PhysicalRect {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        },
        work_area: PhysicalRect {
            x: work.position.x,
            y: work.position.y,
            width: work.size.width,
            height: work.size.height,
        },
        scale_factor: monitor.scale_factor(),
    }
}

fn monitors_match(a: &tauri::Monitor, b: &tauri::Monitor) -> bool {
    a.position() == b.position()
        && a.size() == b.size()
        && a.work_area().position == b.work_area().position
        && a.work_area().size == b.work_area().size
}

// Setsuha app entry point (shared by the Windows program and future platforms).
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let portable_data_dir = resolve_portable_data_dir();
    let is_portable = portable_data_dir.is_some();
    let mut context = tauri::generate_context!();
    if let Some(ref portable_dir) = portable_data_dir {
        let _ = std::fs::create_dir_all(portable_dir);
        context.config_mut().app.app_directories_override =
            Some(tauri::utils::config::AppDirectoriesOverride::Root(portable_dir.clone()));
    }

    tauri::Builder::default()
        .setup(move |app| {
            let app_cache_dir = app.path().app_cache_dir().ok();
            if !is_portable && let Some(cache_root) = app_cache_dir.as_deref() {
                pdf_cache::migrate_legacy_fit_cache_if_needed(cache_root);
            }
            let fit_cache_dir = app_cache_dir.as_ref().map(|dir| dir.join("pdf-fit-v1"));
            let thumb_cache_dir = app_cache_dir.map(|dir| dir.join("thumbs-v1"));
            let app_data_dir = app.path().app_data_dir().ok();
            if !is_portable && let Some(data_root) = app_data_dir.as_deref() {
                storage::migrate_legacy_stores_if_needed(data_root);
            }
            let sweep_data_dir = app_data_dir.clone();
            let _ = std::thread::Builder::new()
                .name("setsuha-orphan-sweep".to_string())
                .spawn(move || {
                    let _ = book_io::sweep_orphaned_temp_uploads();
                    if let Some(data_dir) = sweep_data_dir {
                        let _ = storage::sweep_orphaned_storage_tmps(&data_dir);
                    }
                });
            let storage_state = storage::StorageState::new(app_data_dir);
            let saved_win = storage_state.load_window_size();
            let saved_theme = storage_state.load_theme();
            let target_win = saved_win.unwrap_or_default();
            let mut initial_win = target_win;

            if let Some(window) = app.get_webview_window("main") {
                let win_theme = match saved_theme {
                    storage::SavedTheme::Light => Some(tauri::Theme::Light),
                    storage::SavedTheme::Dark => Some(tauri::Theme::Dark),
                    storage::SavedTheme::System => None,
                };
                let _ = window.set_theme(win_theme);

                let primary_mon = window.primary_monitor().ok().flatten();
                let mut raw_monitors = window.available_monitors().unwrap_or_default();
                if raw_monitors.is_empty()
                    && let Some(fallback_mon) = primary_mon
                        .clone()
                        .or_else(|| window.current_monitor().ok().flatten())
                {
                    raw_monitors.push(fallback_mon);
                }

                let primary_index = primary_mon.as_ref().and_then(|pm| {
                    raw_monitors.iter().position(|m| monitors_match(m, pm))
                });
                let monitor_bounds: Vec<MonitorBounds> =
                    raw_monitors.iter().map(monitor_to_bounds).collect();
                let cursor_pos = current_cursor_position().or_else(|| {
                    window
                        .cursor_position()
                        .ok()
                        .map(|p| (p.x.round() as i32, p.y.round() as i32))
                });

                if let Some(mon_idx) =
                    select_monitor_for_cursor(&monitor_bounds, cursor_pos, primary_index)
                {
                    let placement = compute_centered_window_placement(
                        target_win.width,
                        target_win.height,
                        &monitor_bounds[mon_idx],
                    );
                    initial_win = storage::SavedWindowSize {
                        width: placement.logical_width,
                        height: placement.logical_height,
                        maximized: target_win.maximized,
                    };
                    let target_pos = tauri::Position::Physical(tauri::PhysicalPosition::new(
                        placement.physical_x,
                        placement.physical_y,
                    ));
                    let target_size = tauri::Size::Physical(tauri::PhysicalSize::new(
                        placement.physical_width,
                        placement.physical_height,
                    ));
                    // Move onto the cursor's monitor before sizing so mixed-DPI WM_DPICHANGED
                    // cannot rescale the initial bounds off the target monitor, then re-center.
                    let _ = window.set_position(target_pos);
                    let _ = window.set_size(target_size);
                    let _ = window.set_position(target_pos);
                    if target_win.maximized {
                        let _ = window.maximize();
                    }
                } else {
                    let (w, h) =
                        storage::clamp_window_size(target_win.width, target_win.height, None);
                    initial_win = storage::SavedWindowSize {
                        width: w,
                        height: h,
                        maximized: target_win.maximized,
                    };
                    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
                        f64::from(w),
                        f64::from(h),
                    )));
                    let _ = window.center();
                    if target_win.maximized {
                        let _ = window.maximize();
                    }
                }
            }

            let reader_budget = memory::get_reader_memory_budget();
            app.manage(cbz::CbzState::new());
            app.manage(epub::EpubState::new());
            app.manage(epub_capture::EpubCaptureState::new());
            app.manage(pdf::PdfState::with_cache_dir(fit_cache_dir));
            app.manage(thumbnails::ThumbnailState::new(thumb_cache_dir, &reader_budget));
            let startup_state = startup::StartupState::from_env();
            app.manage(startup_state);
            app.manage(storage_state);
            app.manage(WindowSizeState(Mutex::new(initial_win)));
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                tauri::WindowEvent::Resized(physical_size) => {
                    if window.is_minimized().unwrap_or(false)
                        || physical_size.width == 0
                        || physical_size.height == 0
                    {
                        return;
                    }
                    let is_max = window.is_maximized().unwrap_or(false);
                    let win_state = window.app_handle().state::<WindowSizeState>();
                    let mut guard = win_state.0.lock().unwrap_or_else(|e| e.into_inner());
                    if is_max {
                        // Preserve the last un-maximized width/height so un-maximizing restores cleanly.
                        guard.maximized = true;
                    } else {
                        let scale = window.scale_factor().unwrap_or(1.0);
                        let logical = physical_size.to_logical::<f64>(scale);
                        let (w, h) = storage::clamp_window_size(
                            logical.width.round().max(0.0) as u32,
                            logical.height.round().max(0.0) as u32,
                            None,
                        );
                        guard.width = w;
                        guard.height = h;
                        guard.maximized = false;
                    }
                }
                tauri::WindowEvent::CloseRequested { .. } => {
                    let win_state = window.app_handle().state::<WindowSizeState>();
                    let snapshot = {
                        let mut guard = win_state.0.lock().unwrap_or_else(|e| e.into_inner());
                        if !window.is_minimized().unwrap_or(false) {
                            let is_max = window.is_maximized().unwrap_or(false);
                            if is_max {
                                guard.maximized = true;
                            } else if let Ok(inner) = window.inner_size()
                                && inner.width > 0
                                && inner.height > 0
                            {
                                let scale = window.scale_factor().unwrap_or(1.0);
                                let logical = inner.to_logical::<f64>(scale);
                                let (w, h) = storage::clamp_window_size(
                                    logical.width.round().max(0.0) as u32,
                                    logical.height.round().max(0.0) as u32,
                                    None,
                                );
                                guard.width = w;
                                guard.height = h;
                                guard.maximized = false;
                            }
                        }
                        *guard
                    };
                    let _ = window
                        .app_handle()
                        .state::<storage::StorageState>()
                        .save_window_size(snapshot);
                    epub_capture::mark_main_closing_and_destroy_capture_window(window.app_handle());
                    window.app_handle().state::<pdf::PdfState>().shutdown();
                }
                tauri::WindowEvent::Destroyed => {
                    epub_capture::mark_main_closing_and_destroy_capture_window(window.app_handle());
                    window.app_handle().state::<pdf::PdfState>().shutdown();
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            startup::get_startup_file_info,
            startup::read_startup_file_slice,
            startup::clear_startup_file,
            storage::storage_read_json,
            storage::storage_write_json,
            cbz::cbz_open_file,
            cbz::cbz_open_startup_file,
            cbz::cbz_append_stream_chunk,
            cbz::cbz_finish_stream_open,
            cbz::cbz_read_page,
            cbz::cbz_render_thumbnail,
            cbz::cbz_close,
            epub::epub_open_file,
            epub::epub_open_startup_file,
            epub::epub_append_stream_chunk,
            epub::epub_finish_stream_open,
            epub::epub_read_entry,
            epub::epub_render_thumbnail,
            epub::epub_close,
            epub_capture::epub_capture_ensure,
            epub_capture::epub_capture_screenshot,
            epub_capture::epub_capture_destroy,
            pdf::pdf_open_file,
            pdf::pdf_open_startup_file,
            pdf::pdf_append_stream_chunk,
            pdf::pdf_finish_stream_open,
            pdf::pdf_get_cache_budget,
            pdf::pdf_render_page,
            pdf::pdf_render_thumbnail,
            pdf::pdf_warm_fit_page,
            pdf::pdf_prerender_zoom_page,
            pdf::pdf_get_page_metadata,
            pdf::pdf_get_toc,
            pdf::pdf_search_text,
            pdf::pdf_cancel_search,
            pdf::pdf_extract_page_image,
            pdf::pdf_close,
            book_io::open_external_url,
            fonts::list_system_fonts,
            memory::get_memory_usage,
            memory::get_reader_memory_budget,
            system_actions::clipboard_read_text,
            system_actions::clipboard_write_text,
            system_actions::clipboard_write_image,
            system_actions::save_image_file,
            system_actions::trigger_voice_typing,
        ])
        .run(context)
        .expect("error while running Setsuha");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_monitor(
        frame: (i32, i32, u32, u32),
        work_area: (i32, i32, u32, u32),
        scale_factor: f64,
    ) -> MonitorBounds {
        MonitorBounds {
            frame: PhysicalRect {
                x: frame.0,
                y: frame.1,
                width: frame.2,
                height: frame.3,
            },
            work_area: PhysicalRect {
                x: work_area.0,
                y: work_area.1,
                width: work_area.2,
                height: work_area.3,
            },
            scale_factor,
        }
    }

    #[test]
    fn select_monitor_matches_cursor_including_negative_coords_and_falls_back_safely() {
        let monitors = vec![
            // Left secondary monitor at negative X coordinates (1080p)
            make_monitor((-1920, 0, 1920, 1080), (-1920, 0, 1920, 1032), 1.0),
            // Primary 4K monitor at origin (with taskbar at bottom)
            make_monitor((0, 0, 3840, 2160), (0, 0, 3840, 2088), 1.5),
            // Right monitor above baseline
            make_monitor((3840, -200, 2560, 1440), (3840, -200, 2560, 1392), 1.25),
        ];

        assert_eq!(select_monitor_for_cursor(&monitors, Some((-500, 400)), Some(1)), Some(0));
        assert_eq!(select_monitor_for_cursor(&monitors, Some((0, 0)), Some(1)), Some(1));
        assert_eq!(select_monitor_for_cursor(&monitors, Some((4200, -50)), Some(1)), Some(2));
        // Taskbar area inside monitor frame still resolves to that monitor.
        assert_eq!(select_monitor_for_cursor(&monitors, Some((100, 2150)), Some(0)), Some(1));

        // Out-of-bounds or missing cursor falls back cleanly to primary, then index 0.
        assert_eq!(select_monitor_for_cursor(&monitors, Some((99_999, 99_999)), Some(1)), Some(1));
        assert_eq!(select_monitor_for_cursor(&monitors, None, Some(2)), Some(2));
        assert_eq!(select_monitor_for_cursor(&monitors, None, Some(99)), Some(0));
        assert_eq!(select_monitor_for_cursor(&monitors, None, None), Some(0));
        assert_eq!(select_monitor_for_cursor(&[], Some((10, 10)), Some(0)), None);
    }

    #[test]
    fn compute_centered_window_placement_clamps_to_work_area_and_centers_across_dpi() {
        // 1080p monitor with top-left offset and taskbar (work area 1920x1032 at (-1920, 48))
        let left_hd = make_monitor((-1920, 0, 1920, 1080), (-1920, 48, 1920, 1032), 1.0);
        let normal = compute_centered_window_placement(1100, 750, &left_hd);
        assert_eq!(
            normal,
            CenteredWindowPlacement {
                logical_width: 1100,
                logical_height: 750,
                physical_width: 1100,
                physical_height: 750,
                physical_x: -1920 + (1920 - 1100) / 2,
                physical_y: 48 + (1032 - 750) / 2,
            }
        );

        // Oversized saved window clamps cleanly to the target monitor's work area.
        let clamped_big = compute_centered_window_placement(3200, 2000, &left_hd);
        assert_eq!(
            clamped_big,
            CenteredWindowPlacement {
                logical_width: 1920,
                logical_height: 1032,
                physical_width: 1920,
                physical_height: 1032,
                physical_x: -1920,
                physical_y: 48,
            }
        );

        // High-DPI 150% monitor (3840x2088 physical work area -> 2560x1392 logical)
        let hidpi = make_monitor((0, 0, 3840, 2160), (0, 0, 3840, 2088), 1.5);
        let scaled = compute_centered_window_placement(1200, 800, &hidpi);
        assert_eq!(scaled.logical_width, 1200);
        assert_eq!(scaled.logical_height, 800);
        assert_eq!(scaled.physical_width, 1800);
        assert_eq!(scaled.physical_height, 1200);
        assert_eq!(scaled.physical_x, (3840 - 1800) / 2);
        assert_eq!(scaled.physical_y, (2088 - 1200) / 2);

        // Tiny undersized saved dimensions clamp up to minimum bounds.
        let clamped_small = compute_centered_window_placement(100, 100, &hidpi);
        assert_eq!(clamped_small.logical_width, storage::MIN_WINDOW_WIDTH);
        assert_eq!(clamped_small.logical_height, storage::MIN_WINDOW_HEIGHT);

        // Tiny monitor smaller than minimum size still never places top-left outside work area.
        let tiny_mon = make_monitor((100, 50, 400, 300), (100, 50, 400, 300), 1.0);
        let on_tiny = compute_centered_window_placement(1100, 750, &tiny_mon);
        assert_eq!(on_tiny.logical_width, storage::MIN_WINDOW_WIDTH);
        assert_eq!(on_tiny.logical_height, storage::MIN_WINDOW_HEIGHT);
        assert_eq!(on_tiny.physical_x, 100);
        assert_eq!(on_tiny.physical_y, 50);
    }

    #[test]
    fn resolve_portable_data_dir_detects_marker_file_only() {
        let unique = format!(
            "setsuha-portable-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        let root = std::env::temp_dir().join(unique);
        std::fs::create_dir_all(&root).expect("create temp dir");

        assert_eq!(resolve_portable_data_dir_from_exe_dir(&root), None);

        // A folder named `portable.txt` must not activate portable mode; only a file does.
        let marker_path = root.join(PORTABLE_MARKER_FILE);
        std::fs::create_dir_all(&marker_path).expect("create marker directory");
        assert_eq!(resolve_portable_data_dir_from_exe_dir(&root), None);
        std::fs::remove_dir_all(&marker_path).expect("remove marker directory");

        std::fs::write(&marker_path, b"portable").expect("write portable marker file");
        assert_eq!(
            resolve_portable_data_dir_from_exe_dir(&root),
            Some(root.join(PORTABLE_DATA_DIR_NAME))
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
