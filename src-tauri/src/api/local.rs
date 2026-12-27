//! Desktop HTTP routes for decoupled local inspiration spaces & Upload Receipts.

use std::collections::HashMap;
use tower_http::services::ServeFile;

use axum::body::Bytes;
use axum::extract::{Path, Query};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use super::{authorized, error, local_spaces, quick_upload, s3, thumbnails, vault, UPLOAD_NOTIFY};
use crate::desktop_native;

pub(super) async fn list_spaces(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let spaces = local_spaces::list_space_summaries();
    let default_root = local_spaces::default_inspiration_root()
        .to_string_lossy()
        .to_string();
    Json(json!({
        "spaces": spaces,
        "defaultRoot": default_root,
    }))
    .into_response()
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct CreateSpaceBody {
    mode: String,
    name: Option<String>,
    path: Option<String>,
    parent_path: Option<String>,
}

pub(super) async fn create_space(
    headers: HeaderMap,
    Json(body): Json<CreateSpaceBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let outcome = match body.mode.as_str() {
        "link" => local_spaces::link_existing_space(
            body.path.as_deref().unwrap_or(""),
            body.name.as_deref(),
        ),
        _ => local_spaces::create_new_space(
            body.name.as_deref().unwrap_or(""),
            body.parent_path.as_deref(),
        ),
    };
    match outcome {
        Ok(space) => Json(json!({ "space": space })).into_response(),
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct PickDirBody {
    title: Option<String>,
    default_dir: Option<String>,
}

pub(super) async fn pick_directory(
    headers: HeaderMap,
    Json(body): Json<PickDirBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let title = body
        .title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "选择要关联的本地文件夹".to_string());
    let default_dir = body.default_dir.filter(|s| !s.trim().is_empty());
    let picked = tokio::task::spawn_blocking(move || {
        desktop_native::pick_directory(&title, default_dir.as_deref())
    })
    .await;
    match picked {
        Ok(Ok(Some(path))) => Json(json!({ "path": path.to_string_lossy() })).into_response(),
        Ok(Ok(None)) => Json(json!({ "path": null })).into_response(),
        Ok(Err(message)) => error(StatusCode::BAD_REQUEST, &message),
        Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "无法打开文件夹选择器。"),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct RenameSpaceBody {
    name: String,
}

pub(super) async fn rename_space(
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<RenameSpaceBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    match vault::rename_local_space(&id, body.name) {
        Ok(space) => {
            let exists = std::path::Path::new(&space.root_path).is_dir();
            Json(json!({
                "space": {
                    "id": space.id,
                    "name": space.name,
                    "rootPath": space.root_path,
                    "createdAt": space.created_at,
                    "exists": exists,
                }
            }))
            .into_response()
        }
        Err(err) => error(
            StatusCode::from_u16(err.status()).unwrap_or(StatusCode::BAD_REQUEST),
            &err.message(),
        ),
    }
}

pub(super) async fn delete_space(Path(id): Path<String>, headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    match vault::remove_local_space(&id) {
        Ok(()) => {
            thumbnails::remove_local_space(&id);
            Json(json!({ "ok": true })).into_response()
        }
        Err(err) => error(
            StatusCode::from_u16(err.status()).unwrap_or(StatusCode::BAD_REQUEST),
            &err.message(),
        ),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct InspectEntries {
    space_id: String,
    files: Vec<local_spaces::RequestedFile>,
}

pub(super) async fn inspect_entries(headers: HeaderMap, Json(body): Json<InspectEntries>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(&body.space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    match tokio::task::spawn_blocking(move || local_spaces::inspect_visible(&space, body.files)).await {
        Ok(Ok(files)) => Json(json!({ "files": files })).into_response(),
        Ok(Err(message)) => error(StatusCode::BAD_REQUEST, &message),
        Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "读取目录失败。"),
    }
}

pub(super) async fn list_entries(
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space_id) = query.get("spaceId").filter(|s| !s.trim().is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 spaceId。");
    };
    let Some(space) = vault::find_local_space(space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    let subpath = query.get("subpath").cloned().unwrap_or_default();
    let at_root = subpath.is_empty();
    match tokio::task::spawn_blocking(move || local_spaces::list_directory(&space, &subpath)).await {
        Ok(Ok(listing)) => Json(listing).into_response(),
        Ok(Err(message)) if !at_root => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "code": "LOCAL_FOLDER_UNAVAILABLE", "error": message })),
        ).into_response(),
        Ok(Err(message)) => error(StatusCode::BAD_REQUEST, &message),
        Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "读取目录失败。"),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct CreateFolderBody {
    space_id: String,
    subpath: String,
    name: String,
}

pub(super) async fn create_folder(
    headers: HeaderMap,
    Json(body): Json<CreateFolderBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(&body.space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    match local_spaces::create_subfolder(&space, &body.subpath, &body.name) {
        Ok(folder) => Json(json!({ "folder": folder })).into_response(),
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct RenameEntryBody {
    space_id: String,
    relative_path: String,
    new_name: String,
}

pub(super) async fn rename_entry(
    headers: HeaderMap,
    Json(body): Json<RenameEntryBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(&body.space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    match local_spaces::rename_entry(&space, &body.relative_path, &body.new_name) {
        Ok(next_path) => Json(json!({ "relativePath": next_path })).into_response(),
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct MoveEntriesBody {
    space_id: String,
    relative_paths: Vec<String>,
    target_subpath: String,
}

pub(super) async fn move_entries(
    headers: HeaderMap,
    Json(body): Json<MoveEntriesBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(&body.space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    if body.relative_paths.is_empty() {
        return error(StatusCode::BAD_REQUEST, "请先选择要移动的项目。");
    }
    match local_spaces::move_entries(&space, &body.relative_paths, &body.target_subpath) {
        Ok(result) => Json(result).into_response(),
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct DuplicateEntryBody {
    space_id: String,
    relative_path: String,
}

pub(super) async fn duplicate_entry(
    headers: HeaderMap,
    Json(body): Json<DuplicateEntryBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(&body.space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    match local_spaces::duplicate_entry(&space, &body.relative_path) {
        Ok((relative_path, name)) => {
            Json(json!({ "relativePath": relative_path, "name": name })).into_response()
        }
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

pub(super) async fn list_folders(
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space_id) = query.get("spaceId").filter(|s| !s.trim().is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 spaceId。");
    };
    let Some(space) = vault::find_local_space(space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    match local_spaces::list_all_subfolders(&space) {
        Ok(folders) => Json(json!({ "folders": folders })).into_response(),
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct SaveOrderBody {
    space_id: String,
    subpath: String,
    ordered_names: Vec<String>,
}

pub(super) async fn save_order(
    headers: HeaderMap,
    Json(body): Json<SaveOrderBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(&body.space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    match local_spaces::save_folder_order(&space, &body.subpath, body.ordered_names) {
        Ok(ordered_names) => Json(json!({ "orderedNames": ordered_names })).into_response(),
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

pub(super) async fn import_file(
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space_id) = query.get("spaceId").filter(|s| !s.trim().is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 spaceId。");
    };
    let Some(space) = vault::find_local_space(space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    let subpath = query.get("subpath").map(String::as_str).unwrap_or("");
    let name = query.get("name").map(String::as_str).unwrap_or("file");
    match local_spaces::save_bytes_to_space(&space, subpath, name, &body, None, None) {
        Ok(saved) => Json(json!({ "item": saved })).into_response(),
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

mod deletion;
pub(super) use deletion::{delete_entries, delete_remote_only};

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct RevealBody {
    space_id: String,
    relative_path: String,
}

pub(super) async fn reveal_entry(
    headers: HeaderMap,
    Json(body): Json<RevealBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(&body.space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    let (full, _) = match local_spaces::resolve_safe_path(&space, &body.relative_path) {
        Ok(res) => res,
        Err(message) => return error(StatusCode::BAD_REQUEST, &message),
    };
    match desktop_native::reveal_in_finder(&full) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

pub(super) async fn read_file(
    Query(query): Query<HashMap<String, String>>,
    request: axum::extract::Request,
) -> Response {
    if !authorized(request.headers()) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space_id) = query.get("spaceId").filter(|s| !s.trim().is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 spaceId。");
    };
    let Some(space) = vault::find_local_space(space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    let resolved = tokio::task::spawn_blocking(move || {
        let rel = query.get("relativePath").map(String::as_str).unwrap_or("");
        local_spaces::resolve_safe_path(&space, rel).map(|(full, _)| full.is_file().then_some(full))
    }).await;
    let full = match resolved {
        Ok(Ok(Some(full))) => full,
        Ok(Ok(None)) => return error(StatusCode::NOT_FOUND, "文件不存在。"),
        Ok(Err(message)) => return error(StatusCode::BAD_REQUEST, &message),
        Err(_) => return error(StatusCode::INTERNAL_SERVER_ERROR, "读取文件失败。"),
    };
    // ServeFile streams bounded chunks and handles HEAD, single Range and 416.
    match ServeFile::new(&full).try_call(request).await {
        Ok(response) => {
            let mut response = response.into_response();
            response.headers_mut().insert(header::CONTENT_TYPE, super::media::content_type(&full));
            response
        }
        Err(_) => error(StatusCode::NOT_FOUND, "文件读取失败。"),
    }
}

pub(super) async fn read_thumb(
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space_id) = query.get("spaceId").filter(|s| !s.trim().is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "缺少 spaceId。");
    };
    let rel = query.get("relativePath").map(String::as_str).unwrap_or("");
    let size = query
        .get("size")
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(360)
        .clamp(64, 960);
    let relative = match local_spaces::normalize_rel_path(rel) {
        Ok(relative) => relative,
        Err(message) => return error(StatusCode::BAD_REQUEST, &message),
    };
    // Only one render per file and requested size. Waiters recheck the
    // encrypted cache after the producer has committed its entry.
    let key = format!("local-thumbnail:{space_id}\0{relative}\0{size}");
    let single = crate::rate_limit::lock_write_key(&key).await;
    let permit = crate::rate_limit::acquire_lane("thumbnail:local-render", 3).await;
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    let (full, _) = match local_spaces::resolve_safe_path(&space, &relative) {
        Ok(res) => res,
        Err(message) => return error(StatusCode::BAD_REQUEST, &message),
    };
    if !full.is_file() {
        return error(StatusCode::NOT_FOUND, "文件不存在。");
    }

    let rendered = tokio::task::spawn_blocking(move || {
        // Do not release these early if the WebView cancels the request.
        let _guards = (single, permit);
        local_spaces::render_local_thumbnail(&space.id, &relative, &full, size)
    })
    .await;

    match rendered {
        Ok(Ok(outcome)) => (
            [
                (header::CONTENT_TYPE, "image/webp"),
                (header::CACHE_CONTROL, "private, no-store"),
                (header::HeaderName::from_static("x-thumb-cache"), if outcome.hit { "hit" } else { "miss" }),
            ],
            outcome.bytes,
        )
            .into_response(),
        _ => error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "无法生成此文件的缩略图。"),
    }
}

pub(super) async fn promote_files(
    headers: HeaderMap,
    Json(body): Json<local_spaces::PromoteBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(&body.space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    match local_spaces::promote_local_files(&space, body).await {
        Ok(mut result) => {
            if !result.uploads.is_empty() {
                crate::invalidation::content_changed();
                if let Some(cb) = UPLOAD_NOTIFY.get() {
                    cb(&quick_upload::QuickUploadResult {
                        items: std::mem::take(&mut result.uploads),
                        clipboard_text: result.clipboard_text.clone(),
                    });
                }
            }
            Json(result).into_response()
        }
        Err(message) => error(StatusCode::BAD_REQUEST, &message),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct RemoteReceiptLookupBody {
    connection_id: String,
    bucket: String,
    keys: Vec<String>,
}

pub(super) async fn receipts_by_remote(
    headers: HeaderMap,
    Json(body): Json<RemoteReceiptLookupBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let matches = local_spaces::find_local_sources_for_remote(
        &body.connection_id,
        &body.bucket,
        &body.keys,
    );
    Json(json!({ "matches": matches })).into_response()
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct ReceiptVerifyBody {
    space_id: String,
    relative_path: String,
    connection_id: String,
    bucket: String,
    key: String,
    upload_id: Option<String>,
}

impl ReceiptVerifyBody {
    fn receipt(&self) -> Option<local_spaces::UploadReceipt> {
        let space = vault::find_local_space(&self.space_id)?;
        local_spaces::receipt_snapshot(&space,&self.relative_path,&self.connection_id,&self.bucket,&self.key)
    }
}

pub(super) async fn verify_receipt(headers: HeaderMap, Json(body): Json<ReceiptVerifyBody>) -> Response {
    if !authorized(&headers) { return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。"); }
    let Some(receipt) = body.receipt() else {
        return Json(json!({"status":"unverified"})).into_response();
    };
    if body.upload_id != receipt.upload_id {
        return Json(json!({"status":"unverified","code":"receipt_changed"})).into_response();
    }
    let Some(target) = vault::target(Some(&body.connection_id)) else {
        return Json(json!({"status":"error","code":"association_error","message":"对应的 R2 连接已不存在。"})).into_response();
    };
    let baseline = receipt.upload_id.as_deref().filter(|id| !id.is_empty())
        .and(receipt.etag.as_deref()).and_then(s3::strong_tag);
    let result = s3::checked_head(&target,&body.bucket,&body.key).await;
    let checked_at = crate::sigv4::now_iso();
    if body.receipt().as_ref() != Some(&receipt) {
        return Json(json!({"status":"unverified","code":"receipt_changed","checkedAt":checked_at})).into_response();
    }
    match result {
        Ok(meta) => {
            let observed = meta["etag"].as_str().and_then(s3::strong_tag);
            let status = s3::compare_versions(baseline,observed);
            Json(json!({"status":status,"etag":observed,"uploadEtag":baseline,"checkedAt":checked_at,
                "size":meta["size"],"conditionalDelete":s3::supports_conditional_delete(&target)})).into_response()
        }
        Err(cause) if cause == crate::usage::CHECK_PAUSED =>
            Json(json!({"status":"unverified","code":"quota_paused","message":cause})).into_response(),
        Err(cause) if cause.starts_with("S3 404") =>
            Json(json!({"status":"missing","checkedAt":checked_at})).into_response(),
        Err(_) => Json(json!({"status":"error","code":"unverified","checkedAt":checked_at})).into_response(),
    }
}

// Automatic rebinding by name/size, or by the first matching ETag, is ambiguous.
pub(super) async fn relocate_receipt(headers: HeaderMap) -> Response {
    if !authorized(&headers) { return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。"); }
    error(StatusCode::CONFLICT,"无法唯一确认对象，请在存储桶中手动定位。")
}

pub(super) async fn remove_receipt(
    headers: HeaderMap,
    Json(body): Json<ReceiptVerifyBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    if body.bucket.trim().is_empty() || body.key.trim().is_empty() {
        return error(StatusCode::BAD_REQUEST, "缺少云端对象信息。");
    }
    let Some(receipt) = body.receipt() else {
        return error(StatusCode::CONFLICT, "关联已变化。");
    };
    if receipt.upload_id != body.upload_id || body.upload_id.is_none()
        || local_spaces::forget_receipt(&body.space_id,&body.relative_path,&receipt).is_err() {
        return error(StatusCode::CONFLICT,"关联已变化，请刷新后重试。");
    }
    Json(json!({ "ok": true })).into_response()
}
