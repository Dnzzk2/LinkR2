//! Cloudflare GraphQL usage for one connection, cached for five minutes.
//! Only the monthly totals are computed here; the time series belongs to the
//! metrics endpoint.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::vault;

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

fn civil_from_days(days: i64) -> (i64, u32, u32) {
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

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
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
    NotConfigured,
    Upstream(String),
}

pub async fn for_connection(connection_id: &str, refresh: bool) -> Result<Value, UsageError> {
    if !refresh {
        if let Some(cached) = read_cache(connection_id) {
            return Ok(cached);
        }
    }

    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or(UsageError::NotConfigured)?;
    if account_id.len() != 32 || !account_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(UsageError::Upstream(
            "连接缺少有效的 Cloudflare Account ID。".to_string(),
        ));
    }

    let (start, end) = month_window();
    let client = reqwest::Client::new();
    let response = client
        .post(ENDPOINT)
        .bearer_auth(&token)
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

    let mut storage: HashMap<String, (f64, f64, String, f64)> = HashMap::new();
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
            .or_insert((0.0, 0.0, String::new(), 0.0));
        entry.0 += bytes;
        entry.1 += 1.0;
        if datetime > entry.2 {
            entry.2 = datetime;
            entry.3 = objects;
        }
    }

    let mut storage_bytes = 0f64;
    let mut object_count = 0f64;
    for (total, samples, _, objects) in storage.values() {
        storage_bytes += total / samples.max(1.0);
        object_count += objects;
    }

    let usage = json!({
        "source": "cloudflare",
        "storageBytes": storage_bytes,
        "objectCount": object_count,
        "classA": class_a,
        "classB": class_b,
        "totalOps": total_ops,
        "bucketCount": storage.len(),
        "periodStart": start,
        "periodEnd": end,
    });
    let quota = vault::connection_quota(connection_id).unwrap_or_default();
    let payload = json!({
        "usage": usage,
        "quota": {
            "storageGB": quota.storage_gb,
            "classA": quota.class_a,
            "classB": quota.class_b,
        },
    });
    write_cache(connection_id, payload.clone());
    Ok(payload)
}

fn read_cache(connection_id: &str) -> Option<Value> {
    let guard = CACHE.lock().ok()?;
    let map = guard.as_ref()?;
    let (stamp, value) = map.get(connection_id)?;
    (stamp.elapsed() < TTL).then(|| value.clone())
}

fn write_cache(connection_id: &str, value: Value) {
    if let Ok(mut guard) = CACHE.lock() {
        let map = guard.get_or_insert_with(HashMap::new);
        map.insert(connection_id.to_string(), (Instant::now(), value));
    }
}
