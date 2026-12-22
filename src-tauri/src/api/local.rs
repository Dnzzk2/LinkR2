//! Desktop HTTP routes for decoupled local inspiration spaces & Upload Receipts.

use std::collections::HashMap;
use std::fs;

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
    match tokio::task::spawn_blocking(move || local_spaces::list_directory(&space, &subpath)).await {
        Ok(Ok(listing)) => Json(listing).into_response(),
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

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct RemoteRef {
    connection_id: String,
    bucket: String,
    key: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct DeleteEntriesBody {
    space_id: String,
    relative_paths: Vec<String>,
    also_delete_remote: Vec<RemoteRef>,
    expected_fingerprints: Option<HashMap<String, String>>,
}

pub(super) async fn delete_entries(
    headers: HeaderMap,
    Json(body): Json<DeleteEntriesBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(&body.space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    if body.relative_paths.is_empty() {
        return error(StatusCode::BAD_REQUEST, "请先选择要删除的项目。");
    }

    let mut blocked = std::collections::HashSet::new();
    let mut expected = body.expected_fingerprints;
    let mut remote_deleted = 0usize;
    let mut remote_errors = Vec::new();
    for remote in &body.also_delete_remote {
        let matches = local_spaces::find_local_sources_for_remote(
            &remote.connection_id, &remote.bucket, std::slice::from_ref(&remote.key),
        );
        let paths: Vec<_> = matches.into_iter().filter(|m| m.space_id == space.id
            && body.relative_paths.contains(&m.relative_path)).collect();
        if paths.is_empty() || remote.connection_id.is_empty() || remote.bucket.is_empty() || remote.key.is_empty() {
            remote_errors.push(json!({"bucket":remote.bucket,"key":remote.key,"message":"无法确认云端与本地文件的关联，已跳过删除。"}));
            continue;
        }
        let versions = expected.get_or_insert_with(HashMap::new);
        for source in &paths {
            versions.entry(source.relative_path.clone()).or_insert_with(|| source.fingerprint.clone());
        }
        let Some(target) = vault::target(Some(&remote.connection_id)) else {
            blocked.extend(paths.iter().map(|m| m.relative_path.clone()));
            remote_errors.push(json!({
                "bucket": remote.bucket,
                "key": remote.key,
                "message": "找不到对应的 R2 连接。"
            }));
            continue;
        };
        match s3::delete_object(&target, &remote.bucket, &remote.key).await {
            Ok(()) => {
                thumbnails::remove_key(&target.connection_id, &remote.bucket, &remote.key);
                local_spaces::remove_remote_receipt(&target.connection_id, &remote.bucket, &remote.key);
                remote_deleted += 1;
            }
            Err(cause) => {
                if cause == "S3 404" || cause.contains("NoSuchKey") {
                    local_spaces::remove_remote_receipt(&target.connection_id, &remote.bucket, &remote.key);
                    remote_deleted += 1;
                } else {
                    blocked.extend(paths.iter().map(|m| m.relative_path.clone()));
                    remote_errors.push(json!({
                        "bucket": remote.bucket,
                        "key": remote.key,
                        "message": cause,
                    }));
                }
            }
        }
    }

    if remote_deleted > 0 {
        crate::invalidation::content_changed();
    }

    let mut trashed = Vec::new();
    let mut local_errors = Vec::new();
    for rel in &body.relative_paths {
        let fp = expected.as_ref().and_then(|m| m.get(rel)).map(String::as_str);
        let outcome = if blocked.contains(rel) {
            Err("云端未确认删除，已保留本地文件。".to_string())
        } else {
            local_spaces::trash_entry_checked(&space, rel, fp)
        };
        match outcome {
            Ok(()) => trashed.push(rel.clone()),
            Err(message) => local_errors.push(json!({ "path": rel, "message": message })),
        }
    }

    Json(json!({
        "trashed": trashed,
        "localErrors": local_errors,
        "remoteDeleted": remote_deleted,
        "remoteErrors": remote_errors,
    }))
    .into_response()
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct DeleteRemoteOnlyBody {
    connection_id: String,
    bucket: String,
    key: String,
}

pub(super) async fn delete_remote_only(
    headers: HeaderMap,
    Json(body): Json<DeleteRemoteOnlyBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    if body.bucket.trim().is_empty() || body.key.trim().is_empty() {
        return error(StatusCode::BAD_REQUEST, "缺少云端对象信息。");
    }
    let conn_opt = (!body.connection_id.trim().is_empty()).then_some(body.connection_id.as_str());
    let Some(target) = vault::target(conn_opt) else {
        return error(StatusCode::NOT_FOUND, "找不到对应的 R2 连接。");
    };
    match s3::delete_object(&target, &body.bucket, &body.key).await {
        Ok(()) => {
            thumbnails::remove_key(&target.connection_id, &body.bucket, &body.key);
            local_spaces::remove_remote_receipt(&target.connection_id, &body.bucket, &body.key);
            crate::invalidation::content_changed();
            Json(json!({ "ok": true })).into_response()
        }
        Err(cause) => {
            if cause.contains("404") || cause.contains("NoSuchKey") {
                local_spaces::remove_remote_receipt(&target.connection_id, &body.bucket, &body.key);
                return Json(json!({ "ok": true })).into_response();
            }
            error(StatusCode::BAD_GATEWAY, &cause)
        }
    }
}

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
    let rel = query.get("relativePath").map(String::as_str).unwrap_or("");
    let (full, _) = match local_spaces::resolve_safe_path(&space, rel) {
        Ok(res) => res,
        Err(message) => return error(StatusCode::BAD_REQUEST, &message),
    };
    if !full.is_file() {
        return error(StatusCode::NOT_FOUND, "文件不存在。");
    }
    let Ok(bytes) = fs::read(&full) else {
        return error(StatusCode::INTERNAL_SERVER_ERROR, "读取文件失败。");
    };
    let content_type = local_spaces::guess_content_type(&full);
    (
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "private, no-store"),
        ],
        bytes,
    )
        .into_response()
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
    let Some(space) = vault::find_local_space(space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    let rel = query.get("relativePath").map(String::as_str).unwrap_or("");
    let size = query
        .get("size")
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(360);
    let (full, _) = match local_spaces::resolve_safe_path(&space, rel) {
        Ok(res) => res,
        Err(message) => return error(StatusCode::BAD_REQUEST, &message),
    };
    if !full.is_file() {
        return error(StatusCode::NOT_FOUND, "文件不存在。");
    }

    let relative = rel.to_owned();
    let rendered = tokio::task::spawn_blocking(move || {
        local_spaces::render_local_thumbnail(&space.id, &relative, &full, size)
    })
    .await;

    match rendered {
        Ok(Ok(bytes)) => (
            [
                (header::CONTENT_TYPE, "image/webp"),
                (header::CACHE_CONTROL, "private, no-store"),
            ],
            bytes,
        )
            .into_response(),
        _ => read_file(headers, Query(query)).await,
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
    connection_id: String,
    bucket: String,
    key: String,
}

pub(super) async fn verify_receipt(
    headers: HeaderMap,
    Json(body): Json<ReceiptVerifyBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    if body.bucket.trim().is_empty() || body.key.trim().is_empty() {
        return error(StatusCode::BAD_REQUEST, "缺少云端对象信息。");
    }
    let conn_opt = (!body.connection_id.trim().is_empty()).then_some(body.connection_id.as_str());
    let Some(target) = vault::target(conn_opt) else {
        return Json(json!({
            "status": "error",
            "message": "对应的 R2 连接已不存在。",
        }))
        .into_response();
    };
    match s3::head_object(&target, &body.bucket, &body.key).await {
        Ok(meta) => {
            let etag = meta
                .get("etag")
                .and_then(|v| v.as_str())
                .map(|s| s.trim_matches('"').to_string())
                .filter(|s| !s.is_empty());
            if let Some(ref tag) = etag {
                local_spaces::update_receipt_etag(&target.connection_id, &body.bucket, &body.key, tag);
            }
            Json(json!({
                "status": "ok",
                "etag": etag,
                "size": meta.get("size").and_then(|v| v.as_u64()),
            }))
            .into_response()
        }
        Err(cause)
            if cause == "S3 404" || cause.contains("404") || cause.contains("NoSuchKey") =>
        {
            Json(json!({ "status": "missing" })).into_response()
        }
        Err(cause) => Json(json!({
            "status": "error",
            "message": cause,
        }))
        .into_response(),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct ReceiptRelocateBody {
    connection_id: String,
    bucket: String,
    key: String,
    etag: Option<String>,
    file_size: Option<u64>,
}

pub(super) async fn relocate_receipt(
    headers: HeaderMap,
    Json(body): Json<ReceiptRelocateBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    if body.bucket.trim().is_empty() || body.key.trim().is_empty() {
        return error(StatusCode::BAD_REQUEST, "缺少云端对象信息。");
    }
    let conn_opt = (!body.connection_id.trim().is_empty()).then_some(body.connection_id.as_str());
    let Some(target) = vault::target(conn_opt) else {
        return error(StatusCode::NOT_FOUND, "找不到对应的 R2 连接。");
    };

    let wanted_etag = body
        .etag
        .as_deref()
        .map(|s| s.trim().trim_matches('"').to_lowercase())
        .filter(|s| !s.is_empty());
    let wanted_name = body
        .key
        .rsplit('/')
        .next()
        .unwrap_or(&body.key)
        .to_lowercase();

    // Check original bucket first, then sibling buckets in the same connection (if allowed).
    let mut candidate_buckets = vec![body.bucket.clone()];
    if target.bucket.is_none() {
        if let Ok(buckets) = s3::list_buckets(&target).await {
            for b in buckets {
                if !candidate_buckets.iter().any(|existing| existing == &b.name) {
                    candidate_buckets.push(b.name);
                }
            }
        }
    }

    let mut etag_match: Option<(String, String, Option<String>)> = None;
    let mut name_match: Option<(String, String, Option<String>)> = None;

    'buckets: for cand_bucket in candidate_buckets {
        let mut token: Option<String> = None;
        for _page in 0..5 {
            let Ok(page) = s3::search_objects(&target, &cand_bucket, "", token.as_deref(), None).await else {
                break;
            };
            for obj in page.files {
                if cand_bucket == body.bucket && obj.key == body.key {
                    continue;
                }
                let obj_etag = obj
                    .etag
                    .as_deref()
                    .map(|s| s.trim().trim_matches('"').to_lowercase())
                    .filter(|s| !s.is_empty());
                if let (Some(ref want), Some(ref got)) = (&wanted_etag, &obj_etag) {
                    if want == got {
                        etag_match = Some((cand_bucket.clone(), obj.key.clone(), obj.etag.clone()));
                        break 'buckets;
                    }
                }
                if name_match.is_none() {
                    let obj_name = obj.key.rsplit('/').next().unwrap_or(&obj.key).to_lowercase();
                    let size_ok = body.file_size.map(|sz| sz == obj.size).unwrap_or(true);
                    if obj_name == wanted_name && size_ok {
                        name_match = Some((cand_bucket.clone(), obj.key.clone(), obj.etag.clone()));
                    }
                }
            }
            if page.next_token.is_none() {
                break;
            }
            token = page.next_token;
        }
    }

    if let Some((found_bucket, found_key, found_etag)) = etag_match.or(name_match) {
        let receipt = local_spaces::relocate_remote_receipt(
            &target.connection_id,
            &body.bucket,
            &body.key,
            &target.connection_id,
            &found_bucket,
            &found_key,
            found_etag.as_deref(),
        );
        return Json(json!({
            "found": true,
            "bucket": found_bucket,
            "key": found_key,
            "receipt": receipt,
        }))
        .into_response();
    }

    Json(json!({ "found": false })).into_response()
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
    local_spaces::remove_remote_receipt(&body.connection_id, &body.bucket, &body.key);
    Json(json!({ "ok": true })).into_response()
}
