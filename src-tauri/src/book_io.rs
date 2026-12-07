// Shared book file I/O helpers, temporary upload tracking, atomic doc-ID coordination,
// and external URL validation used across PDF, EPUB, and CBZ readers.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
#[cfg(not(target_os = "windows"))]
use std::process::Command;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

const FINGERPRINT_SAMPLE_BYTES: usize = 64 * 1024;
const UPLOAD_WRITER_CAPACITY: usize = 256 * 1024;
const MAX_EXTERNAL_URL_LEN: usize = 4096;
pub(crate) const MAX_UPLOAD_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub(crate) const MAX_ARCHIVE_ENTRIES: usize = 50_000;

/// Rejects commands invoked from auxiliary windows (such as `epub-capture`).
pub(crate) fn ensure_main_window(window: &tauri::Window) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Command is only permitted from the main window.".to_string());
    }
    Ok(())
}

static TEMP_UPLOAD_SEQ: AtomicU64 = AtomicU64::new(1);

/// Automatically removes a temporary streamed file once all readers close it.
pub(crate) struct TempFileGuard(PathBuf);

impl TempFileGuard {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self(path)
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Normalizes ZIP entry paths to forward slashes with no leading `/` or `./`.
pub(crate) fn normalize_entry_name(name: &str) -> String {
    let mut normalized = name.replace('\\', "/");
    while normalized.starts_with('/') {
        normalized.remove(0);
    }
    while let Some(rest) = normalized.strip_prefix("./") {
        normalized = rest.to_string();
    }
    normalized
}

/// Searches explicit local folders for an exact single-filename, extension, byte-size,
/// and 128-bit FNV-1a partial-fingerprint match so large books open straight from disk.
pub(crate) fn find_matching_file_in_dirs(
    search_dirs: &[PathBuf],
    name: &str,
    expected_size: u64,
    allowed_ext: &str,
    expected_fingerprint: &str,
) -> Option<PathBuf> {
    if expected_size == 0
        || name.is_empty()
        || name.contains('\0')
        || name.contains(':')
        || name.contains('/')
        || name.contains('\\')
    {
        return None;
    }

    // Require a single normal filename component (rejects drive prefixes, `.` / `..`, and nested paths).
    let mut components = Path::new(name).components();
    if !matches!(
        (components.next(), components.next()),
        (Some(Component::Normal(_)), None)
    ) {
        return None;
    }

    let has_allowed_ext = Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(allowed_ext));
    if !has_allowed_ext {
        return None;
    }

    if expected_fingerprint.len() != 32
        || !expected_fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }

    for dir in search_dirs {
        let candidate = dir.join(name);
        if let Ok(meta) = fs::metadata(&candidate)
            && meta.is_file()
            && meta.len() == expected_size
            && compute_file_fingerprint(&candidate)
                .ok()
                .is_some_and(|fp| fp.eq_ignore_ascii_case(expected_fingerprint))
        {
            return Some(candidate);
        }
    }

    None
}

/// Searches standard user folders (plus debug `test-files/`) for a verified book file match
/// so large books open straight from disk without copying bytes across Tauri IPC.
pub(crate) fn find_matching_file_on_disk(
    name: &str,
    expected_size: u64,
    allowed_ext: &str,
    expected_fingerprint: &str,
) -> Option<PathBuf> {
    let mut search_dirs: Vec<PathBuf> = Vec::new();

    #[cfg(debug_assertions)]
    if let Ok(cwd) = std::env::current_dir() {
        search_dirs.push(cwd.join("test-files"));
        if let Some(parent) = cwd.parent() {
            search_dirs.push(parent.join("test-files"));
        }
    }

    let home_dir = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);
    if let Some(home) = home_dir {
        search_dirs.push(home.join("Downloads"));
        search_dirs.push(home.join("Documents"));
        search_dirs.push(home.join("Desktop"));
    }

    find_matching_file_in_dirs(
        &search_dirs,
        name,
        expected_size,
        allowed_ext,
        expected_fingerprint,
    )
}

/// Computes a fast 128-bit FNV-1a file fingerprint from byte size plus first and last 64 KB.
/// Identical books copied or streamed to temp files share the same key, while edits invalidate it.
pub(crate) fn compute_file_fingerprint(path: &Path) -> Result<String, String> {
    let mut file =
        File::open(path).map_err(|err| format!("Could not fingerprint book file: {err}"))?;
    let len = file
        .metadata()
        .map_err(|err| format!("Could not read book file size: {err}"))?
        .len();

    let mut hash: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
    const FNV_PRIME_128: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;
    let mut feed = |bytes: &[u8]| {
        for &b in bytes {
            hash ^= b as u128;
            hash = hash.wrapping_mul(FNV_PRIME_128);
        }
    };

    feed(&len.to_le_bytes());

    let head_len = len.min(FINGERPRINT_SAMPLE_BYTES as u64) as usize;
    let mut head = vec![0u8; head_len];
    file.read_exact(&mut head)
        .map_err(|err| format!("Could not read book header bytes: {err}"))?;
    feed(&head);

    if len > FINGERPRINT_SAMPLE_BYTES as u64 {
        let tail_len =
            (len - FINGERPRINT_SAMPLE_BYTES as u64).min(FINGERPRINT_SAMPLE_BYTES as u64) as usize;
        file.seek(SeekFrom::End(-(tail_len as i64)))
            .map_err(|err| format!("Could not seek book trailer bytes: {err}"))?;
        let mut tail = vec![0u8; tail_len];
        file.read_exact(&mut tail)
            .map_err(|err| format!("Could not read book trailer bytes: {err}"))?;
        feed(&tail);
    }

    Ok(format!("{hash:032x}"))
}

/// Atomically advances `active_doc_id` to `doc_id` for a new open request, rejecting stale IDs.
pub(crate) fn try_advance_doc_id_for_open(active_doc_id: &AtomicU32, doc_id: u32) -> bool {
    let mut prev = active_doc_id.load(Ordering::SeqCst);
    loop {
        if doc_id <= prev {
            return false;
        }
        match active_doc_id.compare_exchange_weak(
            prev,
            doc_id,
            Ordering::SeqCst,
            Ordering::SeqCst,
        ) {
            Ok(_) => return true,
            Err(curr) => prev = curr,
        }
    }
}

/// Atomically advances `active_doc_id` past `doc_id` on close, ignoring stale closes (`doc_id < current`).
pub(crate) fn try_advance_doc_id_for_close(active_doc_id: &AtomicU32, doc_id: u32) -> bool {
    let mut prev = active_doc_id.load(Ordering::SeqCst);
    loop {
        if doc_id < prev {
            return false;
        }
        let next = doc_id.saturating_add(1);
        match active_doc_id.compare_exchange_weak(
            prev,
            next,
            Ordering::SeqCst,
            Ordering::SeqCst,
        ) {
            Ok(_) => return true,
            Err(curr) => prev = curr,
        }
    }
}

/// Generates a process-unique temporary upload path so multiple Setsuha windows never collide.
pub(crate) fn next_temp_upload_path(kind: &str, doc_id: u32, ext: &str) -> PathBuf {
    let pid = std::process::id();
    let seq = TEMP_UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!("setsuha-{kind}-{pid}-{seq}-{doc_id}.{ext}"))
}

struct PendingUpload {
    path: PathBuf,
    writer: BufWriter<File>,
    bytes_written: u64,
}

/// Coordinates streamed binary uploads into unique temp files with cancellation and cleanup.
pub(crate) struct PendingUploadStore {
    kind: &'static str,
    label: &'static str,
    ext: &'static str,
    uploads: Mutex<HashMap<u32, PendingUpload>>,
}

impl PendingUploadStore {
    pub(crate) fn new(kind: &'static str, label: &'static str, ext: &'static str) -> Self {
        Self {
            kind,
            label,
            ext,
            uploads: Mutex::new(HashMap::new()),
        }
    }

    pub(crate) fn create_upload(
        &self,
        doc_id: u32,
        active_doc_id: &AtomicU32,
    ) -> Result<PathBuf, String> {
        let temp_path = next_temp_upload_path(self.kind, doc_id, self.ext);
        self.create_upload_at_path(doc_id, active_doc_id, temp_path)
    }

    fn create_upload_at_path(
        &self,
        doc_id: u32,
        active_doc_id: &AtomicU32,
        temp_path: PathBuf,
    ) -> Result<PathBuf, String> {
        if doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Err(format!("{} opening was cancelled.", self.label));
        }

        let file = File::create(&temp_path).map_err(|err| {
            format!("Could not prepare temporary {} file: {err}", self.label)
        })?;
        let writer = BufWriter::with_capacity(UPLOAD_WRITER_CAPACITY, file);

        // Re-check `active_doc_id` while holding the lock so a concurrent open/close cannot leak a temp file.
        match self.uploads.lock() {
            Ok(mut uploads) => {
                if doc_id != active_doc_id.load(Ordering::SeqCst) {
                    drop(writer);
                    let _ = fs::remove_file(&temp_path);
                    return Err(format!("{} opening was cancelled.", self.label));
                }
                if let Some(old) = uploads.insert(
                    doc_id,
                    PendingUpload {
                        path: temp_path.clone(),
                        writer,
                        bytes_written: 0,
                    },
                ) {
                    drop(old.writer);
                    let _ = fs::remove_file(&old.path);
                }
                Ok(temp_path)
            }
            Err(_) => {
                drop(writer);
                let _ = fs::remove_file(&temp_path);
                Err("Upload state lock poisoned.".to_string())
            }
        }
    }

    pub(crate) fn append_chunk(
        &self,
        doc_id: u32,
        active_doc_id: &AtomicU32,
        bytes: &[u8],
    ) -> Result<(), String> {
        self.append_chunk_with_limit(doc_id, active_doc_id, bytes, MAX_UPLOAD_BYTES)
    }

    fn append_chunk_with_limit(
        &self,
        doc_id: u32,
        active_doc_id: &AtomicU32,
        bytes: &[u8],
        max_bytes: u64,
    ) -> Result<(), String> {
        if doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Ok(());
        }

        let mut uploads = self
            .uploads
            .lock()
            .map_err(|_| "Upload state lock poisoned.".to_string())?;
        if doc_id != active_doc_id.load(Ordering::SeqCst) {
            return Ok(());
        }

        let Some(current_written) = uploads.get(&doc_id).map(|u| u.bytes_written) else {
            return Err(format!("{} upload stream is no longer active.", self.label));
        };
        let next_total = current_written.checked_add(bytes.len() as u64);
        if next_total.is_none_or(|total| total > max_bytes) {
            if let Some(removed) = uploads.remove(&doc_id) {
                drop(removed.writer);
                let _ = fs::remove_file(&removed.path);
            }
            return Err(format!(
                "{} file exceeds the maximum supported upload size (4 GiB).",
                self.label
            ));
        }

        let upload = uploads
            .get_mut(&doc_id)
            .ok_or_else(|| format!("{} upload stream is no longer active.", self.label))?;
        upload
            .writer
            .write_all(bytes)
            .map_err(|err| format!("Failed writing {} chunk: {err}", self.label))?;
        upload.bytes_written = next_total.unwrap();

        Ok(())
    }

    pub(crate) fn finish_upload(
        &self,
        doc_id: u32,
        active_doc_id: &AtomicU32,
    ) -> Result<(PathBuf, Arc<TempFileGuard>), String> {
        let upload = {
            let mut uploads = self
                .uploads
                .lock()
                .map_err(|_| "Upload state lock poisoned.".to_string())?;
            if doc_id != active_doc_id.load(Ordering::SeqCst) {
                if let Some(stale) = uploads.remove(&doc_id) {
                    drop(stale.writer);
                    let _ = fs::remove_file(&stale.path);
                }
                return Err(format!("{} opening was cancelled.", self.label));
            }
            uploads
                .remove(&doc_id)
                .ok_or_else(|| format!("{} upload stream not found.", self.label))?
        };

        finish_pending_writer(upload.path, upload.writer, self.label)
    }

    pub(crate) fn cleanup_up_to(&self, max_doc_id: u32) {
        if let Ok(mut uploads) = self.uploads.lock() {
            let stale_keys: Vec<u32> = uploads
                .keys()
                .copied()
                .filter(|id| *id <= max_doc_id)
                .collect();
            for id in stale_keys {
                if let Some(upload) = uploads.remove(&id) {
                    drop(upload.writer);
                    let _ = fs::remove_file(&upload.path);
                }
            }
        }
    }

    pub(crate) fn cleanup_all(&self) {
        if let Ok(mut uploads) = self.uploads.lock() {
            for (_, upload) in uploads.drain() {
                drop(upload.writer);
                let _ = fs::remove_file(&upload.path);
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn has_upload(&self, doc_id: u32) -> bool {
        self.uploads
            .lock()
            .map(|uploads| uploads.contains_key(&doc_id))
            .unwrap_or(false)
    }
}

fn finish_pending_writer<W: Write>(
    path: PathBuf,
    mut writer: W,
    label: &str,
) -> Result<(PathBuf, Arc<TempFileGuard>), String> {
    // Construct guard before flushing and drop the writer first so Windows closes
    // the file handle before TempFileGuard removes the temp file on error.
    let temp_guard = Arc::new(TempFileGuard::new(path.clone()));
    let flush_res = writer.flush();
    drop(writer);
    flush_res.map_err(|err| format!("Failed flushing {label} file: {err}"))?;
    Ok((path, temp_guard))
}

/// Returns true when `pid` still refers to a running process (conservative on permission errors).
pub(crate) fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }

    #[cfg(target_os = "windows")]
    {
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        const STILL_ACTIVE: u32 = 259;
        const ERROR_ACCESS_DENIED: u32 = 5;
        const INVALID_HANDLE_VALUE: isize = -1;

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn OpenProcess(
                dw_desired_access: u32,
                b_inherit_handle: i32,
                dw_process_id: u32,
            ) -> isize;
            fn GetExitCodeProcess(h_process: isize, lp_exit_code: *mut u32) -> i32;
            fn GetLastError() -> u32;
            fn CloseHandle(h_object: isize) -> i32;
        }

        struct HandleGuard(isize);
        impl Drop for HandleGuard {
            fn drop(&mut self) {
                if self.0 != 0 && self.0 != INVALID_HANDLE_VALUE {
                    // Safety: handle was returned by OpenProcess.
                    unsafe {
                        let _ = CloseHandle(self.0);
                    }
                }
            }
        }

        // Safety: queries liveness of `pid` without altering target process state.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle == 0 || handle == INVALID_HANDLE_VALUE {
            return unsafe { GetLastError() } == ERROR_ACCESS_DENIED;
        }
        let _guard = HandleGuard(handle);
        let mut exit_code: u32 = 0;
        let ok = unsafe { GetExitCodeProcess(handle, &raw mut exit_code) };
        ok != 0 && exit_code == STILL_ACTIVE
    }

    #[cfg(unix)]
    {
        unsafe extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        let Ok(pid_i32) = i32::try_from(pid) else {
            return false;
        };
        if pid_i32 <= 0 {
            return false;
        }
        // Safety: signal 0 performs existence/permission check without sending a signal.
        if unsafe { kill(pid_i32, 0) } == 0 {
            return true;
        }
        std::io::Error::last_os_error().raw_os_error() == Some(1)
    }

    #[cfg(not(any(target_os = "windows", unix)))]
    {
        true
    }
}

/// Extracts the owning PID from a `setsuha-{pdf,epub,cbz}-<pid>-...` temp upload filename.
pub(crate) fn parse_temp_upload_pid(file_name: &str) -> Option<u32> {
    let remainder = file_name
        .strip_prefix("setsuha-pdf-")
        .or_else(|| file_name.strip_prefix("setsuha-epub-"))
        .or_else(|| file_name.strip_prefix("setsuha-cbz-"))?;
    let (pid_str, rest) = remainder.split_once('-')?;
    if rest.is_empty() {
        return None;
    }
    let pid = pid_str.parse::<u32>().ok()?;
    (pid > 0).then_some(pid)
}

pub(crate) fn sweep_orphaned_temp_uploads_in(dir: &Path, is_alive: impl Fn(u32) -> bool) -> usize {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let current_pid = std::process::id();
    let mut removed = 0usize;
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|ft| ft.is_file()) {
            continue;
        }
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if let Some(pid) = parse_temp_upload_pid(name_str)
            && pid != current_pid
            && !is_alive(pid)
            && fs::remove_file(entry.path()).is_ok()
        {
            removed += 1;
        }
    }
    removed
}

/// Extracts the owning PID from a `.tmp.<pid>.<seq>` file created by disk caches.
pub(crate) fn parse_dot_tmp_pid(file_name: &str) -> Option<u32> {
    let rest = file_name.strip_prefix(".tmp.")?;
    let (pid_str, seq_str) = rest.split_once('.')?;
    if seq_str.is_empty() {
        return None;
    }
    let pid = pid_str.parse::<u32>().ok()?;
    (pid > 0).then_some(pid)
}

pub(crate) fn should_remove_orphan_dot_tmp_with(
    file_name: &str,
    current_pid: u32,
    is_alive: impl Fn(u32) -> bool,
) -> bool {
    let Some(pid) = parse_dot_tmp_pid(file_name) else {
        return false;
    };
    pid != current_pid && !is_alive(pid)
}

/// Returns true when a `.tmp.<pid>.<seq>` cache file belongs to an exited process.
pub(crate) fn should_remove_orphan_dot_tmp(file_name: &str) -> bool {
    should_remove_orphan_dot_tmp_with(file_name, std::process::id(), is_process_alive)
}

/// Removes orphaned `setsuha-{pdf,epub,cbz}-<pid>-*` temp files whose owning process exited.
pub(crate) fn sweep_orphaned_temp_uploads() -> usize {
    sweep_orphaned_temp_uploads_in(&std::env::temp_dir(), is_process_alive)
}

pub(crate) fn validate_external_url(url: &str) -> Result<&str, String> {
    let trimmed = url.trim();
    if trimmed.chars().count() > MAX_EXTERNAL_URL_LEN {
        return Err("Link exceeds maximum allowed length.".to_string());
    }
    if trimmed.chars().any(char::is_control) {
        return Err("Links containing control characters cannot be opened.".to_string());
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        if trimmed
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '"' | '<' | '>' | '`' | '\\'))
        {
            return Err("External http(s) link contains disallowed characters.".to_string());
        }
        let scheme_len = if lower.starts_with("https://") { 8 } else { 7 };
        let after_scheme = &trimmed[scheme_len..];
        let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
        let host_port = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
        let host = if let Some(rest) = host_port.strip_prefix('[') {
            rest.split_once(']').map_or("", |(addr, _)| addr)
        } else {
            host_port.split(':').next().unwrap_or("")
        };
        if host.is_empty() || host.chars().any(char::is_whitespace) {
            return Err("External http(s) link must include a valid host.".to_string());
        }
        return Ok(trimmed);
    }

    if lower.starts_with("mailto:") {
        if trimmed.contains('"') {
            return Err("Mailto link contains disallowed characters.".to_string());
        }
        if trimmed[7..].trim().is_empty() {
            return Err("Mailto link is missing an address.".to_string());
        }
        return Ok(trimmed);
    }

    Err("Only http://, https://, and mailto: links can be opened.".to_string())
}

#[cfg(target_os = "windows")]
fn open_external_url_windows(safe_url: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::iter::once;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    const SW_SHOWNORMAL: i32 = 1;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    let op_wide: Vec<u16> = OsStr::new("open").encode_wide().chain(once(0)).collect();
    let url_wide: Vec<u16> = OsStr::new(safe_url).encode_wide().chain(once(0)).collect();

    // Safety: null-terminated UTF-16 strings stay live for the duration of ShellExecuteW.
    let result = unsafe {
        ShellExecuteW(
            0,
            op_wide.as_ptr(),
            url_wide.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result <= 32 {
        return Err(format!("Could not open link (ShellExecuteW error {result})."));
    }
    Ok(())
}

/// Safely opens external http(s) or mailto links clicked inside a book page.
#[tauri::command]
pub fn open_external_url(window: tauri::Window, url: String) -> Result<(), String> {
    ensure_main_window(&window)?;
    let safe_url = validate_external_url(&url)?;

    #[cfg(target_os = "windows")]
    {
        open_external_url_windows(safe_url)?;
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(safe_url)
            .spawn()
            .map_err(|err| format!("Could not open link: {err}"))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(safe_url)
            .spawn()
            .map_err(|err| format!("Could not open link: {err}"))?;
    }

    Ok(())
}

#[cfg(test)]
pub(crate) fn test_files_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("workspace root")
        .join("test-files")
}

/// Lists real sample files in `test-files/` matching `ext` (largest first), preferring `min_bytes+`.
#[cfg(test)]
pub(crate) fn list_sample_test_files(ext: &str, min_bytes: u64) -> Vec<PathBuf> {
    let dir = test_files_dir();
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut all: Vec<(u64, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_file() {
                return None;
            }
            let matches_ext = path
                .extension()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.eq_ignore_ascii_case(ext));
            if !matches_ext {
                return None;
            }
            let size = entry.metadata().ok()?.len();
            Some((size, path))
        })
        .collect();
    all.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let filtered: Vec<PathBuf> = all
        .iter()
        .filter(|(size, _)| *size >= min_bytes)
        .map(|(_, path)| path.clone())
        .collect();
    if filtered.is_empty() {
        all.into_iter().map(|(_, path)| path).collect()
    } else {
        filtered
    }
}

/// Finds a sample test file from `env_var` or `test-files/` matching `ext` (largest first).
#[cfg(test)]
pub(crate) fn find_sample_test_file(env_var: &str, ext: &str, min_bytes: u64) -> Option<PathBuf> {
    if let Some(raw) = std::env::var_os(env_var) {
        let candidate = PathBuf::from(raw);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    list_sample_test_files(ext, min_bytes).into_iter().next()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io;

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "setsuha-bookio-test-{}-{seq}-{label}",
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

    struct FailingFlushWriter {
        _file: File,
    }

    impl Write for FailingFlushWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self._file.write(buf)
        }

        fn flush(&mut self) -> io::Result<()> {
            Err(io::Error::other("simulated disk full during flush"))
        }
    }

    #[test]
    fn temp_upload_paths_are_pid_scoped_and_unique() {
        let pid = std::process::id();
        let p1 = next_temp_upload_path("pdf", 7, "pdf");
        let p2 = next_temp_upload_path("pdf", 7, "pdf");
        assert_ne!(p1, p2);

        let name1 = p1.file_name().unwrap().to_string_lossy();
        let name2 = p2.file_name().unwrap().to_string_lossy();
        assert!(name1.starts_with(&format!("setsuha-pdf-{pid}-")));
        assert!(name1.ends_with("-7.pdf"));
        assert!(name2.starts_with(&format!("setsuha-pdf-{pid}-")));
        assert!(name2.ends_with("-7.pdf"));
    }

    #[test]
    fn pending_upload_store_rejects_stale_doc_and_removes_file() {
        let dir = TempDirGuard::new("stale-upload");
        let store = Arc::new(PendingUploadStore::new("pdf", "PDF", "pdf"));
        let active_doc_id = Arc::new(AtomicU32::new(5));

        // 1. Pre-stale doc_id never registers or leaves a temp file behind.
        let stale_path = dir.0.join("stale-before.pdf");
        let err = store
            .create_upload_at_path(4, &active_doc_id, stale_path.clone())
            .expect_err("stale doc_id must fail");
        assert!(err.contains("cancelled"));
        assert!(!stale_path.exists());
        assert!(!store.has_upload(4));

        // 2. Simulates a race where doc_id becomes stale between file creation and inserting into the map.
        let race_path = dir.0.join("stale-race.pdf");
        let locked_uploads = store.uploads.lock().unwrap();
        let store_clone = Arc::clone(&store);
        let active_clone = Arc::clone(&active_doc_id);
        let race_path_clone = race_path.clone();
        let handle = std::thread::spawn(move || {
            store_clone.create_upload_at_path(5, &active_clone, race_path_clone)
        });
        while !race_path.exists() {
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        active_doc_id.store(6, Ordering::SeqCst);
        drop(locked_uploads);

        let race_err = handle
            .join()
            .unwrap()
            .expect_err("raced upload must abort on lock re-check");
        assert!(race_err.contains("cancelled"));
        assert!(!race_path.exists(), "raced temp file must be deleted");
        assert!(!store.has_upload(5));

        // 3. Stale finish_upload must NOT remove a newer upload.
        let newer_path = dir.0.join("newer.pdf");
        store
            .create_upload_at_path(6, &active_doc_id, newer_path.clone())
            .expect("create active upload");
        assert!(store.finish_upload(5, &active_doc_id).is_err());
        assert!(store.has_upload(6));
        assert!(newer_path.exists());

        store.cleanup_all();
        assert!(!newer_path.exists());
    }

    #[test]
    fn failed_flush_drops_writer_and_deletes_temp_file() {
        let dir = TempDirGuard::new("flush-fail");
        let temp_path = dir.0.join("flush-fail.cbz");
        let file = File::create(&temp_path).expect("create temp file");
        assert!(temp_path.exists());

        let writer = FailingFlushWriter { _file: file };
        let err = finish_pending_writer(temp_path.clone(), writer, "CBZ")
            .err()
            .expect("flush failure must return error");
        assert!(err.contains("Failed flushing CBZ file"));
        assert!(
            !temp_path.exists(),
            "temp file must be deleted after writer is dropped on flush error"
        );
    }

    #[test]
    fn validate_external_url_rejects_control_chars_and_empty_hosts() {
        assert!(validate_external_url("https://example.com/path?a=1").is_ok());
        assert!(validate_external_url("http://localhost:8080").is_ok());
        assert!(validate_external_url("https://[::1]:8443/book").is_ok());
        assert!(validate_external_url("mailto:reader@example.com").is_ok());

        let max_len_url = format!(
            "https://example.com/{}",
            "a".repeat(MAX_EXTERNAL_URL_LEN - "https://example.com/".len())
        );
        assert_eq!(max_len_url.chars().count(), MAX_EXTERNAL_URL_LEN);
        assert!(validate_external_url(&max_len_url).is_ok());
        let too_long_url = format!("{max_len_url}b");
        assert!(validate_external_url(&too_long_url).is_err());

        for bad in [
            "https://example.com/\r\ncalc",
            "https://example.com/\0bad",
            "http://example.com/\nfoo",
            "https://example.com/hello world",
            "https://example.com/a\tb",
            "https://example.com/a\"b",
            "https://example.com/a<b>c",
            "https://example.com/a>b",
            "https://example.com/a`b",
            "https://example.com/a\\b",
            "http://",
            "https://",
            "https:///only-path",
            "http://:8080/path",
            "https://user@/path",
            "https://[]/path",
            "mailto:   ",
            "mailto:\"reader\"@example.com",
            "mailto:reader\n@example.com",
            "mailto:reader@example.com\0",
            "file:///C:/Windows/System32/cmd.exe",
            "javascript:alert(1)",
        ] {
            assert!(
                validate_external_url(bad).is_err(),
                "expected URL `{bad:?}` to be rejected"
            );
        }
    }

    #[test]
    fn pending_upload_store_enforces_byte_cap_and_removes_file() {
        let dir = TempDirGuard::new("upload-cap");
        let store = PendingUploadStore::new("pdf", "PDF", "pdf");
        let active_doc_id = AtomicU32::new(1);
        let temp_path = dir.0.join("capped.pdf");

        store
            .create_upload_at_path(1, &active_doc_id, temp_path.clone())
            .expect("create upload");
        store
            .append_chunk_with_limit(1, &active_doc_id, &[1u8; 64], 100)
            .expect("within cap");
        assert!(store.has_upload(1));

        let err = store
            .append_chunk_with_limit(1, &active_doc_id, &[2u8; 37], 100)
            .expect_err("exceeding cap must fail");
        assert!(err.contains("4 GiB"));
        assert!(!store.has_upload(1));
        assert!(!temp_path.exists(), "capped upload temp file must be removed");
    }

    #[test]
    fn sweep_orphaned_temp_uploads_only_removes_dead_pid_files() {
        let dir = TempDirGuard::new("sweep-uploads");
        let dead_pdf = dir.0.join("setsuha-pdf-424242-1-1.pdf");
        let dead_epub = dir.0.join("setsuha-epub-424242-2-1.epub");
        let dead_cbz = dir.0.join("setsuha-cbz-515151-3-2.cbz");
        let alive_pdf = dir.0.join("setsuha-pdf-777777-4-1.pdf");
        let current_pdf = dir.0.join(format!("setsuha-pdf-{}-5-1.pdf", std::process::id()));
        let unrelated = dir.0.join("other-temp-file.pdf");

        for p in [&dead_pdf, &dead_epub, &dead_cbz, &alive_pdf, &current_pdf, &unrelated] {
            fs::write(p, b"data").unwrap();
        }

        assert_eq!(parse_temp_upload_pid("setsuha-pdf-424242-1-1.pdf"), Some(424242));
        assert_eq!(parse_temp_upload_pid("setsuha-epub-99-1-1.epub"), Some(99));
        assert_eq!(parse_temp_upload_pid("setsuha-cbz-12-3-4.cbz"), Some(12));
        assert_eq!(parse_temp_upload_pid("setsuha-pdf-0-1-1.pdf"), None);
        assert_eq!(parse_temp_upload_pid("other-file.pdf"), None);

        let removed = sweep_orphaned_temp_uploads_in(&dir.0, |pid| pid == 777777);
        assert_eq!(removed, 3);
        assert!(!dead_pdf.exists());
        assert!(!dead_epub.exists());
        assert!(!dead_cbz.exists());
        assert!(alive_pdf.exists());
        assert!(current_pdf.exists());
        assert!(unrelated.exists());
    }

    #[test]
    fn is_process_alive_recognizes_current_and_invalid_pids() {
        assert!(is_process_alive(std::process::id()));
        assert!(!is_process_alive(0));
        assert!(!is_process_alive(u32::MAX));
    }

    #[test]
    fn fingerprint_detects_edits_and_tolerates_copies() {
        let dir = TempDirGuard::new("fp");
        let pdf_a = dir.0.join("a.pdf");
        let pdf_b = dir.0.join("b.pdf");

        let mut bytes = vec![b'P'; 200_000];
        fs::write(&pdf_a, &bytes).unwrap();
        fs::write(&pdf_b, &bytes).unwrap();

        let fp_a = compute_file_fingerprint(&pdf_a).unwrap();
        let fp_b = compute_file_fingerprint(&pdf_b).unwrap();
        assert_eq!(fp_a, fp_b);

        bytes[100] = b'X';
        fs::write(&pdf_b, &bytes).unwrap();
        let fp_head_changed = compute_file_fingerprint(&pdf_b).unwrap();
        assert_ne!(fp_a, fp_head_changed);

        bytes[100] = b'P';
        bytes[199_950] = b'Z';
        fs::write(&pdf_b, &bytes).unwrap();
        let fp_tail_changed = compute_file_fingerprint(&pdf_b).unwrap();
        assert_ne!(fp_a, fp_tail_changed);
    }

    #[test]
    fn fingerprint_matches_js_fnv1a_test_vectors() {
        let dir = TempDirGuard::new("fp-vectors");

        let small_path = dir.0.join("small.bin");
        fs::write(&small_path, b"Setsuha-FNV1a-Test-Vector").unwrap();
        assert_eq!(
            compute_file_fingerprint(&small_path).unwrap(),
            "1c09093e9277aa52117c042c5bf50edb"
        );

        let mid_path = dir.0.join("mid.bin");
        let mid_bytes: Vec<u8> = (0..70_000).map(|i| (i % 199) as u8).collect();
        fs::write(&mid_path, &mid_bytes).unwrap();
        assert_eq!(
            compute_file_fingerprint(&mid_path).unwrap(),
            "389a362c531c149e83dab745b4f78353"
        );

        let large_path = dir.0.join("large.bin");
        let large_bytes: Vec<u8> = (0..200_000).map(|i| (i % 251) as u8).collect();
        fs::write(&large_path, &large_bytes).unwrap();
        assert_eq!(
            compute_file_fingerprint(&large_path).unwrap(),
            "ae73af8f064aaff3eb2644807c97d880"
        );
    }

    #[test]
    fn find_matching_file_in_dirs_rejects_unsafe_names_wrong_ext_and_fingerprint_mismatch() {
        let dir = TempDirGuard::new("match-dirs");
        let pdf_path = dir.0.join("book.pdf");
        let payload = b"%PDF-1.7\nSetsuha match test\n%%EOF\n";
        fs::write(&pdf_path, payload).unwrap();
        let fp = compute_file_fingerprint(&pdf_path).unwrap();
        let size = payload.len() as u64;

        let decoy_path = dir.0.join("same-size.pdf");
        let mut decoy_payload = payload.to_vec();
        decoy_payload[10] = b'X';
        assert_eq!(decoy_payload.len() as u64, size);
        fs::write(&decoy_path, &decoy_payload).unwrap();

        let epub_path = dir.0.join("book.epub");
        fs::write(&epub_path, payload).unwrap();

        let dirs = vec![dir.0.clone()];

        // Valid single-component filename with matching extension, size, and FNV-1a fingerprint.
        assert_eq!(
            find_matching_file_in_dirs(&dirs, "book.pdf", size, "pdf", &fp),
            Some(pdf_path)
        );
        assert_eq!(
            find_matching_file_in_dirs(&dirs, "book.pdf", size, "PDF", &fp.to_uppercase()),
            Some(dir.0.join("book.pdf"))
        );

        // Reject drive prefixes, ADS streams, empty/NUL names, and directory traversal/separators.
        for bad_name in [
            "",
            "C:book.pdf",
            "book.pdf:stream",
            "book.pdf\0",
            "../book.pdf",
            "sub/book.pdf",
            "sub\\book.pdf",
            ".",
            "..",
        ] {
            assert_eq!(
                find_matching_file_in_dirs(&dirs, bad_name, size, "pdf", &fp),
                None,
                "expected unsafe name `{bad_name:?}` to be rejected"
            );
        }

        // Reject wrong extension even when size and fingerprint match.
        assert_eq!(
            find_matching_file_in_dirs(&dirs, "book.epub", size, "pdf", &fp),
            None
        );

        // Reject same-size file with mismatched content/fingerprint or malformed fingerprint hex.
        assert_eq!(
            find_matching_file_in_dirs(&dirs, "same-size.pdf", size, "pdf", &fp),
            None
        );
        assert_eq!(
            find_matching_file_in_dirs(&dirs, "book.pdf", size, "pdf", "not-a-valid-hex"),
            None
        );
    }

    #[test]
    fn dot_tmp_pid_check_keeps_live_and_current_and_removes_dead_pids() {
        assert_eq!(parse_dot_tmp_pid(".tmp.12345.9"), Some(12345));
        assert_eq!(parse_dot_tmp_pid(".tmp.0.1"), None);
        assert_eq!(parse_dot_tmp_pid(".tmp.12345."), None);
        assert_eq!(parse_dot_tmp_pid("p0_m240.jpg"), None);

        let cur = 9999;
        assert!(!should_remove_orphan_dot_tmp_with(".tmp.9999.1", cur, |_| false));
        assert!(!should_remove_orphan_dot_tmp_with(".tmp.4242.1", cur, |pid| pid == 4242));
        assert!(should_remove_orphan_dot_tmp_with(".tmp.5151.2", cur, |pid| pid == 4242));
        assert!(!should_remove_orphan_dot_tmp_with("other.tmp", cur, |_| false));
    }
}
