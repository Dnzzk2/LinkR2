//! A copy has no upload body. Derive growth from S3, never from a client size,
//! and pin both observations to the write so concurrent changes fail safely.
use super::{
    format_s3_error, head_headers, object_path, parse_copy_confirmation, send_response, strong_tag,
    Target,
};
use crate::{quota, sigv4, usage, vault};
use std::time::Instant;

#[derive(Debug)]
pub(crate) enum CopyError {
    Quota(String),
    Conflict(String),
    Rejected(String),
    Unconfirmed(String),
}

impl CopyError {
    pub(crate) fn message(self) -> String {
        match self {
            Self::Quota(msg)
            | Self::Conflict(msg)
            | Self::Rejected(msg)
            | Self::Unconfirmed(msg) => msg,
        }
    }
}

#[derive(Default)]
struct Conditions {
    source: Option<String>,
    existing: Option<String>,
    create_only: bool,
}

struct ObjectFacts {
    size: u64,
    tag: String,
}

async fn facts(target: &Target, bucket: &str, key: &str) -> Result<Option<ObjectFacts>, CopyError> {
    let headers = match head_headers(target, &object_path(bucket, key), &[], Some(bucket)).await {
        Ok(value) => value,
        Err(message) if message == "S3 404" => return Ok(None),
        Err(message) if message == usage::CHECK_PAUSED => return Err(CopyError::Quota(message)),
        Err(message) => return Err(CopyError::Rejected(message)),
    };
    let header = |key: &str| {
        headers
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    };
    let size = header("content-length")
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or_else(|| CopyError::Rejected("无法确认对象大小，已取消复制。".into()))?;
    let tag = header("etag")
        .and_then(strong_tag)
        .ok_or_else(|| CopyError::Rejected("无法确认对象版本，已取消复制。".into()))?;
    Ok(Some(ObjectFacts {
        size,
        tag: format!("\"{tag}\""),
    }))
}

pub(crate) async fn guarded_copy(
    target: &Target,
    source_bucket: &str,
    source_key: &str,
    target_bucket: &str,
    target_key: &str,
    if_none_match: bool,
) -> Result<(), CopyError> {
    let policy = vault::quota_policy_typed();
    let id = &target.connection_id;
    let mut conditions = Conditions {
        create_only: if_none_match,
        ..Default::default()
    };
    let mut growth = 0;
    if policy.block_copies && policy.block_on_storage {
        // A strict cold start needs a storage observation before the two
        // budgeted HEADs. A passive receipt check never requests such a scan.
        if policy.unknown_usage == "block" {
            usage::for_connection(id, target_bucket, false)
                .await
                .map_err(|_| {
                    CopyError::Quota("无法确认当前存储用量，已按偏好阻止复制/移动。".into())
                })?;
            if source_bucket != target_bucket {
                usage::for_connection(id, source_bucket, false)
                    .await
                    .map_err(|_| {
                        CopyError::Quota("无法确认当前存储用量，已按偏好阻止复制/移动。".into())
                    })?;
            }
        }
        let source = facts(target, source_bucket, source_key)
            .await?
            .ok_or_else(|| CopyError::Conflict("源对象已不存在，请刷新后重试。".into()))?;
        conditions.source = Some(source.tag);
        growth = source.size;
        // Create-only requests can reserve the full source size and skip
        // the extra target HEAD. S3 must reject a conflict atomically.
        if !if_none_match {
            if let Some(existing) = facts(target, target_bucket, target_key).await? {
                growth = source.size.saturating_sub(existing.size);
                conditions.existing = Some(existing.tag);
            } else {
                conditions.create_only = true;
            }
        }
    }
    let (grant, scope) = usage::reserve_copy(id, target_bucket, target_key, growth)
        .await
        .map_err(CopyError::Quota)?;
    let result = write(
        target,
        source_bucket,
        source_key,
        target_bucket,
        target_key,
        conditions,
    )
    .await;
    usage::record_operation(Some(id), 'A', 1);
    match &result {
        Ok(()) if !grant.skipped => {
            quota::book().complete_single(&grant.key, &scope, Instant::now());
        }
        // A lost reply does not prove a failed write. Leave this reservation
        // in place until its short TTL expires. A definite refusal frees it.
        Err(CopyError::Unconfirmed(_)) | Ok(()) => {}
        Err(_) => usage::release_reservation(&grant),
    }
    result
}

async fn write(
    target: &Target,
    source_bucket: &str,
    source_key: &str,
    target_bucket: &str,
    target_key: &str,
    conditions: Conditions,
) -> Result<(), CopyError> {
    let source = format!(
        "/{}/{}",
        source_bucket,
        sigv4::uri_encode(source_key, false)
    );
    let mut headers = vec![("x-amz-copy-source".to_string(), source)];
    if let Some(tag) = conditions.source {
        headers.push(("x-amz-copy-source-if-match".into(), tag));
    }
    if conditions.create_only {
        headers.push(("if-none-match".into(), "*".into()));
        headers.push(("cf-copy-destination-if-none-match".into(), "*".into()));
    } else if let Some(tag) = conditions.existing {
        headers.push(("if-match".into(), tag.clone()));
        headers.push(("cf-copy-destination-if-match".into(), tag));
    }
    let unconfirmed = |cause: String| {
        CopyError::Unconfirmed(format!(
        "无法确认复制成功：{cause}。已保留源文件 {source_bucket}/{source_key}，请核对目标 {target_bucket}/{target_key}，不要自动删除源文件。"
    ))
    };
    let response = send_response(
        target,
        "PUT",
        &object_path(target_bucket, target_key),
        &[],
        Some(Vec::new()),
        &headers,
    )
    .await
    .map_err(&unconfirmed)?;
    if response.status.as_u16() == 412 {
        return Err(CopyError::Conflict(
            "源或目标对象在检查后已变化（412 PreconditionFailed），未覆盖目标，已保留源文件。请刷新后重试。".into()
        ));
    }
    if !response.status.is_success() {
        let message = format_s3_error(response.status.as_u16(), &response.body);
        return Err(if response.status.is_client_error() {
            CopyError::Rejected(message)
        } else {
            unconfirmed(message)
        });
    }
    parse_copy_confirmation(&response.body).map_err(unconfirmed)?;
    Ok(())
}

pub async fn copy_object_with_options(
    target: &Target,
    source_bucket: &str,
    source_key: &str,
    target_bucket: &str,
    target_key: &str,
    if_none_match: bool,
) -> Result<(), String> {
    let options = Conditions {
        create_only: if_none_match,
        ..Default::default()
    };
    write(
        target,
        source_bucket,
        source_key,
        target_bucket,
        target_key,
        options,
    )
    .await
    .map_err(CopyError::message)
}
