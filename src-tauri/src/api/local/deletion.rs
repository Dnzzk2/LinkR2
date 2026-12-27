//! Version-bound local deletion. Never infer local-only intent from failed lookup.
use super::{authorized, error, local_spaces, s3, thumbnails, vault};
use axum::{
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DeleteEntriesBody {
    space_id: String,
    items: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Item {
    path: String,
    version: String,
    fingerprint: Option<String>,
    intent: Intent,
    #[serde(default)]
    remotes: Vec<Remote>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Intent {
    Local,
    Both,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Remote {
    connection_id: String,
    bucket: String,
    key: String,
    etag: String,
    upload_id: String,
}

fn current(space: &vault::LocalSpace, item: &Item) -> bool {
    let Ok((full, path)) = local_spaces::resolve_safe_path(space, &item.path) else {
        return false;
    };
    !path.is_empty()
        && path == item.path
        && full
            .symlink_metadata()
            .ok()
            .and_then(|m| local_spaces::snapshot_version(&full, &m))
            .as_deref()
            == Some(item.version.as_str())
        && item.fingerprint.as_ref().map_or(true, |fp| {
            local_spaces::fingerprint_file(&full).as_ref() == Some(fp)
        })
}

fn snapshot(
    space: &vault::LocalSpace,
    item: &Item,
    r: &Remote,
) -> Result<local_spaces::UploadReceipt, &'static str> {
    let Some(fp) = item.fingerprint.as_deref() else {
        return Err("unverified");
    };
    let sources = local_spaces::find_local_sources_for_remote(
        &r.connection_id,
        &r.bucket,
        std::slice::from_ref(&r.key),
    );
    if sources.len() != 1
        || sources[0].space_id != space.id
        || sources[0].relative_path != item.path
        || sources[0].fingerprint != fp
    {
        return Err("unverified");
    }
    local_spaces::receipt_snapshot(space, &item.path, &r.connection_id, &r.bucket, &r.key)
        .filter(|u| {
            u.upload_id.as_deref() == Some(&r.upload_id)
                && !r.upload_id.is_empty()
                && u.etag.as_deref() == Some(&r.etag)
                && s3::strong_tag(&r.etag).is_some()
        })
        .ok_or("unverified")
}

async fn execute(
    space: &vault::LocalSpace,
    item: &Item,
    results: &mut [Value],
) -> Result<(), &'static str> {
    if item.version.is_empty() {
        return Err("unverified");
    }
    if !current(space, item) {
        return Err("local_changed");
    }
    if (item.intent == Intent::Both) == item.remotes.is_empty() {
        return Err("unverified");
    }
    let mut verified = Vec::new();
    for (i, r) in item.remotes.iter().enumerate() {
        let receipt = snapshot(space, item, r).map_err(|code| {
            results[i]["code"] = json!(code);
            code
        })?;
        let target = vault::target(Some(&r.connection_id)).ok_or("unverified")?;
        if target.bucket.as_ref().is_some_and(|b| b != &r.bucket) {
            return Err("unverified");
        }
        if !s3::supports_conditional_delete(&target) {
            results[i]["code"] = json!("unsupported");
            return Err("unsupported");
        }
        if let Err(code) = s3::check_version(&target, &r.bucket, &r.key, &r.etag).await {
            results[i]["code"] = json!(code);
            return Err(code);
        }
        verified.push((target, receipt));
    }
    for ((r, (target, receipt)), result) in
        item.remotes.iter().zip(verified).zip(results.iter_mut())
    {
        if !current(space, item) {
            return Err("local_changed");
        }
        if snapshot(space, item, r)? != receipt
            || vault::target(Some(&r.connection_id)).map(|t| t.endpoint)
                != Some(target.endpoint.clone())
        {
            return Err("unverified");
        }
        if let Err(code) = s3::delete_version(&target, &r.bucket, &r.key, &r.etag).await {
            result["code"] = json!(code);
            return Err(code);
        }
        result["code"] = json!("deleted");
        thumbnails::remove_key(&r.connection_id, &r.bucket, &r.key);
        crate::invalidation::content_changed();
        local_spaces::forget_receipt(&space.id, &item.path, &receipt)
            .map_err(|_| "index_write_failed")?;
    }
    if !current(space, item) {
        return Err("local_changed");
    }
    local_spaces::trash_entry_checked(
        space,
        &item.path,
        item.fingerprint.as_deref(),
        &item.version,
    )
    .map_err(|_| "trash_failed")
}

pub(crate) async fn delete_entries(
    headers: HeaderMap,
    Json(body): Json<DeleteEntriesBody>,
) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(space) = vault::find_local_space(&body.space_id) else {
        return error(StatusCode::NOT_FOUND, "本地空间不存在。");
    };
    let mut paths = HashSet::new();
    let mut destinations = HashSet::new();
    if body.items.is_empty()
        || body.items.iter().any(|item| {
            !paths.insert(&item.path)
                || item
                    .remotes
                    .iter()
                    .any(|r| !destinations.insert((&r.connection_id, &r.bucket, &r.key)))
        })
    {
        return error(
            StatusCode::BAD_REQUEST,
            "删除目标为空或有重复关联，请重新选择。",
        );
    }
    let mut items = Vec::new();
    let mut trashed = Vec::new();
    let mut failures = Vec::new();
    let mut deleted = 0;
    let mut remote_errors = Vec::new();
    for item in &body.items {
        let mut results: Vec<_> = item
            .remotes
            .iter()
            .map(|r| {
                json!({
                    "connectionId": r.connection_id, "bucket": r.bucket,
                    "key": r.key, "code": "skipped"
                })
            })
            .collect();
        let code = match execute(&space, item, &mut results).await {
            Ok(()) => {
                trashed.push(&item.path);
                "trashed"
            }
            Err(code) => {
                failures.push(json!({"path":item.path,"code":code,"message":code}));
                code
            }
        };
        for r in &results {
            if r["code"] == "deleted" {
                deleted += 1
            } else {
                remote_errors.push(r.clone())
            }
        }
        items.push(json!({"path":item.path,"code":code,"remotes":results}));
    }
    Json(json!({"items":items,"trashed":trashed,"localErrors":failures,"remoteDeleted":deleted,"remoteErrors":remote_errors})).into_response()
}

pub(crate) async fn delete_remote_only(headers: HeaderMap) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    error(StatusCode::CONFLICT, "请在存储桶中查看当前版本并单独操作。")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn space(root: &std::path::Path) -> vault::LocalSpace {
        vault::LocalSpace {
            id: "test".into(),
            name: "Test".into(),
            root_path: root.to_string_lossy().into(),
            created_at: String::new(),
        }
    }

    #[tokio::test]
    async fn unverified_endpoint_never_attempts_a_conditional_delete() {
        let target = vault::Target {
            connection_id: "test".into(),
            endpoint: "https://example.invalid".into(),
            region: "auto".into(),
            access_key_id: String::new(),
            secret_access_key: String::new(),
            bucket: None,
        };
        assert_eq!(
            s3::delete_version(&target, "b", "key", "old").await,
            Err("unsupported")
        );
        assert_eq!(s3::compare_versions(None, Some("v1")), "unverified");
        assert_eq!(s3::compare_versions(Some("v1"), None), "unverified");
        assert_eq!(s3::compare_versions(Some("v1"), Some("V1")), "changed");
        assert_eq!(s3::compare_versions(Some("v1"), Some("\"v1\"")), "ok");
    }

    #[test]
    fn legacy_payload_cannot_downgrade_to_local_only() {
        let payload = json!({"spaceId":"s","relativePaths":["a"],"alsoDeleteRemote":[]});
        assert!(serde_json::from_value::<DeleteEntriesBody>(payload).is_err());
        let extra = json!({"spaceId":"s","items":[],"alsoDeleteRemote":[{}]});
        assert!(serde_json::from_value::<DeleteEntriesBody>(extra).is_err());
    }

    #[tokio::test]
    async fn stale_files_and_unconfirmed_associations_are_retained() {
        let dir = tempfile::tempdir().unwrap();
        let space = space(dir.path());
        let file = dir.path().join("photo.jpg");
        fs::write(&file, b"original").unwrap();
        let mut item = Item {
            path: "photo.jpg".into(),
            version: local_spaces::snapshot_version(&file, &fs::metadata(&file).unwrap()).unwrap(),
            fingerprint: local_spaces::fingerprint_file(&file),
            intent: Intent::Both,
            remotes: vec![],
        };
        assert_eq!(execute(&space, &item, &mut []).await, Err("unverified"));
        fs::write(&file, b"new data").unwrap();
        assert_eq!(execute(&space, &item, &mut []).await, Err("local_changed"));
        item.intent = Intent::Local;
        item.fingerprint = None;
        fs::rename(&file, dir.path().join("old")).unwrap();
        fs::write(&file, b"new data").unwrap();
        assert_eq!(execute(&space, &item, &mut []).await, Err("local_changed"));
        assert_eq!(fs::read(&file).unwrap(), b"new data");
        item.version =
            local_spaces::snapshot_version(&file, &fs::metadata(&file).unwrap()).unwrap();
        assert_eq!(execute(&space, &item, &mut []).await, Ok(()));
        assert_eq!(execute(&space, &item, &mut []).await, Err("local_changed"));
    }

    #[test]
    fn legacy_uploads_cannot_gain_trust_by_reading_or_rewriting() {
        let dir = tempfile::tempdir().unwrap();
        let space = space(dir.path());
        let legacy = json!({"connectionId":"c","bucket":"b","key":"k","url":"","formattedLink":"",
         "isPresigned":true,"isPublicHost":false,"uploadedAt":"2024","etag":"old"});
        let old: local_spaces::UploadReceipt = serde_json::from_value(legacy).unwrap();
        assert_eq!(old.upload_id, None);
        local_spaces::record_upload_receipt(&space.id, "a", None, old.clone()).unwrap();
        let read = || local_spaces::receipt_snapshot(&space, "a", "c", "b", "k").unwrap();
        assert_eq!(read(), old);
        let mut next = old.clone();
        next.upload_id = Some("new".into());
        local_spaces::record_upload_receipt(&space.id, "a", None, next.clone()).unwrap();
        assert!(local_spaces::forget_receipt(&space.id, "a", &old).is_err());
        assert_eq!(read(), next);
    }

    #[test]
    fn versions_are_case_sensitive_and_must_be_strong() {
        assert_eq!(s3::strong_tag("\"Ab\""), Some("Ab"));
        assert_ne!(s3::strong_tag("Ab"), s3::strong_tag("ab"));
        for bad in ["", "*", "W/\"weak\"", "a b", "a\"b"] {
            assert!(s3::strong_tag(bad).is_none());
        }
    }
}
