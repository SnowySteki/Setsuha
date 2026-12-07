// Shared versioned JSON file storage helper used by reading progress (Step 7)
// and app settings (Step 8). Restricts JS access to an explicit allowlist of app
// files inside the OS app data directory, uses atomic temp-file + rename writes,
// and falls back safely if a JSON file is missing or corrupted.

use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;

// Keep persisted JSON files bounded so a corrupted or huge file can never exhaust RAM.
pub(crate) const MAX_JSON_STORE_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const SETTINGS_SCHEMA_VERSION: u32 = 1;
pub(crate) const DEFAULT_WINDOW_WIDTH: u32 = 1100;
pub(crate) const DEFAULT_WINDOW_HEIGHT: u32 = 750;
pub(crate) const MIN_WINDOW_WIDTH: u32 = 640;
pub(crate) const MIN_WINDOW_HEIGHT: u32 = 360;
const MAX_WINDOW_DIMENSION: u32 = 16_384;
const ALLOWED_STORES: &[&str] = &["progress", "settings"];
const LEGACY_APP_IDENTIFIER: &str = "com.snowysteki.pagelight";
const CURRENT_APP_IDENTIFIER: &str = "com.snowysteki.setsuha";

static TMP_FILE_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SavedTheme {
    Light,
    Dark,
    System,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedWindowSize {
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl Default for SavedWindowSize {
    fn default() -> Self {
        Self {
            width: DEFAULT_WINDOW_WIDTH,
            height: DEFAULT_WINDOW_HEIGHT,
            maximized: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VersionedEnvelope<T> {
    pub schema_version: u32,
    pub data: T,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StorageReadStatus {
    Loaded,
    Missing,
    Corrupted,
    IoError,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StorageReadResult {
    pub status: StorageReadStatus,
    pub schema_version: Option<u32>,
    pub data: Option<serde_json::Value>,
}

impl StorageReadResult {
    fn missing() -> Self {
        Self {
            status: StorageReadStatus::Missing,
            schema_version: None,
            data: None,
        }
    }

    fn corrupted() -> Self {
        Self {
            status: StorageReadStatus::Corrupted,
            schema_version: None,
            data: None,
        }
    }

    fn io_error() -> Self {
        Self {
            status: StorageReadStatus::IoError,
            schema_version: None,
            data: None,
        }
    }
}

/// Manages the OS app-data folder and serializes writes across concurrent IPC calls.
pub struct StorageState {
    root_dir: Option<PathBuf>,
    write_lock: Arc<Mutex<()>>,
}

impl StorageState {
    pub fn new(root_dir: Option<PathBuf>) -> Self {
        Self {
            root_dir: root_dir.filter(|path| !path.as_os_str().is_empty()),
            write_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn load_window_size(&self) -> Option<SavedWindowSize> {
        let root = self.root_dir.as_ref()?;
        let path = resolve_store_path(root, "settings").ok()?;
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        load_window_size_at(&path)
    }

    pub fn load_theme(&self) -> SavedTheme {
        let Some(root) = self.root_dir.as_ref() else {
            return SavedTheme::System;
        };
        let Ok(path) = resolve_store_path(root, "settings") else {
            return SavedTheme::System;
        };
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        load_theme_at(&path)
    }

    pub fn save_window_size(&self, win_size: SavedWindowSize) -> Result<(), String> {
        let Some(root) = self.root_dir.as_ref() else {
            return Err("App data folder is unavailable.".to_string());
        };
        let path = resolve_store_path(root, "settings")?;
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        save_window_size_at(&path, win_size)
    }
}

/// Clamps window dimensions to safe minimum and optional monitor work-area bounds.
pub(crate) fn clamp_window_size(
    width: u32,
    height: u32,
    max_bounds: Option<(u32, u32)>,
) -> (u32, u32) {
    let max_w = max_bounds
        .map(|(mw, _)| mw.clamp(MIN_WINDOW_WIDTH, MAX_WINDOW_DIMENSION))
        .unwrap_or(MAX_WINDOW_DIMENSION);
    let max_h = max_bounds
        .map(|(_, mh)| mh.clamp(MIN_WINDOW_HEIGHT, MAX_WINDOW_DIMENSION))
        .unwrap_or(MAX_WINDOW_DIMENSION);
    (
        width.clamp(MIN_WINDOW_WIDTH, max_w),
        height.clamp(MIN_WINDOW_HEIGHT, max_h),
    )
}

pub(crate) fn parse_window_size_from_value(data: &serde_json::Value) -> Option<SavedWindowSize> {
    let win = data.get("window")?.as_object()?;
    let width = win.get("width")?.as_u64()?;
    let height = win.get("height")?.as_u64()?;
    if !(u64::from(MIN_WINDOW_WIDTH)..=u64::from(MAX_WINDOW_DIMENSION)).contains(&width)
        || !(u64::from(MIN_WINDOW_HEIGHT)..=u64::from(MAX_WINDOW_DIMENSION)).contains(&height)
    {
        return None;
    }
    let maximized = win
        .get("maximized")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    Some(SavedWindowSize {
        width: width as u32,
        height: height as u32,
        maximized,
    })
}

pub(crate) fn parse_theme_from_value(data: &serde_json::Value) -> SavedTheme {
    match data.get("theme").and_then(|v| v.as_str()) {
        Some("light") => SavedTheme::Light,
        Some("dark") => SavedTheme::Dark,
        _ => SavedTheme::System,
    }
}

pub(crate) fn load_theme_at(path: &Path) -> SavedTheme {
    let res = read_versioned_json_raw(path);
    if res.status != StorageReadStatus::Loaded
        || res.schema_version != Some(SETTINGS_SCHEMA_VERSION)
    {
        return SavedTheme::System;
    }
    res.data
        .as_ref()
        .map(parse_theme_from_value)
        .unwrap_or(SavedTheme::System)
}

pub(crate) fn load_window_size_at(path: &Path) -> Option<SavedWindowSize> {
    let res = read_versioned_json_raw(path);
    if res.status != StorageReadStatus::Loaded
        || res.schema_version != Some(SETTINGS_SCHEMA_VERSION)
    {
        return None;
    }
    res.data.as_ref().and_then(parse_window_size_from_value)
}

/// Merges `window` dimensions into `settings.json` so other settings (such as `twoPageMode`) stay intact.
pub(crate) fn save_window_size_at(path: &Path, win_size: SavedWindowSize) -> Result<(), String> {
    let existing = read_versioned_json_raw(path);
    let mut map = match existing {
        StorageReadResult {
            status: StorageReadStatus::IoError,
            ..
        } => {
            return Err("Could not read existing settings safely; skipping window size save.".to_string());
        }
        StorageReadResult {
            status: StorageReadStatus::Loaded,
            schema_version: Some(ver),
            ..
        } if ver != SETTINGS_SCHEMA_VERSION => {
            return Err(format!(
                "Settings schema version {ver} is unsupported by this version of Setsuha; skipping overwrite."
            ));
        }
        StorageReadResult {
            status: StorageReadStatus::Loaded,
            schema_version: Some(_),
            data: Some(serde_json::Value::Object(obj)),
        } => obj,
        _ => serde_json::Map::new(),
    };

    let (width, height) = clamp_window_size(win_size.width, win_size.height, None);
    let mut win_obj = serde_json::Map::new();
    win_obj.insert("width".to_string(), serde_json::Value::from(width));
    win_obj.insert("height".to_string(), serde_json::Value::from(height));
    win_obj.insert(
        "maximized".to_string(),
        serde_json::Value::from(win_size.maximized),
    );
    map.insert("window".to_string(), serde_json::Value::Object(win_obj));

    write_versioned_json_atomic(
        path,
        SETTINGS_SCHEMA_VERSION,
        &serde_json::Value::Object(map),
    )
}

/// Resolves the legacy `com.snowysteki.pagelight` sibling directory when migrating Setsuha app folders.
pub(crate) fn legacy_sibling_dir(current_dir: &Path) -> Option<PathBuf> {
    let folder_name = current_dir.file_name()?.to_str()?;
    if !folder_name.eq_ignore_ascii_case(CURRENT_APP_IDENTIFIER) {
        return None;
    }
    let parent = current_dir.parent()?;
    if parent.as_os_str().is_empty() {
        return None;
    }
    Some(parent.join(LEGACY_APP_IDENTIFIER))
}

/// Copies valid legacy `progress.json` and `settings.json` files once from `com.snowysteki.pagelight`
/// into `current_root` without overwriting existing Setsuha files or deleting the legacy backup.
pub(crate) fn migrate_legacy_stores_if_needed(current_root: &Path) {
    let Some(legacy_root) = legacy_sibling_dir(current_root) else {
        return;
    };
    migrate_legacy_stores_between(&legacy_root, current_root);
}

fn migrate_legacy_stores_between(legacy_root: &Path, current_root: &Path) {
    if !legacy_root.is_dir() {
        return;
    }
    for &store_name in ALLOWED_STORES {
        let target = current_root.join(format!("{store_name}.json"));
        if target.exists() {
            continue;
        }
        let source = legacy_root.join(format!("{store_name}.json"));
        let res = read_versioned_json_raw(&source);
        if res.status == StorageReadStatus::Loaded
            && let (Some(schema_version), Some(data)) = (res.schema_version, res.data)
        {
            let _ = write_versioned_json_atomic(&target, schema_version, &data);
        }
    }
}

/// Resolves an allowlisted store name (`"progress"` or `"settings"`) to `<root_dir>/<name>.json`.
/// Rejecting arbitrary names prevents path traversal or reading unrelated files on disk.
pub(crate) fn resolve_store_path(root_dir: &Path, store_name: &str) -> Result<PathBuf, String> {
    if !ALLOWED_STORES.contains(&store_name) {
        return Err(format!("Unsupported storage store name: \"{store_name}\"."));
    }
    Ok(root_dir.join(format!("{store_name}.json")))
}

fn is_transient_lock_error(err: &std::io::Error) -> bool {
    err.kind() == ErrorKind::PermissionDenied || matches!(err.raw_os_error(), Some(32 | 33))
}

/// Extracts the owning PID from a sibling `.store.json.tmp.<pid>.<seq>` temp filename.
pub(crate) fn parse_storage_tmp_pid(file_name: &str) -> Option<u32> {
    if !file_name.starts_with('.') {
        return None;
    }
    let (_, after_tmp) = file_name.split_once(".tmp.")?;
    let (pid_str, seq_str) = after_tmp.split_once('.')?;
    if seq_str.is_empty() || !seq_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let pid = pid_str.parse::<u32>().ok()?;
    (pid > 0).then_some(pid)
}

pub(crate) fn sweep_orphaned_storage_tmps_in(dir: &Path, is_alive: impl Fn(u32) -> bool) -> usize {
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
        if let Some(pid) = parse_storage_tmp_pid(name_str)
            && pid != current_pid
            && !is_alive(pid)
            && fs::remove_file(entry.path()).is_ok()
        {
            removed += 1;
        }
    }
    removed
}

/// Removes orphaned `.*.tmp.<pid>.<seq>` files in `dir` whose owning process exited.
pub(crate) fn sweep_orphaned_storage_tmps(dir: &Path) -> usize {
    sweep_orphaned_storage_tmps_in(dir, crate::book_io::is_process_alive)
}

/// Reads and validates the versioned JSON envelope at `path`, distinguishing `Missing`,
/// transient/OS `IoError`, and invalid/oversized `Corrupted` states.
pub(crate) fn read_versioned_json_raw(path: &Path) -> StorageReadResult {
    let mut opened_file = None;
    for attempt in 0..5 {
        match File::open(path) {
            Ok(file) => {
                opened_file = Some(file);
                break;
            }
            Err(err) if err.kind() == ErrorKind::NotFound => return StorageReadResult::missing(),
            Err(err) if is_transient_lock_error(&err) && attempt < 4 => {
                std::thread::sleep(Duration::from_millis((attempt as u64 + 1) * 10));
            }
            Err(_) => return StorageReadResult::io_error(),
        }
    }
    let Some(file) = opened_file else {
        return StorageReadResult::io_error();
    };

    let Ok(meta) = file.metadata() else {
        return StorageReadResult::io_error();
    };
    if !meta.is_file() {
        return StorageReadResult::io_error();
    }
    if meta.len() > MAX_JSON_STORE_BYTES as u64 {
        return StorageReadResult::corrupted();
    }

    let mut bytes = Vec::with_capacity((meta.len() as usize).min(64 * 1024));
    if file
        .take((MAX_JSON_STORE_BYTES as u64).saturating_add(1))
        .read_to_end(&mut bytes)
        .is_err()
    {
        return StorageReadResult::io_error();
    }
    if bytes.len() > MAX_JSON_STORE_BYTES {
        return StorageReadResult::corrupted();
    }

    let Ok(serde_json::Value::Object(mut obj)) = serde_json::from_slice::<serde_json::Value>(&bytes)
    else {
        return StorageReadResult::corrupted();
    };

    let Some(version_u64) = obj.get("schemaVersion").and_then(|v| v.as_u64()) else {
        return StorageReadResult::corrupted();
    };
    let Ok(schema_version) = u32::try_from(version_u64) else {
        return StorageReadResult::corrupted();
    };
    if schema_version < 1 {
        return StorageReadResult::corrupted();
    }

    let Some(data) = obj.remove("data") else {
        return StorageReadResult::corrupted();
    };

    StorageReadResult {
        status: StorageReadStatus::Loaded,
        schema_version: Some(schema_version),
        data: Some(data),
    }
}

/// Writes `data` wrapped in `{ schemaVersion, data }` to a sibling temp file, flushes it,
/// closes the handle, and atomically renames it over `path` without touching the live file first.
pub(crate) fn write_versioned_json_atomic<T: Serialize>(
    path: &Path,
    schema_version: u32,
    data: &T,
) -> Result<(), String> {
    if schema_version < 1 {
        return Err("Schema version must be at least 1.".to_string());
    }

    let envelope = VersionedEnvelope {
        schema_version,
        data,
    };
    let bytes = serde_json::to_vec_pretty(&envelope)
        .map_err(|err| format!("Could not serialize JSON store: {err}"))?;
    if bytes.len() > MAX_JSON_STORE_BYTES {
        return Err(format!(
            "JSON store exceeds the {} MB size limit.",
            MAX_JSON_STORE_BYTES / (1024 * 1024)
        ));
    }

    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Could not create app data folder: {err}"))?;
    }

    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("store.json");
    let seq = TMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(".{file_name}.tmp.{}.{seq}", std::process::id());
    let tmp_path = match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(tmp_name),
        _ => PathBuf::from(tmp_name),
    };

    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(&bytes)?;
        file.flush()?;
        // Best-effort sync to reduce crash corruption risk; ignore unsupported-fs errors cleanly.
        let _ = file.sync_all();
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Could not write temporary JSON file: {err}"));
    }

    // Retry transient Windows file-lock errors briefly rather than deleting the live target first,
    // so an interrupted rename never leaves the user without their previous save file.
    let mut last_err = None;
    for attempt in 0..5 {
        match fs::rename(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(err) => {
                let retryable = matches!(
                    err.kind(),
                    ErrorKind::PermissionDenied | ErrorKind::AlreadyExists
                );
                last_err = Some(err);
                if retryable && attempt < 4 {
                    std::thread::sleep(Duration::from_millis((attempt as u64 + 1) * 10));
                    continue;
                }
                break;
            }
        }
    }

    let _ = fs::remove_file(&tmp_path);
    Err(format!(
        "Could not save JSON store atomically: {}",
        last_err.map_or_else(|| "unknown error".to_string(), |err| err.to_string())
    ))
}

/// Reads an allowlisted versioned JSON store (`"progress"` or `"settings"`) from app data.
#[tauri::command]
pub async fn storage_read_json(
    window: tauri::Window,
    state: State<'_, StorageState>,
    store: String,
) -> Result<StorageReadResult, String> {
    crate::book_io::ensure_main_window(&window)?;
    let Some(root_dir) = state.root_dir.clone() else {
        // Still validate `store` even if app_data_dir was unavailable.
        let _ = resolve_store_path(Path::new("."), &store)?;
        return Ok(StorageReadResult::missing());
    };

    let path = resolve_store_path(&root_dir, &store)?;
    let lock = Arc::clone(&state.write_lock);

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        read_versioned_json_raw(&path)
    })
    .await
    .map_err(|err| format!("Failed reading JSON store: {err}"))
}

/// Atomically writes an allowlisted versioned JSON store (`"progress"` or `"settings"`).
#[tauri::command]
pub async fn storage_write_json(
    window: tauri::Window,
    state: State<'_, StorageState>,
    store: String,
    schema_version: u32,
    data: serde_json::Value,
) -> Result<(), String> {
    crate::book_io::ensure_main_window(&window)?;
    let Some(root_dir) = state.root_dir.clone() else {
        let _ = resolve_store_path(Path::new("."), &store)?;
        return Err("App data folder is unavailable.".to_string());
    };

    let path = resolve_store_path(&root_dir, &store)?;
    let lock = Arc::clone(&state.write_lock);

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        write_versioned_json_atomic(&path, schema_version, &data)
    })
    .await
    .map_err(|err| format!("Failed saving JSON store: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "setsuha-storage-test-{}-{seq}-{label}",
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
    fn atomic_write_and_read_round_trip() {
        let dir = TempDirGuard::new("roundtrip");
        let path = dir.0.join("nested").join("progress.json");

        let payload_v1 = json!({ "books": { "book-a": { "pageIndex": 12 } } });
        write_versioned_json_atomic(&path, 1, &payload_v1).expect("write initial json");

        let first_read = read_versioned_json_raw(&path);
        assert_eq!(
            first_read,
            StorageReadResult {
                status: StorageReadStatus::Loaded,
                schema_version: Some(1),
                data: Some(payload_v1),
            }
        );

        let payload_v2 = json!({ "books": { "book-a": { "pageIndex": 42 } } });
        write_versioned_json_atomic(&path, 2, &payload_v2).expect("overwrite atomically");

        let second_read = read_versioned_json_raw(&path);
        assert_eq!(
            second_read,
            StorageReadResult {
                status: StorageReadStatus::Loaded,
                schema_version: Some(2),
                data: Some(payload_v2),
            }
        );

        let leftovers: Vec<String> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(leftovers, vec!["progress.json".to_string()]);
    }

    #[test]
    fn missing_file_returns_missing_status() {
        let dir = TempDirGuard::new("missing");
        let path = dir.0.join("does-not-exist.json");
        assert_eq!(read_versioned_json_raw(&path), StorageReadResult::missing());
    }

    #[test]
    fn corrupted_files_return_corrupted_safely() {
        let dir = TempDirGuard::new("corrupted");

        let bad_cases: &[(&str, &[u8])] = &[
            ("syntax.json", b"{not valid json"),
            ("truncated.json", b"{\"schemaVersion\":1,\"data\":{"),
            ("bad_utf8.json", &[0xff, 0xfe, 0x00, 0x01]),
            ("array.json", b"[1, 2, 3]"),
            ("no_version.json", b"{\"data\":{}}"),
            ("zero_version.json", b"{\"schemaVersion\":0,\"data\":{}}"),
            ("float_version.json", b"{\"schemaVersion\":1.5,\"data\":{}}"),
            ("missing_data.json", b"{\"schemaVersion\":1}"),
        ];

        for (name, bytes) in bad_cases {
            let file_path = dir.0.join(name);
            fs::write(&file_path, bytes).expect("write test case");
            assert_eq!(
                read_versioned_json_raw(&file_path),
                StorageReadResult::corrupted(),
                "expected `{name}` to be classified as corrupted"
            );
        }

        let oversized_path = dir.0.join("oversized.json");
        let oversized = vec![b' '; MAX_JSON_STORE_BYTES + 16];
        fs::write(&oversized_path, &oversized).expect("write oversized file");
        assert_eq!(
            read_versioned_json_raw(&oversized_path),
            StorageReadResult::corrupted()
        );
    }

    #[test]
    fn resolve_store_path_enforces_allowlist() {
        let root = Path::new("app-data");
        assert_eq!(
            resolve_store_path(root, "progress").unwrap(),
            root.join("progress.json")
        );
        assert_eq!(
            resolve_store_path(root, "settings").unwrap(),
            root.join("settings.json")
        );

        for invalid in [
            "../progress",
            "progress/sub",
            "arbitrary",
            "",
            "settings.json",
            "PROGRESS",
        ] {
            assert!(
                resolve_store_path(root, invalid).is_err(),
                "expected store `{invalid}` to be rejected"
            );
        }
    }

    #[test]
    fn clamp_window_size_enforces_min_and_monitor_bounds() {
        assert_eq!(
            clamp_window_size(120, 200, None),
            (MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
        );
        assert_eq!(
            clamp_window_size(50_000, 40_000, Some((1920, 1032))),
            (1920, 1032)
        );
        assert_eq!(
            clamp_window_size(50_000, 40_000, None),
            (MAX_WINDOW_DIMENSION, MAX_WINDOW_DIMENSION)
        );
        assert_eq!(
            clamp_window_size(300, 300, Some((320, 240))),
            (MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
        );
    }

    #[test]
    fn save_window_size_merges_with_other_settings_and_recovers_from_corruption() {
        let dir = TempDirGuard::new("window-settings");
        let path = dir.0.join("settings.json");

        write_versioned_json_atomic(
            &path,
            SETTINGS_SCHEMA_VERSION,
            &json!({
                "theme": "dark",
                "epubTheme": "light",
                "epubFontScale": 1.3,
                "blurEffect": "acrylic",
                "twoPageMode": true
            }),
        )
        .expect("seed settings");

        save_window_size_at(
            &path,
            SavedWindowSize {
                width: 1440,
                height: 920,
                maximized: true,
            },
        )
        .expect("save window size");

        let read_back = read_versioned_json_raw(&path);
        assert_eq!(read_back.status, StorageReadStatus::Loaded);
        let data = read_back.data.expect("settings data");
        assert_eq!(data.get("theme"), Some(&json!("dark")));
        assert_eq!(data.get("epubTheme"), Some(&json!("light")));
        assert_eq!(data.get("epubFontScale"), Some(&json!(1.3)));
        assert_eq!(data.get("blurEffect"), Some(&json!("acrylic")));
        assert_eq!(data.get("twoPageMode"), Some(&json!(true)));
        assert_eq!(
            load_window_size_at(&path),
            Some(SavedWindowSize {
                width: 1440,
                height: 920,
                maximized: true,
            })
        );

        fs::write(&path, b"{corrupted settings").expect("corrupt settings file");
        assert_eq!(load_window_size_at(&path), None);

        save_window_size_at(
            &path,
            SavedWindowSize {
                width: 1200,
                height: 800,
                maximized: false,
            },
        )
        .expect("recover by overwriting corrupted file");
        assert_eq!(
            load_window_size_at(&path),
            Some(SavedWindowSize {
                width: 1200,
                height: 800,
                maximized: false,
            })
        );
    }

    #[test]
    fn load_theme_at_handles_valid_missing_unknown_and_corrupted_values() {
        let dir = TempDirGuard::new("theme-settings");
        let path = dir.0.join("settings.json");

        // Missing file defaults to System.
        assert_eq!(load_theme_at(&path), SavedTheme::System);

        for (raw_theme, expected) in [
            ("light", SavedTheme::Light),
            ("dark", SavedTheme::Dark),
            ("system", SavedTheme::System),
            ("sepia", SavedTheme::System),
        ] {
            write_versioned_json_atomic(
                &path,
                SETTINGS_SCHEMA_VERSION,
                &json!({ "theme": raw_theme }),
            )
            .expect("write theme");
            assert_eq!(load_theme_at(&path), expected);
        }

        // Wrong schema version falls back to System.
        write_versioned_json_atomic(&path, SETTINGS_SCHEMA_VERSION + 1, &json!({ "theme": "dark" }))
            .expect("write future version");
        assert_eq!(load_theme_at(&path), SavedTheme::System);

        // Corrupted JSON falls back to System.
        fs::write(&path, b"{not json").expect("corrupt file");
        assert_eq!(load_theme_at(&path), SavedTheme::System);
    }

    #[test]
    fn legacy_sibling_dir_only_matches_setsuha_identifier() {
        let base = Path::new("AppData").join("Roaming");
        assert_eq!(
            legacy_sibling_dir(&base.join("com.snowysteki.setsuha")),
            Some(base.join("com.snowysteki.pagelight"))
        );
        assert_eq!(
            legacy_sibling_dir(&base.join("COM.SNOWYSTEKI.SETSUHA")),
            Some(base.join("com.snowysteki.pagelight"))
        );
        assert_eq!(legacy_sibling_dir(&base.join("other-app")), None);
        assert_eq!(legacy_sibling_dir(Path::new("com.snowysteki.setsuha")), None);
    }

    #[test]
    fn migrate_legacy_stores_copies_valid_files_without_overwriting_or_touching_corrupted() {
        let root = TempDirGuard::new("migrate-stores");
        let legacy_dir = root.0.join(LEGACY_APP_IDENTIFIER);
        let current_dir = root.0.join(CURRENT_APP_IDENTIFIER);
        fs::create_dir_all(&legacy_dir).expect("create legacy dir");
        fs::create_dir_all(&current_dir).expect("create current dir");

        let legacy_settings = json!({ "theme": "dark", "twoPageMode": true });
        let legacy_progress = json!({ "books": { "book-1": { "pageIndex": 7 } } });
        write_versioned_json_atomic(&legacy_dir.join("settings.json"), 1, &legacy_settings)
            .expect("write legacy settings");
        write_versioned_json_atomic(&legacy_dir.join("progress.json"), 1, &legacy_progress)
            .expect("write legacy progress");

        migrate_legacy_stores_if_needed(&current_dir);

        let copied_settings = read_versioned_json_raw(&current_dir.join("settings.json"));
        assert_eq!(copied_settings.status, StorageReadStatus::Loaded);
        assert_eq!(copied_settings.data, Some(legacy_settings));

        let copied_progress = read_versioned_json_raw(&current_dir.join("progress.json"));
        assert_eq!(copied_progress.status, StorageReadStatus::Loaded);
        assert_eq!(copied_progress.data, Some(legacy_progress));
        assert!(
            legacy_dir.join("settings.json").exists(),
            "legacy settings should stay intact as a backup"
        );

        // Existing Setsuha files must never be overwritten, and corrupted legacy JSON is skipped.
        let newer_settings = json!({ "theme": "light" });
        write_versioned_json_atomic(&current_dir.join("settings.json"), 1, &newer_settings)
            .expect("write newer Setsuha settings");
        fs::remove_file(current_dir.join("progress.json")).expect("remove copied progress");
        fs::write(legacy_dir.join("progress.json"), b"{corrupted").expect("corrupt legacy progress");

        migrate_legacy_stores_if_needed(&current_dir);

        assert_eq!(
            read_versioned_json_raw(&current_dir.join("settings.json")).data,
            Some(newer_settings)
        );
        assert!(!current_dir.join("progress.json").exists());
    }

    #[test]
    fn sweep_orphaned_storage_tmps_removes_only_dead_pid_tmp_files() {
        let dir = TempDirGuard::new("sweep-storage-tmps");
        let dead_progress = dir.0.join(".progress.json.tmp.424242.1");
        let dead_settings = dir.0.join(".settings.json.tmp.515151.7");
        let alive_tmp = dir.0.join(".progress.json.tmp.777777.2");
        let current_tmp = dir.0.join(format!(".settings.json.tmp.{}.3", std::process::id()));
        let live_json = dir.0.join("settings.json");

        for p in [&dead_progress, &dead_settings, &alive_tmp, &current_tmp, &live_json] {
            fs::write(p, b"{}").unwrap();
        }

        assert_eq!(parse_storage_tmp_pid(".progress.json.tmp.424242.1"), Some(424242));
        assert_eq!(parse_storage_tmp_pid(".settings.json.tmp.515151.7"), Some(515151));
        assert_eq!(parse_storage_tmp_pid(".progress.json.tmp.0.1"), None);
        assert_eq!(parse_storage_tmp_pid("progress.json.tmp.42.1"), None);
        assert_eq!(parse_storage_tmp_pid("settings.json"), None);

        let removed = sweep_orphaned_storage_tmps_in(&dir.0, |pid| pid == 777777);
        assert_eq!(removed, 2);
        assert!(!dead_progress.exists());
        assert!(!dead_settings.exists());
        assert!(alive_tmp.exists());
        assert!(current_tmp.exists());
        assert!(live_json.exists());
    }

    #[test]
    fn save_window_size_at_preserves_future_schema_version_files() {
        let dir = TempDirGuard::new("future-schema");
        let path = dir.0.join("settings.json");
        let future_payload = json!({ "theme": "dark", "futureFlag": true });
        write_versioned_json_atomic(&path, SETTINGS_SCHEMA_VERSION + 1, &future_payload)
            .expect("write future schema settings");

        let err = save_window_size_at(
            &path,
            SavedWindowSize {
                width: 1200,
                height: 800,
                maximized: false,
            },
        )
        .expect_err("must not overwrite unsupported future schema");
        assert!(err.contains("unsupported"));

        let still_there = read_versioned_json_raw(&path);
        assert_eq!(still_there.status, StorageReadStatus::Loaded);
        assert_eq!(still_there.schema_version, Some(SETTINGS_SCHEMA_VERSION + 1));
        assert_eq!(still_there.data, Some(future_payload));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn read_retries_transient_locks_and_returns_io_error_without_overwriting() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = TempDirGuard::new("win-lock");
        let path = dir.0.join("progress.json");
        let payload = json!({ "books": { "b1": { "pageIndex": 9 } } });
        write_versioned_json_atomic(&path, 1, &payload).expect("seed progress");

        // 1. Exclusive lock held past retry budget -> IoError (not Corrupted), save refuses to overwrite.
        let lock_file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&path)
            .expect("open exclusive lock");

        assert_eq!(read_versioned_json_raw(&path), StorageReadResult::io_error());
        assert!(
            save_window_size_at(
                &path,
                SavedWindowSize {
                    width: 1200,
                    height: 800,
                    maximized: false,
                }
            )
            .is_err()
        );
        drop(lock_file);

        // 2. Transient lock released after ~20ms -> read retries and recovers Loaded.
        let transient_lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&path)
            .expect("open transient exclusive lock");
        let release_handle = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(20));
            drop(transient_lock);
        });

        let recovered = read_versioned_json_raw(&path);
        release_handle.join().unwrap();
        assert_eq!(recovered.status, StorageReadStatus::Loaded);
        assert_eq!(recovered.data, Some(payload));
    }
}
