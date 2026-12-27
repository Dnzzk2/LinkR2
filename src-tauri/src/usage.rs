//! Cloudflare GraphQL usage for one connection, cached for five minutes.
//! Only current billing period totals are computed here; the time series belongs to the
//! metrics endpoint.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::{billing, ledger, quota, s3, vault};

const ENDPOINT: &str = "https://api.cloudflare.com/client/v4/graphql";
const TTL: Duration = Duration::from_secs(300);

static CACHE: Mutex<Option<HashMap<String, (Instant, Value)>>> = Mutex::new(None);

pub(crate) const CLASS_A: [&str; 16] = [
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
query R2Usage($accountTag: string!, $start: Time!, $storageStart: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      r2OperationsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $start, datetime_lt: $end }) {
        sum { requests }
        dimensions { actionType }
      }
      r2StorageAdaptiveGroups(limit: 10000, filter: { datetime_geq: $storageStart, datetime_lt: $end }, orderBy: [datetime_DESC]) {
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

fn hour_key(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 13 && bytes[10] == b'T' && bytes[..13].is_ascii() {
        return Some(format!("{}:00:00.000Z", &trimmed[..13]));
    }
    None
}

#[derive(Default)]
struct StorageBucketSamples {
    daily_peaks: HashMap<String, f64>,
    latest_any: Option<(String, f64, f64)>,
    latest_complete: Option<(String, f64, f64)>,
}

struct StorageUsageSummary {
    bucket_count: usize,
    storage_bytes: f64,
    byte_days: f64,
    sample_days: usize,
    object_count: f64,
    buckets: Vec<Value>,
}

/// Cloudflare's current hourly storage bucket is still partially aggregated,
/// and can temporarily read as zero. Use the latest sample from a completed
/// hour for the "current" numbers (falling back to the latest sample for a
/// brand-new bucket with no completed hour yet), matching the metrics view.
fn aggregate_cloudflare_storage(
    groups: &[StorageGroup],
    current_hour: &str,
    peak_cutoff: Option<u64>,
) -> StorageUsageSummary {
    let mut storage: HashMap<String, StorageBucketSamples> = HashMap::new();
    for group in groups {
        let Some(dimensions) = group.dimensions.as_ref() else {
            continue;
        };
        let (Some(bucket), Some(datetime)) = (
            dimensions.bucket_name.as_ref(),
            dimensions.datetime.as_ref(),
        ) else {
            continue;
        };
        let Some(hour) = hour_key(datetime) else {
            continue;
        };
        let Some(max) = group.max.as_ref() else {
            continue;
        };
        let Some(payload_size) = max.payload_size else {
            continue;
        };
        let bytes = payload_size + max.metadata_size.unwrap_or(0.0);
        let objects = max.object_count.unwrap_or(0.0);
        let entry = storage.entry(bucket.clone()).or_default();
        // Sum peaks per bucket and UTC day. Peaks in different buckets
        // may not coincide, so this remains a conservative estimate.
        // On renewal day the wider storage query also supplies the last
        // completed hour. Only samples at or after renewal accrue to this bill.
        if peak_cutoff.map_or(true, |start| {
            time::OffsetDateTime::parse(datetime, &time::format_description::well_known::Rfc3339)
                .is_ok_and(|sample| sample.unix_timestamp() >= start as i64)
        }) {
            let peak = entry.daily_peaks.entry(hour[..10].to_string()).or_default();
            *peak = peak.max(bytes);
        }
        if entry
            .latest_any
            .as_ref()
            .map_or(true, |(latest, _, _)| datetime > latest)
        {
            entry.latest_any = Some((datetime.clone(), bytes, objects));
        }
        if hour.as_str() < current_hour
            && entry
                .latest_complete
                .as_ref()
                .map_or(true, |(latest, _, _)| datetime > latest)
        {
            entry.latest_complete = Some((datetime.clone(), bytes, objects));
        }
    }

    let mut storage_bytes = 0f64;
    let mut byte_days = 0f64;
    let mut sample_days = HashSet::new();
    let mut object_count = 0f64;
    let mut buckets = Vec::new();
    for (name, entry) in &storage {
        let bucket_byte_days: f64 = entry.daily_peaks.values().sum();
        byte_days += bucket_byte_days;
        sample_days.extend(entry.daily_peaks.keys());
        let latest = entry.latest_complete.as_ref().or(entry.latest_any.as_ref());
        let (bytes, objects) = latest
            .map(|(_, bytes, objects)| (*bytes, *objects))
            .unwrap_or((0.0, 0.0));
        storage_bytes += bytes;
        object_count += objects;
        buckets.push(json!({
            "name": name,
            "storageBytes": bytes,
            "objectCount": objects,
            "estimatedGBMonths": estimate_gb_months(bucket_byte_days, entry.daily_peaks.len()),
            "sampleDays": entry.daily_peaks.len(),
        }));
    }
    StorageUsageSummary {
        bucket_count: storage.len(),
        storage_bytes,
        byte_days,
        sample_days: sample_days.len(),
        object_count,
        buckets,
    }
}

fn estimate_gb_months(byte_days: f64, samples: usize) -> Option<f64> {
    (samples > 0).then_some(byte_days / 30.0 / 1_000_000_000.0)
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

/// Drop cached usage snapshots without touching in-flight upload reservations.
pub fn invalidate_snapshots() {
    if let Ok(mut guard) = CACHE.lock() {
        if let Some(map) = guard.as_mut() {
            map.clear();
        }
    }
}

pub fn clear_cache() {
    invalidate_snapshots();
    quota::book().clear();
}

pub fn record_operation(connection_id: Option<&str>, kind: char, count: u64) {
    if count == 0 {
        return;
    }
    let Some(meta) = vault::connection_meta(connection_id) else {
        return;
    };
    ledger::record_operation(&meta.account_key, kind, count);
    increment_cached_ops(&meta.account_key, kind, count);
}

fn increment_cached_ops(account: &str, kind: char, count: u64) {
    let prefix = format!("local:{account}:");
    let analytics = format!("analytics:{account}");
    if let Ok(mut guard) = CACHE.lock() {
        if let Some(map) = guard.as_mut() {
            for (key, (_, payload)) in map.iter_mut() {
                if key != &analytics && !key.starts_with(&prefix) {
                    continue;
                }
                if let Some(usage) = payload.get_mut("usage").and_then(Value::as_object_mut) {
                    if usage.get("periodSource").and_then(Value::as_str) == Some("unknown") {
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

fn apply_period(usage: &mut Value, period: billing::Period) {
    usage["periodSource"] = json!(period.source);
    usage["periodIssue"] = json!(period.issue);
    usage["periodStart"] = json!(period.known().then(|| format_iso(period.start)));
    usage["periodEnd"] = json!(period.known().then(|| format_iso(period.end)));
    if !period.known() {
        // Keep the current storage snapshot. Only cumulative values depend
        // on the billing start, including per-bucket estimates.
        for key in ["classA", "classB", "totalOps", "estimatedGBMonths", "sampleDays"] {
            usage[key] = Value::Null;
        }
        usage["legacyOverlap"] = Value::Bool(false);
        if let Some(buckets) = usage["buckets"].as_array_mut() {
            for bucket in buckets {
                bucket["estimatedGBMonths"] = Value::Null;
                bucket["sampleDays"] = Value::Null;
            }
        }
    }
}

fn matches_period(usage: &Value, period: billing::Period) -> bool {
    usage["periodSource"] == period.source
        && (!period.known() || (usage["periodStart"] == format_iso(period.start)
            && usage["periodEnd"] == format_iso(period.end)))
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
    let now = now_secs();
    let period = billing::resolve(&meta, analytics.as_ref(), now, refresh).await;
    let cache_key = if analytics.is_some() {
        format!("analytics:{}", meta.account_key)
    } else {
        format!("local:{}:{}", meta.account_key, bucket)
    };

    if !refresh {
        if let Some(mut cached) = read_cache(&cache_key) {
            let usage = &cached["usage"];
            if matches_period(usage, period)
                && usage["asOf"].as_str().and_then(|date| date.get(..10)) == format_iso(now).get(..10)
            {
                cached["usage"]["periodIssue"] = json!(period.issue);
                return Ok(cached);
            }
        }
    }

    let quota = meta.quota;
    let quota_json = json!({
        "storageGB": quota.storage_gb,
        "classA": quota.class_a,
        "classB": quota.class_b,
    });

    if let Some((account_id, token)) = analytics {
        let mut usage = fetch_cloudflare_usage(&account_id, &token, period, now).await?;
        apply_period(&mut usage, period);
        if usage_storage_known(&usage) {
            let storage = usage["storageBytes"].as_f64().unwrap_or_default();
            quota::book().observe(&cache_key, storage, Instant::now());
        }
        let payload = json!({ "usage": usage, "quota": quota_json });
        write_cache(&cache_key, payload.clone());
        return Ok(payload);
    }

    // Local fallback: billing-period ledger + optional current-bucket scan.
    let mut pages = 0;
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
            pages = scan.pages;
        }
    }

    let scanned = if bucket_count > 0 { &bucket[..] } else { "" };
    let snap = ledger::observe(&meta.account_key, period, now, scanned, storage_bytes, pages)
        .map_err(|_| UsageError::Upstream("无法读取或更新本地用量账本。".into()))?;
    if pages > 0 {
        increment_cached_ops(&meta.account_key, 'A', pages);
    }
    let mut usage = json!({
        "source": "local",
        "storageBytes": storage_bytes,
        "objectCount": object_count,
        "classA": snap.class_a,
        "classB": snap.class_b,
        "totalOps": snap.class_a.saturating_add(snap.class_b),
        "bucketCount": bucket_count,
        "estimatedGBMonths": estimate_gb_months(snap.byte_days, snap.sample_days as usize),
        "sampleDays": snap.sample_days,
        "legacyOverlap": snap.legacy_overlap,
        "asOf": format_iso(now),
    });
    apply_period(&mut usage, period);
    if !bucket.is_empty() {
        quota::book().observe(&cache_key, storage_bytes as f64, Instant::now());
    }
    let payload = json!({ "usage": usage, "quota": quota_json });
    write_cache(&cache_key, payload.clone());
    Ok(payload)
}

/// Storage persists across renewals. Ask for the last 24 hours in the
/// first query even when the new period has no completed hour yet.
fn usage_ranges(period: billing::Period, now: u64) -> impl Iterator<Item = (u64, u64, u64)> {
    let yesterday = now.saturating_sub(86_400);
    let start = if period.known() && period.start < now {
        period.start
    } else {
        // GraphQL requires a non-empty range. Discard these operations below.
        yesterday
    };
    analytics_ranges(start, now).map(move |(from, to)| {
        let storage_from = if from == start { from.min(yesterday) } else { from };
        (from, storage_from, to)
    })
}

async fn fetch_cloudflare_usage(
    account_id: &str,
    token: &str,
    period: billing::Period,
    now: u64,
) -> Result<Value, UsageError> {
    if account_id.len() != 32 || !account_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(UsageError::Upstream(
            "连接缺少有效的 Cloudflare Account ID。".to_string(),
        ));
    }

    let mut peak_cutoff = None;
    let mut groups = Vec::new();
    let mut operations = Vec::new();
    let mut truncated = false;
    for (from, storage_from, to) in usage_ranges(period, now) {
        let account = fetch_usage_range(account_id, token, from, storage_from, to).await?;
        if storage_from < period.start {
            peak_cutoff = Some(period.start);
        }
        let storage = account.storage.ok_or_else(||
            UsageError::Upstream("Cloudflare Analytics 没有返回存储数据。".to_string())
        )?;
        truncated |= storage.len() >= 10_000;
        groups.extend(storage);
        if period.known() && from >= period.start {
            let ops = account.operations.ok_or_else(||
                UsageError::Upstream("Cloudflare Analytics 没有返回操作数据。".to_string())
            )?;
            truncated |= ops.len() >= 10_000;
            operations.extend(ops);
        }
    }
    let current_hour = format_iso(now - now % 3600);
    let storage = aggregate_cloudflare_storage(&groups, &current_hour, peak_cutoff);
    let mut class_a = 0f64;
    let mut class_b = 0f64;
    for group in operations {
        let requests = group.sum.and_then(|sum| sum.requests).unwrap_or(0.0);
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

    Ok(json!({
        "source": "cloudflare",
        "storageBytes": storage.storage_bytes,
        "estimatedGBMonths": estimate_gb_months(storage.byte_days, storage.sample_days),
        "sampleDays": storage.sample_days,
        "truncated": truncated,
        "objectCount": storage.object_count,
        "classA": class_a,
        "classB": class_b,
        // Match the local fallback and the operations chart: Class A + B are
        // the operations we can attribute to Cloudflare billing classes.
        "totalOps": class_a + class_b,
        "bucketCount": storage.bucket_count,
        "buckets": storage.buckets,
        "asOf": format_iso(now),
    }))
}

/// Each GraphQL window is half-open and at most 30 days. The final day of
/// a long billing month must neither drop the first day nor count the cut twice.
pub(crate) fn analytics_ranges(start: u64, now: u64) -> impl Iterator<Item = (u64, u64)> {
    const LIMIT: u64 = 30 * 86_400;
    (start..now)
        .step_by(LIMIT as usize)
        .map(move |from| (from, (from + LIMIT).min(now)))
}

async fn fetch_usage_range(
    account_id: &str,
    token: &str,
    start: u64,
    storage_start: u64,
    end: u64,
) -> Result<Account, UsageError> {
    let start = format_iso(start);
    let storage_start = format_iso(storage_start);
    let end = format_iso(end);
    let client = crate::http_clients::metadata();
    let response = client
        .post(ENDPOINT)
        .bearer_auth(token)
        .json(&json!({
            "query": QUERY,
            "variables": { "accountTag": account_id, "start": start, "storageStart": storage_start, "end": end },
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

    payload
        .data
        .and_then(|data| data.viewer)
        .and_then(|viewer| viewer.accounts)
        .and_then(|accounts| accounts.into_iter().next())
        .ok_or_else(|| {
            UsageError::Upstream("Cloudflare Analytics 没有返回这个账户的数据。".to_string())
        })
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

// A client limit is a guardrail, not a claim about the Cloudflare bill.
// Keep both the current footprint and the already accrued estimate protected.
fn guarded_bytes(usage: &Value) -> f64 {
    let current = usage["storageBytes"].as_f64().unwrap_or_default();
    let accrued = usage["estimatedGBMonths"].as_f64().unwrap_or_default() * 1_000_000_000.0;
    current.max(accrued)
}

fn usage_storage_known(usage: &Value) -> bool {
    usage["bucketCount"].as_u64().unwrap_or(0) > 0
}

fn usage_scope_key(meta: &vault::ConnectionMeta, bucket: &str) -> String {
    let resolved_bucket = if bucket.is_empty() {
        meta.bucket.as_deref().unwrap_or("")
    } else {
        bucket
    };
    if vault::analytics_target(&meta.id).is_some() {
        format!("analytics:{}", meta.account_key)
    } else {
        format!("local:{}:{}", meta.account_key, resolved_bucket)
    }
}

fn unknown_usage_message(action: QuotaAction) -> String {
    format!("无法确认当前用量，已按偏好阻止{}。", action.label())
}

fn require_period(policy: &vault::QuotaPolicy, unknown: bool) -> Result<(), String> {
    if unknown && policy.unknown_usage == "block"
        && (policy.block_on_storage || policy.block_on_class_a || policy.block_on_class_b)
    {
        return Err("账期待确认，请同步 Cloudflare 账期或填写账单日。".into());
    }
    Ok(())
}

fn unknown_storage_message(action: QuotaAction) -> String {
    format!("无法确认当前存储用量，已按偏好阻止{}。", action.label())
}

pub(crate) const CHECK_PAUSED: &str = "额度保护已暂停校验";

/// Serialize the policy decision and ledger increment with other Class B
/// reads for this account. Never hold a network lane while checking usage:
/// an uncached strict policy can itself need a bucket scan.
pub(crate) async fn begin_download(id: &str, bucket: &str) -> Result<(), String> {
    let Some(meta) = vault::connection_meta(Some(id)) else {
        // Only the explicit loopback S3 test fixture runs without a vault.
        #[cfg(test)]
        if id == "test" {
            return Ok(());
        }
        return Err("无法确认下载连接，请刷新后重试。".into());
    };
    let lane = format!("class-b-budget:{}", meta.account_key);
    let _permit = crate::rate_limit::acquire_lane(&lane, 1).await;
    assert_quota(Some(id), bucket, QuotaAction::Download, 0).await?;
    record_operation(Some(id), 'B', 1);
    Ok(())
}

/// Reserve a Class B attempt before each HEAD, including retries. Never issue
/// an extra remote LIST merely to decide whether to check a local receipt.
pub(crate) async fn begin_checked_head(id: &str, bucket: &str) -> Result<(), String> {
    let meta = vault::connection_meta(Some(id)).ok_or(CHECK_PAUSED)?;
    let lane = format!("class-b-budget:{}", meta.account_key);
    let _permit = crate::rate_limit::acquire_lane(&lane, 1).await;
    let policy = vault::quota_policy_typed();
    let protected = policy.block_downloads || policy.block_uploads || policy.block_copies || policy.block_lists;
    if protected {
        let now = now_secs();
        let analytics = vault::analytics_target(id);
        let period = billing::resolve(&meta, analytics.as_ref(), now, false).await;
        require_period(&policy, !period.known()).map_err(|_| CHECK_PAUSED.to_string())?;
        let key = usage_scope_key(&meta, bucket);
        let cached = read_cache(&key).filter(|value| matches_period(&value["usage"], period));
        let data = if cached.is_some() || analytics.is_none() {
            cached
        } else {
            for_connection(id, bucket, false).await.ok()
        };
        let usage = data.as_ref().and_then(|value| value.get("usage"));
        if policy.unknown_usage == "block"
            && (usage.is_some_and(|u| u["truncated"] == true)
                || (analytics.is_some() && usage.is_none())
                || (policy.block_on_storage && !usage.is_some_and(usage_storage_known)))
        {
            return Err(CHECK_PAUSED.into());
        }
        let local = if analytics.is_none() && period.known() {
            Some(ledger::observe(&meta.account_key, period, now, "", 0, 0).map_err(|_| CHECK_PAUSED)?)
        } else {
            None
        };
        let class_a = local.as_ref().map(|s| s.class_a as f64).or_else(|| usage?.get("classA")?.as_f64());
        let class_b = local.as_ref().map(|s| s.class_b as f64).or_else(|| usage?.get("classB")?.as_f64());
        let (reserved, pending) = quota::book().overhead(&meta.account_key, Instant::now());
        let storage = usage.map(guarded_bytes).unwrap_or_default() + reserved.saturating_add(pending) as f64;
        // Automatic checks are optional even if interactive downloads are allowed.
        let checks = vault::QuotaPolicy { block_downloads: true, ..policy };
        evaluate_quota(&checks, &meta.quota, storage, class_a, class_b.map(|n| n+1.),
            QuotaAction::Download, 0).map_err(|_| CHECK_PAUSED.to_string())?;
    }
    record_operation(Some(id), 'B', 1);
    Ok(())
}

/// Enforce the user's quota policy before an S3 action without reserving. Storage
/// checks include in-flight upload reservations and pending completions, keyed
/// by the Cloudflare account.
/// Returns `Err(message)` when blocked (HTTP 403).
pub async fn assert_quota(
    connection_id: Option<&str>,
    bucket: &str,
    action: QuotaAction,
    expected_bytes: u64,
) -> Result<(), String> {
    let Some(meta) = vault::connection_meta(connection_id) else {
        return Ok(());
    };
    let policy = vault::quota_policy_typed();
    if !action.blocked_by(&policy) {
        return Ok(());
    }

    if matches!(action, QuotaAction::Upload | QuotaAction::Copy) {
        // Writes share the same account-wide aggregation as routing previews.
        let usage = combined_account_usage(&meta, bucket).await;
        match account_usage_decision(&policy, &usage, action) {
            Err(message) => return Err(message),
            Ok(false) => return Ok(()),
            Ok(true) => {
                let (reserved, pending) =
                    quota::book().overhead(&meta.account_key, Instant::now());
                let observed_storage = if usage.storage_known {
                    usage.storage_bytes
                } else {
                    0.0
                };
                return evaluate_quota(
                    &policy,
                    &meta.quota,
                    observed_storage + (reserved.saturating_add(pending)) as f64,
                    usage.class_a,
                    usage.class_b,
                    action,
                    expected_bytes,
                );
            }
        }
    }

    let payload = match for_connection(&meta.id, bucket, false).await {
        Ok(value) => value,
        Err(_) => {
            if policy.unknown_usage == "block" {
                return Err(unknown_usage_message(action));
            }
            return Ok(());
        }
    };

    let Some(usage) = payload.get("usage") else {
        return Ok(());
    };
    require_period(&policy, usage["periodSource"] == "unknown")?;
    if !usage_storage_known(usage) && policy.block_on_storage && policy.unknown_usage == "block" {
        return Err(unknown_storage_message(action));
    }
    if usage["truncated"] == true && policy.unknown_usage == "block" {
        return Err(unknown_usage_message(action));
    }
    let observed_storage = guarded_bytes(usage);
    let (reserved, pending) = quota::book().overhead(&meta.account_key, Instant::now());
    let storage_bytes =
        observed_storage + (reserved.saturating_add(pending)) as f64;
    let class_a = usage.get("classA").and_then(Value::as_f64);
    let class_b = usage.get("classB").and_then(Value::as_f64);

    evaluate_quota(
        &policy,
        &meta.quota,
        storage_bytes,
        class_a,
        if matches!(action, QuotaAction::Download) { class_b.map(|n| n + 1.0) } else { class_b },
        action,
        expected_bytes,
    )
}

async fn reserve_bytes(
    meta: &vault::ConnectionMeta,
    bucket: &str,
    key: quota::ReservationKey,
    bytes: u64,
    ttl: std::time::Duration,
    action: QuotaAction,
) -> Result<quota::ReservationGrant, String> {
    let policy = vault::quota_policy_typed();
    if !action.blocked_by(&policy) {
        // The observe preset records usage but never reserves.
        return Ok(quota::ReservationGrant::skipped(key));
    }

    let usage = combined_account_usage(meta, bucket).await;
    let enforce = match account_usage_decision(&policy, &usage, action) {
        Err(message) => return Err(message),
        Ok(enforce) => enforce,
    };
    let observed_storage = if usage.storage_known {
        usage.storage_bytes
    } else {
        0.0
    };
    let now = Instant::now();
    quota::book().reserve(quota::ReservationRequest {
        action,
        key,
        bytes,
        ttl,
        enforce,
        observed_storage,
        class_a: usage.class_a,
        class_b: usage.class_b,
        policy: &policy,
        quota: &meta.quota,
        now,
    })
}

/// Reserve bytes for one multipart part. Re-signing the same part with the same
/// size adds no new reservation; signing still counts as a new Class A request.
pub async fn reserve_part(
    connection_id: Option<&str>,
    bucket: &str,
    object_key: &str,
    upload_id: &str,
    part_number: u32,
    size: u64,
) -> Result<quota::ReservationGrant, String> {
    let Some(meta) = vault::connection_meta(connection_id) else {
        return Ok(quota::ReservationGrant::skipped(
            quota::ReservationKey::part("", "", bucket, object_key, upload_id, part_number),
        ));
    };
    let reservation_key = quota::ReservationKey::part(
        &meta.account_key,
        &meta.id,
        bucket,
        object_key,
        upload_id,
        part_number,
    );
    reserve_bytes(
        &meta,
        bucket,
        reservation_key,
        size,
        quota::PART_RESERVATION_TTL,
        QuotaAction::Upload,
    )
    .await
}

/// Reserve bytes for a presigned single PUT. The reservation expires with the
/// presigned URL because the direct PUT has no completion callback.
pub async fn reserve_single(
    connection_id: Option<&str>,
    bucket: &str,
    object_key: &str,
    size: u64,
) -> Result<quota::ReservationGrant, String> {
    let Some(meta) = vault::connection_meta(connection_id) else {
        return Ok(quota::ReservationGrant::skipped(
            quota::ReservationKey::single("", "", bucket, object_key),
        ));
    };
    let reservation_key = quota::ReservationKey::single(
        &meta.account_key,
        &meta.id,
        bucket,
        object_key,
    );
    reserve_bytes(
        &meta,
        bucket,
        reservation_key,
        size,
        quota::SINGLE_RESERVATION_TTL,
        QuotaAction::Upload,
    )
    .await
}

pub(crate) async fn reserve_copy(
    id: &str,
    bucket: &str,
    key: &str,
    growth: u64,
) -> Result<(quota::ReservationGrant, String), String> {
    let meta = vault::connection_meta(Some(id)).ok_or("对应的 R2 连接已不存在。")?;
    let reservation = quota::ReservationKey::copy(&meta.account_key, id, bucket, key);
    let scope = usage_scope_key(&meta, bucket);
    let grant = reserve_bytes(
        &meta, bucket, reservation, growth, quota::SINGLE_RESERVATION_TTL, QuotaAction::Copy,
    ).await?;
    Ok((grant, scope))
}

pub fn release_reservation(grant: &quota::ReservationGrant) {
    quota::book().rollback(grant, Instant::now());
}

/// Called only after S3 confirms the multipart completion. The reserved parts
/// become a pending increment until a usage refresh observes the new object.
pub fn complete_multipart_upload(
    connection_id: Option<&str>,
    bucket: &str,
    upload_id: &str,
) -> u64 {
    let Some(meta) = vault::connection_meta(connection_id) else {
        return 0;
    };
    let scope = usage_scope_key(&meta, bucket);
    quota::book().complete(&meta.account_key, &meta.id, upload_id, &scope, Instant::now())
}

/// Called only after S3 confirms the abort (or reports NoSuchUpload). Pending
/// completions are untouched; a repeated abort is harmless.
pub fn abort_multipart_upload(connection_id: Option<&str>, upload_id: &str) {
    let Some(meta) = vault::connection_meta(connection_id) else {
        return;
    };
    quota::book().release_upload(&meta.account_key, &meta.id, upload_id, Instant::now());
}

/// Server-side quick upload finished its PUT: move the reservation into the
/// pending layer instead of releasing it immediately.
pub fn complete_single_upload(
    connection_id: Option<&str>,
    bucket: &str,
    object_key: &str,
) -> u64 {
    let Some(meta) = vault::connection_meta(connection_id) else {
        return 0;
    };
    let reservation_key = quota::ReservationKey::single(
        &meta.account_key,
        &meta.id,
        bucket,
        object_key,
    );
    let scope = usage_scope_key(&meta, bucket);
    quota::book().complete_single(&reservation_key, &scope, Instant::now())
}

/// Failed or cancelled presigned PUT: release the single reservation. Repeated
/// calls are harmless and never touch multipart reservations.
pub fn release_single_upload(
    connection_id: Option<&str>,
    bucket: &str,
    object_key: &str,
) -> bool {
    let Some(meta) = vault::connection_meta(connection_id) else {
        return false;
    };
    let reservation_key = quota::ReservationKey::single(
        &meta.account_key,
        &meta.id,
        bucket,
        object_key,
    );
    quota::book().release_single(&reservation_key, Instant::now())
}

#[derive(Clone, Default)]
struct AccountUsage {
    source: String,
    storage_bytes: f64,
    class_a: Option<f64>,
    class_b: Option<f64>,
    bucket_count: u64,
    storage_known: bool,
    period_unknown: bool,
    fetch_failed: bool,
}

/// Combine local fallback usage entries. Entries are keyed by bucket so two
/// connections pointing at the same bucket in one account are counted once.
fn combine_local_usages(entries: &[(String, Value)]) -> AccountUsage {
    let mut seen: HashSet<&str> = HashSet::new();
    let mut combined = AccountUsage {
        source: "local".to_string(),
        ..AccountUsage::default()
    };
    for (bucket, usage) in entries {
        if !seen.insert(bucket.as_str()) {
            continue;
        }
        combined.storage_bytes += guarded_bytes(usage);
        combined.period_unknown |= usage["periodSource"] == "unknown";
        combined.bucket_count += usage
            .get("bucketCount")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        // Each scan increments the same account counters. Take the latest
        // high-water marks rather than summing duplicates or freezing the first.
        for (counter, name) in [(&mut combined.class_a, "classA"), (&mut combined.class_b, "classB")] {
            if let Some(value) = usage[name].as_f64() {
                *counter = Some(counter.unwrap_or_default().max(value));
            }
        }
    }
    combined.storage_known = combined.bucket_count > 0;
    combined
}

async fn combined_account_usage(
    meta: &vault::ConnectionMeta,
    active_bucket: &str,
) -> AccountUsage {
    let connections = vault::connection_metas();
    let mut local_entries: Vec<(String, Value)> = Vec::new();
    let mut fetch_failed = false;
    for connection in connections
        .iter()
        .filter(|connection| connection.account_key == meta.account_key)
    {
        let bucket = if connection.id == meta.id && !active_bucket.is_empty() {
            active_bucket.to_string()
        } else {
            connection.bucket.clone().unwrap_or_default()
        };
        match for_connection(&connection.id, &bucket, false).await {
            Ok(payload) => {
                let Some(usage) = payload.get("usage") else {
                    fetch_failed = true;
                    continue;
                };
                if usage.get("source").and_then(Value::as_str) == Some("cloudflare") {
                    // Analytics is already account-wide and authoritative.
                    return AccountUsage {
                        source: "cloudflare".to_string(),
                        storage_bytes: guarded_bytes(usage),
                        class_a: usage.get("classA").and_then(Value::as_f64),
                        class_b: usage.get("classB").and_then(Value::as_f64),
                        bucket_count: usage
                            .get("bucketCount")
                            .and_then(Value::as_u64)
                            .unwrap_or(0),
                        storage_known: usage_storage_known(usage),
                        period_unknown: usage["periodSource"] == "unknown",
                        fetch_failed: usage["truncated"] == true,
                    };
                }
                let key = if bucket.is_empty() {
                    format!("conn:{}", connection.id)
                } else {
                    bucket
                };
                local_entries.push((key, usage.clone()));
            }
            Err(_) => {
                fetch_failed = true;
            }
        }
    }
    let mut combined = combine_local_usages(&local_entries);
    combined.fetch_failed = fetch_failed;
    combined
}

#[derive(Debug, Clone, PartialEq)]
pub struct UploadPreviewResult {
    pub allowed: bool,
    pub reason: Option<String>,
    pub usage_known: bool,
    pub storage_known: bool,
    pub worst_percent: Option<f64>,
    pub storage_percent: f64,
    pub class_a_percent: f64,
    pub class_b_percent: f64,
}

fn percent(value: f64, limit: f64) -> f64 {
    if limit <= 0.0 {
        0.0
    } else {
        (value / limit) * 100.0
    }
}

/// Decide whether an account usage snapshot can be enforced. `Ok(false)` means
/// the current preference allows continuing without an evaluation (observe
/// mode or unknown usage allowed); `Ok(true)` means compare the numbers.
fn account_usage_decision(
    policy: &vault::QuotaPolicy,
    usage: &AccountUsage,
    action: QuotaAction,
) -> Result<bool, String> {
    if !action.blocked_by(policy) {
        return Ok(false);
    }
    require_period(policy, usage.period_unknown)?;
    if usage.fetch_failed {
        if policy.unknown_usage == "block" {
            return Err(unknown_usage_message(action));
        }
        return Ok(false);
    }
    if !usage.storage_known && policy.block_on_storage && policy.unknown_usage == "block" {
        return Err(unknown_storage_message(action));
    }
    Ok(true)
}

/// Pure read-only evaluation shared by the preview endpoint. No reservation is
/// written. Unknown-usage handling and hard thresholds mirror `assert_quota`.
fn evaluate_account_upload(
    policy: &vault::QuotaPolicy,
    quota: &vault::Quota,
    usage: &AccountUsage,
    overhead: u64,
    expected_bytes: u64,
) -> UploadPreviewResult {
    let storage_limit = quota.storage_gb * 1_000_000_000.0;
    let storage_observed = if usage.storage_known {
        usage.storage_bytes
    } else {
        0.0
    };
    let storage_with_overhead = storage_observed + overhead as f64;
    let storage_projected = storage_with_overhead + expected_bytes as f64;
    let storage_percent = if usage.storage_known {
        percent(storage_projected, storage_limit)
    } else {
        0.0
    };
    let class_a_percent = usage
        .class_a
        .map(|value| percent(value, quota.class_a))
        .unwrap_or(0.0);
    let class_b_percent = usage
        .class_b
        .map(|value| percent(value, quota.class_b))
        .unwrap_or(0.0);
    let usage_known = usage.storage_known && !usage.fetch_failed && !usage.period_unknown;
    let worst_percent = usage_known.then(|| {
        storage_percent
            .max(class_a_percent)
            .max(class_b_percent)
    });

    let mut allowed = true;
    let mut reason = None;
    match account_usage_decision(policy, usage, QuotaAction::Upload) {
        Err(message) => {
            allowed = false;
            reason = Some(message);
        }
        Ok(true) => {
            if let Err(message) = evaluate_quota(
                policy,
                quota,
                storage_with_overhead,
                usage.class_a,
                usage.class_b,
                QuotaAction::Upload,
                expected_bytes,
            ) {
                allowed = false;
                reason = Some(message);
            }
        }
        Ok(false) => {}
    }

    UploadPreviewResult {
        allowed,
        reason,
        usage_known,
        storage_known: usage.storage_known && !usage.fetch_failed,
        worst_percent,
        storage_percent,
        class_a_percent,
        class_b_percent,
    }
}

/// A resumed upload already owns reservations for its parts or single PUT.
/// The preview credits them once instead of adding the full expected size on
/// top of the same bytes.
#[derive(Clone, Debug, Default)]
pub struct UploadClaim {
    pub key: String,
    pub upload_id: String,
}

/// Read-only preview for upload routing. It combines every connection in the
/// Cloudflare account, includes in-flight reservations and pending completed
/// increments, adds the expected upload size, and never creates a reservation.
pub async fn upload_preview(
    connection_id: &str,
    bucket: &str,
    expected_bytes: u64,
    claims: &[UploadClaim],
) -> Result<Value, String> {
    let Some(meta) = vault::connection_meta(Some(connection_id)) else {
        return Err("连接不存在。".to_string());
    };
    let policy = vault::quota_policy_typed();
    let usage = combined_account_usage(&meta, bucket).await;
    let now = Instant::now();
    let (reserved, pending) = quota::book().overhead(&meta.account_key, now);
    let quota_claims: Vec<quota::ReservationClaim> = claims
        .iter()
        .map(|claim| quota::ReservationClaim {
            connection_id: meta.id.clone(),
            bucket: bucket.to_string(),
            object_key: claim.key.clone(),
            upload_id: claim.upload_id.clone(),
        })
        .collect();
    let credited = quota::book().reserved_for(&meta.account_key, &quota_claims, now);
    let overhead = reserved.saturating_sub(credited).saturating_add(pending);
    let preview = evaluate_account_upload(
        &policy,
        &meta.quota,
        &usage,
        overhead,
        expected_bytes,
    );
    // Eligibility for the first routing pass ignores the newly expected bytes:
    // conflicts may later skip files and reduce the real total. The write-time
    // validation still uses `allowed` with the final planned list.
    let eligible = evaluate_account_upload(&policy, &meta.quota, &usage, overhead, 0).allowed;
    let projected_storage = (if usage.storage_known {
        usage.storage_bytes
    } else {
        0.0
    }) + overhead as f64
        + expected_bytes as f64;
    Ok(json!({
        "allowed": preview.allowed,
        "eligible": eligible,
        "reason": preview.reason,
        "usageKnown": preview.usage_known,
        "storageKnown": preview.storage_known,
        "worstPercent": preview.worst_percent,
        "storagePercent": preview.storage_percent,
        "classAPercent": preview.class_a_percent,
        "classBPercent": preview.class_b_percent,
        "storageBytes": projected_storage,
        "reservedBytes": reserved,
        "pendingBytes": pending,
        "creditedBytes": credited,
        "accountKey": meta.account_key,
        "source": usage.source,
    }))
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
    fn long_month_splits_into_contiguous_half_open_requests() {
        let day = 86_400;
        let start = days_from_civil(2026, 12, 18) as u64 * day + 12_345;
        let cut = start + 30 * day;
        let end = start + 31 * day;
        assert_eq!(analytics_ranges(start, start).count(), 0);
        assert_eq!(analytics_ranges(start, cut).collect::<Vec<_>>(), [(start, cut)]);
        let ranges = analytics_ranges(start, end).collect::<Vec<_>>();
        assert_eq!(ranges, [(start, cut), (cut, end)]);
        for (event, times) in [(start-1, 0), (start, 1), (cut, 1), (end-1, 1), (end, 0)] {
            assert_eq!(ranges.iter().filter(|(a,b)| (*a..*b).contains(&event)).count(), times);
        }
        assert!(QUERY.contains("datetime_geq: $start, datetime_lt: $end"));
        assert!(QUERY.contains("datetime_geq: $storageStart, datetime_lt: $end"));
        let period = billing::Period { start, end, source: "subscription", issue: None };
        assert_eq!(
            usage_ranges(period, end - 1).collect::<Vec<_>>(),
            [(start, start, cut), (cut, cut, end - 1)]
        );
    }

    #[test]
    fn renewal_keeps_current_storage_without_carrying_previous_usage() {
        let start = days_from_civil(2027, 1, 18) as u64 * 86_400 + 600;
        let period = billing::Period {
            start,
            end: start + 31 * 86_400,
            source: "subscription",
            issue: None,
        };
        let (from, storage_from, to) = usage_ranges(period, start).next().unwrap();
        assert!(from < period.start); // No operations belong to this empty window.
        assert_eq!((storage_from, to), (start - 86_400, start));
        assert_eq!(
            usage_ranges(period, start + 600).next(),
            Some((start, start + 600 - 86_400, start + 600))
        );
        let groups: Vec<StorageGroup> = serde_json::from_value(json!([
            {"max":{"payloadSize":90e9}, "dimensions":{"bucketName":"files","datetime":"2027-01-17T23:40:00Z"}},
            {"max":{"payloadSize":50e9}, "dimensions":{"bucketName":"files","datetime":"2027-01-18T00:09:59Z"}},
            {"max":{"payloadSize":3e9}, "dimensions":{"bucketName":"files","datetime":"2027-01-18T00:10:00Z"}}
        ])).unwrap();
        let hour = "2027-01-18T00:00:00.000Z";
        let initial = aggregate_cloudflare_storage(&groups[..2], hour, Some(start));
        assert_eq!(initial.storage_bytes, 90e9);
        assert_eq!(initial.sample_days, 0);
        assert!(initial.buckets[0]["estimatedGBMonths"].is_null());
        let sampled = aggregate_cloudflare_storage(&groups, hour, Some(start));
        assert_eq!(sampled.sample_days, 1);
        assert_eq!(sampled.byte_days, 3e9);
        assert_eq!(sampled.buckets[0]["estimatedGBMonths"], 0.1);
        assert!(!usage_storage_known(&json!({"source":"cloudflare","bucketCount":0})));
    }

    #[test]
    fn unconfirmed_dates_never_publish_calendar_totals_or_hide_current_storage() {
        let now = days_from_civil(2027, 1, 1) as u64 * 86_400;
        let mut usage = json!({
            "storageBytes": 321, "classA": 5, "classB": 6, "totalOps": 11,
            "estimatedGBMonths": 2, "sampleDays": 1,
            "buckets": [{"name": "items", "storageBytes": 321, "estimatedGBMonths": 2}]
        });
        let unknown = billing::fallback(now, None);
        apply_period(&mut usage, unknown);
        assert_eq!(usage["storageBytes"], 321);
        assert_eq!(usage["buckets"][0]["storageBytes"], 321);
        assert!(usage["buckets"][0]["estimatedGBMonths"].is_null());
        for key in ["periodStart", "periodEnd", "classA", "classB", "totalOps", "estimatedGBMonths", "sampleDays"] {
            assert!(usage[key].is_null(), "{key}");
        }
        assert!(matches_period(&usage, unknown));
        let confirmed = billing::fallback(now, Some(18));
        assert!(!matches_period(&usage, confirmed));
        apply_period(&mut usage, confirmed);
        assert_eq!(usage["periodStart"], "2026-12-18T00:00:00.000Z");
        assert_eq!(usage["periodEnd"], "2027-01-18T00:00:00.000Z");
        assert!(!matches_period(&usage, unknown));
    }

    #[test]
    fn missing_billing_day_respects_policy_and_current_storage_protection() {
        let mut policy = vault::QuotaPolicy::default();
        let quota = vault::Quota::default();
        let usage = combine_local_usages(&[("items".into(), json!({
            "periodSource": "unknown", "storageBytes": 1, "bucketCount": 1, "classA": null, "classB": null
        }))]);
        let check = |policy: &vault::QuotaPolicy, bytes| evaluate_account_upload(policy, &quota, &usage, 0, bytes);
        assert!(check(&policy, 0).allowed);
        assert!(!check(&policy, 0).usage_known);
        assert!(!check(&policy, 10_000_000_000).allowed);
        policy.unknown_usage = "block".into();
        assert!(!check(&policy, 0).allowed);
        assert!(check(&policy, 0).reason.unwrap().contains("账期"));
    }

    #[test]
    fn invalidate_snapshots_clears_cached_usage() {
        write_cache("invalidate-test", json!({ "usage": {} }));
        assert!(read_cache("invalidate-test").is_some());
        invalidate_snapshots();
        assert!(read_cache("invalidate-test").is_none());
    }

    #[test]
    fn storage_uses_daily_peaks_not_hourly_averages_or_current_storage() {
        let samples: Vec<StorageGroup> = serde_json::from_value(json!([
            {"max":{"payloadSize": 15e9}, "dimensions":{"bucketName":"one", "datetime":"2026-12-17T09:00:00Z"}},
            {"max":{"payloadSize": 2e9}, "dimensions":{"bucketName":"one", "datetime":"2026-12-17T10:00:00Z"}},
            {"max":{"payloadSize": 0}, "dimensions":{"bucketName":"one", "datetime":"2026-12-18T10:00:00Z"}}
        ])).unwrap();
        let summary = aggregate_cloudflare_storage(&samples, "2026-12-18T11:00:00.000Z", None);
        assert_eq!(summary.storage_bytes, 0.);
        assert_eq!(summary.sample_days, 2);
        assert_eq!(estimate_gb_months(summary.byte_days, summary.sample_days), Some(0.5));
        assert_eq!(estimate_gb_months(0., 0), None);
        assert_eq!(guarded_bytes(&json!({"estimatedGBMonths":0.5,"storageBytes":0})), 5e8);
        assert_eq!(guarded_bytes(&json!({"estimatedGBMonths":0.5,"storageBytes":3e9})), 3e9);
    }

    #[test]
    fn usage_storage_ignores_partially_aggregated_current_hour() {
        let account: Account = serde_json::from_value(json!({
            "r2StorageAdaptiveGroups": [
                // Completed hour: this is the value that should be shown.
                {"max": {"payloadSize": 120, "metadataSize": 20, "objectCount": 3},
                 "dimensions": {"bucketName": "a", "datetime": "2026-12-17T09:05:00Z"}},
                // The current hour is still partial and may temporarily be zero.
                {"max": {"payloadSize": 0, "metadataSize": 0, "objectCount": 0},
                 "dimensions": {"bucketName": "a", "datetime": "2026-12-17T10:05:00Z"}},
                {"max": {"payloadSize": 80, "metadataSize": 0, "objectCount": 2},
                 "dimensions": {"bucketName": "b", "datetime": "2026-12-17T09:10:00Z"}},
                // No completed sample yet: keep the new bucket's latest sample as fallback.
                {"max": {"payloadSize": 50, "metadataSize": 0, "objectCount": 1},
                 "dimensions": {"bucketName": "c", "datetime": "2026-12-17T10:05:00Z"}}
            ]
        }))
        .expect("account");

        let summary = aggregate_cloudflare_storage(
            account.storage.as_deref().unwrap_or(&[]),
            "2026-12-17T10:00:00.000Z",
            None,
        );
        assert_eq!(summary.storage_bytes, 270.0);
        assert_eq!(summary.object_count, 6.0);
        assert_eq!(summary.bucket_count, 3);
    }

    #[test]
    fn usage_storage_picks_the_latest_completed_sample_per_bucket() {
        let account: Account = serde_json::from_value(json!({
            "r2StorageAdaptiveGroups": [
                {"max": {"payloadSize": 10, "metadataSize": 0, "objectCount": 1},
                 "dimensions": {"bucketName": "a", "datetime": "2026-12-17T08:05:00Z"}},
                {"max": {"payloadSize": 20, "metadataSize": 5, "objectCount": 4},
                 "dimensions": {"bucketName": "a", "datetime": "2026-12-17T09:55:00Z"}}
            ]
        }))
        .expect("account");
        let summary = aggregate_cloudflare_storage(
            account.storage.as_deref().unwrap_or(&[]),
            "2026-12-17T10:00:00.000Z",
            None,
        );
        assert_eq!(summary.storage_bytes, 25.0);
        assert_eq!(summary.object_count, 4.0);
    }

    #[test]
    fn usage_storage_exposes_bucket_snapshots_for_bucket_cards() {
        let account: Account = serde_json::from_value(json!({
            "r2StorageAdaptiveGroups": [
                {"max": {"payloadSize": 100, "metadataSize": 0, "objectCount": 2},
                 "dimensions": {"bucketName": "a", "datetime": "2026-12-17T09:05:00Z"}},
                {"max": {"payloadSize": 50, "metadataSize": 0, "objectCount": 1},
                 "dimensions": {"bucketName": "b", "datetime": "2026-12-17T09:10:00Z"}},
                {"max": {"payloadSize": 999, "metadataSize": 0, "objectCount": 9},
                 "dimensions": {"bucketName": "a", "datetime": "2026-12-17T10:05:00Z"}}
            ]
        }))
        .expect("account");
        let summary = aggregate_cloudflare_storage(
            account.storage.as_deref().unwrap_or(&[]),
            "2026-12-17T10:00:00.000Z",
            None,
        );
        let snapshot = |name: &str| {
            summary
                .buckets
                .iter()
                .find(|bucket| bucket["name"] == name)
                .unwrap_or_else(|| panic!("missing bucket {name}"))
        };
        assert_eq!(snapshot("a")["storageBytes"], 100.0);
        assert_eq!(snapshot("a")["objectCount"], 2.0);
        assert_eq!(snapshot("b")["storageBytes"], 50.0);
        assert_eq!(snapshot("b")["objectCount"], 1.0);
    }

    #[test]
    fn evaluate_quota_enforces_presets_early_block_and_expected_bytes() {
        let quota = vault::Quota {
            storage_gb: 1.0,
            class_a: 1000.0,
            class_b: 10_000.0,
        };
        let balanced = vault::QuotaPolicy { hard_percent: 100, ..Default::default() };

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

    fn test_usage(storage: f64, class_a: f64, class_b: f64) -> AccountUsage {
        AccountUsage {
            source: "local".to_string(),
            storage_bytes: storage,
            class_a: Some(class_a),
            class_b: Some(class_b),
            bucket_count: 1,
            storage_known: true,
            period_unknown: false,
            fetch_failed: false,
        }
    }

    #[test]
    fn upload_preview_blocks_at_the_policy_hard_threshold_with_headroom_left() {
        let quota = vault::Quota {
            storage_gb: 1.0,
            class_a: 1_000_000.0,
            class_b: 1_000_000.0,
        };
        let mut policy = vault::QuotaPolicy::default();
        policy.hard_percent = 80;
        // 85% storage triggers the 80% hard threshold even though 100% is not reached.
        let usage = test_usage(850_000_000.0, 0.0, 0.0);
        let result = evaluate_account_upload(&policy, &quota, &usage, 0, 0);
        assert!(!result.allowed);
        assert!(result.reason.as_deref().unwrap().contains("存储"));
        assert_eq!(result.worst_percent, Some(85.0));

        // Under the hard threshold the preview is allowed and includes expected bytes.
        let usage = test_usage(700_000_000.0, 0.0, 0.0);
        let result = evaluate_account_upload(&policy, &quota, &usage, 0, 50_000_000);
        assert!(result.allowed);
        assert_eq!(result.worst_percent, Some(75.0));
    }

    #[test]
    fn preview_eligibility_ignores_expected_bytes_for_conflict_handling() {
        let quota = vault::Quota {
            storage_gb: 1.0,
            class_a: 1_000_000.0,
            class_b: 1_000_000.0,
        };
        let policy = vault::QuotaPolicy::default();
        let usage = test_usage(700_000_000.0, 0.0, 0.0);

        // 700 MB + 500 MB expected = 120%: the final write check blocks.
        let actual = evaluate_account_upload(&policy, &quota, &usage, 0, 500_000_000);
        assert!(!actual.allowed);
        assert_eq!(actual.worst_percent, Some(120.0));

        // Without the new bytes the account is 70%: initial routing may still
        // enter conflict handling, where Skip could reduce the real total.
        let eligible = evaluate_account_upload(&policy, &quota, &usage, 0, 0);
        assert!(eligible.allowed);
        assert_eq!(eligible.worst_percent, Some(70.0));
    }

    #[test]
    fn upload_preview_honors_unknown_usage_allow_and_block() {
        let quota = vault::Quota {
            storage_gb: 1.0,
            class_a: 1_000_000.0,
            class_b: 1_000_000.0,
        };
        let mut usage = test_usage(0.0, 0.0, 0.0);
        usage.fetch_failed = true;

        let mut allow = vault::QuotaPolicy::default();
        allow.unknown_usage = "allow".to_string();
        let result = evaluate_account_upload(&allow, &quota, &usage, 0, 10);
        assert!(result.allowed);
        assert!(!result.usage_known);
        assert_eq!(result.worst_percent, None);

        let mut block = allow.clone();
        block.unknown_usage = "block".to_string();
        let result = evaluate_account_upload(&block, &quota, &usage, 0, 10);
        assert!(!result.allowed);
        assert!(result.reason.is_some());

        // Storage can be unknown even when the usage request itself succeeded.
        let mut unknown_storage = test_usage(0.0, 0.0, 0.0);
        unknown_storage.bucket_count = 0;
        unknown_storage.storage_known = false;
        let result = evaluate_account_upload(&allow, &quota, &unknown_storage, 0, 10);
        assert!(result.allowed);
        assert!(!result.storage_known);
        let result = evaluate_account_upload(&block, &quota, &unknown_storage, 0, 10);
        assert!(!result.allowed);
    }

    #[test]
    fn local_account_usage_dedupes_the_same_bucket_across_connections() {
        let bucket = json!({
            "source": "local",
            "storageBytes": 100.0,
            "bucketCount": 1,
            "classA": 7.0,
            "classB": 3.0,
        });
        let other = json!({
            "source": "local",
            "storageBytes": 200.0,
            "bucketCount": 1,
            "classA": 7.0,
            "classB": 3.0,
        });
        let combined = combine_local_usages(&[
            ("media".to_string(), bucket.clone()),
            ("media".to_string(), bucket),
            ("logs".to_string(), other),
        ]);
        assert_eq!(combined.storage_bytes, 300.0);
        assert_eq!(combined.bucket_count, 2);
        assert!(combined.storage_known);
        assert_eq!(combined.class_a, Some(7.0));
    }

    #[test]
    fn upload_preview_counts_reservations_and_expected_bytes_together() {
        let quota = vault::Quota {
            storage_gb: 1.0,
            class_a: 1_000_000.0,
            class_b: 1_000_000.0,
        };
        let policy = vault::QuotaPolicy::default();
        let usage = test_usage(800_000_000.0, 0.0, 0.0);
        // 800 MB observed + 150 MB in-flight + 100 MB expected = 105%.
        let result = evaluate_account_upload(&policy, &quota, &usage, 150_000_000, 100_000_000);
        assert!(!result.allowed);
        assert_eq!(result.worst_percent, Some(105.0));
    }
}
