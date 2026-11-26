use std::path::PathBuf;
use std::sync::OnceLock;

use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use tower_http::services::{ServeDir, ServeFile};

use crate::{session, vault};

/// Loopback port for the desktop API. The dev sidecar uses 8787, so these do
/// not collide.
pub const API_ADDR: &str = "127.0.0.1:8788";

struct Config {
    session_secret: String,
    cookie_secure: bool,
}

static CONFIG: OnceLock<Config> = OnceLock::new();

fn config() -> &'static Config {
    CONFIG.get_or_init(|| Config {
        session_secret: std::env::var("SESSION_SECRET")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| random_hex(32)),
        cookie_secure: std::env::var("COOKIE_SECURE").ok().as_deref() == Some("1"),
    })
}

fn random_hex(bytes: usize) -> String {
    use rand::RngCore;
    let mut buffer = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buffer);
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}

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
        .route("/api/vault/status", get(vault_status))
        .route("/api/vault/setup", post(vault_setup))
        .route("/api/vault/unlock", post(vault_unlock))
        .route("/api/vault/lock", post(vault_lock))
        .fallback_service(ServeDir::new(dist).not_found_service(ServeFile::new(index)))
}

async fn health() -> Json<Value> {
    Json(json!({ "ok": true, "backend": "rust" }))
}

async fn vault_status() -> Json<Value> {
    Json(vault::status())
}

async fn vault_setup(Json(body): Json<Value>) -> Response {
    let password = body.get("password").and_then(Value::as_str).unwrap_or("");
    if password.len() < 8 {
        return error(StatusCode::BAD_REQUEST, "主密码至少 8 位。");
    }
    if password.len() > 1024 {
        return error(StatusCode::BAD_REQUEST, "主密码过长。");
    }
    match vault::setup(password) {
        Ok(()) => session_response(json!({
            "ok": true,
            "vault": vault::status(),
            "connections": vault::list_connections(),
        })),
        Err(cause) => vault_error(cause),
    }
}

async fn vault_unlock(Json(body): Json<Value>) -> Response {
    if !vault::status()["initialized"].as_bool().unwrap_or(false) {
        return (
            StatusCode::PRECONDITION_REQUIRED,
            Json(json!({ "error": "先创建主密码。", "code": "VAULT_SETUP_REQUIRED" })),
        )
            .into_response();
    }

    let password = body.get("password").and_then(Value::as_str).unwrap_or("");
    if password.len() > 1024 {
        return error(StatusCode::BAD_REQUEST, "主密码过长。");
    }

    match vault::unlock(password) {
        Ok(connections) => session_response(json!({
            "ok": true,
            "vault": vault::status(),
            "connections": connections,
        })),
        Err(cause) => vault_error(cause),
    }
}

async fn vault_lock() -> Response {
    vault::lock();
    let mut response = Json(json!({ "ok": true })).into_response();
    if let Ok(value) = HeaderValue::from_str(&session::clear_cookie_header()) {
        response.headers_mut().insert(header::SET_COOKIE, value);
    }
    response
}

fn session_response(body: Value) -> Response {
    let config = config();
    let mut response = Json(body).into_response();
    if let Ok(value) = HeaderValue::from_str(&session::set_cookie_header(
        &config.session_secret,
        config.cookie_secure,
    )) {
        response.headers_mut().insert(header::SET_COOKIE, value);
    }
    response
}

fn vault_error(cause: vault::VaultError) -> Response {
    error(
        StatusCode::from_u16(cause.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        cause.message(),
    )
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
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

/// Exposed for the standalone binary; keeps the header parsing helper honest.
pub fn session_from_headers(headers: &HeaderMap) -> Option<String> {
    let header = headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())?;
    session::read_cookie(Some(header)).map(str::to_string)
}
