pub mod activity;
pub mod api;
pub mod cloudflare;
pub mod s3;
pub mod session;
pub mod sigv4;
pub mod metrics;
pub mod overview;
pub mod usage;
pub mod vault;
pub mod window_state;

use tauri::Manager;

/// Start the local API first, then open the desktop window on it. The window
/// loads the loopback URL rather than a `tauri://` asset URL so the session
/// cookie stays same-origin and the existing auth model keeps working.
pub fn run() {
    let port = api::spawn();

    tauri::Builder::default()
        .setup(move |app| {
            if let Some(window) = app.get_webview_window("main") {
                // Restore the last session's size/position before the UI shows.
                window_state::restore(&window);

                // R2LAB_URL points the window at the Vite dev server; otherwise
                // it follows the API port, which may not be the default if
                // another instance already holds it.
                let target = std::env::var("R2LAB_URL")
                    .ok()
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or_else(|| format!("http://127.0.0.1:{port}/"));
                if let Ok(url) = target.parse() {
                    let _ = window.navigate(url);
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                window_state::save_throttled(window)
            }
            tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed => {
                window_state::save(window)
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("failed to run the desktop shell");
}
