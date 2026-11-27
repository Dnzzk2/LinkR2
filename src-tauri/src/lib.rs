pub mod activity;
pub mod api;
pub mod s3;
pub mod session;
pub mod sigv4;
pub mod metrics;
pub mod overview;
pub mod usage;
pub mod vault;

use tauri::Manager;

/// Start the local API first, then open the desktop window on it. The window
/// loads the loopback URL rather than a `tauri://` asset URL so the session
/// cookie stays same-origin and the existing auth model keeps working.
pub fn run() {
    api::spawn();

    tauri::Builder::default()
        .setup(|app| {
            // Dev convenience: R2LAB_URL points the window at the Vite dev
            // server so the UI hot-reloads instead of needing a fresh dist and
            // a restart.
            if let Ok(url) = std::env::var("R2LAB_URL") {
                if let Ok(url) = url.parse() {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.navigate(url);
                    }
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run the desktop shell");
}
