use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn copy_pdfium_to_target_dir() {
    println!("cargo:rerun-if-changed=pdfium.dll");

    let manifest_dir = match env::var_os("CARGO_MANIFEST_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => return,
    };

    #[cfg(target_os = "windows")]
    let lib_name = "pdfium.dll";
    #[cfg(target_os = "macos")]
    let lib_name = "libpdfium.dylib";
    #[cfg(all(unix, not(target_os = "macos")))]
    let lib_name = "libpdfium.so";

    let src = manifest_dir.join(lib_name);
    if !src.exists() {
        return;
    }

    // OUT_DIR lives at target/<profile>/build/<crate>-<hash>/out,
    // so going up 3 levels puts us in target/<profile>/ next to setsuha.exe.
    let out_dir = match env::var_os("OUT_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => return,
    };
    if let Some(target_profile_dir) = Path::new(&out_dir).ancestors().nth(3) {
        let dst = target_profile_dir.join(lib_name);
        let needs_copy = match (fs::metadata(&src), fs::metadata(&dst)) {
            (Ok(s), Ok(d)) => s.len() != d.len(),
            _ => true,
        };
        if needs_copy {
            let _ = fs::copy(&src, &dst);
        }
    }
}

fn main() {
    copy_pdfium_to_target_dir();
    tauri_build::build()
}
