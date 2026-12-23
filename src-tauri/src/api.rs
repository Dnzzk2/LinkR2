use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::extract::{Path, Query, RawQuery, Request};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use tower_http::services::{ServeDir, ServeFile};

use crate::{
    activity, archive, batch_transfer, cloudflare, desktop_native, local_spaces, metrics, overview,
    quick_upload, s3, session, sigv4, thumbnails, usage, vault,
};

pub(crate) mod capture;
pub(crate) mod local;

/// Loopback port for the desktop API. The dev sidecar uses 8787, so these do
/// not collide.
pub const API_PORT: u16 = 8788;
const PORT_ATTEMPTS: u16 = 8;

/// Master-password attempts allowed per sliding window before the unlock route
/// throttles, matching the Node sidecar's 8 attempts / 5 minutes.
const UNLOCK_WINDOW: Duration = Duration::from_secs(5 * 60);
const MAX_UNLOCK_ATTEMPTS: usize = 8;

/// Sliding-window limiter for master-password attempts. Only failures consume
/// budget; a successful unlock clears it.
struct AttemptWindow {
    window: Duration,
    max: usize,
    attempts: Vec<Instant>,
}

impl AttemptWindow {
    const fn new(window: Duration, max: usize) -> Self {
        Self {
            window,
            max,
            attempts: Vec::new(),
        }
    }

    fn prune(&mut self, now: Instant) {
        self.attempts
            .retain(|at| now.saturating_duration_since(*at) < self.window);
    }

    /// True while the caller still has attempts left in the current window.
    fn allow(&mut self, now: Instant) -> bool {
        self.prune(now);
        self.attempts.len() < self.max
    }

    fn record_failure(&mut self, now: Instant) {
        self.prune(now);
        self.attempts.push(now);
    }

    fn reset(&mut self) {
        self.attempts.clear();
    }
}

static UNLOCK_ATTEMPTS: Mutex<AttemptWindow> =
    Mutex::new(AttemptWindow::new(UNLOCK_WINDOW, MAX_UNLOCK_ATTEMPTS));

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

/// Where the built frontend lives. `R2LAB_DIST` wins; otherwise look next to
/// the executable (a packaged .app keeps it in Contents/Resources) and then in
/// the dev layout (the server runs from src-tauri, so `../dist`).
fn dist_dir() -> PathBuf {
    if let Ok(value) = std::env::var("R2LAB_DIST") {
        let path = PathBuf::from(value);
        if path.join("index.html").exists() {
            return path;
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("dist"));
            candidates.push(dir.join("../Resources/dist"));
            candidates.push(dir.join("../dist"));
            candidates.push(dir.join("../../../dist"));
        }
    }
    candidates.push(PathBuf::from("../dist"));
    candidates.push(PathBuf::from("dist"));

    candidates
        .into_iter()
        .find(|path| path.join("index.html").exists())
        .unwrap_or_else(|| PathBuf::from("../dist"))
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
        .route("/api/vault/unlock/biometrics", post(vault_unlock_biometrics))
        .route("/api/vault/password", post(vault_change_password))
        .route("/api/vault/backup", get(vault_export_backup))
        .route("/api/vault/backup/verify", post(vault_verify_backup))
        .route("/api/vault/backup/restore", post(vault_restore_backup))
        .route("/api/vault/biometrics/enable", post(vault_enable_biometrics))
        .route("/api/vault/biometrics/disable", post(vault_disable_biometrics))
        .route(
            "/api/quick-upload/config",
            get(quick_upload_config).patch(update_quick_upload_config),
        )
        .route("/api/quick-upload/clipboard", post(quick_upload_clipboard))
        .route(
            "/api/quick-upload/pair",
            post(capture::pair).delete(capture::revoke),
        )
        .route("/api/capture/status", post(capture::status))
        .route("/api/capture/targets", post(capture::targets))
        .route("/api/capture/folders", post(capture::folders))
        .route(
            "/api/capture/image",
            post(capture::image)
                .layer(axum::extract::DefaultBodyLimit::max(20 * 1024 * 1024)),
        )
        .route(
            "/api/quick-upload/file",
            post(quick_upload_file)
                .layer(axum::extract::DefaultBodyLimit::max(55 * 1024 * 1024)),
        )
        .route("/api/quick-upload/history", get(quick_upload_history))
        .route(
            "/api/quick-upload/history/{id}/link",
            post(quick_upload_history_link),
        )
        .route("/api/desktop/window", post(desktop_window_action))
        .route(
            "/api/desktop/fonts",
            get(desktop_fonts).put(update_desktop_fonts),
        )
        .route(
            "/api/local/spaces",
            get(local::list_spaces).post(local::create_space),
        )
        .route("/api/local/pick-directory", post(local::pick_directory))
        .route(
            "/api/local/spaces/{id}",
            axum::routing::patch(local::rename_space).delete(local::delete_space),
        )
        .route("/api/local/list", get(local::list_entries))
        .route("/api/local/folders", get(local::list_folders))
        .route("/api/local/folder", post(local::create_folder))
        .route("/api/local/rename", post(local::rename_entry))
        .route("/api/local/move", post(local::move_entries))
        .route("/api/local/duplicate", post(local::duplicate_entry))
        .route("/api/local/order", post(local::save_order))
        .route(
            "/api/local/upload",
            post(local::import_file)
                .layer(axum::extract::DefaultBodyLimit::max(55 * 1024 * 1024)),
        )
        .route("/api/local/delete", post(local::delete_entries))
        .route("/api/local/remote-delete", post(local::delete_remote_only))
        .route("/api/local/reveal", post(local::reveal_entry))
        .route("/api/local/file", get(local::read_file))
        .route("/api/local/thumb", get(local::read_thumb))
        .route("/api/local/promote", post(local::promote_files))
        .route("/api/local/receipts/by-remote", post(local::receipts_by_remote))
        .route("/api/local/receipt/verify", post(local::verify_receipt))
        .route("/api/local/receipt/relocate", post(local::relocate_receipt))
        .route("/api/local/receipt/remove", post(local::remove_receipt))
        .route("/api/desktop/sync-session", post(desktop_sync_session))
        .route("/api/vault/lock", post(vault_lock))
        .route("/api/overview", get(overview_page))
        .route("/api/workspace/revalidate", post(workspace_revalidate))
        .route("/api/preferences", get(preferences).patch(update_preferences))
        .route(
            "/api/connections",
            get(list_connections).post(create_connection),
        )
        .route(
            "/api/connections/{id}",
            axum::routing::patch(update_connection).delete(delete_connection),
        )
        .route("/api/connections/{id}/test", post(test_connection))
        .route("/api/connections/{id}/usage", get(connection_usage))
        .route("/api/connections/{id}/upload-preview", post(upload_preview))
        .route("/api/connections/{id}/metrics", get(connection_metrics))
        .route("/api/buckets/{bucket}", axum::routing::delete(delete_bucket))
        .route("/api/buckets", axum::routing::post(create_bucket))
        .route("/api/auth/status", get(auth_status))
        .route("/api/logout", post(vault_lock))
        .route("/api/config", get(app_config))
        .route("/api/desktop/notify", post(desktop_notify))
        .route("/api/desktop/open-external", post(desktop_open_external))
        .route("/api/activity", get(activity_list).post(activity_record))
        .route("/api/buckets", get(buckets))
        .route("/api/buckets/{bucket}/objects", get(objects))
        .route("/api/buckets/{bucket}/multipart/create", post(multipart_create))
        .route("/api/buckets/{bucket}/multipart/part-url", post(multipart_part_url))
        .route("/api/buckets/{bucket}/multipart/complete", post(multipart_complete))
        .route("/api/buckets/{bucket}/multipart/abort", post(multipart_abort))
        .route("/api/buckets/{bucket}/multipart/uploads", get(multipart_uploads))
        .route("/api/buckets/{bucket}/multipart/abort-all", post(multipart_abort_all))
        .route("/api/buckets/{bucket}/multipart/parts", get(multipart_parts))
        .route("/api/buckets/{bucket}/lifecycle", get(get_bucket_lifecycle).put(put_bucket_lifecycle))
        .route("/api/buckets/{bucket}/object", axum::routing::delete(delete_object))
        .route("/api/buckets/{bucket}/object/metadata", axum::routing::patch(update_object_metadata))
        .route("/api/buckets/{bucket}/public-access", get(public_access))
        .route(
            "/api/buckets/{bucket}/public-access/managed",
            axum::routing::put(set_public_access_managed),
        )
        .route(
            "/api/buckets/{bucket}/public-access/custom",
            post(add_public_access_custom),
        )
        .route(
            "/api/buckets/{bucket}/public-access/custom-domain-conflicts",
            post(public_access_custom_dns_conflicts),
        )
        .route(
            "/api/buckets/{bucket}/public-access/custom/{domain}",
            axum::routing::delete(remove_public_access_custom),
        )
        .route("/api/cloudflare/zones", get(cloudflare_zones))
        .route(
            "/api/buckets/{bucket}/cors",
            get(get_bucket_cors)
                .put(put_bucket_cors)
                .delete(delete_bucket_cors),
        )
        .route("/api/buckets/{bucket}/object/head", get(object_head))
        .route("/api/buckets/{bucket}/object/exists", get(object_exists))
        .route("/api/buckets/{bucket}/object/content", get(object_content))
        .route("/api/buckets/{bucket}/search", get(search))
        .route("/api/buckets/{bucket}/objects/copy", post(batch_copy))
        .route("/api/buckets/{bucket}/objects/delete", post(batch_delete))
        .route("/api/buckets/{bucket}/object/copy", post(copy_object))
        .route("/api/buckets/{bucket}/folder", post(create_folder))
        .route("/api/buckets/{bucket}/presign-upload", post(presign_upload))
        .route(
            "/api/buckets/{bucket}/upload-reservation/complete",
            post(complete_single_upload),
        )
        .route(
            "/api/buckets/{bucket}/upload-reservation/release",
            post(release_single_upload),
        )
        .route("/api/buckets/{bucket}/presign-download", get(presign_download))
        .route("/api/buckets/{bucket}/thumbnail", get(object_thumbnail))
        .route(
            "/api/cache/thumbnails",
            get(thumbnail_cache_stats).delete(clear_thumbnail_cache),
        )
        .route("/api/buckets/{bucket}/archive", get(download_archive))
        .route(
            "/api/s3-put",
            axum::routing::put(proxy_s3_put)
                .layer(axum::extract::DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        // Unknown API paths must answer JSON, not the SPA, so the client gets a
        // clean error instead of an HTML body it cannot parse.
        .route("/api/{*rest}", axum::routing::any(not_found))
        .fallback_service(ServeDir::new(dist).not_found_service(ServeFile::new(index)))
        .layer(middleware::from_fn(guard_local_request))
}

fn is_loopback_host(host: &str) -> bool {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return false;
    }
    if let Some(rest) = trimmed.strip_prefix('[') {
        let Some((addr, after)) = rest.split_once(']') else {
            return false;
        };
        if addr != "::1" {
            return false;
        }
        return after.is_empty()
            || after
                .strip_prefix(':')
                .is_some_and(|port| !port.is_empty() && port.parse::<u16>().is_ok());
    }
    let (name, port) = match trimmed.split_once(':') {
        Some((h, p)) => {
            if p.is_empty() || p.parse::<u16>().is_err() {
                return false;
            }
            (h, Some(p))
        }
        None => (trimmed, None),
    };
    let _ = port;
    name == "127.0.0.1" || name.eq_ignore_ascii_case("localhost")
}

fn is_allowed_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    if trimmed.eq_ignore_ascii_case("null") || trimmed.is_empty() {
        return false;
    }
    if trimmed.eq_ignore_ascii_case("tauri://localhost") {
        return true;
    }
    let rest = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"));
    let Some(authority) = rest else {
        return false;
    };
    let authority = authority.split('/').next().unwrap_or("");
    if authority.eq_ignore_ascii_case("tauri.localhost") {
        return true;
    }
    is_loopback_host(authority)
}

async fn guard_local_request(request: Request, next: Next) -> Response {
    if let Some(host) = request.headers().get(header::HOST) {
        if !host.to_str().is_ok_and(is_loopback_host) {
            return error(StatusCode::FORBIDDEN, "非法 Host 请求已被拒绝。");
        }
    }
    let is_capture = capture::is_capture_path(request.uri().path());
    let capture_origin = if is_capture {
        capture::cors_origin(&request)
    } else {
        None
    };
    if is_capture && request.method() == axum::http::Method::OPTIONS {
        return capture::preflight(&request);
    }
    if is_capture {
        if let Err(response) = capture::authorize(&request) {
            return capture::with_cors(&request, response);
        }
    } else if request.uri().path().starts_with("/api/") {
        if let Some(origin) = request.headers().get(header::ORIGIN) {
            if !origin.to_str().is_ok_and(is_allowed_origin) {
                return error(StatusCode::FORBIDDEN, "跨站请求已被拒绝。");
            }
        }
        if let Some(fetch_site) = request.headers().get("sec-fetch-site") {
            if fetch_site
                .to_str()
                .is_ok_and(|value| value.trim().eq_ignore_ascii_case("cross-site"))
            {
                return error(StatusCode::FORBIDDEN, "跨站请求已被拒绝。");
            }
        }
    }
    let mut response = next.run(request).await;
    if is_capture {
        capture::with_cors_origin(capture_origin.as_deref(), &mut response);
    }
    // Prevent WKWebView from serving stale cached index.html across app updates.
    if response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.starts_with("text/html"))
    {
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache, no-store, must-revalidate"),
        );
    }
    response
}

async fn not_found() -> Response {
    error(StatusCode::NOT_FOUND, "接口不存在。")
}

async fn health() -> Json<Value> {
    Json(json!({ "ok": true, "backend": "rust" }))
}

fn sanitize_applescript(input: &str) -> String {
    input
        .chars()
        .filter(|c| !c.is_control() || *c == ' ')
        .take(240)
        .collect::<String>()
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
}

async fn desktop_fonts(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    match tokio::task::spawn_blocking(desktop_native::system_fonts).await {
        Ok(Ok(fonts)) => ([(header::CACHE_CONTROL, "no-store")], Json(fonts)).into_response(),
        _ => error(StatusCode::INTERNAL_SERVER_ERROR, "无法读取系统字体。"),
    }
}

async fn update_desktop_fonts(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    match vault::set_font_preferences(&body) {
        Ok(fonts) => Json(json!({ "ok": true, "fonts": fonts })).into_response(),
        Err(cause) => vault_error(cause),
    }
}

async fn desktop_open_external(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let Some(url) = body
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| value.starts_with("https://") || value.starts_with("http://"))
    else {
        return error(StatusCode::BAD_REQUEST, "仅支持打开 http/https 链接。");
    };
    let target = url.to_string();
    #[cfg(target_os = "macos")]
    std::thread::spawn(move || {
        let _ = std::process::Command::new("open").arg(target).status();
    });
    #[cfg(target_os = "linux")]
    std::thread::spawn(move || {
        let _ = std::process::Command::new("xdg-open").arg(target).status();
    });
    #[cfg(target_os = "windows")]
    std::thread::spawn(move || {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", &target])
            .status();
    });
    Json(json!({ "ok": true })).into_response()
}

async fn desktop_notify(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let title = body
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or("LinkR2");
    let message = body
        .get("body")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if message.is_empty() {
        return error(StatusCode::BAD_REQUEST, "缺少通知内容。");
    }

    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "display notification \"{}\" with title \"{}\"",
            sanitize_applescript(message),
            sanitize_applescript(title),
        );
        std::thread::spawn(move || {
            let _ = std::process::Command::new("osascript")
                .arg("-e")
                .arg(script)
                .status();
        });
    }

    Json(json!({ "ok": true })).into_response()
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
        Ok(()) => {
            thumbnails::clear_all();
            crate::invalidation::structural_changed();
            notify_vault_state(true);
            session_response(json!({
                "ok": true,
                "vault": vault::status(),
                "connections": vault::list_connections(),
            }))
        }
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

    // Throttle before touching scrypt so a local script cannot grind the
    // master password for free.
    let now = Instant::now();
    if !UNLOCK_ATTEMPTS
        .lock()
        .expect("unlock window")
        .allow(now)
    {
        return error(StatusCode::TOO_MANY_REQUESTS, "尝试太多，请 5 分钟后再试。");
    }

    match vault::unlock(password) {
        Ok(connections) => {
            UNLOCK_ATTEMPTS.lock().expect("unlock window").reset();
            let valid_ids: HashSet<String> = connections
                .iter()
                .filter_map(|conn| conn.get("id").and_then(Value::as_str).map(str::to_string))
                .collect();
            thumbnails::prune_unknown_connections(&valid_ids);
            crate::invalidation::structural_changed();
            notify_vault_state(true);
            session_response(json!({
                "ok": true,
                "vault": vault::status(),
                "connections": connections,
            }))
        }
        Err(cause) => {
            if matches!(&cause, vault::VaultError::Unauthorized) {
                UNLOCK_ATTEMPTS
                    .lock()
                    .expect("unlock window")
                    .record_failure(Instant::now());
            }
            vault_error(cause)
        }
    }
}

async fn vault_change_password(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let current_password = body
        .get("currentPassword")
        .and_then(Value::as_str)
        .unwrap_or("");
    let new_password = body
        .get("newPassword")
        .and_then(Value::as_str)
        .unwrap_or("");
    if current_password.is_empty() {
        return error(StatusCode::BAD_REQUEST, "请输入当前主密码。");
    }

    let now = Instant::now();
    if !UNLOCK_ATTEMPTS.lock().expect("unlock window").allow(now) {
        return error(StatusCode::TOO_MANY_REQUESTS, "尝试太多，请 5 分钟后再试。");
    }

    match vault::change_password(current_password, new_password) {
        Ok(new_key) => {
            capture::reset();
            UNLOCK_ATTEMPTS.lock().expect("unlock window").reset();
            thumbnails::clear_all();
            let account = vault::vault_keychain_account();
            if desktop_native::biometrics_status(&account).enabled
                && desktop_native::keychain_store_vault_key(&account, &new_key).is_err()
            {
                desktop_native::keychain_clear_vault_key(&account);
            }
            Json(json!({
                "ok": true,
                "biometrics": desktop_native::biometrics_status(&account),
            }))
            .into_response()
        }
        Err(cause) => {
            if matches!(&cause, vault::VaultError::Unauthorized) {
                UNLOCK_ATTEMPTS
                    .lock()
                    .expect("unlock window")
                    .record_failure(Instant::now());
            }
            vault_error(cause)
        }
    }
}

async fn vault_export_backup(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    match vault::export_backup() {
        Ok(json_body) => {
            let mut response = (StatusCode::OK, json_body).into_response();
            response.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json; charset=utf-8"),
            );
            response.headers_mut().insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"linkr2-vault-backup.json\""),
            );
            response
        }
        Err(cause) => vault_error(cause),
    }
}

async fn vault_verify_backup(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let backup = body.get("backup").and_then(Value::as_str).unwrap_or("");
    let password = body.get("password").and_then(Value::as_str).unwrap_or("");
    if password.is_empty() {
        return error(StatusCode::BAD_REQUEST, "请输入该备份文件对应的主密码。");
    }

    let now = Instant::now();
    if !UNLOCK_ATTEMPTS.lock().expect("unlock window").allow(now) {
        return error(StatusCode::TOO_MANY_REQUESTS, "尝试太多，请 5 分钟后再试。");
    }

    match vault::verify_backup(backup, password) {
        Ok(info) => {
            UNLOCK_ATTEMPTS.lock().expect("unlock window").reset();
            Json(json!({
                "ok": true,
                "connectionCount": info.connection_count,
                "format": info.format,
                "exportedAt": info.exported_at,
            }))
            .into_response()
        }
        Err(cause) => {
            if matches!(&cause, vault::VaultError::Unauthorized) {
                UNLOCK_ATTEMPTS
                    .lock()
                    .expect("unlock window")
                    .record_failure(Instant::now());
            }
            vault_error(cause)
        }
    }
}

async fn vault_restore_backup(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let backup = body.get("backup").and_then(Value::as_str).unwrap_or("");
    let password = body.get("password").and_then(Value::as_str).unwrap_or("");
    let current_password = body
        .get("currentPassword")
        .and_then(Value::as_str)
        .unwrap_or("");
    if password.is_empty() {
        return error(StatusCode::BAD_REQUEST, "请输入该备份文件对应的主密码。");
    }

    let initialized = vault::status()["initialized"].as_bool().unwrap_or(false);
    if initialized && !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    if initialized && current_password.is_empty() {
        return error(StatusCode::BAD_REQUEST, "恢复备份前请输入当前主密码。");
    }

    let now = Instant::now();
    if !UNLOCK_ATTEMPTS.lock().expect("unlock window").allow(now) {
        return error(StatusCode::TOO_MANY_REQUESTS, "尝试太多，请 5 分钟后再试。");
    }

    let outcome = if initialized {
        vault::restore_backup_authenticated(current_password, backup, password)
    } else {
        vault::restore_backup_uninitialized(backup, password)
    };

    match outcome {
        Ok(connections) => {
            UNLOCK_ATTEMPTS.lock().expect("unlock window").reset();
            thumbnails::clear_all();
            capture::reset();
            quick_upload::clear_history();
            crate::invalidation::session_reset();
            let account = vault::vault_keychain_account();
            desktop_native::keychain_clear_vault_key(&account);
            let cfg = vault::quick_upload_config_typed();
            desktop_native::sync_hotkey(cfg.enabled && cfg.shortcut_enabled, &cfg.shortcut);
            let payload = json!({
                "ok": true,
                "vault": vault::status(),
                "connections": connections,
            });
            if initialized {
                Json(payload).into_response()
            } else {
                notify_vault_state(true);
                session_response(payload)
            }
        }
        Err(cause) => {
            if matches!(&cause, vault::VaultError::Unauthorized) {
                UNLOCK_ATTEMPTS
                    .lock()
                    .expect("unlock window")
                    .record_failure(Instant::now());
            }
            vault_error(cause)
        }
    }
}

async fn vault_enable_biometrics(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let password = body.get("password").and_then(Value::as_str).unwrap_or("");
    if password.is_empty() {
        return error(StatusCode::BAD_REQUEST, "开启 Touch ID 解锁需要先验证当前主密码。");
    }

    let now = Instant::now();
    if !UNLOCK_ATTEMPTS.lock().expect("unlock window").allow(now) {
        return error(StatusCode::TOO_MANY_REQUESTS, "尝试太多，请 5 分钟后再试。");
    }

    let vk = match vault::verify_current_password(password) {
        Ok(vk) => {
            UNLOCK_ATTEMPTS.lock().expect("unlock window").reset();
            vk
        }
        Err(cause) => {
            if matches!(&cause, vault::VaultError::Unauthorized) {
                UNLOCK_ATTEMPTS
                    .lock()
                    .expect("unlock window")
                    .record_failure(Instant::now());
            }
            return vault_error(cause);
        }
    };

    let account = vault::vault_keychain_account();
    if !desktop_native::biometrics_status(&account).supported {
        return error(StatusCode::BAD_REQUEST, "当前设备不支持 Touch ID。");
    }

    let auth_res = tokio::task::spawn_blocking(|| {
        desktop_native::authenticate_biometrics("启用 Touch ID 解锁 LinkR2")
    })
    .await;

    match auth_res {
        Ok(Ok(())) => {
            if let Err(msg) = desktop_native::keychain_store_vault_key(&account, &vk) {
                return error(StatusCode::INTERNAL_SERVER_ERROR, &msg);
            }
            Json(json!({
                "ok": true,
                "biometrics": desktop_native::biometrics_status(&account),
            }))
            .into_response()
        }
        Ok(Err(
            desktop_native::BiometricAuthError::UserCanceled
            | desktop_native::BiometricAuthError::SystemCanceled,
        )) => {
            error(StatusCode::BAD_REQUEST, "已取消 Touch ID 验证。")
        }
        Ok(Err(desktop_native::BiometricAuthError::Failed(msg))) => {
            error(StatusCode::UNAUTHORIZED, &msg)
        }
        Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "生物识别任务执行失败。"),
    }
}

async fn vault_disable_biometrics(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let account = vault::vault_keychain_account();
    desktop_native::keychain_clear_vault_key(&account);
    Json(json!({
        "ok": true,
        "biometrics": desktop_native::biometrics_status(&account),
    }))
    .into_response()
}

async fn vault_unlock_biometrics() -> Response {
    if !vault::status()["initialized"].as_bool().unwrap_or(false) {
        return (
            StatusCode::PRECONDITION_REQUIRED,
            Json(json!({ "error": "先创建主密码。", "code": "VAULT_SETUP_REQUIRED" })),
        )
            .into_response();
    }

    let now = Instant::now();
    if !UNLOCK_ATTEMPTS.lock().expect("unlock window").allow(now) {
        return error(StatusCode::TOO_MANY_REQUESTS, "尝试太多，请 5 分钟后再试。");
    }

    let account = vault::vault_keychain_account();
    let bio = desktop_native::biometrics_status(&account);
    if !bio.supported || !bio.enabled {
        return error(StatusCode::BAD_REQUEST, "当前未启用 Touch ID 解锁，请使用主密码。");
    }

    let auth_res = tokio::task::spawn_blocking(|| {
        desktop_native::authenticate_biometrics("解锁 LinkR2")
    })
    .await;

    match auth_res {
        Ok(Ok(())) => {}
        Ok(Err(desktop_native::BiometricAuthError::UserCanceled)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "已取消 Touch ID 验证。", "code": "BIOMETRICS_USER_CANCELED" })),
            )
                .into_response();
        }
        Ok(Err(desktop_native::BiometricAuthError::SystemCanceled)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Touch ID 验证已中断。", "code": "BIOMETRICS_SYSTEM_CANCELED" })),
            )
                .into_response();
        }
        Ok(Err(desktop_native::BiometricAuthError::Failed(msg))) => {
            UNLOCK_ATTEMPTS
                .lock()
                .expect("unlock window")
                .record_failure(Instant::now());
            return error(StatusCode::UNAUTHORIZED, &msg);
        }
        Err(_) => return error(StatusCode::INTERNAL_SERVER_ERROR, "生物识别验证失败。"),
    }

    let raw_key = match desktop_native::keychain_load_vault_key(&account) {
        Ok(key) => key,
        Err(_) => {
            UNLOCK_ATTEMPTS
                .lock()
                .expect("unlock window")
                .record_failure(Instant::now());
            return error(StatusCode::UNAUTHORIZED, "未能从钥匙串读取密钥，请使用主密码解锁。");
        }
    };

    match vault::unlock_with_raw_key(raw_key) {
        Ok(connections) => {
            UNLOCK_ATTEMPTS.lock().expect("unlock window").reset();
            let valid_ids: HashSet<String> = connections
                .iter()
                .filter_map(|conn| conn.get("id").and_then(Value::as_str).map(str::to_string))
                .collect();
            thumbnails::prune_unknown_connections(&valid_ids);
            let cfg = vault::quick_upload_config_typed();
            desktop_native::sync_hotkey(cfg.enabled && cfg.shortcut_enabled, &cfg.shortcut);
            crate::invalidation::structural_changed();
            notify_vault_state(true);
            session_response(json!({
                "ok": true,
                "vault": vault::status(),
                "connections": connections,
            }))
        }
        Err(cause) => {
            if matches!(&cause, vault::VaultError::Unauthorized) {
                desktop_native::keychain_clear_vault_key(&account);
                UNLOCK_ATTEMPTS
                    .lock()
                    .expect("unlock window")
                    .record_failure(Instant::now());
            }
            vault_error(cause)
        }
    }
}

async fn quick_upload_config(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    Json(json!({ "config": vault::quick_upload_config() })).into_response()
}

async fn update_quick_upload_config(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    match vault::update_quick_upload_config(&body) {
        Ok(cfg) => {
            desktop_native::sync_hotkey(cfg.enabled && cfg.shortcut_enabled, &cfg.shortcut);
            Json(json!({ "ok": true, "config": cfg })).into_response()
        }
        Err(cause) => vault_error(cause),
    }
}

fn quick_upload_target_from_query(
    query: &HashMap<String, String>,
) -> Option<quick_upload::QuickUploadTarget> {
    if !query.contains_key("connectionId")
        && !query.contains_key("bucket")
        && !query.contains_key("directory")
    {
        return None;
    }
    Some(quick_upload::QuickUploadTarget {
        connection_id: query.get("connectionId").cloned().unwrap_or_default(),
        bucket: query.get("bucket").cloned().unwrap_or_default(),
        directory: query.get("directory").cloned().unwrap_or_default(),
    })
}

async fn quick_upload_clipboard(
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    match quick_upload::upload_from_clipboard_with_target(
        quick_upload_target_from_query(&query),
    )
    .await
    {
        Ok(result) => {
            if let Some(cb) = UPLOAD_NOTIFY.get() {
                cb(&result);
            }
            Json(json!({ "ok": true, "result": result })).into_response()
        }
        Err(msg) => error(StatusCode::BAD_REQUEST, &msg),
    }
}

async fn quick_upload_file(
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    body: axum::body::Bytes,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let name = query
        .get("name")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "drop-upload.bin".to_string());

    match quick_upload::upload_raw_files_with_target(
        vec![(name, body.to_vec())],
        quick_upload_target_from_query(&query),
    )
    .await
    {
        Ok(result) => {
            if let Some(cb) = UPLOAD_NOTIFY.get() {
                cb(&result);
            }
            Json(json!({ "ok": true, "result": result })).into_response()
        }
        Err(msg) => error(StatusCode::BAD_REQUEST, &msg),
    }
}

async fn desktop_window_action(Json(body): Json<Value>) -> Response {
    let action = body
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if !matches!(
        action,
        "show_main"
            | "hide_popover"
            | "open_quick_upload_prefs"
            | "pin_popover"
            | "unpin_popover"
            | "suspend_popover_blur"
            | "resume_popover_blur"
            | "popover_theme_light"
            | "popover_theme_dark"
            | "theme_sync"
    ) {
        return error(StatusCode::BAD_REQUEST, "不支持的窗口动作。");
    }
    if let Some(cb) = WINDOW_ACTION.get() {
        cb(action, &body);
    }
    Json(json!({ "ok": true })).into_response()
}

/// Issue a valid HttpOnly session cookie to a sibling Tauri webview (e.g. tray
/// popover or main window) once the vault has already been unlocked in the
/// other window, authorized by the per-process secret injected by `lib.rs`.
async fn desktop_sync_session(Json(body): Json<Value>) -> Response {
    let Some(expected) = DESKTOP_SYNC_SECRET.get() else {
        return error(StatusCode::FORBIDDEN, "仅桌面端支持会话同步。");
    };
    let provided = body.get("token").and_then(Value::as_str).unwrap_or("");
    if provided.is_empty() || provided.as_bytes() != expected.as_bytes() {
        return error(StatusCode::FORBIDDEN, "桌面端会话同步令牌无效。");
    }
    if !vault::is_unlocked() {
        return error(StatusCode::UNAUTHORIZED, "Vault 未解锁。");
    }
    session_response(json!({
        "ok": true,
        "vault": vault::status(),
        "connections": vault::list_connections(),
    }))
}

async fn quick_upload_history(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    Json(json!({ "items": quick_upload::history() })).into_response()
}

async fn quick_upload_history_link(Path(id): Path<String>, headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    match quick_upload::refreshed_history_link(&id) {
        Ok(Some(link)) => Json(json!({ "link": link })).into_response(),
        Ok(None) => error(StatusCode::NOT_FOUND, "快捷上传记录已不存在。"),
        Err(cause) => error(StatusCode::BAD_REQUEST, &cause),
    }
}

/// Protected routes need the signed session cookie, exactly like the Node gate.
fn authorized(headers: &HeaderMap) -> bool {
    // A stateless cookie stays valid after /api/logout, so the unlocked state
    // is part of the check: locking must invalidate the session immediately.
    if !vault::is_unlocked() {
        return false;
    }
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

fn read_size(body: &Value) -> u64 {
    body.get("size")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_f64().filter(|n| n.is_finite() && *n >= 0.0).map(|n| n as u64))
        })
        .unwrap_or(0)
}

fn read_required_size(body: &Value) -> Result<u64, Response> {
    let Some(raw) = body.get("size") else {
        return Err(error(StatusCode::BAD_REQUEST, "请求体需要包含有效的 size。"));
    };
    if let Some(value) = raw.as_u64() {
        return Ok(value);
    }
    if let Some(value) = raw.as_f64() {
        if value.is_finite() && value >= 0.0 && value.fract() == 0.0 && value <= u64::MAX as f64 {
            return Ok(value as u64);
        }
    }
    Err(error(StatusCode::BAD_REQUEST, "size 必须是非负整数。"))
}

fn resolve_connection_id(
    header_conn: Option<&str>,
    query_conn: Option<&str>,
) -> Result<Option<String>, &'static str> {
    let header_clean = header_conn.map(str::trim).filter(|value| !value.is_empty());
    let query_clean = query_conn.map(str::trim).filter(|value| !value.is_empty());
    match (header_clean, query_clean) {
        (Some(h), Some(q)) if h != q => Err("请求头与查询参数中的连接 ID 不一致。"),
        (Some(h), _) => Ok(Some(h.to_string())),
        (None, Some(q)) => Ok(Some(q.to_string())),
        (None, None) => Ok(None),
    }
}

fn assert_pinned_bucket(target: &vault::Target, bucket: &str) -> Result<(), Response> {
    if let Some(pinned) = target
        .bucket
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if pinned != bucket {
            return Err(error(
                StatusCode::FORBIDDEN,
                "当前连接已限定单个存储桶，无法访问其他桶。",
            ));
        }
    }
    Ok(())
}

fn resolve_target(
    headers: &HeaderMap,
    query_connection: Option<&str>,
    bucket: Option<&str>,
) -> Result<vault::Target, Response> {
    if !authorized(headers) {
        return Err(error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。"));
    }
    let header_conn = connection_id(headers);
    let conn = resolve_connection_id(header_conn.as_deref(), query_connection)
        .map_err(|msg| error(StatusCode::BAD_REQUEST, msg))?;
    let Some(target) = vault::target(conn.as_deref()) else {
        return Err(error(StatusCode::UNAUTHORIZED, "Vault 未解锁。"));
    };
    if let Some(bucket_name) = bucket {
        assert_pinned_bucket(&target, bucket_name)?;
    }
    Ok(target)
}


async fn presign_upload(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(key) = body.get("key").and_then(Value::as_str).filter(|v| !v.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "请求体需要包含 key。");
    };
    let size = match read_required_size(&body) {
        Ok(size) => size,
        Err(response) => return response,
    };
    let Some(host) = host_of(&target.endpoint) else {
        return error(StatusCode::BAD_REQUEST, "Endpoint 无效。");
    };
    if let Err(msg) =
        usage::reserve_single(Some(&target.connection_id), &bucket, key, size).await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }

    let expires_in = 900;
    let url = sigv4::presign(sigv4::PresignRequest {
        method: "PUT",
        scheme: sigv4::scheme_of(&target.endpoint),
        host: &host,
        path: &format!("/{bucket}/{key}"),
        region: &target.region,
        access_key_id: &target.access_key_id,
        secret_access_key: &target.secret_access_key,
        expires_in,
        content_length: Some(size),
        query: Vec::new(),
    });
    thumbnails::remove_key(&target.connection_id, &bucket, key);
    usage::record_operation(Some(&target.connection_id), 'A', 1);
    presign_response(url, expires_in)
}

/// Same-origin PUT proxy for desktop uploads when the bucket's CORS policy does
/// not allow the local desktop origin (`http://127.0.0.1:8788`). Only forwards
/// to hosts belonging to a configured connection in the unlocked vault.
async fn proxy_s3_put(headers: HeaderMap, body: axum::body::Bytes) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let Some(target_url) = headers
        .get("x-r2-target-url")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| value.starts_with("https://") || value.starts_with("http://"))
    else {
        return error(StatusCode::BAD_REQUEST, "缺少有效的目标上传地址。");
    };

    let Some(target_host) = host_of(target_url) else {
        return error(StatusCode::BAD_REQUEST, "目标上传地址无效。");
    };
    let allowed = vault::list_connections().iter().any(|conn| {
        conn.get("endpoint")
            .and_then(Value::as_str)
            .and_then(host_of)
            .map(|h| h.eq_ignore_ascii_case(&target_host))
            .unwrap_or(false)
    });
    if !allowed {
        return error(StatusCode::FORBIDDEN, "目标主机不在已配置的连接中。");
    }

    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream");

    let client = reqwest::Client::new();
    let upstream = match client
        .put(target_url)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, body.len())
        .body(body)
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(cause) => return error(StatusCode::BAD_GATEWAY, &cause.to_string()),
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if status.is_success() {
        crate::invalidation::content_changed();
    }
    let etag = upstream
        .headers()
        .get(header::ETAG)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let retry_after = upstream.headers().get(header::RETRY_AFTER).cloned();
    let text = upstream.text().await.unwrap_or_default();

    let mut response = (status, text).into_response();
    if let Some(etag) = etag {
        if let Ok(value) = HeaderValue::from_str(&etag) {
            response.headers_mut().insert(header::ETAG, value);
        }
    }
    if let Some(value) = retry_after {
        response.headers_mut().insert(header::RETRY_AFTER, value);
    }
    response
}

async fn presign_download(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(key) = params.get("key").filter(|value| !value.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 key。");
    };
    let Some(host) = host_of(&target.endpoint) else {
        return error(StatusCode::BAD_REQUEST, "Endpoint 无效。");
    };
    if let Err(msg) =
        usage::assert_quota(Some(&target.connection_id), &bucket, usage::QuotaAction::Download, 0)
            .await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }

    let download = params.get("download").map(|value| value == "1").unwrap_or(false);
    let requested = params
        .get("expires")
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|value| *value > 0);
    let expires_in = requested
        .map(|value| value.clamp(60, 86_400) as u64)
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
        scheme: sigv4::scheme_of(&target.endpoint),
        host: &host,
        path: &format!("/{bucket}/{key}"),
        region: &target.region,
        access_key_id: &target.access_key_id,
        secret_access_key: &target.secret_access_key,
        expires_in,
        content_length: None,
        query,
    });
    usage::record_operation(Some(&target.connection_id), 'B', 1);
    presign_response(url, expires_in)
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                    out.push((hi << 4) | lo);
                    i += 3;
                    continue;
                }
                out.push(b'%');
                i += 1;
            }
            byte => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

async fn download_archive(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    RawQuery(raw_query): RawQuery,
) -> Response {
    let mut keys: Vec<String> = Vec::new();
    let mut prefix = String::new();
    let mut query_conn: Option<String> = None;

    if let Some(raw) = raw_query {
        for pair in raw.split('&') {
            if pair.is_empty() {
                continue;
            }
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            let k = percent_decode(k);
            let v = percent_decode(v);
            match k.as_str() {
                "key" if !v.is_empty() => {
                    if !keys.iter().any(|existing| existing == &v) {
                        keys.push(v);
                    }
                }
                "prefix" => prefix = v,
                "connection" if !v.trim().is_empty() => query_conn = Some(v.trim().to_string()),
                _ => {}
            }
        }
    }

    let target = match resolve_target(&headers, query_conn.as_deref(), Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };

    if keys.is_empty() {
        return error(StatusCode::BAD_REQUEST, "没有选择文件。");
    }
    if keys.len() > 100 {
        return error(StatusCode::BAD_REQUEST, "一次最多打包 100 个文件。");
    }

    if let Err(msg) =
        usage::assert_quota(Some(&target.connection_id), &bucket, usage::QuotaAction::Download, 0)
            .await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }

    let mut builder = archive::ZipBuilder::new();
    let mut seen = std::collections::HashSet::new();
    for key in &keys {
        let bytes = match s3::get_object_bytes(&target, &bucket, key).await {
            Ok(data) => data,
            Err(cause) => return error(StatusCode::BAD_GATEWAY, &cause),
        };
        let name = archive::deduplicate_name(key, &prefix, &mut seen);
        builder.add_file(&name, &bytes);
        usage::record_operation(Some(&target.connection_id), 'B', 1);
    }

    let zip_bytes = builder.finish();
    let filename = archive::archive_filename(&bucket, &prefix);
    let disposition = format!(
        "attachment; filename=\"archive.zip\"; filename*=UTF-8''{}",
        sigv4::uri_encode(&filename, true)
    );

    let mut response = (StatusCode::OK, zip_bytes).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    if let Ok(value) = HeaderValue::from_str(&disposition) {
        response.headers_mut().insert(header::CONTENT_DISPOSITION, value);
    }
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    response
}


fn bucket_values(list: &[s3::BucketInfo]) -> Vec<Value> {
    list.iter()
        .map(|bucket| {
            let mut map = serde_json::Map::new();
            map.insert("name".into(), json!(bucket.name));
            if let Some(date) = &bucket.creation_date {
                map.insert("creationDate".into(), json!(date));
            }
            Value::Object(map)
        })
        .collect()
}






async fn public_access(Path(bucket): Path<String>, headers: HeaderMap) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    match cloudflare::public_access(&target.connection_id, &bucket).await {
        Ok(payload) => Json(payload).into_response(),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn set_public_access_managed(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(enabled) = body.get("enabled").and_then(Value::as_bool) else {
        return error(StatusCode::BAD_REQUEST, "缺少 enabled 参数。");
    };
    match cloudflare::set_managed_domain(&target.connection_id, &bucket, enabled).await {
        Ok(payload) => Json(payload).into_response(),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn cloudflare_zones(headers: HeaderMap) -> Response {
    let target = match resolve_target(&headers, None, None) {
        Ok(target) => target,
        Err(response) => return response,
    };
    match cloudflare::list_zones(&target.connection_id).await {
        Ok(payload) => Json(payload).into_response(),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn add_public_access_custom(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let domain = body
        .get("domain")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let zone_id = body
        .get("zoneId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if domain.is_empty() || zone_id.is_empty() {
        return error(StatusCode::BAD_REQUEST, "请填写域名并选择所属 Zone。");
    }
    match cloudflare::add_custom_domain(&target.connection_id, &bucket, domain, zone_id).await {
        Ok(payload) => Json(payload).into_response(),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn public_access_custom_dns_conflicts(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let domain = body
        .get("domain")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let zone_id = body
        .get("zoneId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if domain.is_empty() || zone_id.is_empty() {
        return error(StatusCode::BAD_REQUEST, "缺少域名或 Zone。");
    }
    let (dns, routes) = tokio::join!(
        cloudflare::custom_domain_dns_conflicts(&target.connection_id, zone_id, domain),
        cloudflare::custom_domain_worker_routes(&target.connection_id, zone_id, domain),
    );
    // These preflights are best-effort. Their endpoints need optional token
    // permissions (DNS:Read / Workers Routes:Read); a permission error must
    // not block the real bind call, which Cloudflare still validates.
    Json(json!({
        "records": dns.ok().and_then(|payload| payload.get("records").cloned())
            .unwrap_or_else(|| json!([])),
        "workerRoutes": routes.ok().and_then(|payload| payload.get("routes").cloned())
            .unwrap_or_else(|| json!([])),
    }))
    .into_response()
}

async fn remove_public_access_custom(
    Path((bucket, domain)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    match cloudflare::remove_custom_domain(&target.connection_id, &bucket, &domain).await {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

fn is_access_denied(cause: &str) -> bool {
    cause.contains("403") || cause.contains("AccessDenied")
}

async fn get_bucket_cors(Path(bucket): Path<String>, headers: HeaderMap) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    match s3::get_bucket_cors(&target, &bucket).await {
        Ok(rules) => {
            usage::record_operation(Some(&target.connection_id), 'B', 1);
            Json(json!({ "rules": rules })).into_response()
        }
        Err(cause) if is_access_denied(&cause) => {
            if let Some(meta) = vault::connection_meta(Some(&target.connection_id)) {
                if vault::analytics_target(&meta.id).is_some() {
                    return match cloudflare::get_bucket_cors(&meta.id, &bucket).await {
                        Ok(rules) => Json(json!({ "rules": rules })).into_response(),
                        Err(cf_err) => error(
                            StatusCode::FORBIDDEN,
                            &format!("无法读取 CORS（S3 密钥无 Admin 权限，Cloudflare API 回退也失败：{cf_err}）。"),
                        ),
                    };
                }
            }
            error(
                StatusCode::FORBIDDEN,
                "当前 R2 S3 密钥没有读取桶 CORS 的权限（需要 Admin Read & Write），或在连接中配置带 R2:Read 权限的 Cloudflare API Token。",
            )
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

const VALID_CORS_METHODS: [&str; 5] = ["GET", "PUT", "POST", "DELETE", "HEAD"];

async fn put_bucket_cors(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(raw_rules) = body.get("rules") else {
        return error(StatusCode::BAD_REQUEST, "请求体需要包含 rules 数组。");
    };
    let mut rules: Vec<s3::CorsRule> = match serde_json::from_value(raw_rules.clone()) {
        Ok(list) => list,
        Err(cause) => return error(StatusCode::BAD_REQUEST, &format!("CORS 规则格式不正确：{cause}")),
    };
    for (idx, rule) in rules.iter_mut().enumerate() {
        rule.allowed_origins = rule
            .allowed_origins
            .iter()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .collect();
        rule.allowed_methods = rule
            .allowed_methods
            .iter()
            .map(|v| v.trim().to_uppercase())
            .filter(|v| !v.is_empty())
            .collect();
        rule.allowed_headers = rule
            .allowed_headers
            .iter()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .collect();
        rule.expose_headers = rule
            .expose_headers
            .iter()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .collect();

        if rule.allowed_origins.is_empty() {
            return error(
                StatusCode::BAD_REQUEST,
                &format!("第 {} 条规则缺少 AllowedOrigins。", idx + 1),
            );
        }
        if rule.allowed_methods.is_empty() {
            return error(
                StatusCode::BAD_REQUEST,
                &format!("第 {} 条规则缺少 AllowedMethods。", idx + 1),
            );
        }
        for method in &rule.allowed_methods {
            if !VALID_CORS_METHODS.contains(&method.as_str()) {
                return error(
                    StatusCode::BAD_REQUEST,
                    &format!("不支持的 HTTP 方法：{method}（仅支持 GET / PUT / POST / DELETE / HEAD）。"),
                );
            }
        }
    }

    match s3::put_bucket_cors(&target, &bucket, &rules).await {
        Ok(()) => {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            Json(json!({ "ok": true, "rules": rules })).into_response()
        }
        Err(cause) if is_access_denied(&cause) => {
            if let Some(meta) = vault::connection_meta(Some(&target.connection_id)) {
                if vault::analytics_target(&meta.id).is_some() {
                    return match cloudflare::put_bucket_cors(&meta.id, &bucket, &rules).await {
                        Ok(()) => Json(json!({ "ok": true, "rules": rules })).into_response(),
                        Err(cf_err) => error(
                            StatusCode::FORBIDDEN,
                            &format!("无法保存 CORS（S3 密钥无 Admin 权限，Cloudflare API 回退也失败：{cf_err}）。"),
                        ),
                    };
                }
            }
            error(
                StatusCode::FORBIDDEN,
                "当前 R2 S3 密钥没有修改桶 CORS 的权限（需要 Admin Read & Write），或在连接中配置带 R2:Edit 权限的 Cloudflare API Token。",
            )
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn delete_bucket_cors(Path(bucket): Path<String>, headers: HeaderMap) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    match s3::delete_bucket_cors(&target, &bucket).await {
        Ok(()) => Json(json!({ "ok": true, "rules": [] })).into_response(),
        Err(cause) if is_access_denied(&cause) => {
            if let Some(meta) = vault::connection_meta(Some(&target.connection_id)) {
                if vault::analytics_target(&meta.id).is_some() {
                    return match cloudflare::delete_bucket_cors(&meta.id, &bucket).await {
                        Ok(()) => Json(json!({ "ok": true, "rules": [] })).into_response(),
                        Err(cf_err) => error(
                            StatusCode::FORBIDDEN,
                            &format!("无法清空 CORS（S3 密钥无 Admin 权限，Cloudflare API 回退也失败：{cf_err}）。"),
                        ),
                    };
                }
            }
            error(
                StatusCode::FORBIDDEN,
                "当前 R2 S3 密钥没有删除桶 CORS 的权限（需要 Admin Read & Write），或在连接中配置带 R2:Edit 权限的 Cloudflare API Token。",
            )
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn multipart_uploads(Path(bucket): Path<String>, headers: HeaderMap) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    match s3::list_multipart_uploads(&target, &bucket).await {
        Ok(uploads) => {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            let items: Vec<Value> = uploads
                .into_iter()
                .map(|u| {
                    json!({
                        "key": u.key,
                        "uploadId": u.upload_id,
                        "initiated": u.initiated,
                    })
                })
                .collect();
            Json(json!({ "uploads": items })).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn multipart_abort_all(Path(bucket): Path<String>, headers: HeaderMap) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let uploads = match s3::list_multipart_uploads(&target, &bucket).await {
        Ok(list) => list,
        Err(cause) => return error(StatusCode::BAD_GATEWAY, &cause),
    };
    let mut aborted = 0usize;
    let mut failed: Vec<Value> = Vec::new();
    for upload in uploads {
        match s3::abort_multipart(&target, &bucket, &upload.key, &upload.upload_id).await {
            Ok(()) => {
                usage::abort_multipart_upload(Some(&target.connection_id), &upload.upload_id);
                aborted += 1;
            }
            Err(cause) if upload_already_gone(&cause) => {
                usage::abort_multipart_upload(Some(&target.connection_id), &upload.upload_id);
                aborted += 1;
            }
            Err(cause) => {
                failed.push(json!({
                    "key": upload.key,
                    "uploadId": upload.upload_id,
                    "error": cause,
                }));
            }
        }
    }
    Json(json!({ "ok": true, "aborted": aborted, "failed": failed })).into_response()
}

async fn get_bucket_lifecycle(Path(bucket): Path<String>, headers: HeaderMap) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    match cloudflare::get_bucket_lifecycle(&target.connection_id, &bucket).await {
        Ok(rules) => Json(json!({ "rules": rules })).into_response(),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn put_bucket_lifecycle(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(rules) = body.get("rules").and_then(Value::as_array) else {
        return error(StatusCode::BAD_REQUEST, "请提供 rules 数组。");
    };
    match cloudflare::put_bucket_lifecycle(&target.connection_id, &bucket, rules).await {
        Ok(()) => Json(json!({ "ok": true, "rules": rules })).into_response(),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn update_object_metadata(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(key) = body
        .get("key")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    else {
        return error(StatusCode::BAD_REQUEST, "缺少 key。");
    };

    let text = |field: &str| {
        body.get(field)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let mut metadata: Vec<(String, String)> = Vec::new();
    if let Some(obj) = body.get("metadata").and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(val) = v.as_str() {
                metadata.push((k.clone(), val.to_string()));
            }
        }
    }

    let update = s3::ObjectMetadataUpdate {
        content_type: text("contentType"),
        cache_control: text("cacheControl"),
        content_disposition: text("contentDisposition"),
        content_encoding: text("contentEncoding"),
        metadata,
    };

    match s3::update_object_metadata(&target, &bucket, key, &update).await {
        Ok(meta) => {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            crate::invalidation::content_changed();
            Json(meta).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn object_head(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(key) = params.get("key").filter(|value| !value.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 key。");
    };
    match s3::head_object(&target, &bucket, key).await {
        Ok(metadata) => {
            usage::record_operation(Some(&target.connection_id), 'B', 1);
            Json(metadata).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

/// Exact-key existence check used by drag-to-folder before it writes anything.
/// Only a clean 404 answers `false`; auth, permission and network failures are
/// returned as errors so the caller never mistakes "unknown" for "free".
async fn object_exists(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(key) = params.get("key").filter(|value| !value.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 key。");
    };
    match s3::object_exists(&target, &bucket, key).await {
        Ok(exists) => {
            usage::record_operation(Some(&target.connection_id), 'B', 1);
            Json(json!({ "exists": exists })).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

/// Same-origin object content proxy for PreviewDialog when the bucket's CORS
/// policy blocks direct browser `fetch()` from the local desktop origin.
async fn object_content(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(key) = params.get("key").filter(|value| !value.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 key。");
    };
    if let Err(msg) =
        usage::assert_quota(Some(&target.connection_id), &bucket, usage::QuotaAction::Download, 0)
            .await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }
    match s3::get_object_bytes(&target, &bucket, key).await {
        Ok(bytes) => {
            usage::record_operation(Some(&target.connection_id), 'B', 1);
            let mut response = (StatusCode::OK, bytes).into_response();
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=60"),
            );
            response
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn search(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(query) = params.get("q").map(|value| value.trim()).filter(|value| !value.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "先输入搜索词。");
    };
    if let Err(msg) =
        usage::assert_quota(Some(&target.connection_id), &bucket, usage::QuotaAction::List, 0)
            .await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }

    match s3::search_objects(
        &target,
        &bucket,
        query,
        params.get("token").map(String::as_str),
        params.get("prefix").map(String::as_str),
    )
    .await
    {
        Ok(page) => {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            let files: Vec<Value> = page
                .files
                .iter()
                .map(|file| {
                    let mut map = serde_json::Map::new();
                    map.insert("key".into(), json!(file.key));
                    map.insert(
                        "name".into(),
                        json!(file.key.rsplit('/').next().unwrap_or(&file.key)),
                    );
                    map.insert("size".into(), json!(file.size));
                    map.insert("lastModified".into(), json!(file.last_modified));
                    if let Some(etag) = &file.etag {
                        map.insert("etag".into(), json!(etag));
                    }
                    Value::Object(map)
                })
                .collect();
            let mut body = json!({ "files": files, "scanned": page.scanned });
            if let Some(token) = page.next_token {
                body["nextToken"] = json!(token);
            }
            Json(body).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn object_thumbnail(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let target = match resolve_target(
        &headers,
        params.get("connection").map(String::as_str),
        Some(&bucket),
    ) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(key) = params.get("key").filter(|value| !value.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 key。");
    };
    let version = params.get("v").map(String::as_str).unwrap_or("");

    match thumbnails::get_or_fetch(&target, &bucket, key, version).await {
        Ok(outcome) => {
            let mut response = (StatusCode::OK, outcome.bytes).into_response();
            if let Ok(ct) = HeaderValue::from_str(&outcome.content_type) {
                response.headers_mut().insert(header::CONTENT_TYPE, ct);
            }
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=3600"),
            );
            response.headers_mut().insert(
                "X-Thumb-Cache",
                HeaderValue::from_static(if outcome.hit { "hit" } else { "miss" }),
            );
            if outcome.content_type == "image/svg+xml" {
                response.headers_mut().insert(
                    header::CONTENT_SECURITY_POLICY,
                    HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'"),
                );
            }
            response
        }
        Err(cause) => error(cause.status, &cause.message),
    }
}

async fn thumbnail_cache_stats(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    Json(thumbnails::stats()).into_response()
}

async fn clear_thumbnail_cache(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let result = thumbnails::clear_all();
    Json(json!({
        "ok": true,
        "removedCount": result.removed_count,
        "freedBytes": result.freed_bytes,
    }))
    .into_response()
}

fn parent_prefix_of(key: &str) -> Option<String> {
    let trimmed = key.strip_suffix('/').unwrap_or(key);
    trimmed.rfind('/').map(|idx| trimmed[..=idx].to_string())
}

/// Deleting the last object under an implicit S3 prefix also removes that parent
/// folder from ListObjectsV2. Preserve each parent directory with an empty marker
/// unless that parent folder itself was deleted in the same batch.
async fn preserve_parent_folders(target: &vault::Target, bucket: &str, deleted_keys: &[String]) {
    if deleted_keys.is_empty() {
        return;
    }
    let deleted_set: HashSet<&str> = deleted_keys.iter().map(String::as_str).collect();
    let mut parents: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for key in deleted_keys {
        if let Some(parent) = parent_prefix_of(key) {
            if !deleted_set.contains(parent.as_str()) && seen.insert(parent.clone()) {
                parents.push(parent);
            }
        }
    }
    for parent in parents {
        if let Ok(has_any) = s3::prefix_has_objects(target, bucket, &parent).await {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            if !has_any && s3::create_folder(target, bucket, &parent).await.is_ok() {
                usage::record_operation(Some(&target.connection_id), 'A', 1);
            }
        }
    }
}

async fn batch_copy(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let default_if_none_match = body.get("ifNoneMatch").and_then(Value::as_bool).unwrap_or(false);
    let mut keys: Vec<String> = Vec::new();
    let mut transfer_items: Option<Vec<batch_transfer::BatchTransferInput>> = None;
    if let Some(items_value) = body.get("items") {
        let Some(items) = items_value.as_array() else {
            return error(StatusCode::BAD_REQUEST, "items 必须是数组。");
        };
        if items.is_empty() {
            return error(StatusCode::BAD_REQUEST, "items 不能为空。");
        }
        if items.len() > 100 {
            return error(StatusCode::BAD_REQUEST, "一次最多移动或复制 100 个文件。");
        }
        let mut parsed = Vec::with_capacity(items.len());
        for item in items {
            let Some(source_key) = item
                .get("sourceKey")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            else {
                return error(StatusCode::BAD_REQUEST, "items 里每一项都需要 sourceKey 和 destinationKey。");
            };
            let Some(destination_key) = item
                .get("destinationKey")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            else {
                return error(StatusCode::BAD_REQUEST, "items 里每一项都需要 sourceKey 和 destinationKey。");
            };
            parsed.push(batch_transfer::BatchTransferInput {
                from: source_key.to_string(),
                to: destination_key.to_string(),
                if_none_match: item
                    .get("ifNoneMatch")
                    .and_then(Value::as_bool)
                    .unwrap_or(default_if_none_match),
            });
        }
        transfer_items = Some(parsed);
    } else {
        let Some(items) = body.get("keys").and_then(Value::as_array) else {
            return error(StatusCode::BAD_REQUEST, "请求体需要包含非空的 keys 数组。");
        };
        if items.is_empty() {
            return error(StatusCode::BAD_REQUEST, "请求体需要包含非空的 keys 数组。");
        }
        if items.len() > 100 {
            return error(StatusCode::BAD_REQUEST, "一次最多移动或复制 100 个文件。");
        }
        for item in items {
            let Some(key) = item.as_str().filter(|value| !value.is_empty()) else {
                return error(StatusCode::BAD_REQUEST, "keys 里每个元素都必须是字符串。");
            };
            if !keys.iter().any(|existing| existing == key) {
                keys.push(key.to_string());
            }
        }
    }

    let target_bucket = body
        .get("targetBucket")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&bucket)
        .to_string();
    if let Err(response) = assert_pinned_bucket(&target, &target_bucket) {
        return response;
    }
    let raw_prefix = body
        .get("targetPrefix")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .trim_matches('/')
        .to_string();
    let target_prefix = if raw_prefix.is_empty() {
        String::new()
    } else {
        format!("{raw_prefix}/")
    };
    let moved = body.get("move").and_then(Value::as_bool).unwrap_or(false);
    if let Err(msg) =
        usage::assert_quota(Some(&target.connection_id), &target_bucket, usage::QuotaAction::Copy, 0)
            .await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }

    let client = batch_transfer::S3BatchTransferClient { target: &target };
    let output = match transfer_items.as_deref() {
        Some(items) => {
            batch_transfer::execute_batch_transfer_inputs(
                &client,
                &bucket,
                items,
                &target_bucket,
                moved,
            )
            .await
        }
        None => {
            batch_transfer::execute_batch_transfer(
                &client,
                &bucket,
                &keys,
                &target_bucket,
                &target_prefix,
                moved,
            )
            .await
        }
    };

    let mut moved_deleted: Vec<String> = Vec::new();
    for item in &output.items {
        if item.status.target_written() {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            thumbnails::remove_key(&target.connection_id, &target_bucket, &item.to);
        }
        if item.status == batch_transfer::BatchTransferStatus::Moved {
            thumbnails::remove_key(&target.connection_id, &bucket, &item.from);
            local_spaces::relocate_remote_receipt(
                &target.connection_id,
                &bucket,
                &item.from,
                &target.connection_id,
                &target_bucket,
                &item.to,
                None,
            );
            moved_deleted.push(item.from.clone());
        }
    }
    if moved {
        preserve_parent_folders(&target, &bucket, &moved_deleted).await;
    }
    crate::invalidation::content_changed();

    Json(output).into_response()
}


async fn batch_delete(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(items) = body.get("keys").and_then(Value::as_array) else {
        return error(StatusCode::BAD_REQUEST, "请求体需要包含非空的 keys 数组。");
    };
    if items.is_empty() {
        return error(StatusCode::BAD_REQUEST, "请求体需要包含非空的 keys 数组。");
    }
    if items.len() > 1000 {
        return error(StatusCode::BAD_REQUEST, "一次最多删除 1000 个对象。");
    }

    let mut keys: Vec<String> = Vec::new();
    for item in items {
        let Some(key) = item.as_str().filter(|value| !value.is_empty()) else {
            return error(StatusCode::BAD_REQUEST, "keys 里每个元素都必须是字符串。");
        };
        if !keys.iter().any(|existing| existing == key) {
            keys.push(key.to_string());
        }
    }

    let mut deleted: Vec<Value> = Vec::new();
    let mut deleted_keys: Vec<String> = Vec::new();
    let mut errors: Vec<Value> = Vec::new();
    for key in keys {
        match s3::delete_object(&target, &bucket, &key).await {
            Ok(()) => {
                if key.ends_with('/') {
                    thumbnails::remove_prefix(&target.connection_id, &bucket, &key);
                } else {
                    thumbnails::remove_key(&target.connection_id, &bucket, &key);
                    local_spaces::remove_remote_receipt(&target.connection_id, &bucket, &key);
                }
                deleted.push(json!(key));
                deleted_keys.push(key);
            }
            Err(cause) => errors.push(json!({ "key": key, "message": cause })),
        }
    }
    preserve_parent_folders(&target, &bucket, &deleted_keys).await;
    if !deleted.is_empty() {
        crate::invalidation::content_changed();
    }

    Json(json!({ "deleted": deleted, "errors": errors })).into_response()
}

async fn copy_object(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(source_key) = body.get("sourceKey").and_then(Value::as_str).filter(|v| !v.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "请求体需要包含 sourceKey 和 destinationKey。");
    };
    let Some(destination_key) = body.get("destinationKey").and_then(Value::as_str).filter(|v| !v.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "请求体需要包含 sourceKey 和 destinationKey。");
    };
    let target_bucket = body
        .get("targetBucket")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&bucket)
        .to_string();
    if let Err(response) = assert_pinned_bucket(&target, &target_bucket) {
        return response;
    }
    let moved = body.get("move").and_then(Value::as_bool).unwrap_or(false);
    let if_none_match = body.get("ifNoneMatch").and_then(Value::as_bool).unwrap_or(false);

    if source_key == destination_key && target_bucket == bucket {
        return error(StatusCode::BAD_REQUEST, "源 key 和目标 key 不能相同。");
    }
    if let Err(msg) =
        usage::assert_quota(Some(&target.connection_id), &target_bucket, usage::QuotaAction::Copy, 0)
            .await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }

    match s3::copy_object_with_options(
        &target,
        &bucket,
        source_key,
        &target_bucket,
        destination_key,
        if_none_match,
    )
    .await
    {
        Ok(()) => {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            crate::invalidation::content_changed();
            thumbnails::remove_key(&target.connection_id, &target_bucket, destination_key);
            if moved {
                match s3::delete_object(&target, &bucket, source_key).await {
                    Ok(()) => {
                        thumbnails::remove_key(&target.connection_id, &bucket, source_key);
                        local_spaces::relocate_remote_receipt(
                            &target.connection_id,
                            &bucket,
                            source_key,
                            &target.connection_id,
                            &target_bucket,
                            destination_key,
                            None,
                        );
                        preserve_parent_folders(&target, &bucket, &[source_key.to_string()]).await;
                        return Json(json!({
                            "key": destination_key,
                            "bucket": target_bucket,
                            "moved": true,
                            "copied": true,
                            "items": [{
                                "from": source_key,
                                "to": destination_key,
                                "status": "moved",
                            }],
                        }))
                        .into_response();
                    }
                    Err(cause) => {
                        let message = format!(
                            "目标副本已创建（{target_bucket}/{destination_key}），但未能确认原文件是否已删除：{cause}。请核对两处列表后再操作，避免重复复制。"
                        );
                        return Json(json!({
                            "key": destination_key,
                            "bucket": target_bucket,
                            "moved": false,
                            "copied": true,
                            "sourceDeleteFailed": true,
                            "error": message,
                            "items": [{
                                "from": source_key,
                                "to": destination_key,
                                "status": "source_delete_failed",
                                "error": message,
                            }],
                        }))
                        .into_response();
                    }
                }
            }
            Json(json!({
                "key": destination_key,
                "bucket": target_bucket,
                "moved": false,
                "copied": true,
                "items": [{
                    "from": source_key,
                    "to": destination_key,
                    "status": "copied",
                }],
            }))
            .into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn create_folder(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(prefix) = body
        .get("prefix")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return error(StatusCode::BAD_REQUEST, "请求体需要包含 prefix。");
    };
    let key = if prefix.ends_with('/') {
        prefix.to_string()
    } else {
        format!("{prefix}/")
    };
    if let Err(msg) =
        usage::assert_quota(Some(&target.connection_id), &bucket, usage::QuotaAction::Upload, 0)
            .await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }

    match s3::create_folder(&target, &bucket, &key).await {
        Ok(()) => {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            crate::invalidation::content_changed();
            Json(json!({ "key": key })).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}


async fn connection_usage(
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let refresh = params.get("refresh").map(|value| value == "1").unwrap_or(false);
    let bucket = params.get("bucket").map(String::as_str).unwrap_or("");
    match usage::for_connection(&id, bucket, refresh).await {
        Ok(mut payload) => {
            crate::usage_overlay::apply_usage_payload(&id, &mut payload);
            Json(payload).into_response()
        }
        Err(usage::UsageError::NotFound) => error(StatusCode::NOT_FOUND, "连接不存在。"),
        Err(usage::UsageError::Upstream(cause)) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}


async fn upload_preview(
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let bucket = body.get("bucket").and_then(Value::as_str).unwrap_or("");
    let expected_bytes = body
        .get("expectedBytes")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let claims: Vec<usage::UploadClaim> = body
        .get("claims")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let key = item.get("key")?.as_str()?;
                    if key.is_empty() {
                        return None;
                    }
                    Some(usage::UploadClaim {
                        key: key.to_string(),
                        upload_id: item
                            .get("uploadId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    if claims.len() > 1000 {
        return error(StatusCode::BAD_REQUEST, "claims 不能超过 1000 项。");
    }
    match usage::upload_preview(&id, bucket, expected_bytes, &claims).await {
        Ok(payload) => Json(payload).into_response(),
        Err(cause) => error(StatusCode::NOT_FOUND, &cause),
    }
}

async fn complete_single_upload(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let key = match body_str(&body, "key") {
        Ok(key) => key.to_string(),
        Err(response) => return response,
    };
    usage::complete_single_upload(Some(&target.connection_id), &bucket, &key);
    crate::invalidation::content_changed();
    Json(json!({ "ok": true })).into_response()
}

async fn release_single_upload(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let key = match body_str(&body, "key") {
        Ok(key) => key.to_string(),
        Err(response) => return response,
    };
    let released = usage::release_single_upload(Some(&target.connection_id), &bucket, &key);
    Json(json!({ "ok": true, "released": released })).into_response()
}

async fn connection_metrics(
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let range = metrics::parse_range(params.get("range").map(String::as_str));
    let bucket = params.get("bucket").map(String::as_str).unwrap_or("");
    let refresh = params.get("refresh").map(|value| value == "1").unwrap_or(false);

    match metrics::for_connection(&id, range, bucket, refresh).await {
        Ok(payload) => Json(payload).into_response(),
        Err(cause) if cause.contains("Analytics Token") => error(StatusCode::BAD_REQUEST, &cause),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn activity_list(
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let limit = params
        .get("limit")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(20);
    let events = activity::list(
        limit,
        params.get("connection").map(String::as_str),
        params.get("bucket").map(String::as_str),
        params.get("type").map(String::as_str),
    );
    Json(json!({ "events": events })).into_response()
}

async fn activity_record(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    match activity::record(&body) {
        Some(event) => Json(json!({ "event": event })).into_response(),
        None => error(StatusCode::BAD_REQUEST, "活动数据不合法。"),
    }
}

async fn overview_page(
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let refresh = params.get("refresh").map(|value| value == "1").unwrap_or(false);
    Json(overview::fetch(refresh).await).into_response()
}

/// Best-effort external freshness hook: the window was reloaded or returned to
/// the foreground, so stop serving snapshots produced before that moment. The
/// frontend will re-list buckets and bump its own revision afterwards.
async fn workspace_revalidate(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    crate::invalidation::structural_changed();
    Json(json!({ "ok": true })).into_response()
}

async fn preferences(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    Json(json!({ "preferences": vault::quota_policy() })).into_response()
}

async fn update_preferences(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    match vault::update_quota_policy(&body) {
        Ok(policy) => Json(json!({ "preferences": policy })).into_response(),
        Err(cause) => vault_error(cause),
    }
}

async fn list_connections(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    Json(json!({ "connections": vault::list_connections() })).into_response()
}

fn extract_account_id_from_body(body: &Value, fallback_id: Option<&str>) -> Option<String> {
    if let Some(acct) = body
        .get("accountId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.len() == 32 && s.chars().all(|c| c.is_ascii_hexdigit()))
    {
        return Some(acct.to_string());
    }
    if let Some(ep) = body.get("endpoint").and_then(Value::as_str).map(str::trim) {
        if ep.len() == 32 && ep.chars().all(|c| c.is_ascii_hexdigit()) {
            return Some(ep.to_string());
        }
        if let Some(host) = host_of(ep) {
            if let Some(prefix) = host.strip_suffix(".r2.cloudflarestorage.com") {
                if prefix.len() == 32 && prefix.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Some(prefix.to_string());
                }
            }
        }
    }
    if let Some(id) = fallback_id {
        if let Some(meta) = vault::connection_meta(Some(id)) {
            if meta.account_key.len() == 32
                && meta.account_key.chars().all(|c| c.is_ascii_hexdigit())
            {
                return Some(meta.account_key);
            }
        }
    }
    None
}

async fn maybe_derive_s3_credentials(
    body: &mut Value,
    fallback_id: Option<&str>,
    derive_when_keys_missing: bool,
) -> Result<bool, String> {
    let derive_requested = body
        .get("deriveS3FromToken")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let has_manual_keys = body
        .get("accessKeyId")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(|s| !s.is_empty())
        .unwrap_or(false)
        || body
            .get("secretAccessKey")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(|s| !s.is_empty())
            .unwrap_or(false);

    if !(derive_requested || (derive_when_keys_missing && !has_manual_keys)) {
        return Ok(false);
    }

    let Some(token) = body
        .get("analyticsToken")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
    else {
        return if derive_requested {
            Err("请填写 Cloudflare API Token 以自动派生 S3 凭据。".to_string())
        } else {
            Ok(false)
        };
    };

    let account_id = extract_account_id_from_body(body, fallback_id);
    let derived = cloudflare::derive_s3_from_token(&token, account_id.as_deref()).await?;
    if let Some(obj) = body.as_object_mut() {
        obj.insert("accessKeyId".into(), json!(derived.access_key_id));
        obj.insert("secretAccessKey".into(), json!(derived.secret_access_key));
    }
    Ok(true)
}

/// Brand-new Cloudflare API Tokens can take 1–3 seconds to propagate to R2's S3 edge.
/// Probe briefly with short backoff right after saving derived credentials so the
/// immediate bucket list / overview refresh succeeds on the first try.
async fn wait_for_derived_s3_propagation(connection_id: &str) {
    let Some(target) = vault::target(Some(connection_id)) else {
        return;
    };
    for delay_ms in [0u64, 600, 1000, 1500, 2000] {
        if delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        }
        match s3::list_buckets(&target).await {
            Ok(_) => return,
            Err(cause) if cause.contains("401") || cause.contains("403") => continue,
            Err(_) => return,
        }
    }
}

async fn create_connection(headers: HeaderMap, Json(mut body): Json<Value>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let derived = match maybe_derive_s3_credentials(&mut body, None, true).await {
        Ok(derived) => derived,
        Err(msg) => return error(StatusCode::BAD_REQUEST, &msg),
    };
    match vault::add_connection(&body) {
        Ok(connection) => {
            if derived {
                if let Some(id) = connection.get("id").and_then(Value::as_str) {
                    wait_for_derived_s3_propagation(id).await;
                }
            }
            crate::invalidation::structural_changed();
            (
                StatusCode::CREATED,
                Json(json!({ "connection": connection })),
            )
                .into_response()
        }
        Err(cause) => vault_error(cause),
    }
}

async fn update_connection(
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(mut body): Json<Value>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let derived = match maybe_derive_s3_credentials(&mut body, Some(&id), false).await {
        Ok(derived) => derived,
        Err(msg) => return error(StatusCode::BAD_REQUEST, &msg),
    };
    match vault::update_connection(&id, &body) {
        Ok(connection) => {
            crate::invalidation::structural_changed();
            if body.get("endpoint").is_some() {
                thumbnails::remove_connection(&id);
            }
            if derived {
                wait_for_derived_s3_propagation(&id).await;
            }
            Json(json!({ "connection": connection })).into_response()
        }
        Err(cause) => vault_error(cause),
    }
}

async fn delete_connection(Path(id): Path<String>, headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    match vault::delete_connection(&id) {
        Ok(()) => {
            crate::invalidation::structural_changed();
            thumbnails::remove_connection(&id);
            Json(json!({ "ok": true })).into_response()
        }
        Err(cause) => vault_error(cause),
    }
}

async fn test_connection(Path(id): Path<String>, headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let Some(target) = vault::target(Some(&id)) else {
        return error(StatusCode::UNAUTHORIZED, "Vault 未解锁。");
    };
    match s3::list_buckets(&target).await {
        Ok(list) => Json(json!({ "ok": true, "buckets": bucket_values(&list) })).into_response(),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn buckets(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let conn = connection_id(&headers);
    let Some(target) = vault::target(conn.as_deref()) else {
        return error(StatusCode::UNAUTHORIZED, "Vault 未解锁。");
    };
    match s3::list_buckets(&target).await {
        Ok(list) => {
            usage::record_operation(conn.as_deref(), 'A', 1);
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
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let prefix = params.get("prefix").cloned().unwrap_or_default();
    if prefix.len() > 1024 {
        return error(StatusCode::BAD_REQUEST, "prefix 不能超过 1024 字节。");
    }
    let token = params.get("token").filter(|value| !value.is_empty()).map(String::as_str);
    if let Err(msg) =
        usage::assert_quota(Some(&target.connection_id), &bucket, usage::QuotaAction::List, 0)
            .await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }

    match s3::list_objects(&target, &bucket, &prefix, token).await {
        Ok(listing) => {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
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
                .filter(|file| {
                    !file.key.is_empty()
                        && file.key != prefix
                        && !file.key.ends_with('/')
                })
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
            if token.is_none() && listing.next_token.is_none() {
                let mut live_files: HashMap<String, String> = HashMap::new();
                for file in listing
                    .files
                    .iter()
                    .filter(|file| {
                        !file.key.is_empty()
                            && file.key != prefix
                            && !file.key.ends_with('/')
                    })
                {
                    let version = file
                        .etag
                        .clone()
                        .unwrap_or_else(|| format!("{}:{}", file.last_modified, file.size));
                    live_files.insert(file.key.clone(), version);
                }
                let live_folders: HashSet<String> = listing
                    .folders
                    .iter()
                    .cloned()
                    .collect();
                thumbnails::reconcile_listing(
                    &target.connection_id,
                    &bucket,
                    &prefix,
                    &live_files,
                    &live_folders,
                );
            }
            let mut body = json!({ "prefix": prefix, "folders": folders, "files": files });
            if let Some(token) = listing.next_token {
                body["nextToken"] = json!(token);
            }
            Json(body).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}


/// S3 reports a missing multipart upload as NoSuchUpload. Aborting twice maps
/// to the same user-visible result as aborting once.
fn upload_already_gone(cause: &str) -> bool {
    cause.contains("NoSuchUpload")
}

fn body_str<'a>(body: &'a Value, name: &str) -> Result<&'a str, Response> {
    body.get(name)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, &format!("缺少 {name}。")))
}

async fn multipart_create(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let key = match body_str(&body, "key") {
        Ok(key) => key.to_string(),
        Err(response) => return response,
    };
    let content_type = body
        .get("contentType")
        .and_then(Value::as_str)
        .unwrap_or("application/octet-stream");
    if let Err(msg) = usage::assert_quota(
        Some(&target.connection_id),
        &bucket,
        usage::QuotaAction::Upload,
        read_size(&body),
    )
    .await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }

    match s3::create_multipart(&target, &bucket, &key, content_type).await {
        Ok(upload_id) => {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            Json(json!({
                "uploadId": upload_id,
                "key": key,
                "contentType": content_type,
            }))
            .into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn multipart_part_url(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let key = match body_str(&body, "key") {
        Ok(key) => key.to_string(),
        Err(response) => return response,
    };
    let upload_id = match body_str(&body, "uploadId") {
        Ok(value) => value.to_string(),
        Err(response) => return response,
    };
    let part_number = body
        .get("partNumber")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if !(1..=10_000).contains(&part_number) {
        return error(StatusCode::BAD_REQUEST, "partNumber 必须在 1 到 10000 之间。");
    }
    let part_size = match read_required_size(&body) {
        Ok(size) => size,
        Err(response) => return response,
    };
    if part_size > 5 * 1024 * 1024 * 1024 {
        return error(StatusCode::BAD_REQUEST, "单个分片不能超过 5 GB。");
    }
    let grant = match usage::reserve_part(
        Some(&target.connection_id),
        &bucket,
        &key,
        &upload_id,
        part_number as u32,
        part_size,
    )
    .await
    {
        Ok(grant) => grant,
        Err(msg) => return error(StatusCode::FORBIDDEN, &msg),
    };

    match s3::presign_part(&target, &bucket, &key, &upload_id, part_number as u32, Some(part_size)) {
        Ok(url) => {
            // Every successful signing is a real UploadPart request, even when
            // this is a retry of an already-reserved part.
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            Json(json!({
                "url": url,
                "partNumber": part_number,
                "expiresIn": 3600,
            }))
            .into_response()
        }
        Err(cause) => {
            usage::release_reservation(&grant);
            error(StatusCode::BAD_REQUEST, &cause)
        }
    }
}

async fn multipart_complete(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let key = match body_str(&body, "key") {
        Ok(key) => key.to_string(),
        Err(response) => return response,
    };
    let upload_id = match body_str(&body, "uploadId") {
        Ok(value) => value.to_string(),
        Err(response) => return response,
    };
    let parts: Vec<(u32, String)> = body
        .get("parts")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    Some((
                        item.get("partNumber")?.as_u64()? as u32,
                        item.get("etag")?.as_str()?.to_string(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    if parts.is_empty() {
        return error(StatusCode::BAD_REQUEST, "parts 不能为空。");
    }
    if let Err(msg) = usage::assert_quota(
        Some(&target.connection_id),
        &bucket,
        usage::QuotaAction::Upload,
        0,
    )
    .await
    {
        return error(StatusCode::FORBIDDEN, &msg);
    }

    match after_multipart_confirmed(
        s3::complete_multipart(&target, &bucket, &key, &upload_id, &parts).await,
        |_etag| {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            usage::complete_multipart_upload(Some(&target.connection_id), &bucket, &upload_id);
            thumbnails::remove_key(&target.connection_id, &bucket, &key);
            crate::invalidation::content_changed();
        },
    ) {
        Ok(etag) => Json(json!({ "key": key, "etag": etag })).into_response(),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

/// Completion bookkeeping (operation count, pending usage increment and
/// thumbnail invalidation) must only happen after the S3 completion response
/// has been parsed and confirmed. Returning the confirmation result keeps the
/// failure path from clearing resume information on the client.
fn after_multipart_confirmed(
    outcome: Result<String, String>,
    on_confirmed: impl FnOnce(&str),
) -> Result<String, String> {
    match outcome {
        Ok(etag) => {
            on_confirmed(&etag);
            Ok(etag)
        }
        Err(cause) => Err(cause),
    }
}

async fn multipart_abort(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let key = match body_str(&body, "key") {
        Ok(key) => key.to_string(),
        Err(response) => return response,
    };
    let upload_id = match body_str(&body, "uploadId") {
        Ok(value) => value.to_string(),
        Err(response) => return response,
    };

    match s3::abort_multipart(&target, &bucket, &key, &upload_id).await {
        Ok(()) => {
            usage::abort_multipart_upload(Some(&target.connection_id), &upload_id);
            Json(json!({ "aborted": true })).into_response()
        }
        Err(cause) if upload_already_gone(&cause) => {
            // A repeated abort is idempotent: the upload is already gone.
            usage::abort_multipart_upload(Some(&target.connection_id), &upload_id);
            Json(json!({ "aborted": true })).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn multipart_parts(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let (Some(key), Some(upload_id)) = (params.get("key"), params.get("uploadId")) else {
        return error(StatusCode::BAD_REQUEST, "缺少 key 或 uploadId。");
    };

    match s3::list_parts(&target, &bucket, key, upload_id).await {
        Ok(parts) => {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            Json(json!({
                "parts": parts
                    .iter()
                    .map(|part| {
                        let mut map = serde_json::Map::new();
                        map.insert("partNumber".into(), json!(part.part_number));
                        map.insert("size".into(), json!(part.size));
                        if let Some(etag) = &part.etag {
                            map.insert("etag".into(), json!(etag));
                        }
                        Value::Object(map)
                    })
                    .collect::<Vec<_>>(),
            }))
            .into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn delete_object(
    Path(bucket): Path<String>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    let Some(key) = params.get("key").filter(|value| !value.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 key。");
    };

    match s3::delete_object(&target, &bucket, key).await {
        Ok(()) => {
            thumbnails::remove_key(&target.connection_id, &bucket, key);
            local_spaces::remove_remote_receipt(&target.connection_id, &bucket, key);
            preserve_parent_folders(&target, &bucket, &[key.to_string()]).await;
            crate::invalidation::content_changed();
            Json(json!({ "deleted": true })).into_response()
        }
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}


const BUCKET_NAME_MAX: usize = 63;

fn valid_bucket_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.len() < 3 || bytes.len() > BUCKET_NAME_MAX {
        return false;
    }
    let alnum = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    if !alnum(bytes[0]) || !alnum(bytes[bytes.len() - 1]) {
        return false;
    }
    bytes
        .iter()
        .all(|byte| alnum(*byte) || *byte == b'.' || *byte == b'-')
}

async fn auth_status(headers: HeaderMap) -> Response {
    let vault = vault::status();
    let initialized = vault.get("initialized").and_then(Value::as_bool).unwrap_or(false);
    let unlocked = vault.get("unlocked").and_then(Value::as_bool).unwrap_or(false);
    let authenticated = initialized
        && unlocked
        && session_from_headers(&headers)
            .map(|token| session::verify_token(&config().session_secret, &token))
            .unwrap_or(false);
    Json(json!({
        "required": initialized,
        "authenticated": authenticated,
        "vault": vault,
    }))
    .into_response()
}

async fn app_config(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    let requested = connection_id(&headers);
    let connections = vault::list_connections();
    let connection = match requested {
        Some(id) => connections
            .iter()
            .find(|item| item.get("id").and_then(Value::as_str) == Some(id.as_str())),
        None => connections.first(),
    };
    match connection {
        Some(connection) => Json(json!({
            "configured": true,
            "endpoint": connection.get("endpoint"),
            "region": connection.get("region"),
            "accountId": connection.get("accountId"),
            "bucket": connection.get("bucket"),
            "missing": [],
        }))
        .into_response(),
        None => Json(json!({
            "configured": false,
            "endpoint": null,
            "region": "auto",
            "accountId": null,
            "bucket": null,
            "missing": ["connection"],
        }))
        .into_response(),
    }
}

async fn create_bucket(headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let target = match resolve_target(&headers, None, None) {
        Ok(target) => target,
        Err(response) => return response,
    };
    if target.bucket.is_some() {
        return error(
            StatusCode::BAD_REQUEST,
            "这个连接限定在一个桶，不能创建新桶。先去掉连接里的 Bucket 限制。",
        );
    }
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .map(|value| value.trim().to_lowercase())
        .unwrap_or_default();
    if !valid_bucket_name(&name) {
        return error(
            StatusCode::BAD_REQUEST,
            "桶名需为 3-63 位小写字母、数字或连字符，且不能以连字符开头或结尾。",
        );
    }
    match s3::create_bucket(&target, &name).await {
        Ok(()) => {
            usage::record_operation(Some(&target.connection_id), 'A', 1);
            crate::invalidation::structural_changed();
            Json(json!({ "ok": true, "name": name })).into_response()
        }
        Err(cause) if is_access_denied(&cause) => error(
            StatusCode::FORBIDDEN,
            "这个连接没有创建存储桶的权限（需要 R2 Admin Read & Write 权限）。",
        ),
        Err(cause) => error(StatusCode::BAD_GATEWAY, &cause),
    }
}

async fn delete_bucket(Path(bucket): Path<String>, headers: HeaderMap) -> Response {
    let target = match resolve_target(&headers, None, Some(&bucket)) {
        Ok(target) => target,
        Err(response) => return response,
    };
    match s3::delete_bucket(&target, &bucket).await {
        Ok(()) => {
            thumbnails::remove_bucket(&target.connection_id, &bucket);
            vault::cleanup_bucket_metadata(&target.connection_id, &bucket);
            crate::invalidation::structural_changed();
            Json(json!({ "ok": true })).into_response()
        }
        Err(cause) => {
            if cause.contains("403") {
                error(StatusCode::FORBIDDEN, "这个连接没有删除存储桶的权限。")
            } else if cause.to_lowercase().contains("not empty")
                || cause.contains("BucketNotEmpty")
            {
                error(StatusCode::CONFLICT, "存储桶不是空的，先删除里面的对象。")
            } else {
                error(StatusCode::BAD_GATEWAY, &cause)
            }
        }
    }
}

async fn vault_lock() -> Response {
    vault::lock();
    crate::invalidation::session_reset();
    quick_upload::clear_history();
    notify_vault_state(false);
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
        &cause.message(),
    )
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

static RUNTIME_HANDLE: OnceLock<tokio::runtime::Handle> = OnceLock::new();
static WINDOW_ACTION: OnceLock<std::sync::Arc<dyn Fn(&str, &Value) + Send + Sync>> =
    OnceLock::new();
static UPLOAD_NOTIFY: OnceLock<std::sync::Arc<dyn Fn(&quick_upload::QuickUploadResult) + Send + Sync>> = OnceLock::new();
static LOCAL_CAPTURE_NOTIFY: OnceLock<std::sync::Arc<dyn Fn(&local_spaces::SavedLocalAsset) + Send + Sync>> = OnceLock::new();
static VAULT_STATE_NOTIFY: OnceLock<std::sync::Arc<dyn Fn(bool) + Send + Sync>> = OnceLock::new();
static DESKTOP_SYNC_SECRET: OnceLock<String> = OnceLock::new();

pub fn desktop_sync_token() -> String {
    DESKTOP_SYNC_SECRET.get_or_init(|| random_hex(32)).clone()
}

fn notify_vault_state(unlocked: bool) {
    if let Some(cb) = VAULT_STATE_NOTIFY.get() {
        cb(unlocked);
    }
}

pub fn set_window_action_handler(
    handler: std::sync::Arc<dyn Fn(&str, &Value) + Send + Sync>,
) {
    let _ = WINDOW_ACTION.set(handler);
}

pub fn set_upload_notify_handler(
    handler: std::sync::Arc<dyn Fn(&quick_upload::QuickUploadResult) + Send + Sync>,
) {
    let _ = UPLOAD_NOTIFY.set(handler);
}

pub fn set_local_capture_notify_handler(
    handler: std::sync::Arc<dyn Fn(&local_spaces::SavedLocalAsset) + Send + Sync>,
) {
    let _ = LOCAL_CAPTURE_NOTIFY.set(handler);
}

pub fn set_vault_state_handler(handler: std::sync::Arc<dyn Fn(bool) + Send + Sync>) {
    let _ = VAULT_STATE_NOTIFY.set(handler);
}

pub fn spawn_background<F>(fut: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if let Some(handle) = RUNTIME_HANDLE.get() {
        handle.spawn(fut);
    }
}

/// Run the API on its own thread. The Tauri event loop owns the main thread.
/// Binds the local API and returns the port it got. A second instance (or a
/// leftover test server) must not crash the app, so the neighbouring ports are
/// tried in order and the window is pointed at whichever one was free.
pub fn spawn() -> u16 {
    let mut last_error = None;

    for offset in 0..PORT_ATTEMPTS {
        let port = API_PORT + offset;
        match std::net::TcpListener::bind(("127.0.0.1", port)) {
            Ok(listener) => {
                capture::set_port(port);
                let _ = listener.set_nonblocking(true);
                std::thread::spawn(move || {
                    let runtime = tokio::runtime::Runtime::new().expect("tokio runtime");
                    let _ = RUNTIME_HANDLE.set(runtime.handle().clone());
                    runtime.block_on(async {
                        let listener =
                            tokio::net::TcpListener::from_std(listener).expect("local API listener");
                        if let Err(cause) = axum::serve(listener, router()).await {
                            eprintln!("LinkR2: local API stopped: {cause}");
                        }
                    });
                });
                return port;
            }
            Err(error) => last_error = Some(error),
        }
    }

    eprintln!(
        "LinkR2: could not bind a local port {}–{}: {:?}",
        API_PORT,
        API_PORT + PORT_ATTEMPTS - 1,
        last_error
    );
    std::process::exit(1);
}

/// Exposed for the standalone binary; keeps the header parsing helper honest.
pub fn session_from_headers(headers: &HeaderMap) -> Option<String> {
    let header = headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())?;
    session::read_cookie(Some(header)).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::{
        after_multipart_confirmed, is_allowed_origin, is_loopback_host, parent_prefix_of,
        resolve_connection_id, upload_already_gone, AttemptWindow,
    };
    use std::time::{Duration, Instant};

    #[test]
    fn unlock_window_throttles_failures_and_drains_over_time() {
        let mut window = AttemptWindow::new(Duration::from_secs(300), 3);
        let start = Instant::now();

        for offset in 0..3 {
            let at = start + Duration::from_secs(offset);
            assert!(window.allow(at), "attempt {offset} should be allowed");
            window.record_failure(at);
        }

        // Budget exhausted: the fourth attempt is rejected without consuming
        // more budget (a rejected call must not extend the lockout).
        assert!(!window.allow(start + Duration::from_secs(4)));

        // Oldest attempts age out of the sliding window one by one.
        assert!(window.allow(start + Duration::from_secs(301)));

        // A successful unlock clears the budget entirely.
        window.reset();
        assert!(window.allow(start + Duration::from_secs(302)));
    }

    #[test]
    fn resolves_parent_prefix_for_files_and_folders() {
        assert_eq!(parent_prefix_of("file.png"), None);
        assert_eq!(parent_prefix_of("a/"), None);
        assert_eq!(parent_prefix_of("a/file.png"), Some("a/".to_string()));
        assert_eq!(parent_prefix_of("a/b/"), Some("a/".to_string()));
        assert_eq!(parent_prefix_of("a/b/file.png"), Some("a/b/".to_string()));
        assert_eq!(parent_prefix_of("a/b/c/"), Some("a/b/".to_string()));
    }

    #[test]
    fn repeated_abort_maps_missing_upload_to_success() {
        assert!(upload_already_gone("S3 404 (NoSuchUpload): The specified upload does not exist."));
        assert!(upload_already_gone("NoSuchUpload"));
        assert!(!upload_already_gone("S3 500 (InternalError)"));
    }

    #[test]
    fn validates_loopback_hosts_and_origins() {
        assert!(is_loopback_host("127.0.0.1:8788"));
        assert!(is_loopback_host("localhost:5174"));
        assert!(is_loopback_host("[::1]:8788"));
        assert!(!is_loopback_host("evil.com:8788"));
        assert!(!is_loopback_host("127.0.0.1.evil.com"));
        assert!(!is_loopback_host(""));

        assert!(is_allowed_origin("http://127.0.0.1:8788"));
        assert!(is_allowed_origin("http://localhost:5174"));
        assert!(is_allowed_origin("tauri://localhost"));
        assert!(!is_allowed_origin("https://evil.com"));
        assert!(!is_allowed_origin("null"));
    }

    #[test]
    fn rejects_mismatched_header_and_query_connection_ids() {
        assert_eq!(resolve_connection_id(Some("c1"), None), Ok(Some("c1".into())));
        assert_eq!(resolve_connection_id(None, Some("c2")), Ok(Some("c2".into())));
        assert_eq!(resolve_connection_id(Some("c1"), Some("c1")), Ok(Some("c1".into())));
        assert_eq!(resolve_connection_id(None, None), Ok(None));
        assert!(resolve_connection_id(Some("c1"), Some("c2")).is_err());
    }

    #[test]
    fn multipart_completion_bookkeeping_runs_only_after_confirmation() {
        let mut recorded = 0;
        let failed = after_multipart_confirmed(
            Err("无法确认分片上传是否完成：S3 返回了 Error".to_string()),
            |_| recorded += 1,
        );
        assert!(failed.is_err());
        assert_eq!(recorded, 0, "unconfirmed completion must not be counted");

        let confirmed = after_multipart_confirmed(Ok("final-etag".to_string()), |etag| {
            assert_eq!(etag, "final-etag");
            recorded += 1;
        });
        assert_eq!(confirmed, Ok("final-etag".to_string()));
        assert_eq!(recorded, 1);
    }
}
