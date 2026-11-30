//! Cloudflare GraphQL usage for one connection, cached for five minutes.
//! Only the monthly totals are computed here; the time series belongs to the
//! metrics endpoint.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::{ledger, s3, vault};

const ENDPOINT: &str = "https://api.cloudflare.com/client/v4/graphql";
const TTL: Duration = Duration::from_secs(300);

static CACHE: Mutex<Option<HashMap<String, (Instant, Value)>>> = Mutex::new(None);

pub(crate) const CLASS_A: [&str; 17] = [
    "ListBuckets",
    "ListObjects",
    "ListObjectsV2",
    "ListMultipartUploads",
    "ListParts",
    "PutObject",
    "CopyObject",
    "CreateMultipartUpload",
    "CompleteMultipartUpload",
    "UploadPart",
    "CreateBucket",
    "PutBucketCors",
    "PutBucketLifecycle",
    "PutBucketEncryption",
    "PutBucketTagging",
    "PutObjectTagging",
    "ListObjects",
];

pub(crate) fn classify(action: &str) -> Option<char> {
    if CLASS_A.contains(&action) {
        return Some('A');
    }
    if action.starts_with("Get") || action.starts_with("Head") {
        return Some('B');
    }
    if action.starts_with("List") || action.starts_with("Put") {
        return Some('A');
    }
    None
}

#[derive(Deserialize)]
struct GraphQlResponse {
    data: Option<Data>,
    errors: Option<Vec<GqlError>>,
}

#[derive(Deserialize)]
struct GqlError {
    message: Option<String>,
}

#[derive(Deserialize)]
struct Data {
    viewer: Option<Viewer>,
}

#[derive(Deserialize)]
struct Viewer {
    accounts: Option<Vec<Account>>,
}

#[derive(Deserialize)]
struct Account {
    #[serde(rename = "r2OperationsAdaptiveGroups")]
    operations: Option<Vec<OperationGroup>>,
    #[serde(rename = "r2StorageAdaptiveGroups")]
    storage: Option<Vec<StorageGroup>>,
}

#[derive(Deserialize)]
struct OperationGroup {
    sum: Option<Requests>,
    dimensions: Option<OperationDimensions>,
}

#[derive(Deserialize)]
struct Requests {
    requests: Option<f64>,
}

#[derive(Deserialize)]
struct OperationDimensions {
    #[serde(rename = "actionType")]
    action_type: Option<String>,
}

#[derive(Deserialize)]
struct StorageGroup {
    max: Option<StorageMax>,
    dimensions: Option<StorageDimensions>,
}

#[derive(Deserialize)]
struct StorageMax {
    #[serde(rename = "payloadSize")]
    payload_size: Option<f64>,
    #[serde(rename = "metadataSize")]
    metadata_size: Option<f64>,
    #[serde(rename = "objectCount")]
    object_count: Option<f64>,
}

#[derive(Deserialize)]
struct StorageDimensions {
    #[serde(rename = "bucketName")]
    bucket_name: Option<String>,
    datetime: Option<String>,
}

const QUERY: &str = r#"
query R2Usage($accountTag: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      r2OperationsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $start, datetime_leq: $end }) {
        sum { requests }
        dimensions { actionType datetime }
      }
      r2StorageAdaptiveGroups(limit: 10000, filter: { datetime_geq: $start, datetime_leq: $end }, orderBy: [datetime_DESC]) {
        max { payloadSize metadataSize objectCount }
        dimensions { datetime bucketName }
      }
    }
  }
}
"#;

pub(crate) fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn month_window() -> (String, String) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (now / 86_400) as i64;
    let (year, month, _) = civil_from_days(days);
    let start_days = days_from_civil(year, month, 1);
    let start = format_iso(start_days as u64 * 86_400);
    let end = format_iso(now);
    (start, end)
}

pub(crate) fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m as u32, d as u32)
}

pub(crate) fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 } as i64;
    let doy = (153 * mp + 2) / 5 + day as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub(crate) fn format_iso(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rest = secs % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.000Z",
        rest / 3600,
        (rest % 3600) / 60,
        rest % 60
    )
}

pub enum UsageError {
    NotFound,
    Upstream(String),
}

#[derive(Clone, Copy)]
pub enum QuotaAction {
    Upload,
    Copy,
    Download,
    List,
}

impl QuotaAction {
    fn label(self) -> &'static str {
        match self {
            Self::Upload => "上传",
            Self::Copy => "复制/移动",
            Self::Download => "下载",
            Self::List => "浏览/列表",
        }
    }

    fn blocked_by(self, policy: &vault::QuotaPolicy) -> bool {
        match self {
            Self::Upload => policy.block_uploads,
            Self::Copy => policy.block_copies,
            Self::Download => policy.block_downloads,
            Self::List => policy.block_lists,
        }
    }
}

pub fn clear_cache() {
    if let Ok(mut guard) = CACHE.lock() {
        if let Some(map) = guard.as_mut() {
            map.clear();
        }
    }
}

pub fn record_operation(connection_id: Option<&str>, kind: char, count: u64) {
    if count == 0 {
        return;
    }
    let Some(meta) = vault::connection_meta(connection_id) else {
        return;
    };
    ledger::record_operation(&meta.account_key, kind, count);
    let prefix = format!("local:{}:", meta.account_key);
    if let Ok(mut guard) = CACHE.lock() {
        if let Some(map) = guard.as_mut() {
            for (key, (_, payload)) in map.iter_mut() {
                if !key.starts_with(&prefix) {
                    continue;
                }
                if let Some(usage) = payload.get_mut("usage").and_then(Value::as_object_mut) {
                    if usage.get("source").and_then(Value::as_str) != Some("local") {
                        continue;
                    }
                    let field = if kind == 'A' { "classA" } else { "classB" };
                    let next = usage.get(field).and_then(Value::as_f64).unwrap_or(0.0) + count as f64;
                    usage.insert(field.into(), json!(next));
                    let total = usage.get("totalOps").and_then(Value::as_f64).unwrap_or(0.0) + count as f64;
                    usage.insert("totalOps".into(), json!(total));
                }
            }
        }
    }
}

pub async fn for_connection(
    connection_id: &str,
    bucket_override: &str,
    refresh: bool,
) -> Result<Value, UsageError> {
    let meta = vault::connection_meta(Some(connection_id)).ok_or(UsageError::NotFound)?;
    let bucket = if !bucket_override.is_empty() {
        bucket_override.to_string()
    } else {
        meta.bucket.clone().unwrap_or_default()
    };
    let analytics = vault::analytics_target(connection_id);
    let cache_key = if analytics.is_some() {
        format!("analytics:{}", meta.account_key)
    } else {
        format!("local:{}:{}", meta.account_key, bucket)
    };

    if !refresh {
        if let Some(cached) = read_cache(&cache_key) {
            return Ok(cached);
        }
    }

    let quota = meta.quota;
    let quota_json = json!({
        "storageGB": quota.storage_gb,
        "classA": quota.class_a,
        "classB": quota.class_b,
    });

    if let Some((account_id, token)) = analytics {
        let usage = fetch_cloudflare_usage(&account_id, &token).await?;
        let payload = json!({ "usage": usage, "quota": quota_json });
        write_cache(&cache_key, payload.clone());
        return Ok(payload);
    }

    // Local fallback: monthly operation ledger + optional current-bucket scan.
    let mut snap = ledger::read_ledger(&meta.account_key);
    let mut storage_bytes = 0u64;
    let mut object_count = 0u64;
    let mut bucket_count = 0u64;

    if !bucket.is_empty() {
        if let Some(target) = vault::target(Some(connection_id)) {
            let scan = s3::bucket_usage(&target, &bucket)
                .await
                .map_err(UsageError::Upstream)?;
            storage_bytes = scan.bytes;
            object_count = scan.objects;
            bucket_count = 1;
            if scan.pages > 0 {
                ledger::record_operation(&meta.account_key, 'A', scan.pages);
                snap.class_a = snap.class_a.saturating_add(scan.pages);
            }
        }
    }

    let usage = json!({
        "source": "local",
        "storageBytes": storage_bytes,
        "objectCount": object_count,
        "classA": snap.class_a,
        "classB": snap.class_b,
        "totalOps": snap.class_a.saturating_add(snap.class_b),
        "bucketCount": bucket_count,
        "periodStart": snap.period_start,
        "periodEnd": snap.period_end,
    });
    let payload = json!({ "usage": usage, "quota": quota_json });
    write_cache(&cache_key, payload.clone());
    Ok(payload)
}

async fn fetch_cloudflare_usage(account_id: &str, token: &str) -> Result<Value, UsageError> {
    if account_id.len() != 32 || !account_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(UsageError::Upstream(
            "连接缺少有效的 Cloudflare Account ID。".to_string(),
        ));
    }

    let (start, end) = month_window();
    let client = reqwest::Client::new();
    let response = client
        .post(ENDPOINT)
        .bearer_auth(token)
        .json(&json!({
            "query": QUERY,
            "variables": { "accountTag": account_id, "start": start, "end": end },
        }))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|cause| UsageError::Upstream(cause.to_string()))?;

    let status = response.status();
    let payload: GraphQlResponse = response
        .json()
        .await
        .map_err(|cause| UsageError::Upstream(cause.to_string()))?;

    if let Some(errors) = payload.errors.as_ref().filter(|list| !list.is_empty()) {
        let message = errors
            .first()
            .and_then(|error| error.message.clone())
            .unwrap_or_else(|| "Cloudflare Analytics 返回错误。".to_string());
        return Err(UsageError::Upstream(message));
    }
    if !status.is_success() {
        return Err(UsageError::Upstream(format!(
            "Cloudflare Analytics HTTP {}",
            status.as_u16()
        )));
    }

    let account = payload
        .data
        .and_then(|data| data.viewer)
        .and_then(|viewer| viewer.accounts)
        .and_then(|accounts| accounts.into_iter().next())
        .ok_or_else(|| {
            UsageError::Upstream("Cloudflare Analytics 没有返回这个账户的数据。".to_string())
        })?;

    let mut class_a = 0f64;
    let mut class_b = 0f64;
    let mut total_ops = 0f64;
    for group in account.operations.unwrap_or_default() {
        let requests = group.sum.and_then(|sum| sum.requests).unwrap_or(0.0);
        total_ops += requests;
        match group
            .dimensions
            .and_then(|dimensions| dimensions.action_type)
            .and_then(|action| classify(action.as_str()))
        {
            Some('A') => class_a += requests,
            Some('B') => class_b += requests,
            _ => {}
        }
    }

    // Per bucket: (sum_bytes, sample_count, latest_datetime, latest_bytes, latest_objects)
    let mut storage: HashMap<String, (f64, f64, String, f64, f64)> = HashMap::new();
    for group in account.storage.unwrap_or_default() {
        let Some(dimensions) = group.dimensions else {
            continue;
        };
        let (Some(bucket), Some(datetime)) = (dimensions.bucket_name, dimensions.datetime) else {
            continue;
        };
        let max = group.max;
        let bytes = max.as_ref().and_then(|value| value.payload_size).unwrap_or(0.0)
            + max.as_ref().and_then(|value| value.metadata_size).unwrap_or(0.0);
        let objects = max.and_then(|value| value.object_count).unwrap_or(0.0);
        let entry = storage
            .entry(bucket)
            .or_insert((0.0, 0.0, String::new(), 0.0, 0.0));
        entry.0 += bytes;
        entry.1 += 1.0;
        if datetime > entry.2 {
            entry.2 = datetime;
            entry.3 = bytes;
            entry.4 = objects;
        }
    }

    let mut current_storage_bytes = 0f64;
    let mut average_storage_bytes = 0f64;
    let mut object_count = 0f64;
    for (total, samples, _, latest_bytes, objects) in storage.values() {
        current_storage_bytes += latest_bytes;
        average_storage_bytes += total / samples.max(1.0);
        object_count += objects;
    }

    Ok(json!({
        "source": "cloudflare",
        "storageBytes": current_storage_bytes,
        "averageStorageBytes": average_storage_bytes,
        "objectCount": object_count,
        "classA": class_a,
        "classB": class_b,
        "totalOps": total_ops,
        "bucketCount": storage.len(),
        "periodStart": start,
        "periodEnd": end,
    }))
}

pub fn evaluate_quota(
    policy: &vault::QuotaPolicy,
    quota: &vault::Quota,
    storage_bytes: f64,
    class_a: Option<f64>,
    class_b: Option<f64>,
    action: QuotaAction,
    expected_bytes: u64,
) -> Result<(), String> {
    if !action.blocked_by(policy) {
        return Ok(());
    }

    let storage_limit = quota.storage_gb * 1_000_000_000.0;
    let mut checks: Vec<(&str, f64)> = Vec::new();
    if policy.block_on_storage && storage_limit > 0.0 {
        checks.push((
            "存储",
            ((storage_bytes + expected_bytes as f64) / storage_limit) * 100.0,
        ));
    }
    if policy.block_on_class_a && quota.class_a > 0.0 {
        if let Some(value) = class_a {
            checks.push(("Class A", (value / quota.class_a) * 100.0));
        }
    }
    if policy.block_on_class_b && quota.class_b > 0.0 {
        if let Some(value) = class_b {
            checks.push(("Class B", (value / quota.class_b) * 100.0));
        }
    }

    if let Some((label, percent)) = checks
        .into_iter()
        .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
    {
        if percent >= policy.hard_percent as f64 {
            return Err(format!(
                "{}已被额度偏好阻止：{} {:.0}% 已达到 {}% 上限。",
                action.label(),
                label,
                percent,
                policy.hard_percent
            ));
        }
    }

    Ok(())
}

/// Enforce the user's quota policy before an S3 action.
/// Returns `Err(message)` when blocked (HTTP 403).
pub async fn assert_quota(
    connection_id: Option<&str>,
    bucket: &str,
    action: QuotaAction,
    expected_bytes: u64,
) -> Result<(), String> {
    assert_quota_with_options(connection_id, bucket, action, expected_bytes, true).await
}

pub async fn assert_quota_with_options(
    connection_id: Option<&str>,
    bucket: &str,
    action: QuotaAction,
    expected_bytes: u64,
    reserve: bool,
) -> Result<(), String> {
    let Some(meta) = vault::connection_meta(connection_id) else {
        return Ok(());
    };
    let policy = vault::quota_policy_typed();
    if !action.blocked_by(&policy) {
        return Ok(());
    }

    let payload = match for_connection(&meta.id, bucket, false).await {
        Ok(value) => value,
        Err(_) => {
            if policy.unknown_usage == "block" {
                return Err(format!(
                    "无法确认当前用量，已按偏好阻止{}。",
                    action.label()
                ));
            }
            return Ok(());
        }
    };

    let Some(usage) = payload.get("usage") else {
        return Ok(());
    };
    let storage_bytes = usage.get("storageBytes").and_then(Value::as_f64).unwrap_or(0.0);
    let class_a = usage.get("classA").and_then(Value::as_f64);
    let class_b = usage.get("classB").and_then(Value::as_f64);

    evaluate_quota(
        &policy,
        &meta.quota,
        storage_bytes,
        class_a,
        class_b,
        action,
        expected_bytes,
    )?;

    if reserve && matches!(action, QuotaAction::Upload) && expected_bytes > 0 {
        // Reserve projected upload bytes in cache so back-to-back uploads respect the cap.
        let analytics = vault::analytics_target(&meta.id).is_some();
        let resolved_bucket = if !bucket.is_empty() {
            bucket
        } else {
            meta.bucket.as_deref().unwrap_or("")
        };
        let cache_key = if analytics {
            format!("analytics:{}", meta.account_key)
        } else {
            format!("local:{}:{}", meta.account_key, resolved_bucket)
        };
        if let Ok(mut guard) = CACHE.lock() {
            if let Some(map) = guard.as_mut() {
                if let Some((_, entry)) = map.get_mut(&cache_key) {
                    if let Some(obj) = entry.get_mut("usage").and_then(Value::as_object_mut) {
                        let current = obj.get("storageBytes").and_then(Value::as_f64).unwrap_or(0.0);
                        obj.insert("storageBytes".into(), json!(current + expected_bytes as f64));
                    }
                }
            }
        }
    }

    Ok(())
}

fn read_cache(key: &str) -> Option<Value> {
    let guard = CACHE.lock().ok()?;
    let map = guard.as_ref()?;
    let (stamp, value) = map.get(key)?;
    (stamp.elapsed() < TTL).then(|| value.clone())
}

fn write_cache(key: &str, value: Value) {
    if let Ok(mut guard) = CACHE.lock() {
        let map = guard.get_or_insert_with(HashMap::new);
        map.insert(key.to_string(), (Instant::now(), value));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluate_quota_enforces_presets_early_block_and_expected_bytes() {
        let quota = vault::Quota {
            storage_gb: 1.0,
            class_a: 1000.0,
            class_b: 10_000.0,
        };
        let balanced = vault::QuotaPolicy::default();

        // Storage at 900 MB + 150 MB upload exceeds 1 GB (100% hard cap).
        assert!(evaluate_quota(
            &balanced,
            &quota,
            900_000_000.0,
            Some(10.0),
            Some(10.0),
            QuotaAction::Upload,
            150_000_000
        )
        .is_err());

        // Same upload fits under 1 GB.
        assert!(evaluate_quota(
            &balanced,
            &quota,
            900_000_000.0,
            Some(10.0),
            Some(10.0),
            QuotaAction::Upload,
            50_000_000
        )
        .is_ok());

        // Early stop at 90% blocks at 900 MB even with 0 expected_bytes.
        let mut early = balanced.clone();
        early.hard_percent = 90;
        assert!(evaluate_quota(
            &early,
            &quota,
            900_000_000.0,
            Some(10.0),
            Some(10.0),
            QuotaAction::Upload,
            0
        )
        .is_err());

        // Class A & Class B hard limits under strict preset.
        let mut strict = balanced.clone();
        strict.block_downloads = true;
        strict.block_lists = true;
        assert!(evaluate_quota(&strict, &quota, 0.0, Some(1000.0), Some(0.0), QuotaAction::List, 0).is_err());
        assert!(evaluate_quota(&strict, &quota, 0.0, Some(0.0), Some(10_000.0), QuotaAction::Download, 0).is_err());

        // Observe preset never blocks.
        let mut observe = balanced.clone();
        observe.block_uploads = false;
        observe.block_copies = false;
        assert!(evaluate_quota(
            &observe,
            &quota,
            2_000_000_000.0,
            Some(5000.0),
            Some(50_000.0),
            QuotaAction::Upload,
            500_000_000
        )
        .is_ok());
    }
}
