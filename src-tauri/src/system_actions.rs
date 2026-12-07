// Windows system integrations for Setsuha's custom context menu:
// clipboard text/image read & write, OS Save As image dialog, and Voice Typing trigger.

use std::fs;
use std::path::Path;
use tauri::ipc::{InvokeBody, Request};

pub(crate) const MAX_CLIPBOARD_TEXT_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const MAX_CLIPBOARD_IMAGE_PIXELS: usize = 36_000_000;
pub(crate) const MAX_CLIPBOARD_PNG_BYTES: usize = 64 * 1024 * 1024;
pub(crate) const MAX_SAVE_IMAGE_BYTES: usize = 128 * 1024 * 1024;
const CLIPBOARD_IMAGE_HEADER_BYTES: usize = 12;
const MAX_SUGGESTED_HEADER_BYTES: usize = 4096;
const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ClipboardImagePacket<'a> {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) png: &'a [u8],
    pub(crate) rgba: &'a [u8],
}

/// Parses `[u32_le width, u32_le height, u32_le png_len, png_bytes..., rgba_bytes...]`.
pub(crate) fn parse_clipboard_image_packet(
    bytes: &[u8],
) -> Result<ClipboardImagePacket<'_>, String> {
    if bytes.len() < CLIPBOARD_IMAGE_HEADER_BYTES {
        return Err("Clipboard image packet is truncated.".to_string());
    }

    let width = u32::from_le_bytes(bytes[0..4].try_into().unwrap());
    let height = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    let png_len = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;

    if width == 0 || height == 0 {
        return Err("Clipboard image dimensions must be positive.".to_string());
    }

    let pixel_count = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| "Clipboard image dimensions overflow.".to_string())?;
    if pixel_count > MAX_CLIPBOARD_IMAGE_PIXELS {
        return Err("Clipboard image exceeds maximum supported size.".to_string());
    }
    if png_len > MAX_CLIPBOARD_PNG_BYTES {
        return Err("Clipboard PNG payload exceeds maximum supported size.".to_string());
    }

    let rgba_len = pixel_count
        .checked_mul(4)
        .ok_or_else(|| "Clipboard image byte size overflow.".to_string())?;
    let expected_len = CLIPBOARD_IMAGE_HEADER_BYTES
        .checked_add(png_len)
        .and_then(|v| v.checked_add(rgba_len))
        .ok_or_else(|| "Clipboard image packet length overflow.".to_string())?;
    if bytes.len() != expected_len {
        return Err("Clipboard image packet length mismatch.".to_string());
    }

    let png_start = CLIPBOARD_IMAGE_HEADER_BYTES;
    let png_end = png_start + png_len;
    let png = &bytes[png_start..png_end];
    if !png.is_empty() && !png.starts_with(PNG_MAGIC) {
        return Err("Clipboard PNG payload has invalid header.".to_string());
    }
    Ok(ClipboardImagePacket {
        width,
        height,
        png,
        rgba: &bytes[png_end..],
    })
}

/// Builds a bottom-up 32-bit `CF_DIB` (`BITMAPINFOHEADER` + BGRA pixels composited over white).
pub(crate) fn build_dib_v3_from_rgba(
    width: u32,
    height: u32,
    rgba: &[u8],
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("Image dimensions must be positive.".to_string());
    }
    let pixel_count = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| "Image dimensions overflow.".to_string())?;
    if pixel_count > MAX_CLIPBOARD_IMAGE_PIXELS {
        return Err("Image exceeds maximum clipboard pixel budget.".to_string());
    }
    let expected_rgba = pixel_count
        .checked_mul(4)
        .ok_or_else(|| "Image byte size overflow.".to_string())?;
    if rgba.len() != expected_rgba {
        return Err("RGBA buffer length mismatch.".to_string());
    }

    const HEADER_SIZE: usize = 40;
    let mut dib = Vec::with_capacity(HEADER_SIZE + expected_rgba);
    dib.extend_from_slice(&(HEADER_SIZE as u32).to_le_bytes()); // biSize
    dib.extend_from_slice(&(width as i32).to_le_bytes()); // biWidth
    dib.extend_from_slice(&(height as i32).to_le_bytes()); // biHeight (positive = bottom-up)
    dib.extend_from_slice(&1u16.to_le_bytes()); // biPlanes
    dib.extend_from_slice(&32u16.to_le_bytes()); // biBitCount
    dib.extend_from_slice(&0u32.to_le_bytes()); // biCompression = BI_RGB
    dib.extend_from_slice(&(expected_rgba as u32).to_le_bytes()); // biSizeImage
    dib.extend_from_slice(&0i32.to_le_bytes()); // biXPelsPerMeter
    dib.extend_from_slice(&0i32.to_le_bytes()); // biYPelsPerMeter
    dib.extend_from_slice(&0u32.to_le_bytes()); // biClrUsed
    dib.extend_from_slice(&0u32.to_le_bytes()); // biClrImportant

    let row_bytes = (width as usize) * 4;
    for y in (0..height as usize).rev() {
        let row = &rgba[y * row_bytes..(y + 1) * row_bytes];
        let (pixels, _) = row.as_chunks::<4>();
        for px in pixels {
            let r = px[0] as u16;
            let g = px[1] as u16;
            let b = px[2] as u16;
            let a = px[3] as u16;
            // Composite transparent pixels over white so CF_DIB pastes cleanly in apps that ignore alpha.
            let inv_a = 255 - a;
            let out_r = ((r * a + 255 * inv_a + 127) / 255) as u8;
            let out_g = ((g * a + 255 * inv_a + 127) / 255) as u8;
            let out_b = ((b * a + 255 * inv_a + 127) / 255) as u8;
            dib.push(out_b);
            dib.push(out_g);
            dib.push(out_r);
            dib.push(px[3]);
        }
    }

    Ok(dib)
}

/// Percent-decodes UTF-8 header values (bounded to `MAX_SUGGESTED_HEADER_BYTES`),
/// leaving malformed `%` sequences literal.
pub(crate) fn percent_decode_utf8(raw: &str) -> String {
    let bytes = &raw.as_bytes()[..raw.len().min(MAX_SUGGESTED_HEADER_BYTES)];
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            )
        {
            out.push(((hi << 4) | lo) as u8);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn detect_concrete_image_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(PNG_MAGIC) {
        return Some("png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if bytes.starts_with(b"BM") {
        return Some("bmp");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if brand == b"avif" || brand == b"avis" {
            return Some("avif");
        }
    }
    let head = &bytes[..bytes.len().min(512)];
    if let Ok(text) = std::str::from_utf8(head) {
        let trimmed = text.trim_start_matches('\u{feff}').trim_start();
        if trimmed.starts_with("<svg") || (trimmed.starts_with("<?xml") && trimmed.contains("<svg")) {
            return Some("svg");
        }
    }
    None
}

fn is_supported_image_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "avif" | "svg"
    )
}

fn is_windows_reserved_device_name(stem: &str) -> bool {
    let base = stem.split('.').next().unwrap_or("").trim();
    matches!(
        base.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Sanitizes an optional suggested image filename into a safe single filename + default extension.
pub(crate) fn sanitize_suggested_image_filename(
    raw: Option<&str>,
    bytes: &[u8],
) -> (String, &'static str) {
    let concrete_ext = detect_concrete_image_extension(bytes);
    let detected_ext = concrete_ext.unwrap_or("png");
    let Some(raw_name) = raw else {
        return (format!("image.{detected_ext}"), detected_ext);
    };

    // Take only the trailing path segment if a relative path (like `images/cover.jpg`) was supplied.
    let tail = raw_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();

    let mut cleaned = String::with_capacity(tail.len().min(120));
    for ch in tail.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            continue;
        }
        cleaned.push(ch);
        if cleaned.chars().count() >= 120 {
            break;
        }
    }

    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return (format!("image.{detected_ext}"), detected_ext);
    }

    let path = Path::new(trimmed);
    let raw_stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.trim().trim_matches('.').trim())
        .unwrap_or("");
    let stem = if raw_stem.is_empty() || is_windows_reserved_device_name(raw_stem) {
        "image"
    } else {
        raw_stem
    };

    let ext_from_name = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .filter(|e| is_supported_image_ext(e));

    // Concrete magic-byte detection wins over the suggested extension (so canvas PNG fallbacks
    // never save with a misleading `.jpg` extension).
    let chosen_ext: &'static str = if let Some(ext) = concrete_ext {
        ext
    } else {
        match ext_from_name.as_deref() {
            Some("png") => "png",
            Some("jpg" | "jpeg") => "jpg",
            Some("webp") => "webp",
            Some("gif") => "gif",
            Some("bmp") => "bmp",
            Some("avif") => "avif",
            Some("svg") => "svg",
            _ => "png",
        }
    };

    let mut stem_bounded: String = stem.chars().take(96).collect();
    let bounded_trimmed = stem_bounded.trim().trim_matches('.').trim();
    if bounded_trimmed.is_empty() || is_windows_reserved_device_name(bounded_trimmed) {
        stem_bounded = "image".to_string();
    } else if bounded_trimmed.len() != stem_bounded.len() {
        stem_bounded = bounded_trimmed.to_string();
    }
    (format!("{stem_bounded}.{chosen_ext}"), chosen_ext)
}

fn extract_raw_body<'a>(request: &'a Request<'_>, label: &str) -> Result<&'a [u8], String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes.as_slice()),
        InvokeBody::Json(_) => Err(format!("{label} requires raw binary data.")),
    }
}

#[cfg(target_os = "windows")]
mod win {
    use super::*;
    use std::ffi::{c_void, OsStr};
    use std::iter::once;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::PathBuf;
    use std::ptr;

    const CF_DIB: u32 = 8;
    const CF_UNICODEXT_FORMAT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;
    const INPUT_KEYBOARD: u32 = 1;
    const KEYEVENTF_KEYUP: u32 = 0x0002;
    const VK_LWIN: u16 = 0x5B;
    const VK_H: u16 = 0x48;

    const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub(super) struct KeybdInput {
        pub w_vk: u16,
        pub w_scan: u16,
        pub dw_flags: u32,
        pub time: u32,
        pub dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub(super) struct MouseInput {
        pub dx: i32,
        pub dy: i32,
        pub mouse_data: u32,
        pub dw_flags: u32,
        pub time: u32,
        pub dw_extra_info: usize,
    }

    #[repr(C)]
    pub(super) union InputUnion {
        pub mi: MouseInput,
        pub ki: KeybdInput,
    }

    #[repr(C)]
    pub(super) struct Input {
        pub r#type: u32,
        pub u: InputUnion,
    }

    #[repr(C)]
    pub(super) struct OpenFileNameW {
        pub l_struct_size: u32,
        pub hwnd_owner: isize,
        pub h_instance: isize,
        pub lpstr_filter: *const u16,
        pub lpstr_custom_filter: *mut u16,
        pub n_max_cust_filter: u32,
        pub n_filter_index: u32,
        pub lpstr_file: *mut u16,
        pub n_max_file: u32,
        pub lpstr_file_title: *mut u16,
        pub n_max_file_title: u32,
        pub lpstr_initial_dir: *const u16,
        pub lpstr_title: *const u16,
        pub flags: u32,
        pub n_file_offset: u16,
        pub n_file_extension: u16,
        pub lpstr_def_ext: *const u16,
        pub l_cust_data: isize,
        pub lpfn_hook: *const c_void,
        pub lp_template_name: *const u16,
        pub pv_reserved: *mut c_void,
        pub dw_reserved: u32,
        pub flags_ex: u32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(hwnd_new_owner: isize) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn GetClipboardData(u_format: u32) -> isize;
        fn SetClipboardData(u_format: u32, h_mem: isize) -> isize;
        fn IsClipboardFormatAvailable(format: u32) -> i32;
        fn RegisterClipboardFormatW(lpsz_format: *const u16) -> u32;
        fn SendInput(c_inputs: u32, p_inputs: *const Input, cb_size: i32) -> u32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(u_flags: u32, dw_bytes: usize) -> isize;
        fn GlobalFree(h_mem: isize) -> isize;
        fn GlobalLock(h_mem: isize) -> *mut c_void;
        fn GlobalUnlock(h_mem: isize) -> i32;
        fn GlobalSize(h_mem: isize) -> usize;
    }

    #[link(name = "comdlg32")]
    unsafe extern "system" {
        fn GetSaveFileNameW(lpofn: *mut OpenFileNameW) -> i32;
        fn CommDlgExtendedError() -> u32;
    }

    struct ClipboardGuard;

    impl ClipboardGuard {
        fn open() -> Result<Self, String> {
            for attempt in 0..5 {
                // SAFETY: `0` associates clipboard ownership with the current task safely.
                if unsafe { OpenClipboard(0) } != 0 {
                    return Ok(Self);
                }
                if attempt < 4 {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
            }
            Err("Could not open Windows clipboard.".to_string())
        }
    }

    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            // SAFETY: Paired with a successful `OpenClipboard` above.
            unsafe {
                let _ = CloseClipboard();
            }
        }
    }

    fn alloc_global_copy(bytes: &[u8]) -> Result<isize, String> {
        // SAFETY: Allocates movable clipboard memory and checks for null before locking.
        let h_mem = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len()) };
        if h_mem == 0 {
            return Err("Could not allocate Windows clipboard memory.".to_string());
        }
        // SAFETY: `h_mem` is a valid non-null HGLOBAL of size `bytes.len()`.
        let dst = unsafe { GlobalLock(h_mem) } as *mut u8;
        if dst.is_null() {
            unsafe {
                let _ = GlobalFree(h_mem);
            }
            return Err("Could not lock Windows clipboard memory.".to_string());
        }
        // SAFETY: `dst` points to `bytes.len()` writable bytes and does not overlap `bytes`.
        unsafe {
            ptr::copy_nonoverlapping(bytes.as_ptr(), dst, bytes.len());
            let _ = GlobalUnlock(h_mem);
        }
        Ok(h_mem)
    }

    fn set_clipboard_bytes(format: u32, bytes: &[u8]) -> Result<(), String> {
        let h_mem = alloc_global_copy(bytes)?;
        // SAFETY: `OpenClipboard` is held by caller; ownership transfers to Windows only if non-zero.
        if unsafe { SetClipboardData(format, h_mem) } == 0 {
            unsafe {
                let _ = GlobalFree(h_mem);
            }
            return Err("Could not write data to Windows clipboard.".to_string());
        }
        Ok(())
    }

    pub(super) fn read_clipboard_text() -> Result<String, String> {
        let _clip = ClipboardGuard::open()?;
        // SAFETY: Checks whether UTF-16 text is present while clipboard is open.
        if unsafe { IsClipboardFormatAvailable(CF_UNICODEXT_FORMAT) } == 0 {
            return Ok(String::new());
        }
        // SAFETY: `GetClipboardData` returns a clipboard-owned HGLOBAL valid until `CloseClipboard`.
        let h_mem = unsafe { GetClipboardData(CF_UNICODEXT_FORMAT) };
        if h_mem == 0 {
            return Ok(String::new());
        }
        // SAFETY: `GlobalSize` and `GlobalLock` inspect the non-null clipboard handle.
        let byte_size = unsafe { GlobalSize(h_mem) }.min(MAX_CLIPBOARD_TEXT_BYTES + 2);
        if byte_size < 2 {
            return Ok(String::new());
        }
        let ptr = unsafe { GlobalLock(h_mem) } as *const u8;
        if ptr.is_null() {
            return Err("Could not read Windows clipboard text.".to_string());
        }
        // SAFETY: `ptr` is valid for at least `byte_size` bytes while locked.
        let raw_bytes = unsafe { std::slice::from_raw_parts(ptr, byte_size) };
        let u16_count = raw_bytes.len() / 2;
        let mut units = Vec::with_capacity(u16_count);
        let (chunks, _) = raw_bytes.as_chunks::<2>();
        for chunk in chunks {
            let unit = u16::from_le_bytes(*chunk);
            if unit == 0 {
                break;
            }
            units.push(unit);
        }
        // SAFETY: Always unlock clipboard HGLOBAL before returning.
        unsafe {
            let _ = GlobalUnlock(h_mem);
        }
        Ok(String::from_utf16_lossy(&units))
    }

    pub(super) fn write_clipboard_text(text: &str) -> Result<(), String> {
        if text.len() > MAX_CLIPBOARD_TEXT_BYTES {
            return Err("Clipboard text exceeds maximum supported size.".to_string());
        }
        let wide: Vec<u16> = OsStr::new(text).encode_wide().chain(once(0)).collect();
        let mut bytes = Vec::with_capacity(wide.len() * 2);
        for unit in wide {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }

        let _clip = ClipboardGuard::open()?;
        // SAFETY: `EmptyClipboard` clears existing clipboard ownership before writing.
        if unsafe { EmptyClipboard() } == 0 {
            return Err("Could not clear Windows clipboard.".to_string());
        }
        set_clipboard_bytes(CF_UNICODEXT_FORMAT, &bytes)
    }

    pub(super) fn write_clipboard_image(
        png: &[u8],
        dib: &[u8],
    ) -> Result<(), String> {
        let png_name: Vec<u16> = OsStr::new("PNG").encode_wide().chain(once(0)).collect();
        // SAFETY: `png_name` is NUL-terminated UTF-16.
        let png_format = unsafe { RegisterClipboardFormatW(png_name.as_ptr()) };

        let _clip = ClipboardGuard::open()?;
        // SAFETY: `EmptyClipboard` clears existing clipboard ownership before writing.
        if unsafe { EmptyClipboard() } == 0 {
            return Err("Could not clear Windows clipboard.".to_string());
        }
        if png_format != 0 && !png.is_empty() {
            set_clipboard_bytes(png_format, png)?;
        }
        set_clipboard_bytes(CF_DIB, dib)
    }

    pub(super) fn pick_save_image_path(
        hwnd: isize,
        suggested_name: &str,
        default_ext: &str,
    ) -> Result<Option<PathBuf>, String> {
        let mut file_buf = vec![0u16; 4096];
        let name_wide: Vec<u16> = OsStr::new(suggested_name).encode_wide().collect();
        let copy_len = name_wide.len().min(file_buf.len() - 1);
        file_buf[..copy_len].copy_from_slice(&name_wide[..copy_len]);

        let mut filter_str = String::new();
        match default_ext {
            "jpg" => filter_str.push_str("JPEG Image (*.jpg;*.jpeg)\0*.jpg;*.jpeg\0"),
            "webp" => filter_str.push_str("WebP Image (*.webp)\0*.webp\0"),
            "gif" => filter_str.push_str("GIF Image (*.gif)\0*.gif\0"),
            "bmp" => filter_str.push_str("Bitmap Image (*.bmp)\0*.bmp\0"),
            "avif" => filter_str.push_str("AVIF Image (*.avif)\0*.avif\0"),
            "svg" => filter_str.push_str("SVG Image (*.svg)\0*.svg\0"),
            _ => filter_str.push_str("PNG Image (*.png)\0*.png\0"),
        }
        if default_ext != "png" {
            filter_str.push_str("PNG Image (*.png)\0*.png\0");
        }
        if default_ext != "jpg" {
            filter_str.push_str("JPEG Image (*.jpg)\0*.jpg;*.jpeg\0");
        }
        filter_str.push_str("All Files (*.*)\0*.*\0\0");

        let filter_wide: Vec<u16> = OsStr::new(&filter_str).encode_wide().collect();
        let def_ext_wide: Vec<u16> = OsStr::new(default_ext).encode_wide().chain(once(0)).collect();
        let title_wide: Vec<u16> = OsStr::new("Save Image As")
            .encode_wide()
            .chain(once(0))
            .collect();

        let mut ofn = OpenFileNameW {
            l_struct_size: std::mem::size_of::<OpenFileNameW>() as u32,
            hwnd_owner: hwnd,
            h_instance: 0,
            lpstr_filter: filter_wide.as_ptr(),
            lpstr_custom_filter: ptr::null_mut(),
            n_max_cust_filter: 0,
            n_filter_index: 1,
            lpstr_file: file_buf.as_mut_ptr(),
            n_max_file: file_buf.len() as u32,
            lpstr_file_title: ptr::null_mut(),
            n_max_file_title: 0,
            lpstr_initial_dir: ptr::null(),
            lpstr_title: title_wide.as_ptr(),
            flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
            n_file_offset: 0,
            n_file_extension: 0,
            lpstr_def_ext: def_ext_wide.as_ptr(),
            l_cust_data: 0,
            lpfn_hook: ptr::null(),
            lp_template_name: ptr::null(),
            pv_reserved: ptr::null_mut(),
            dw_reserved: 0,
            flags_ex: 0,
        };

        // SAFETY: All pointers in `ofn` stay live and valid throughout `GetSaveFileNameW`.
        let accepted = unsafe { GetSaveFileNameW(&mut ofn) };
        if accepted == 0 {
            let err = unsafe { CommDlgExtendedError() };
            if err == 0 {
                return Ok(None);
            }
            return Err(format!("Could not open Save Image dialog (error {err})."));
        }

        let end = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
        let os_path = std::ffi::OsString::from_wide(&file_buf[..end]);
        Ok(Some(PathBuf::from(os_path)))
    }

    pub(super) fn trigger_voice_typing() -> Result<(), String> {
        let key_event = |w_vk: u16, dw_flags: u32| Input {
            r#type: INPUT_KEYBOARD,
            u: InputUnion {
                ki: KeybdInput {
                    w_vk,
                    w_scan: 0,
                    dw_flags,
                    time: 0,
                    dw_extra_info: 0,
                },
            },
        };

        let inputs = [
            key_event(VK_LWIN, 0),
            key_event(VK_H, 0),
            key_event(VK_H, KEYEVENTF_KEYUP),
            key_event(VK_LWIN, KEYEVENTF_KEYUP),
        ];

        // SAFETY: `inputs` is a contiguous 4-element Win32 `INPUT` array.
        let sent = unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<Input>() as i32,
            )
        };
        if sent != inputs.len() as u32 {
            return Err("Could not trigger Windows Voice typing (Win+H).".to_string());
        }
        Ok(())
    }
}

/// Reads plain UTF-16 text from the OS clipboard (returns `""` if unavailable).
#[tauri::command]
pub async fn clipboard_read_text(window: tauri::Window) -> Result<String, String> {
    crate::book_io::ensure_main_window(&window)?;
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(win::read_clipboard_text)
            .await
            .map_err(|err| format!("Clipboard read task failed: {err}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(String::new())
    }
}

/// Writes plain UTF-16 text to the OS clipboard.
#[tauri::command]
pub async fn clipboard_write_text(window: tauri::Window, text: String) -> Result<(), String> {
    crate::book_io::ensure_main_window(&window)?;
    if text.len() > MAX_CLIPBOARD_TEXT_BYTES {
        return Err("Clipboard text exceeds maximum supported size.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || win::write_clipboard_text(&text))
            .await
            .map_err(|err| format!("Clipboard write task failed: {err}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = text;
        Err("System clipboard write is only wired on Windows.".to_string())
    }
}

/// Writes an image packet (`[width, height, png_len, png, rgba]`) to the OS clipboard as PNG + DIB.
#[tauri::command]
pub async fn clipboard_write_image(window: tauri::Window, request: Request<'_>) -> Result<(), String> {
    crate::book_io::ensure_main_window(&window)?;
    let raw_slice = extract_raw_body(&request, "Clipboard image")?;
    // Validate packet bounds before copying off the request buffer.
    let _ = parse_clipboard_image_packet(raw_slice)?;
    let raw = raw_slice.to_vec();

    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let packet = parse_clipboard_image_packet(&raw)?;
            let dib = build_dib_v3_from_rgba(packet.width, packet.height, packet.rgba)?;
            win::write_clipboard_image(packet.png, &dib)
        })
        .await
        .map_err(|err| format!("Clipboard image task failed: {err}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = raw;
        Err("System image clipboard is only wired on Windows.".to_string())
    }
}

/// Opens a native Save As dialog for raw image bytes and writes the user-selected file.
/// Returns `Ok(true)` if saved or `Ok(false)` if cancelled by the user.
#[tauri::command]
pub async fn save_image_file(window: tauri::Window, request: Request<'_>) -> Result<bool, String> {
    crate::book_io::ensure_main_window(&window)?;
    let raw_slice = extract_raw_body(&request, "Image save")?;
    if raw_slice.is_empty() {
        return Err("Image data is empty.".to_string());
    }
    if raw_slice.len() > MAX_SAVE_IMAGE_BYTES {
        return Err("Image exceeds maximum save size (128 MB).".to_string());
    }

    let suggested_decoded = request
        .headers()
        .get("x-suggested-name")
        .and_then(|val| val.to_str().ok())
        .map(percent_decode_utf8);
    let (suggested_name, default_ext) =
        sanitize_suggested_image_filename(suggested_decoded.as_deref(), raw_slice);

    #[cfg(target_os = "windows")]
    {
        let raw = raw_slice.to_vec();
        let hwnd = window.hwnd().ok().map(|h| h.0 as isize).unwrap_or(0);
        let picked = tauri::async_runtime::spawn_blocking(move || {
            win::pick_save_image_path(hwnd, &suggested_name, default_ext)
        })
        .await
        .map_err(|err| format!("Save image dialog task failed: {err}"))??;

        let Some(target_path) = picked else {
            return Ok(false);
        };
        tauri::async_runtime::spawn_blocking(move || fs::write(&target_path, &raw))
            .await
            .map_err(|err| format!("Save image write task failed: {err}"))?
            .map_err(|err| format!("Could not save image file: {err}"))?;
        Ok(true)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, suggested_name, default_ext, fs::write);
        Err("Native Save Image dialog is only wired on Windows.".to_string())
    }
}

/// Triggers Windows 11 Voice typing (`Win+H`) into the currently focused text field.
#[tauri::command]
pub fn trigger_voice_typing(window: tauri::Window) -> Result<(), String> {
    crate::book_io::ensure_main_window(&window)?;
    #[cfg(target_os = "windows")]
    {
        win::trigger_voice_typing()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Voice typing shortcut is only available on Windows.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_clipboard_image_packet_validates_bounds_and_lengths() {
        let png = *b"\x89PNG\r\n\x1a\nrest";
        let rgba = [10u8, 20, 30, 255, 40, 50, 60, 128];
        let mut buf = Vec::new();
        buf.extend_from_slice(&2u32.to_le_bytes());
        buf.extend_from_slice(&1u32.to_le_bytes());
        buf.extend_from_slice(&(png.len() as u32).to_le_bytes());
        buf.extend_from_slice(&png);
        buf.extend_from_slice(&rgba);

        let parsed = parse_clipboard_image_packet(&buf).expect("valid packet");
        assert_eq!(parsed.width, 2);
        assert_eq!(parsed.height, 1);
        assert_eq!(parsed.png, &png);
        assert_eq!(parsed.rgba, &rgba);

        // Empty PNG slice (png_len == 0) is allowed when DIB-only fallback is sent.
        let mut no_png = Vec::new();
        no_png.extend_from_slice(&2u32.to_le_bytes());
        no_png.extend_from_slice(&1u32.to_le_bytes());
        no_png.extend_from_slice(&0u32.to_le_bytes());
        no_png.extend_from_slice(&rgba);
        let parsed_no_png = parse_clipboard_image_packet(&no_png).expect("empty png allowed");
        assert!(parsed_no_png.png.is_empty());

        // Non-empty PNG slice must carry valid PNG signature.
        let mut bad_png = buf.clone();
        bad_png[12..16].copy_from_slice(b"JUNK");
        assert!(parse_clipboard_image_packet(&bad_png).is_err());

        assert!(parse_clipboard_image_packet(&buf[..8]).is_err());
        assert!(parse_clipboard_image_packet(&buf[..buf.len() - 1]).is_err());

        let mut zero_dim = buf.clone();
        zero_dim[0..4].copy_from_slice(&0u32.to_le_bytes());
        assert!(parse_clipboard_image_packet(&zero_dim).is_err());

        let mut oversized_pixels = Vec::new();
        oversized_pixels.extend_from_slice(&10_000u32.to_le_bytes());
        oversized_pixels.extend_from_slice(&10_000u32.to_le_bytes());
        oversized_pixels.extend_from_slice(&0u32.to_le_bytes());
        assert!(parse_clipboard_image_packet(&oversized_pixels).is_err());

        let mut oversized_png_len = Vec::new();
        oversized_png_len.extend_from_slice(&1u32.to_le_bytes());
        oversized_png_len.extend_from_slice(&1u32.to_le_bytes());
        oversized_png_len.extend_from_slice(&((MAX_CLIPBOARD_PNG_BYTES + 1) as u32).to_le_bytes());
        oversized_png_len.extend_from_slice(&[0u8; 4]);
        assert!(parse_clipboard_image_packet(&oversized_png_len).is_err());
    }

    #[test]
    fn build_dib_v3_from_rgba_writes_bottom_up_bgra_composited_over_white() {
        // 2x2 image: top row [red opaque, green 0% transparent]; bottom row [blue opaque, black 50% alpha]
        let rgba = [
            255, 0, 0, 255, 0, 255, 0, 0, // top row (y=0)
            0, 0, 255, 255, 0, 0, 0, 128, // bottom row (y=1)
        ];
        let dib = build_dib_v3_from_rgba(2, 2, &rgba).expect("valid dib");
        assert_eq!(dib.len(), 40 + 16);
        assert_eq!(u32::from_le_bytes(dib[0..4].try_into().unwrap()), 40);
        assert_eq!(i32::from_le_bytes(dib[4..8].try_into().unwrap()), 2);
        assert_eq!(i32::from_le_bytes(dib[8..12].try_into().unwrap()), 2);
        assert_eq!(u16::from_le_bytes(dib[14..16].try_into().unwrap()), 32);

        // First DIB row corresponds to bottom row (y=1): blue [255, 0, 0, 255] then 50%-black over white ~[127,127,127,128]
        assert_eq!(&dib[40..44], &[255, 0, 0, 255]);
        assert_eq!(dib[47], 128);
        assert!(dib[44] >= 126 && dib[44] <= 128);
        // Second DIB row corresponds to top row (y=0): red -> BGRA [0, 0, 255, 255], transparent -> white [255,255,255,0]
        assert_eq!(&dib[48..52], &[0, 0, 255, 255]);
        assert_eq!(&dib[52..56], &[255, 255, 255, 0]);
    }

    #[test]
    fn sanitize_suggested_image_filename_cleans_paths_and_detects_magic_bytes() {
        let png_bytes = b"\x89PNG\r\n\x1a\nrest";
        let jpg_bytes = [0xFF, 0xD8, 0xFF, 0xE0];
        let webp_bytes = b"RIFF1234WEBPdata";
        let unknown_bytes = b"UNKNOWN_IMAGE_BYTES";

        assert_eq!(
            sanitize_suggested_image_filename(None, png_bytes),
            ("image.png".to_string(), "png")
        );
        assert_eq!(
            sanitize_suggested_image_filename(Some("images/panel:01?.jpg"), &jpg_bytes),
            ("panel01.jpg".to_string(), "jpg")
        );
        assert_eq!(
            sanitize_suggested_image_filename(Some("../../secret/.."), webp_bytes),
            ("image.webp".to_string(), "webp")
        );
        assert_eq!(
            sanitize_suggested_image_filename(Some("chapter-art"), &jpg_bytes),
            ("chapter-art.jpg".to_string(), "jpg")
        );
        // Magic bytes win over misleading suggested extension (e.g., canvas PNG fallback).
        assert_eq!(
            sanitize_suggested_image_filename(Some("cover.jpg"), png_bytes),
            ("cover.png".to_string(), "png")
        );
        // Unknown magic bytes still honor a supported extension from the filename.
        assert_eq!(
            sanitize_suggested_image_filename(Some("cover.webp"), unknown_bytes),
            ("cover.webp".to_string(), "webp")
        );

        // Windows reserved device names are replaced cleanly.
        assert_eq!(
            sanitize_suggested_image_filename(Some("CON.png"), png_bytes),
            ("image.png".to_string(), "png")
        );
        assert_eq!(
            sanitize_suggested_image_filename(Some("NUL"), &jpg_bytes),
            ("image.jpg".to_string(), "jpg")
        );
        assert_eq!(
            sanitize_suggested_image_filename(Some("aux.jpg"), &jpg_bytes),
            ("image.jpg".to_string(), "jpg")
        );
        assert_eq!(
            sanitize_suggested_image_filename(Some("com1.webp"), webp_bytes),
            ("image.webp".to_string(), "webp")
        );
        assert_eq!(
            sanitize_suggested_image_filename(Some("LPT9.foo.png"), png_bytes),
            ("image.png".to_string(), "png")
        );

        // Percent-decoded Japanese/Unicode/emoji names survive intact.
        let jp_decoded = percent_decode_utf8("%E8%A1%A8%E7%B4%99_01%F0%9F%93%96.png");
        assert_eq!(jp_decoded, "表紙_01📖.png");
        assert_eq!(
            sanitize_suggested_image_filename(Some(&jp_decoded), png_bytes),
            ("表紙_01📖.png".to_string(), "png")
        );
    }

    #[cfg(all(target_os = "windows", target_pointer_width = "64"))]
    #[test]
    fn win32_ffi_structs_match_x64_abi_sizes() {
        assert_eq!(std::mem::size_of::<win::OpenFileNameW>(), 152);
        assert_eq!(std::mem::size_of::<win::Input>(), 40);
    }
}
