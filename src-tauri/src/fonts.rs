// Local installed font enumeration for reflowable EPUB font selection.
// Reads only locally installed system fonts (zero network requests, zero extra crates).

use std::collections::HashSet;
use std::sync::OnceLock;

const MAX_SYSTEM_FONTS: usize = 500;
const MAX_FONT_NAME_CHARS: usize = 100;

static CACHED_SYSTEM_FONTS: OnceLock<Vec<String>> = OnceLock::new();

fn is_valid_css_font_family_name(name: &str) -> bool {
    if name.is_empty() || name.len() > MAX_FONT_NAME_CHARS || name.starts_with('@') {
        return false;
    }
    !name.chars().any(|ch| {
        ch.is_control()
            || matches!(
                ch,
                '"' | '\'' | '\\' | ';' | '{' | '}' | '(' | ')' | '<' | '>'
            )
    })
}

/// Filters vertical aliases (`@`), control/unsafe CSS characters, duplicates, and sorts alphabetically.
pub(crate) fn sanitize_and_sort_font_families(
    raw: impl IntoIterator<Item = String>,
) -> Vec<String> {
    let mut seen = HashSet::<String>::new();
    let mut out = Vec::<String>::new();

    for candidate in raw {
        let trimmed = candidate.trim();
        if !is_valid_css_font_family_name(trimmed) {
            continue;
        }
        let key = trimmed.to_ascii_lowercase();
        if seen.insert(key) {
            out.push(trimmed.to_string());
        }
    }

    out.sort_by(|a, b| {
        a.to_ascii_lowercase()
            .cmp(&b.to_ascii_lowercase())
            .then_with(|| a.cmp(b))
    });
    out.truncate(MAX_SYSTEM_FONTS);
    out
}

#[cfg(any(target_os = "windows", test))]
const LF_FACESIZE: usize = 32;
#[cfg(any(target_os = "windows", test))]
const LF_FULLFACESIZE: usize = 64;

#[cfg(any(target_os = "windows", test))]
#[repr(C)]
struct LogFontW {
    lf_height: i32,
    lf_width: i32,
    lf_escapement: i32,
    lf_orientation: i32,
    lf_weight: i32,
    lf_italic: u8,
    lf_underline: u8,
    lf_strike_out: u8,
    lf_char_set: u8,
    lf_out_precision: u8,
    lf_clip_precision: u8,
    lf_quality: u8,
    lf_pitch_and_family: u8,
    lf_face_name: [u16; LF_FACESIZE],
}

#[cfg(any(target_os = "windows", test))]
#[repr(C)]
struct EnumLogFontExW {
    elf_log_font: LogFontW,
    elf_full_name: [u16; LF_FULLFACESIZE],
    elf_style: [u16; LF_FACESIZE],
    elf_script: [u16; LF_FACESIZE],
}

/// Recovers font family names longer than GDI's 31-UTF-16-unit `LOGFONTW.lfFaceName` limit
/// from `ENUMLOGFONTEXW.elfFullName` (stripping any trailing style suffix) while keeping
/// shorter names untouched.
#[cfg(any(target_os = "windows", test))]
fn resolve_gdi_font_family_name(face_name: &str, full_name: &str, style: &str) -> String {
    if face_name.encode_utf16().count() < LF_FACESIZE - 1 {
        return face_name.to_string();
    }

    let full_trimmed = full_name.trim();
    if !full_trimmed.is_empty() && full_trimmed.starts_with(face_name) {
        let style_trimmed = style.trim();
        let candidate = if !style_trimmed.is_empty() {
            let suffix = format!(" {style_trimmed}");
            full_trimmed
                .strip_suffix(&suffix)
                .filter(|prefix| prefix.starts_with(face_name))
                .unwrap_or(full_trimmed)
        } else {
            full_trimmed
        };
        if candidate.len() > face_name.len() {
            return candidate.to_string();
        }
    }

    face_name.to_string()
}

#[cfg(target_os = "windows")]
fn decode_utf16_z(buf: &[u16]) -> String {
    let len = buf.iter().position(|&ch| ch == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

#[cfg(target_os = "windows")]
fn enumerate_windows_fonts() -> Vec<String> {
    use std::ffi::c_void;

    const DEFAULT_CHARSET: u8 = 1;

    type FontEnumProcW =
        unsafe extern "system" fn(*const EnumLogFontExW, *const c_void, u32, isize) -> i32;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
    }

    #[link(name = "gdi32")]
    unsafe extern "system" {
        fn EnumFontFamiliesExW(
            hdc: *mut c_void,
            lp_logfont: *const LogFontW,
            lp_proc: FontEnumProcW,
            l_param: isize,
            dw_flags: u32,
        ) -> i32;
    }

    unsafe extern "system" fn collect_font_proc(
        lpelfe: *const EnumLogFontExW,
        _lpntme: *const c_void,
        _font_type: u32,
        l_param: isize,
    ) -> i32 {
        if lpelfe.is_null() || l_param == 0 {
            return 1;
        }
        // SAFETY: `EnumFontFamiliesExW` passes a valid `ENUMLOGFONTEXW` pointer, and
        // `l_param` points to the stack `Vec<String>` for the duration of the call.
        let entry = unsafe { &*lpelfe };
        let face_name = decode_utf16_z(&entry.elf_log_font.lf_face_name);
        let full_name = decode_utf16_z(&entry.elf_full_name);
        let style = decode_utf16_z(&entry.elf_style);
        let name = resolve_gdi_font_family_name(&face_name, &full_name, &style);
        let collected = unsafe { &mut *(l_param as *mut Vec<String>) };
        collected.push(name);
        1
    }

    let mut raw_names = Vec::<String>::new();
    // SAFETY: `GetDC(null)` acquires the screen device context and is always balanced with `ReleaseDC`.
    let hdc = unsafe { GetDC(std::ptr::null_mut()) };
    if hdc.is_null() {
        return raw_names;
    }

    let query = LogFontW {
        lf_height: 0,
        lf_width: 0,
        lf_escapement: 0,
        lf_orientation: 0,
        lf_weight: 0,
        lf_italic: 0,
        lf_underline: 0,
        lf_strike_out: 0,
        lf_char_set: DEFAULT_CHARSET,
        lf_out_precision: 0,
        lf_clip_precision: 0,
        lf_quality: 0,
        lf_pitch_and_family: 0,
        lf_face_name: [0; LF_FACESIZE],
    };

    let l_param = (&mut raw_names as *mut Vec<String>) as isize;
    // SAFETY: `hdc`, `query`, `collect_font_proc`, and `raw_names` remain valid until `EnumFontFamiliesExW` returns.
    unsafe {
        EnumFontFamiliesExW(hdc, &query, collect_font_proc, l_param, 0);
        ReleaseDC(std::ptr::null_mut(), hdc);
    }

    sanitize_and_sort_font_families(raw_names)
}

#[cfg(not(target_os = "windows"))]
fn enumerate_windows_fonts() -> Vec<String> {
    Vec::new()
}

/// Returns sorted locally installed font family names (cached per process).
#[tauri::command]
pub fn list_system_fonts() -> Vec<String> {
    CACHED_SYSTEM_FONTS
        .get_or_init(enumerate_windows_fonts)
        .clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_and_sort_font_families_filters_aliases_duplicates_and_unsafe_chars() {
        let input = vec![
            "  Georgia  ".to_string(),
            "@MS Gothic".to_string(),
            "georgia".to_string(),
            "".to_string(),
            "   ".to_string(),
            "Bad\"Font".to_string(),
            "Bad;Font".to_string(),
            "Bad{Font}".to_string(),
            "Bad\nFont".to_string(),
            "Arial".to_string(),
            "Segoe UI".to_string(),
            "A".repeat(101),
        ];
        assert_eq!(
            sanitize_and_sort_font_families(input),
            vec![
                "Arial".to_string(),
                "Georgia".to_string(),
                "Segoe UI".to_string()
            ]
        );
    }

    #[test]
    fn sanitize_and_sort_font_families_caps_at_limit() {
        let many = (0..600).map(|i| format!("Font {i:03}"));
        let result = sanitize_and_sort_font_families(many);
        assert_eq!(result.len(), MAX_SYSTEM_FONTS);
        assert_eq!(result.first().map(String::as_str), Some("Font 000"));
        assert_eq!(result.last().map(String::as_str), Some("Font 499"));
    }

    #[test]
    fn resolve_gdi_font_family_name_recovers_long_names_without_polluting_short_names() {
        assert_eq!(
            resolve_gdi_font_family_name("Arial", "Arial Bold", "Bold"),
            "Arial"
        );

        let truncated_31 = "Source Serif 4 Semibold Subhead";
        assert_eq!(truncated_31.encode_utf16().count(), 31);
        assert_eq!(
            resolve_gdi_font_family_name(
                truncated_31,
                "Source Serif 4 Semibold Subhead Extra Regular",
                "Regular"
            ),
            "Source Serif 4 Semibold Subhead Extra"
        );
        assert_eq!(
            resolve_gdi_font_family_name(
                truncated_31,
                "Source Serif 4 Semibold Subhead Extra",
                "Bold"
            ),
            "Source Serif 4 Semibold Subhead Extra"
        );
        assert_eq!(
            resolve_gdi_font_family_name(truncated_31, "Different Prefix", "Regular"),
            truncated_31
        );
    }

    #[test]
    fn gdi_font_structs_match_win32_abi_sizes() {
        assert_eq!(std::mem::size_of::<LogFontW>(), 92);
        assert_eq!(std::mem::size_of::<EnumLogFontExW>(), 348);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn list_system_fonts_returns_sorted_valid_windows_fonts() {
        let fonts = list_system_fonts();
        assert!(!fonts.is_empty(), "expected installed Windows fonts");
        assert!(fonts.iter().all(|f| is_valid_css_font_family_name(f)));
        for pair in fonts.windows(2) {
            assert!(
                pair[0].to_ascii_lowercase() <= pair[1].to_ascii_lowercase(),
                "expected sorted font list, got {:?} before {:?}",
                pair[0],
                pair[1]
            );
        }
    }
}
