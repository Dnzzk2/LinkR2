use std::path::PathBuf;
use std::sync::OnceLock;

use axum::extract::{Path, Query};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use tower_http::services::{ServeDir, ServeFile};

use crate::{s3, session, sigv4, vault};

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
        .route("/api/buckets", get(buckets))
        .route("/api/buckets/{bucket}/objects", get(objects))
        .route("/api/buckets/{bucket}/presign-upload", post(presign_upload))
        .route("/api/buckets/{bucket}/presign-download", get(presign_download))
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

/// Protected routes need the signed session cookie, exactly like the Node gate.
fn authorized(headers: &HeaderMap) -> bool {
    let Some(token) = session_from_headers(headers) else {
        return false;
    };
    session::verify_token(&config().session_secret, &token)
}

fn connection_id(headers: &HeaderMap) -> Option<String> {
    headers
        .get("x-r2-connection")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn host_of(endpoint: &str) -> Option<String> {
    let rest = endpoint.trim().split("://").last()?;
    let host = rest.split('/').next()?;
    (!host.is_empty()).then(|| host.to_string())
}

fn presign_response(url: String, expires_in: u64) -> Response {
    Json(json!({ "url": url, "expiresIn": expires_in })).into_response()
}

async fn presign_upload(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let Some(key) = body.get("key").and_then(Value::as_str) else {
        return error(StatusCode::BAD_REQUEST, "请求体需要包含 key。");
    };
    let Some(target) = vault::target(connection_id(&headers).as_deref()) else {
        return error(StatusCode::UNAUTHORIZED, "Vault 未解锁。");
    };
    let Some(host) = host_of(&target.endpoint) else {
        return error(StatusCode::BAD_REQUEST, "Endpoint 无效。");
    };

    let expires_in = 900;
    let url = sigv4::presign(sigv4::PresignRequest {
        method: "PUT",
        host: &host,
        path: &format!("/{bucket}/{key}"),
        region: &target.region,
        access_key_id: &target.access_key_id,
        secret_access_key: &target.secret_access_key,
        expires_in,
        query: Vec::new(),
    });
    presign_response(url, expires_in)
}

async fn presign_download(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let Some(key) = params.get("key").filter(|value| !value.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 key。");
    };
    let Some(target) = vault::target(connection_id(&headers).as_deref()) else {
        return error(StatusCode::UNAUTHORIZED, "Vault 未解锁。");
    };
    let Some(host) = host_of(&target.endpoint) else {
        return error(StatusCode::BAD_REQUEST, "Endpoint 无效。");
    };

    let download = params.get("download").map(|value| value == "1").unwrap_or(false);
    let requested = params
        .get("expires")
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|value| *value > 0);
    let expires_in = requested
        .map(|value| value.clamp(60, 604_800) as u64)
        .unwrap_or(if download { 300 } else { 3600 });

    let filename = params.get("filename").filter(|value| !value.is_empty());
    let disposition = match (filename, download) {
        (Some(name), _) => Some(format!(
            "attachment; filename*=UTF-8''{}",
            sigv4::uri_encode(name, true)
        )),
        (None, true) => Some(format!(
            "attachment; filename=\"{}\"",
            key.rsplit('/').next().unwrap_or(key)
        )),
        (None, false) => None,
    };

    let query = disposition
        .map(|value| vec![("response-content-disposition".to_string(), value)])
        .unwrap_or_default();

    let url = sigv4::presign(sigv4::PresignRequest {
        method: "GET",
        host: &host,
        path: &format!("/{bucket}/{key}"),
        region: &target.region,
        access_key_id: &target.access_key_id,
        secret_access_key: &target.secret_access_key,
        expires_in,
        query,
    });
    presign_response(url, expires_in)
}

async fn buckets(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let Some(target) = vault::target(connection_id(&headers).as_deref()) else {
        return error(StatusCode::UNAUTHORIZED, "Vault 未解锁。");
    };
    if let Some(bucket) = target.bucket.clone() {
        return Json(json!({ "buckets": [{ "name": bucket }] })).into_response();
    }
    match s3::list_buckets(&target).await {
        Ok(list) => {
            let items: Vec<Value> = list
                .iter()
                .map(|bucket| {
                    let mut map = serde_json::Map::new();
                    map.insert("name".into(), json!(bucket.name));
                    if let Some(date) = &bucket.creation_date {
                        map.insert("creationDate".into(), json!(date));
                    }
                    Value::Object(map)
                })
                .collect();
            Json(json!({ "buckets": items })).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn objects(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let Some(target) = vault::target(connection_id(&headers).as_deref()) else {
        return error(StatusCode::UNAUTHORIZED, "Vault 未解锁。");
    };
    let prefix = params.get("prefix").cloned().unwrap_or_default();
    if prefix.len() > 1024 {
        return error(StatusCode::BAD_REQUEST, "prefix 不能超过 1024 字节。");
    }
    let token = params.get("token").filter(|value| !value.is_empty()).map(String::as_str);

    match s3::list_objects(&target, &bucket, &prefix, token).await {
        Ok(listing) => {
            let folders: Vec<Value> = listing
                .folders
                .iter()
                .map(|folder| {
                    let name = folder.strip_prefix(&prefix).unwrap_or(folder).trim_end_matches('/');
                    json!({ "prefix": folder, "name": name })
                })
                .collect();
            let files: Vec<Value> = listing
                .files
                .iter()
                .map(|file| {
                    let mut map = serde_json::Map::new();
                    map.insert("key".into(), json!(file.key));
                    map.insert(
                        "name".into(),
                        json!(file.key.strip_prefix(&prefix).unwrap_or(&file.key)),
                    );
                    map.insert("size".into(), json!(file.size));
                    map.insert("lastModified".into(), json!(file.last_modified));
                    if let Some(etag) = &file.etag {
                        map.insert("etag".into(), json!(etag));
                    }
                    Value::Object(map)
                })
                .collect();
            let mut body = json!({ "prefix": prefix, "folders": folders, "files": files });
            if let Some(token) = listing.next_token {
                body["nextToken"] = json!(token);
            }
            Json(body).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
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
