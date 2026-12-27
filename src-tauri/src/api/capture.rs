//! Persistent, local-only browser capture grant. No desktop cookie or R2
//! credentials are shared with Chrome. Only the explicit `/api/capture/*` POST
//! routes opt into this guard.
use super::{
    authorized, error, local_spaces, quick_upload, random_hex, s3, vault, API_PORT,
    LOCAL_CAPTURE_NOTIFY, UPLOAD_NOTIFY,
};
use axum::body::Bytes;
use axum::extract::{Query, Request};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const STATUS_PATH: &str = "/api/capture/status";
const TARGETS_PATH: &str = "/api/capture/targets";
const FOLDERS_PATH: &str = "/api/capture/folders";
const IMAGE_PATH: &str = "/api/capture/image";

static PORT: OnceLock<u16> = OnceLock::new();
static PAIRING_LOCK: Mutex<()> = Mutex::new(());

pub(super) fn set_port(port: u16) {
    let _ = PORT.set(port);
}

pub(super) fn is_capture_path(path: &str) -> bool {
    matches!(path, STATUS_PATH | TARGETS_PATH | FOLDERS_PATH | IMAGE_PATH)
}

fn set_cors(response: &mut Response, origin: &str) {
    if let Ok(value) = axum::http::HeaderValue::from_str(origin) {
        response
            .headers_mut()
            .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
    }
    response.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        axum::http::HeaderValue::from_static("Authorization, Content-Type"),
    );
    response.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        axum::http::HeaderValue::from_static("POST, OPTIONS"),
    );
    response
        .headers_mut()
        .insert(header::VARY, axum::http::HeaderValue::from_static("Origin"));
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
}

pub(super) fn with_cors(request: &Request, mut response: Response) -> Response {
    with_cors_origin(extension_origin(request.headers()), &mut response);
    response
}

pub(super) fn with_cors_origin(origin: Option<&str>, response: &mut Response) {
    if let Some(origin) = origin {
        set_cors(response, origin);
    }
}

pub(super) fn cors_origin(request: &Request) -> Option<String> {
    extension_origin(request.headers()).map(str::to_owned)
}

pub(super) fn preflight(request: &Request) -> Response {
    let Some(origin) = extension_origin(request.headers()) else {
        return error(StatusCode::FORBIDDEN, "仅允许 Chrome 插件请求。");
    };
    let mut response = Response::new(axum::body::Body::empty());
    *response.status_mut() = StatusCode::NO_CONTENT;
    set_cors(&mut response, origin);
    response
}

pub(super) async fn pair(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let cfg = vault::quick_upload_config_typed();
    if !cfg.enabled {
        return error(StatusCode::BAD_REQUEST, "请先启用快捷图床。");
    }
    if vault::list_connections().is_empty() && vault::list_local_spaces().is_empty() {
        return error(
            StatusCode::BAD_REQUEST,
            "请先在 LinkR2 中添加至少一个 R2 连接或本地灵感文件夹。",
        );
    }
    let token = random_hex(32);
    let port = PORT.get().copied().unwrap_or(API_PORT);
    let code = format!("{port}:{token}");
    let _guard = PAIRING_LOCK.lock().expect("capture pairing lock");
    if !vault::is_unlocked() {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    if vault::set_capture_pairing(token).is_err() {
        return error(StatusCode::INTERNAL_SERVER_ERROR, "无法保存插件配对信息。");
    }
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({ "code": code })),
    )
        .into_response()
}

pub(super) async fn revoke(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let _guard = PAIRING_LOCK.lock().expect("capture pairing lock");
    match vault::clear_capture_pairing() {
        Ok(()) => Json(json!({"ok": true})).into_response(),
        Err(cause) => super::vault_error(cause),
    }
}

fn extension_origin(headers: &HeaderMap) -> Option<&str> {
    let origin = headers.get(header::ORIGIN)?.to_str().ok()?;
    let id = origin.strip_prefix("chrome-extension://")?;
    (id.len() == 32 && id.bytes().all(|byte| matches!(byte, b'a'..=b'p'))).then_some(origin)
}

enum AuthVerdict {
    Allowed,
    Locked,
    Invalid,
}

fn verify_headers(headers: &HeaderMap) -> AuthVerdict {
    let Some(origin) = extension_origin(headers) else {
        return AuthVerdict::Invalid;
    };
    let Some(token) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
    else {
        return AuthVerdict::Invalid;
    };
    let _guard = match PAIRING_LOCK.lock() {
        Ok(g) => g,
        Err(_) => return AuthVerdict::Invalid,
    };
    let Some(pairing) = vault::capture_pairing() else {
        return AuthVerdict::Invalid;
    };
    if !pairing.matches(token) {
        return AuthVerdict::Invalid;
    }
    if let Some(bound) = pairing.origin.as_deref() {
        if bound != origin {
            return AuthVerdict::Invalid;
        }
    }
    if !vault::is_unlocked() {
        return AuthVerdict::Locked;
    }
    if pairing.origin.is_some() {
        return AuthVerdict::Allowed;
    }
    match vault::bind_capture_origin(token, origin) {
        Ok(true) => AuthVerdict::Allowed,
        _ => AuthVerdict::Invalid,
    }
}

fn expired() -> Response {
    error(
        StatusCode::UNAUTHORIZED,
        "配对码无效或已撤销，请在 LinkR2 快捷图床中重新配对。",
    )
}

fn locked() -> Response {
    (
        StatusCode::LOCKED,
        Json(json!({
            "error": "LinkR2 已锁定，请先解锁桌面应用。",
            "locked": true
        })),
    )
        .into_response()
}

pub(super) fn authorize(request: &Request) -> Result<(), Response> {
    if request.method() != Method::POST || extension_origin(request.headers()).is_none() {
        return Err(error(StatusCode::FORBIDDEN, "仅允许 Chrome 插件请求。"));
    }
    match verify_headers(request.headers()) {
        AuthVerdict::Allowed => Ok(()),
        AuthVerdict::Locked => Err(locked()),
        AuthVerdict::Invalid => Err(expired()),
    }
}

fn default_target_or_first() -> quick_upload::QuickUploadTarget {
    if let Ok(target) = quick_upload::capture_target() {
        return target;
    }
    let cfg = vault::quick_upload_config_typed();
    let first_conn = vault::list_connections().into_iter().next();
    let fallback_conn_id = first_conn
        .as_ref()
        .and_then(|c| c.get("id").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();
    let fallback_bucket = first_conn
        .as_ref()
        .and_then(|c| c.get("bucket").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();
    quick_upload::QuickUploadTarget {
        connection_id: if cfg.connection_id.is_empty() {
            fallback_conn_id
        } else {
            cfg.connection_id
        },
        bucket: if cfg.bucket.is_empty() {
            fallback_bucket
        } else {
            cfg.bucket
        },
        directory: cfg.prefix,
    }
}

pub(super) async fn status(headers: HeaderMap) -> Response {
    match verify_headers(&headers) {
        AuthVerdict::Allowed => {}
        AuthVerdict::Locked => return locked(),
        AuthVerdict::Invalid => return expired(),
    }
    let target = default_target_or_first();
    let fonts = vault::font_preferences();
    Json(json!({
        "bucket": target.bucket,
        "directory": target.directory,
        "fonts": fonts,
    }))
    .into_response()
}

pub(super) async fn targets(headers: HeaderMap) -> Response {
    match verify_headers(&headers) {
        AuthVerdict::Allowed => {}
        AuthVerdict::Locked => return locked(),
        AuthVerdict::Invalid => return expired(),
    }
    let default_target = default_target_or_first();
    let connections_raw = vault::list_connections();
    let mut handles = Vec::with_capacity(connections_raw.len());

    for conn in connections_raw {
        let id = conn
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let name = conn
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("R2")
            .to_string();
        let pinned = conn
            .get("bucket")
            .and_then(Value::as_str)
            .map(str::to_string);
        let default_bucket_hint = (id == default_target.connection_id && !default_target.bucket.is_empty())
            .then(|| default_target.bucket.clone());

        handles.push(tokio::spawn(async move {
            let aliases = vault::connection_bucket_aliases(&id);
            let mut bucket_names: Vec<String> = Vec::new();
            if let Some(pinned_name) = pinned.clone() {
                bucket_names.push(pinned_name);
            } else if let Some(target) = vault::target(Some(&id)) {
                match tokio::time::timeout(Duration::from_secs(6), s3::list_buckets(&target)).await
                {
                    Ok(Ok(list)) => {
                        bucket_names = list.into_iter().map(|b| b.name).collect();
                    }
                    _ => {
                        if let Some(hint) = default_bucket_hint {
                            bucket_names.push(hint);
                        }
                    }
                }
            }
            bucket_names.sort();
            bucket_names.dedup();
            let buckets: Vec<Value> = bucket_names
                .into_iter()
                .map(|bucket_name| {
                    let alias = aliases.get(&bucket_name).cloned().unwrap_or_default();
                    let label = if alias.is_empty() {
                        bucket_name.clone()
                    } else {
                        alias
                    };
                    json!({ "name": bucket_name, "label": label })
                })
                .collect();
            json!({
                "id": id,
                "name": name,
                "pinnedBucket": pinned,
                "buckets": buckets
            })
        }));
    }

    let mut connections = Vec::with_capacity(handles.len());
    for handle in handles {
        if let Ok(item) = handle.await {
            connections.push(item);
        }
    }

    let default_connection_name = connections
        .iter()
        .find(|c| c.get("id").and_then(Value::as_str) == Some(default_target.connection_id.as_str()))
        .and_then(|c| c.get("name").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();

    let fonts = vault::font_preferences();
    let local_list: Vec<Value> = local_spaces::list_space_summaries()
        .into_iter()
        .map(|s| {
            json!({
                "id": s.id,
                "name": s.name,
                "exists": s.exists,
            })
        })
        .collect();
    Json(json!({
        "defaultTarget": {
            "connectionId": default_target.connection_id,
            "connectionName": default_connection_name,
            "bucket": default_target.bucket,
            "directory": default_target.directory,
        },
        "connections": connections,
        "localSpaces": local_list,
        "fonts": fonts,
    }))
    .into_response()
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct FoldersQuery {
    target_kind: String,
    space_id: String,
    connection_id: String,
    bucket: String,
    prefix: String,
}

pub(super) async fn folders(headers: HeaderMap, Json(body): Json<FoldersQuery>) -> Response {
    match verify_headers(&headers) {
        AuthVerdict::Allowed => {}
        AuthVerdict::Locked => return locked(),
        AuthVerdict::Invalid => return expired(),
    }
    if body.target_kind.eq_ignore_ascii_case("local") || !body.space_id.trim().is_empty() {
        let Some(space) = vault::find_local_space(body.space_id.trim()) else {
            return error(StatusCode::NOT_FOUND, "所选本地灵感文件夹不存在。");
        };
        return match local_spaces::list_subfolders(&space, &body.prefix) {
            Ok(folders) => Json(json!({ "folders": folders })).into_response(),
            Err(cause) => error(StatusCode::BAD_REQUEST, &cause),
        };
    }
    let bucket = body.bucket.trim();
    if bucket.is_empty() {
        return error(StatusCode::BAD_REQUEST, "请先选择存储桶。");
    }
    let conn_id = (!body.connection_id.trim().is_empty()).then_some(body.connection_id.trim());
    let Some(target) = vault::target(conn_id).or_else(|| vault::target(None)) else {
        return error(StatusCode::BAD_REQUEST, "找不到可用的 R2 连接。");
    };
    if let Some(pinned) = target.bucket.as_deref() {
        if pinned != bucket {
            return error(StatusCode::BAD_REQUEST, "所选连接无权访问该存储桶。");
        }
    }
    let normalized_prefix = {
        let trimmed = body.prefix.trim().trim_matches('/');
        if trimmed.is_empty() {
            String::new()
        } else {
            format!("{trimmed}/")
        }
    };
    match tokio::time::timeout(
        Duration::from_secs(6),
        s3::list_objects(&target, bucket, &normalized_prefix, None),
    )
    .await
    {
        Ok(Ok(listing)) => Json(json!({ "folders": listing.folders })).into_response(),
        Ok(Err(cause)) => error(StatusCode::BAD_REQUEST, &cause),
        Err(_) => error(StatusCode::GATEWAY_TIMEOUT, "读取目录超时。"),
    }
}

pub(super) async fn image(
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    // Recheck after receiving the body, in case the user revoked or locked.
    match verify_headers(&headers) {
        AuthVerdict::Allowed => {}
        AuthVerdict::Locked => return locked(),
        AuthVerdict::Invalid => return expired(),
    }
    let name = query.get("name").map(String::as_str).unwrap_or("image");
    let target_kind = query
        .get("targetKind")
        .map(String::as_str)
        .unwrap_or("")
        .trim();
    let space_id = query
        .get("spaceId")
        .map(String::as_str)
        .unwrap_or("")
        .trim();

    if target_kind.eq_ignore_ascii_case("local") || !space_id.is_empty() {
        let Some(space) = vault::find_local_space(space_id) else {
            return error(StatusCode::BAD_REQUEST, "找不到对应的本地灵感文件夹。");
        };
        let validated_name = match quick_upload::validate_capture_image(name, &body) {
            Ok(valid) => valid,
            Err(message) => return error(StatusCode::BAD_REQUEST, &message),
        };
        let subpath = query.get("directory").map(String::as_str).unwrap_or("");
        let page_url = query.get("pageUrl").cloned();
        let page_title = query.get("pageTitle").cloned();
        return match local_spaces::save_bytes_to_space(
            &space,
            subpath,
            &validated_name,
            &body,
            page_url,
            page_title,
        ) {
            Ok(saved) => {
                if let Some(cb) = LOCAL_CAPTURE_NOTIFY.get() {
                    cb(&saved);
                }
                Json(json!({
                    "savedLocal": true,
                    "spaceId": saved.space_id,
                    "spaceName": saved.space_name,
                    "key": saved.relative_path,
                    "url": "",
                    "isPresigned": false,
                    "formattedLink": "",
                    "bucket": "",
                }))
                .into_response()
            }
            Err(message) => error(StatusCode::BAD_REQUEST, &message),
        };
    }
    let has_override = query.contains_key("bucket")
        || query.contains_key("connectionId")
        || query.contains_key("directory");
    let target = if has_override {
        let fallback = default_target_or_first();
        quick_upload::QuickUploadTarget {
            connection_id: query
                .get("connectionId")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(fallback.connection_id),
            bucket: query
                .get("bucket")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(fallback.bucket),
            directory: query
                .get("directory")
                .map(|s| s.trim().to_string())
                .unwrap_or(fallback.directory),
        }
    } else {
        match quick_upload::capture_target() {
            Ok(target) => target,
            Err(message) => return error(StatusCode::BAD_REQUEST, &message),
        }
    };

    match quick_upload::upload_capture(name, body.to_vec(), target).await {
        Ok(result) => {
            if let Some(cb) = UPLOAD_NOTIFY.get() {
                cb(&result);
            }
            let item = &result.items[0];
            Json(json!({
                "key": item.key,
                "url": item.url,
                "isPresigned": item.is_presigned,
                "formattedLink": item.formatted_link,
                "bucket": item.bucket,
            }))
            .into_response()
        }
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}
