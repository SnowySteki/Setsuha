// Reports current app RAM usage by summing Setsuha and its WebView2 child processes,
// and computes shared system-RAM budget tiers across PDF, EPUB, and CBZ readers.

use serde::Serialize;

pub(crate) const DEFAULT_SYSTEM_RAM_BYTES: u64 = 16 * 1024 * 1024 * 1024;
pub(crate) const LOW_RAM_THRESHOLD_BYTES: u64 = 10 * 1024 * 1024 * 1024;
pub(crate) const HIGH_RAM_THRESHOLD_BYTES: u64 = 24 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SystemRamTier {
    Low,
    Medium,
    High,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderMemoryBudget {
    pub system_ram_bytes: u64,
    pub ram_tier: SystemRamTier,
    pub cbz_decoded_cache_bytes: usize,
    pub epub_fxl_loaded_bytes: usize,
    pub thumbnail_webview_cache_bytes: usize,
    pub thumbnail_max_entries: u32,
    pub thumbnail_rust_cache_bytes: usize,
    pub thumbnail_disk_cache_bytes: u64,
    pub thumbnail_concurrency: u32,
}

pub(crate) fn classify_system_ram(system_ram_bytes: Option<u64>) -> (u64, SystemRamTier) {
    let ram = system_ram_bytes
        .filter(|&bytes| bytes > 0)
        .unwrap_or(DEFAULT_SYSTEM_RAM_BYTES);
    let tier = if ram <= LOW_RAM_THRESHOLD_BYTES {
        SystemRamTier::Low
    } else if ram >= HIGH_RAM_THRESHOLD_BYTES {
        SystemRamTier::High
    } else {
        SystemRamTier::Medium
    };
    (ram, tier)
}

pub(crate) fn compute_reader_memory_budget(system_ram_bytes: Option<u64>) -> ReaderMemoryBudget {
    let (ram, tier) = classify_system_ram(system_ram_bytes);
    match tier {
        SystemRamTier::Low => ReaderMemoryBudget {
            system_ram_bytes: ram,
            ram_tier: tier,
            cbz_decoded_cache_bytes: 128 * 1024 * 1024,
            epub_fxl_loaded_bytes: 64 * 1024 * 1024,
            thumbnail_webview_cache_bytes: 12 * 1024 * 1024,
            thumbnail_max_entries: 64,
            thumbnail_rust_cache_bytes: 4 * 1024 * 1024,
            thumbnail_disk_cache_bytes: 32 * 1024 * 1024,
            thumbnail_concurrency: 2,
        },
        SystemRamTier::Medium => ReaderMemoryBudget {
            system_ram_bytes: ram,
            ram_tier: tier,
            cbz_decoded_cache_bytes: 256 * 1024 * 1024,
            epub_fxl_loaded_bytes: 128 * 1024 * 1024,
            thumbnail_webview_cache_bytes: 24 * 1024 * 1024,
            thumbnail_max_entries: 128,
            thumbnail_rust_cache_bytes: 8 * 1024 * 1024,
            thumbnail_disk_cache_bytes: 64 * 1024 * 1024,
            thumbnail_concurrency: 2,
        },
        SystemRamTier::High => ReaderMemoryBudget {
            system_ram_bytes: ram,
            ram_tier: tier,
            cbz_decoded_cache_bytes: 384 * 1024 * 1024,
            epub_fxl_loaded_bytes: 256 * 1024 * 1024,
            thumbnail_webview_cache_bytes: 36 * 1024 * 1024,
            thumbnail_max_entries: 192,
            thumbnail_rust_cache_bytes: 12 * 1024 * 1024,
            thumbnail_disk_cache_bytes: 96 * 1024 * 1024,
            thumbnail_concurrency: 3,
        },
    }
}

/// Returns shared RAM-tier ceilings for CBZ and fixed-layout EPUB caches.
#[tauri::command]
pub fn get_reader_memory_budget() -> ReaderMemoryBudget {
    compute_reader_memory_budget(detect_system_ram_bytes())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppMemoryUsage {
    pub total_ram_bytes: u64,
    pub app_ram_bytes: u64,
    pub webview_ram_bytes: u64,
    pub working_set_bytes: u64,
    pub process_count: u32,
}

#[cfg(any(target_os = "windows", test))]
fn exe_name_from_wide(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

#[cfg(any(target_os = "windows", test))]
fn is_app_process_exe(exe_name: &str, root_exe_name: Option<&str>) -> bool {
    let trimmed = exe_name.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.eq_ignore_ascii_case("setsuha.exe") || trimmed.eq_ignore_ascii_case("setsuha") {
        return true;
    }
    if let Some(root_name) = root_exe_name
        && !root_name.is_empty()
        && trimmed.eq_ignore_ascii_case(root_name)
    {
        return true;
    }
    false
}

/// Returns RAM usage across Setsuha and any helper processes (such as WebView2).
#[tauri::command]
pub async fn get_memory_usage() -> Option<AppMemoryUsage> {
    tauri::async_runtime::spawn_blocking(measure_process_tree_memory)
        .await
        .ok()
        .flatten()
}

#[cfg(target_os = "windows")]
pub(crate) fn measure_process_tree_memory() -> Option<AppMemoryUsage> {
    use std::collections::{HashMap, HashSet};
    use std::ffi::c_void;
    use std::mem::size_of;

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const INVALID_HANDLE_VALUE: isize = -1;
    const MAX_PATH: usize = 260;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; MAX_PATH],
    }

    #[repr(C)]
    struct ProcessMemoryCountersEx {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
        private_usage: usize,
    }

    #[repr(C)]
    struct ProcessMemoryCountersEx2 {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
        private_usage: usize,
        private_working_set_size: usize,
        shared_commit_usage: u64,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> isize;
        fn Process32FirstW(h_snapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> isize;
        fn K32GetProcessMemoryInfo(
            process: isize,
            ppsmem_counters: *mut c_void,
            cb: u32,
        ) -> i32;
        fn CloseHandle(h_object: isize) -> i32;
    }

    struct HandleGuard(isize);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            if self.0 != 0 && self.0 != INVALID_HANDLE_VALUE {
                // Safety: handle was returned by a Win32 snapshot or OpenProcess call.
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    fn read_process_memory(pid: u32) -> Option<(u64, u64)> {
        // Safety: standard Win32 handle lookup with read-only memory query rights.
        let raw_handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if raw_handle == 0 || raw_handle == INVALID_HANDLE_VALUE {
            return None;
        }
        let _guard = HandleGuard(raw_handle);

        // Prefer PrivateWorkingSetSize (matches Windows Task Manager's Memory column).
        let mut ex2: ProcessMemoryCountersEx2 = unsafe { std::mem::zeroed() };
        ex2.cb = size_of::<ProcessMemoryCountersEx2>() as u32;
        let ok_ex2 = unsafe {
            K32GetProcessMemoryInfo(
                raw_handle,
                (&raw mut ex2).cast::<c_void>(),
                ex2.cb,
            )
        };
        if ok_ex2 != 0 {
            let private_ram = if ex2.private_working_set_size > 0 {
                ex2.private_working_set_size as u64
            } else {
                ex2.private_usage as u64
            };
            return Some((private_ram, ex2.working_set_size as u64));
        }

        // Fallback for older Windows versions without PROCESS_MEMORY_COUNTERS_EX2.
        let mut ex: ProcessMemoryCountersEx = unsafe { std::mem::zeroed() };
        ex.cb = size_of::<ProcessMemoryCountersEx>() as u32;
        let ok_ex = unsafe {
            K32GetProcessMemoryInfo(
                raw_handle,
                (&raw mut ex).cast::<c_void>(),
                ex.cb,
            )
        };
        if ok_ex != 0 {
            return Some((ex.private_usage as u64, ex.working_set_size as u64));
        }

        None
    }

    let root_pid = std::process::id();
    let mut relations: Vec<(u32, u32)> = Vec::new();
    let mut exe_names: HashMap<u32, String> = HashMap::new();

    // Safety: captures a point-in-time process list to find all descendant WebView2 and worker processes.
    let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snap != 0 && snap != INVALID_HANDLE_VALUE {
        let _snap_guard = HandleGuard(snap);
        let mut entry: ProcessEntry32W = unsafe { std::mem::zeroed() };
        entry.dw_size = size_of::<ProcessEntry32W>() as u32;

        if unsafe { Process32FirstW(snap, &raw mut entry) } != 0 {
            loop {
                relations.push((entry.th32_process_id, entry.th32_parent_process_id));
                exe_names.insert(entry.th32_process_id, exe_name_from_wide(&entry.sz_exe_file));
                if unsafe { Process32NextW(snap, &raw mut entry) } == 0 {
                    break;
                }
            }
        }
    }

    let mut tree_pids: HashSet<u32> = HashSet::new();
    tree_pids.insert(root_pid);
    let mut added = true;
    while added {
        added = false;
        for &(pid, ppid) in &relations {
            if pid != 0 && tree_pids.contains(&ppid) && tree_pids.insert(pid) {
                added = true;
            }
        }
    }

    let root_exe_name = exe_names.get(&root_pid).map(String::as_str);
    let mut app_ram_bytes = 0u64;
    let mut webview_ram_bytes = 0u64;
    let mut working_set_bytes = 0u64;
    let mut process_count = 0u32;

    for pid in tree_pids {
        if let Some((ram, ws)) = read_process_memory(pid) {
            process_count += 1;
            working_set_bytes = working_set_bytes.saturating_add(ws);
            let is_app_proc = pid == root_pid
                || exe_names
                    .get(&pid)
                    .is_some_and(|name| is_app_process_exe(name, root_exe_name));
            if is_app_proc {
                app_ram_bytes = app_ram_bytes.saturating_add(ram);
            } else {
                webview_ram_bytes = webview_ram_bytes.saturating_add(ram);
            }
        }
    }

    if process_count == 0 {
        return None;
    }

    Some(AppMemoryUsage {
        total_ram_bytes: app_ram_bytes.saturating_add(webview_ram_bytes),
        app_ram_bytes,
        webview_ram_bytes,
        working_set_bytes,
        process_count,
    })
}

/// Returns total installed physical system RAM in bytes via Win32 `GlobalMemoryStatusEx`.
#[cfg(target_os = "windows")]
pub(crate) fn detect_system_ram_bytes() -> Option<u64> {
    use std::mem::size_of;

    #[repr(C)]
    struct MemoryStatusEx {
        dw_length: u32,
        dw_memory_load: u32,
        ull_total_phys: u64,
        ull_avail_phys: u64,
        ull_total_page_file: u64,
        ull_avail_page_file: u64,
        ull_total_virtual: u64,
        ull_avail_virtual: u64,
        ull_avail_extended_virtual: u64,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
    }

    // Safety: zero-initialized Win32 struct with `dw_length` set to exact size.
    let mut status: MemoryStatusEx = unsafe { std::mem::zeroed() };
    status.dw_length = size_of::<MemoryStatusEx>() as u32;
    let ok = unsafe { GlobalMemoryStatusEx(&raw mut status) };
    if ok != 0 && status.ull_total_phys > 0 {
        Some(status.ull_total_phys)
    } else {
        None
    }
}

// Other desktop platforms will use their native memory APIs when targeted later.
#[cfg(not(target_os = "windows"))]
pub(crate) fn measure_process_tree_memory() -> Option<AppMemoryUsage> {
    None
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn detect_system_ram_bytes() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reader_memory_budget_scales_across_ram_tiers() {
        let low = compute_reader_memory_budget(Some(8 * 1024 * 1024 * 1024));
        assert_eq!(low.ram_tier, SystemRamTier::Low);
        assert_eq!(low.cbz_decoded_cache_bytes, 128 * 1024 * 1024);
        assert_eq!(low.epub_fxl_loaded_bytes, 64 * 1024 * 1024);
        assert_eq!(low.thumbnail_webview_cache_bytes, 12 * 1024 * 1024);
        assert_eq!(low.thumbnail_max_entries, 64);
        assert_eq!(low.thumbnail_rust_cache_bytes, 4 * 1024 * 1024);
        assert_eq!(low.thumbnail_disk_cache_bytes, 32 * 1024 * 1024);
        assert_eq!(low.thumbnail_concurrency, 2);

        let mid = compute_reader_memory_budget(Some(16 * 1024 * 1024 * 1024));
        assert_eq!(mid.ram_tier, SystemRamTier::Medium);
        assert_eq!(mid.cbz_decoded_cache_bytes, 256 * 1024 * 1024);
        assert_eq!(mid.epub_fxl_loaded_bytes, 128 * 1024 * 1024);
        assert_eq!(mid.thumbnail_webview_cache_bytes, 24 * 1024 * 1024);
        assert_eq!(mid.thumbnail_max_entries, 128);
        assert_eq!(mid.thumbnail_rust_cache_bytes, 8 * 1024 * 1024);
        assert_eq!(mid.thumbnail_disk_cache_bytes, 64 * 1024 * 1024);
        assert_eq!(mid.thumbnail_concurrency, 2);

        let fallback = compute_reader_memory_budget(None);
        assert_eq!(fallback.ram_tier, SystemRamTier::Medium);
        assert_eq!(fallback.cbz_decoded_cache_bytes, 256 * 1024 * 1024);
        assert_eq!(fallback.epub_fxl_loaded_bytes, 128 * 1024 * 1024);
        assert_eq!(fallback.thumbnail_webview_cache_bytes, 24 * 1024 * 1024);
        assert_eq!(fallback.thumbnail_max_entries, 128);

        let high = compute_reader_memory_budget(Some(32 * 1024 * 1024 * 1024));
        assert_eq!(high.ram_tier, SystemRamTier::High);
        assert_eq!(high.cbz_decoded_cache_bytes, 384 * 1024 * 1024);
        assert_eq!(high.epub_fxl_loaded_bytes, 256 * 1024 * 1024);
        assert_eq!(high.thumbnail_webview_cache_bytes, 36 * 1024 * 1024);
        assert_eq!(high.thumbnail_max_entries, 192);
        assert_eq!(high.thumbnail_rust_cache_bytes, 12 * 1024 * 1024);
        assert_eq!(high.thumbnail_disk_cache_bytes, 96 * 1024 * 1024);
        assert_eq!(high.thumbnail_concurrency, 3);
    }

    #[test]
    fn classifies_setsuha_worker_children_as_app_ram() {
        assert!(is_app_process_exe("setsuha.exe", Some("setsuha.exe")));
        assert!(is_app_process_exe("SETSUHA.EXE", Some("setsuha.exe")));
        assert!(is_app_process_exe("setsuha", None));
        assert!(is_app_process_exe("custom-host.exe", Some("custom-host.exe")));
        assert!(!is_app_process_exe("msedgewebview2.exe", Some("setsuha.exe")));
        assert!(!is_app_process_exe("", Some("setsuha.exe")));

        let wide: Vec<u16> = "setsuha.exe\0extra".encode_utf16().collect();
        assert_eq!(exe_name_from_wide(&wide), "setsuha.exe");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn reads_windows_process_memory_usage() {
        let stats = measure_process_tree_memory().expect("Windows process memory stats");
        assert!(stats.process_count >= 1);
        assert!(stats.app_ram_bytes > 0);
        assert!(stats.total_ram_bytes >= stats.app_ram_bytes);
        assert!(stats.working_set_bytes >= stats.app_ram_bytes);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn detects_windows_system_ram() {
        let bytes = detect_system_ram_bytes().expect("Windows physical RAM bytes");
        assert!(bytes >= 512 * 1024 * 1024);
    }
}
