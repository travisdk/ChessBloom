//! `chessbloom --engine-selftest`: starts the app, lets the page run the bundled chess engine on a
//! known position, prints the result and exits. Used to prove that the WebAssembly engine really
//! runs inside the system's web view (WebKitGTK, WebView2), not only in a desktop browser.

#[tauri::command]
pub fn selftest_requested() -> bool {
    std::env::args().any(|a| a == "--engine-selftest")
}

#[tauri::command]
pub fn selftest_done(ok: bool, report: String) {
    println!("ENGINE-SELFTEST {} {}", if ok { "OK" } else { "FAIL" }, report);
    std::process::exit(if ok { 0 } else { 1 });
}
