// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if setsuha_lib::maybe_run_pdf_worker() {
        return;
    }
    setsuha_lib::run()
}
