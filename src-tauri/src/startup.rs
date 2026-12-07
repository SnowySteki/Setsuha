// Handles a book file path passed when Setsuha is launched (for example via
// Windows "Open with" or dragging a file onto setsuha.exe).

use serde::Serialize;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::Response;
use tauri::State;

// Matches MAX_CENTRAL_DIR_READ in src/book-inspect.ts so only small validation slices
// (headers, trailers, ZIP directory) are ever read into JS.
pub(crate) const MAX_STARTUP_SLICE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StartupFileInfo {
    pub name: String,
    pub size: u64,
    pub modified_ms: Option<u64>,
    pub error: Option<String>,
}

/// Holds the launch file path inside Rust state so the frontend can inspect and
/// open it safely without exposing general filesystem read commands.
pub struct StartupState {
    file_path: Mutex<Option<PathBuf>>,
}

impl StartupState {
    pub fn from_env() -> Self {
        let cwd = std::env::current_dir().ok();
        let path = extract_startup_file_path(std::env::args_os().skip(1), cwd.as_deref());
        Self::with_path(path)
    }

    pub fn with_path(path: Option<PathBuf>) -> Self {
        Self {
            file_path: Mutex::new(path),
        }
    }

    pub fn get_path(&self) -> Option<PathBuf> {
        self.file_path
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn clear(&self) {
        *self.file_path.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// Picks the first non-flag file argument from launch arguments and resolves relative paths.
pub(crate) fn extract_startup_file_path<I, S>(args: I, cwd: Option<&Path>) -> Option<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut after_double_dash = false;

    for arg in args {
        let raw = arg.as_ref();
        if raw.is_empty() {
            continue;
        }

        let raw_str = raw.to_str();
        if !after_double_dash {
            if raw == OsStr::new("--") {
                after_double_dash = true;
                continue;
            }
            if raw == OsStr::new("--pdf-worker") {
                continue;
            }
        }

        let mut candidate = parse_file_arg(raw)?;
        if candidate.is_relative()
            && let Some(dir) = cwd
        {
            candidate = dir.join(candidate);
        }

        // Ignore unknown CLI flags unless an actual file on disk starts with '-'.
        if !after_double_dash
            && raw_str.is_some_and(|text| text.starts_with('-'))
            && !candidate.exists()
        {
            continue;
        }

        return Some(candidate);
    }

    None
}

fn parse_file_arg(raw: &OsStr) -> Option<PathBuf> {
    if let Some(text) = raw.to_str()
        && text
            .get(..7)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("file://"))
    {
        return parse_file_url(text);
    }
    Some(PathBuf::from(raw))
}

fn parse_file_url(url: &str) -> Option<PathBuf> {
    let rest = url.get(7..)?;
    if rest.is_empty() {
        return None;
    }

    let after_host = if let Some(stripped) = rest.strip_prefix("localhost/") {
        format!("/{stripped}")
    } else if rest.starts_with('/') {
        rest.to_string()
    } else {
        // UNC host share such as file://server/share/book.pdf -> \\server\share\book.pdf.
        let decoded = percent_decode_utf8(rest);
        if cfg!(windows) {
            let unc = decoded.replace('/', "\\");
            return Some(PathBuf::from(format!("\\\\{unc}")));
        }
        return Some(PathBuf::from(format!("/{decoded}")));
    };

    let mut decoded = percent_decode_utf8(&after_host);
    // Strip the leading '/' in Windows drive URLs like /C:/Books/book.pdf.
    let bytes = decoded.as_bytes();
    if cfg!(windows) && bytes.len() >= 3 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b':' {
        decoded.remove(0);
    }

    if decoded.is_empty() {
        None
    } else {
        Some(PathBuf::from(decoded))
    }
}

pub(crate) fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }

    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Checks startup path accessibility and reports filename + byte size for UI validation.
pub(crate) fn inspect_startup_path(path: &Path) -> StartupFileInfo {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());

    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => {
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64);
            StartupFileInfo {
                name,
                size: meta.len(),
                modified_ms,
                error: None,
            }
        }
        Ok(_) => StartupFileInfo {
            name,
            size: 0,
            modified_ms: None,
            error: Some("The selected item is a folder, not a book file.".to_string()),
        },
        Err(err) => StartupFileInfo {
            name,
            size: 0,
            modified_ms: None,
            error: Some(format!("Setsuha could not access this file: {err}")),
        },
    }
}

/// Reads a bounded byte range `[start, end)` from disk for header/tail/ZIP checks.
pub(crate) fn read_file_slice(path: &Path, start: u64, end: u64) -> Result<Vec<u8>, String> {
    if end <= start {
        return Ok(Vec::new());
    }

    let requested_len = end - start;
    if requested_len > MAX_STARTUP_SLICE_BYTES as u64 {
        return Err(format!(
            "Requested startup slice ({requested_len} bytes) exceeds limit."
        ));
    }

    let mut file =
        File::open(path).map_err(|err| format!("Could not read startup file: {err}"))?;
    let file_len = file
        .metadata()
        .map_err(|err| format!("Could not inspect startup file: {err}"))?
        .len();

    if start >= file_len {
        return Ok(Vec::new());
    }

    let to_read = (end.min(file_len) - start) as usize;
    file.seek(SeekFrom::Start(start))
        .map_err(|err| format!("Could not seek startup file: {err}"))?;

    let mut buffer = Vec::with_capacity(to_read);
    file.take(to_read as u64)
        .read_to_end(&mut buffer)
        .map_err(|err| format!("Could not read startup file bytes: {err}"))?;
    Ok(buffer)
}

/// Returns basic info about the file passed at launch, or `None` for normal startup.
#[tauri::command]
pub fn get_startup_file_info(startup: State<'_, StartupState>) -> Option<StartupFileInfo> {
    let path = startup.get_path()?;
    Some(inspect_startup_path(&path))
}

/// Reads a small byte range from the launch file as raw binary bytes.
#[tauri::command]
pub async fn read_startup_file_slice(
    startup: State<'_, StartupState>,
    start: u64,
    end: u64,
) -> Result<Response, String> {
    let Some(path) = startup.get_path() else {
        return Err("No startup file is pending.".to_string());
    };

    let bytes = tauri::async_runtime::spawn_blocking(move || read_file_slice(&path, start, end))
        .await
        .map_err(|err| format!("Startup slice read failed: {err}"))??;

    Ok(Response::new(bytes))
}

/// Clears any stored launch file path once the user manually opens another book.
#[tauri::command]
pub fn clear_startup_file(startup: State<'_, StartupState>) {
    startup.clear();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "setsuha-startup-test-{}-{seq}-{label}",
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

    #[test]
    fn extracts_file_paths_and_skips_flags() {
        let temp = TempDirGuard::new("args");
        let cwd = &temp.0;

        assert_eq!(extract_startup_file_path::<[&str; 0], &str>([], Some(cwd)), None);

        assert_eq!(
            extract_startup_file_path(["--pdf-worker", "--some-flag"], Some(cwd)),
            None
        );

        let relative = extract_startup_file_path(["--inspect", "books/novel.epub"], Some(cwd));
        assert_eq!(relative, Some(cwd.join("books/novel.epub")));

        let after_double_dash = extract_startup_file_path(["--", "-dashed.pdf"], Some(cwd));
        assert_eq!(after_double_dash, Some(cwd.join("-dashed.pdf")));

        let dashed_real = cwd.join("-existing.pdf");
        fs::write(&dashed_real, b"%PDF-1.7\n%%EOF").expect("write real dashed file");
        let existing_dashed = extract_startup_file_path(["-existing.pdf"], Some(cwd));
        assert_eq!(existing_dashed, Some(dashed_real));
    }

    #[test]
    fn parses_file_urls_with_spaces_and_unicode() {
        if cfg!(windows) {
            let parsed = parse_file_url("file:///E:/Vibe-code/Book%20%5B1.0%5D%20%E2%9C%93.pdf");
            assert_eq!(
                parsed,
                Some(PathBuf::from("E:/Vibe-code/Book [1.0] \u{2713}.pdf"))
            );

            let local = parse_file_url("file://localhost/C:/Books/My%20Comic.cbz");
            assert_eq!(local, Some(PathBuf::from("C:/Books/My Comic.cbz")));

            let unc = parse_file_url("file://nas/Books/Read%20Me.epub");
            assert_eq!(unc, Some(PathBuf::from(r"\\nas\Books\Read Me.epub")));
        }
    }

    #[test]
    fn inspect_and_read_slice_handle_valid_folder_missing_and_limits() {
        let temp = TempDirGuard::new("slice");
        let file_path = temp.0.join("sample.pdf");
        let mut f = File::create(&file_path).expect("create sample file");
        f.write_all(b"0123456789ABCDEF").expect("write bytes");
        drop(f);

        let info = inspect_startup_path(&file_path);
        assert_eq!(info.name, "sample.pdf");
        assert_eq!(info.size, 16);
        assert_eq!(info.error, None);
        assert!(info.modified_ms.is_some());

        assert_eq!(
            read_file_slice(&file_path, 4, 10).expect("read middle slice"),
            b"456789"
        );
        assert_eq!(
            read_file_slice(&file_path, 12, 50).expect("clamp past eof"),
            b"CDEF"
        );
        assert_eq!(
            read_file_slice(&file_path, 20, 30).expect("start past eof"),
            Vec::<u8>::new()
        );
        assert_eq!(
            read_file_slice(&file_path, 8, 8).expect("empty range"),
            Vec::<u8>::new()
        );
        assert!(read_file_slice(&file_path, 0, MAX_STARTUP_SLICE_BYTES as u64 + 1).is_err());

        let folder_info = inspect_startup_path(&temp.0);
        assert!(folder_info.error.is_some());

        let missing_info = inspect_startup_path(&temp.0.join("does-not-exist.pdf"));
        assert!(missing_info.error.is_some());
    }
}
