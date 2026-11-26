use std::path::PathBuf;

use axum::{routing::get, Json, Router};
use serde_json::json;
use tower_http::services::{ServeDir, ServeFile};

/// Loopback port for the desktop API. The dev sidecar uses 8787, so these do
/// not collide.
pub const API_ADDR: &str = "127.0.0.1:8788";

fn dist_dir() -> PathBuf {
    std::env::var("R2LAB_DIST")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("../dist"))
}

/// API routes plus the built frontend, so the webview runs same-origin with
/// the API and cookies keep working.
pub fn router() -> Router {
    let dist = dist_dir();
    let index = dist.join("index.html");

    Router::new()
        .route("/api/health", get(health))
        .fallback_service(ServeDir::new(dist).not_found_service(ServeFile::new(index)))
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "ok": true, "backend": "rust" }))
}

/// Run the API on its own thread. The Tauri event loop owns the main thread.
pub fn spawn() {
    std::thread::spawn(|| {
        let runtime = tokio::runtime::Runtime::new().expect("tokio runtime");
        runtime.block_on(async {
            let listener = tokio::net::TcpListener::bind(API_ADDR)
                .await
                .expect("bind the local API");
            axum::serve(listener, router())
                .await
                .expect("serve the local API");
        });
    });
}
