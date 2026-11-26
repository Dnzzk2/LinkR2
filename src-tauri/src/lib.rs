pub mod activity;
pub mod api;
pub mod s3;
pub mod session;
pub mod sigv4;
pub mod metrics;
pub mod overview;
pub mod usage;
pub mod vault;

/// Start the local API first, then open the desktop window on it. The window
/// loads the loopback URL rather than a `tauri://` asset URL so the session
/// cookie stays same-origin and the existing auth model keeps working.
pub fn run() {
    api::spawn();

    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("failed to run the desktop shell");
}
