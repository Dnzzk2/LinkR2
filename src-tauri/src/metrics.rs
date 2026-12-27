//! Cloudflare GraphQL usage metrics: hourly points, per-action totals and
//! per-bucket storage for one account.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::usage;
use crate::vault;

const ENDPOINT: &str = "https://api.cloudflare.com/client/v4/graphql";
const TTL: Duration = Duration::from_secs(300);

static CACHE: Mutex<Option<HashMap<String, (Instant, Value)>>> = Mutex::new(None);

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

#[derive(Debug, Default, Deserialize)]
pub struct Account {
    #[serde(rename = "r2OperationsAdaptiveGroups", default)]
    operations: Vec<OperationGroup>,
    #[serde(rename = "r2StorageAdaptiveGroups", default)]
    storage: Vec<StorageGroup>,
    #[serde(rename = "r2BandwidthUsageAdaptiveGroups", default)]
    bandwidth: Vec<BandwidthGroup>,
}

#[derive(Debug, Default, Deserialize)]
struct OperationGroup {
    sum: Option<Requests>,
    dimensions: Option<OperationDimensions>,
}

#[derive(Debug, Default, Deserialize)]
struct Requests {
    requests: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
struct OperationDimensions {
    #[serde(rename = "actionType")]
    action_type: Option<String>,
    datetime: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct StorageGroup {
    max: Option<StorageMax>,
    dimensions: Option<StorageDimensions>,
}

#[derive(Debug, Default, Deserialize)]
struct StorageMax {
    #[serde(rename = "payloadSize")]
    payload_size: Option<f64>,
    #[serde(rename = "metadataSize")]
    metadata_size: Option<f64>,
    #[serde(rename = "objectCount")]
    object_count: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
struct StorageDimensions {
    #[serde(rename = "bucketName")]
    bucket_name: Option<String>,
    datetime: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct BandwidthGroup {
    sum: Option<BandwidthSum>,
    dimensions: Option<BandwidthDimensions>,
}

#[derive(Debug, Default, Deserialize)]
struct BandwidthSum {
    #[serde(rename = "bytesUpload")]
    bytes_upload: Option<f64>,
    #[serde(rename = "bytesDownload")]
    bytes_download: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
struct BandwidthDimensions {
    #[serde(rename = "datetimeHour")]
    datetime_hour: Option<String>,
}

/// The legacy wire value `mtd` now selects the account billing period.
/// Rolling windows stay independent of both the anchor and subscription.
fn window_start(range: &str, now: u64, billing_start: u64) -> u64 {
    match range {
        "24h" => now.saturating_sub(86_400),
        "7d" => now.saturating_sub(7 * 86_400),
        "14d" => now.saturating_sub(14 * 86_400),
        "30d" => now.saturating_sub(30 * 86_400),
        _ => billing_start,
    }
}

pub fn parse_range(raw: Option<&str>) -> &'static str {
    match raw {
        Some("24h") => "24h",
        Some("7d") => "7d",
        Some("14d") => "14d",
        // Clamp any legacy 90d request to the 30d Cloudflare Analytics maximum.
        Some("30d") | Some("90d") => "30d",
        _ => "mtd",
    }
}

/// "2026-11-26T16:37:12Z" -> "2026-11-26T16:00:00.000Z"
fn hour_key(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 13 && bytes[10] == b'T' {
        return Some(format!("{}:00:00.000Z", &trimmed[..13]));
    }
    None
}

fn now_hour() -> String {
    let iso = usage::format_iso(usage::now_secs());
    format!("{}:00:00.000Z", &iso[..13])
}

#[derive(Default)]
struct StorageAgg {
    sum: f64,
    objects: f64,
}

#[derive(Default)]
struct HourBucketAgg {
    storage_bytes: f64,
    objects: f64,
}

#[derive(Default)]
struct BucketAgg {
    sum: f64,
    count: f64,
    objects: f64,
    latest: String,
    current_bytes: f64,
    latest_any: String,
    any_bytes: f64,
    any_objects: f64,
}

impl BucketAgg {
    fn current(&self) -> (f64, f64) {
        if self.latest.is_empty() {
            (self.any_bytes, self.any_objects)
        } else {
            (self.current_bytes, self.objects)
        }
    }
}

#[derive(Default)]
struct OpAgg {
    class_a: f64,
    class_b: f64,
}

#[derive(Default)]
struct BwAgg {
    upload: f64,
    download: f64,
}

pub fn aggregate(account: &Account, range: &str, period_start: &str, period_end: &str) -> Value {
    aggregate_at(account, range, period_start, period_end, &now_hour())
}

fn aggregate_at(
    account: &Account,
    range: &str,
    period_start: &str,
    period_end: &str,
    current_hour: &str,
) -> Value {
    let mut hour_buckets: BTreeMap<(String, String), HourBucketAgg> = BTreeMap::new();
    let mut storage: BTreeMap<String, StorageAgg> = BTreeMap::new();
    let mut bucket_storage: BTreeMap<String, BucketAgg> = BTreeMap::new();
    let mut operations: BTreeMap<String, OpAgg> = BTreeMap::new();
    let mut action_totals: BTreeMap<String, f64> = BTreeMap::new();
    let mut bandwidth: BTreeMap<String, BwAgg> = BTreeMap::new();

    for group in &account.storage {
        let Some(datetime) = group.dimensions.as_ref().and_then(|d| d.datetime.clone()) else {
            continue;
        };
        let Some(key) = hour_key(&datetime) else {
            continue;
        };
        let max = group.max.as_ref();
        let bytes = max.and_then(|m| m.payload_size).unwrap_or(0.0)
            + max.and_then(|m| m.metadata_size).unwrap_or(0.0);
        let objects = max.and_then(|m| m.object_count).unwrap_or(0.0);

        let bucket = group
            .dimensions
            .as_ref()
            .and_then(|d| d.bucket_name.clone())
            .unwrap_or_else(|| "__account".to_string());
        let hour_bucket = hour_buckets.entry((key, bucket.clone())).or_default();
        // Storage and objectCount are gauges, not counters. Cloudflare emits
        // several adaptive samples per bucket/hour and occasionally emits a
        // transient all-zero sample for a non-empty bucket. Averaging produced
        // values nobody observed, while taking the latest could draw a false
        // zero dip until the next hour corrects it. Use the observed high-water
        // mark for the hour; the final point is still aligned with the
        // latest-completed-sample current snapshot below.
        hour_bucket.storage_bytes = hour_bucket.storage_bytes.max(bytes);
        hour_bucket.objects = hour_bucket.objects.max(objects);

        let entry = bucket_storage.entry(bucket).or_default();
        entry.sum += bytes;
        entry.count += 1.0;
        if datetime > entry.latest_any {
            entry.latest_any = datetime.clone();
            entry.any_bytes = bytes;
            entry.any_objects = objects;
        }
        if datetime.as_str() < current_hour && datetime > entry.latest {
            entry.latest = datetime;
            entry.objects = objects;
            entry.current_bytes = bytes;
        }
    }

    // A Cloudflare storage group is per bucket. The account chart needs the
    // sum of all buckets, not the average across buckets. Each bucket's
    // snapshot for the hour is its observed high-water mark (see above).
    for ((key, _bucket), bucket) in hour_buckets {
        let point = storage.entry(key).or_default();
        point.sum += bucket.storage_bytes;
        point.objects += bucket.objects;
    }

    for group in &account.operations {
        let Some(datetime) = group.dimensions.as_ref().and_then(|d| d.datetime.clone()) else {
            continue;
        };
        let Some(key) = hour_key(&datetime) else {
            continue;
        };
        let requests = group.sum.as_ref().and_then(|s| s.requests).unwrap_or(0.0);
        let action = group
            .dimensions
            .as_ref()
            .and_then(|d| d.action_type.clone())
            .unwrap_or_default();
        let point = operations.entry(key).or_default();
        match usage::classify(&action) {
            Some('A') => point.class_a += requests,
            Some('B') => point.class_b += requests,
            _ => {}
        }
        *action_totals.entry(action).or_insert(0.0) += requests;
    }

    for group in &account.bandwidth {
        let Some(datetime) = group.dimensions.as_ref().and_then(|d| d.datetime_hour.clone()) else {
            continue;
        };
        let Some(key) = hour_key(&datetime) else {
            continue;
        };
        let point = bandwidth.entry(key).or_default();
        point.upload += group.sum.as_ref().and_then(|s| s.bytes_upload).unwrap_or(0.0);
        point.download += group.sum.as_ref().and_then(|s| s.bytes_download).unwrap_or(0.0);
    }

    let mut times: BTreeSet<String> = BTreeSet::new();
    times.extend(storage.keys().cloned());
    times.extend(operations.keys().cloned());
    times.extend(bandwidth.keys().cloned());

    let mut last_storage = 0.0;
    let mut last_objects = 0.0;
    let mut class_a = 0.0;
    let mut class_b = 0.0;
    let mut bytes_upload = 0.0;
    let mut bytes_download = 0.0;
    let mut points: Vec<Value> = Vec::new();

    for time in times {
        // Cloudflare's newest hourly bucket is partially aggregated (it can
        // temporarily read 0 or miss buckets). The current snapshot already
        // ignores it; the chart must carry the last completed hour forward
        // for that tick instead of drawing the partial value.
        if time.as_str() < current_hour {
            if let Some(point) = storage.get(&time) {
                last_storage = point.sum;
                last_objects = point.objects;
            }
        }
        let op_a = operations.get(&time).map(|op| op.class_a).unwrap_or(0.0);
        let op_b = operations.get(&time).map(|op| op.class_b).unwrap_or(0.0);
        let upload = bandwidth.get(&time).map(|bw| bw.upload).unwrap_or(0.0);
        let download = bandwidth.get(&time).map(|bw| bw.download).unwrap_or(0.0);
        class_a += op_a;
        class_b += op_b;
        bytes_upload += upload;
        bytes_download += download;
        points.push(json!({
            "t": time,
            "storageBytes": last_storage,
            "objectCount": last_objects,
            "classA": op_a,
            "classB": op_b,
            "bytesUpload": upload,
            "bytesDownload": download,
        }));
    }

    let mut storage_average = 0.0;
    for bucket in bucket_storage.values() {
        storage_average += bucket.sum / bucket.count.max(1.0);
    }

    let mut actions: Vec<(String, f64)> = action_totals.into_iter().collect();
    actions.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let buckets: Vec<Value> = bucket_storage
        .iter()
        .map(|(name, bucket)| {
            let (storage_bytes, object_count) = bucket.current();
            json!({
                "name": name,
                "storageBytes": storage_bytes,
                "objectCount": object_count,
            })
        })
        .collect();

    // Keep the Overview total aligned with the sum of the per-bucket values
    // above (and with the account usage endpoint). The chart now ends on the
    // same snapshot, so "now" in every view is the same number.
    let (mut current_storage, mut current_objects) = (0.0, 0.0);
    for bucket in bucket_storage.values() {
        let (storage_bytes, object_count) = bucket.current();
        current_storage += storage_bytes;
        current_objects += object_count;
    }

    // The newest chart point must agree with the current snapshot (and the
    // per-bucket row totals). This also covers a brand-new bucket that has no
    // completed hour yet, where current() intentionally falls back to its
    // latest partial sample.
    if let Some(last) = points.last_mut() {
        last["storageBytes"] = json!(current_storage);
        last["objectCount"] = json!(current_objects);
    }

    json!({
        "source": "cloudflare",
        "range": range,
        "periodStart": period_start,
        "periodEnd": period_end,
        "points": points,
        "actions": actions
            .into_iter()
            .map(|(action, requests)| json!({ "action": action, "requests": requests }))
            .collect::<Vec<_>>(),
        "buckets": buckets,
        "storageAverage": storage_average,
        "storageCurrent": current_storage,
        "objectCount": current_objects,
        "classA": class_a,
        "classB": class_b,
        "bytesUpload": bytes_upload,
        "bytesDownload": bytes_download,
    })
}

fn query(bucket_scoped: bool) -> String {
    let filter = if bucket_scoped { ", bucketName: $bucket" } else { "" };
    let variable = if bucket_scoped { "$bucket: string" } else { "" };
    format!(
        r#"
query R2Metrics($accountTag: string!, $start: Time!, $end: Time!{variable}) {{
  viewer {{
    accounts(filter: {{ accountTag: $accountTag }}) {{
      r2OperationsAdaptiveGroups(limit: 10000, filter: {{ datetime_geq: $start, datetime_lt: $end{filter} }}) {{
        sum {{ requests }}
        dimensions {{ actionType datetime }}
      }}
      r2StorageAdaptiveGroups(limit: 10000, filter: {{ datetime_geq: $start, datetime_lt: $end{filter} }}, orderBy: [datetime_ASC]) {{
        max {{ payloadSize metadataSize objectCount }}
        dimensions {{ datetime bucketName }}
      }}
      r2BandwidthUsageAdaptiveGroups(limit: 1000, filter: {{ datetime_geq: $start, datetime_lt: $end{filter} }}, orderBy: [datetimeHour_ASC]) {{
        sum {{ bytesUpload bytesDownload }}
        dimensions {{ datetimeHour }}
      }}
    }}
  }}
}}
"#
    )
}

/// Drop all cached analytics snapshots after a structural change.
pub fn invalidate() {
    if let Ok(mut guard) = CACHE.lock() {
        if let Some(map) = guard.as_mut() {
            map.clear();
        }
    }
}

pub async fn for_connection(
    connection_id: &str,
    range: &str,
    bucket: &str,
    refresh: bool,
) -> Result<Value, String> {
    let analytics = vault::analytics_target(connection_id)
        .ok_or_else(|| "这个连接没有配置 Analytics Token。".to_string())?;
    let (account_id, token) = &analytics;
    if account_id.len() != 32 || !account_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("连接缺少有效的 Cloudflare Account ID。".to_string());
    }

    let now = usage::now_secs();
    let billing_start = if range == "mtd" {
        let meta = vault::connection_meta(Some(connection_id)).ok_or_else(|| "连接不存在。".to_string())?;
        let period = crate::billing::resolve(&meta, Some(&analytics), now, refresh).await;
        if !period.known() {
            return Err("账期待确认，请同步 Cloudflare 账期或填写账单日。".into());
        }
        period.start
    } else {
        0
    };
    let cache_key = format!("{connection_id}:{range}:{billing_start}:{bucket}");
    if !refresh {
        if let Some(mut cached) = read_cache(&cache_key) {
            crate::usage_overlay::apply_metrics_payload(connection_id, &mut cached, bucket);
            return Ok(cached);
        }
    }

    let start = window_start(range, now, billing_start);
    let period_start = usage::format_iso(start);
    let period_end = usage::format_iso(now);

    let mut account = Account::default();
    for (from, to) in usage::analytics_ranges(start, now) {
        let part = fetch_metrics_range(account_id, token, bucket, from, to).await?;
        account.storage.extend(part.storage);
        account.operations.extend(part.operations);
        account.bandwidth.extend(part.bandwidth);
    }

    let metrics = aggregate(&account, range, &period_start, &period_end);
    let mut payload = json!({ "metrics": metrics });
    write_cache(&cache_key, payload.clone());
    crate::usage_overlay::apply_metrics_payload(connection_id, &mut payload, bucket);
    Ok(payload)
}

async fn fetch_metrics_range(
    account_id: &str,
    token: &str,
    bucket: &str,
    start: u64,
    end: u64,
) -> Result<Account, String> {
    let period_start = usage::format_iso(start);
    let period_end = usage::format_iso(end);
    let mut variables = json!({
        "accountTag": account_id,
        "start": period_start,
        "end": period_end,
    });
    if !bucket.is_empty() {
        variables["bucket"] = json!(bucket);
    }

    let client = crate::http_clients::metadata();
    let response = client
        .post(ENDPOINT)
        .bearer_auth(token)
        .json(&json!({ "query": query(!bucket.is_empty()), "variables": variables }))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|cause| cause.to_string())?;

    let status = response.status();
    let payload: GraphQlResponse = response.json().await.map_err(|cause| cause.to_string())?;
    if let Some(errors) = payload.errors.as_ref().filter(|list| !list.is_empty()) {
        let message = errors
            .first()
            .and_then(|error| error.message.clone())
            .unwrap_or_else(|| "Cloudflare Analytics 返回错误。".to_string());
        return Err(message);
    }
    if !status.is_success() {
        return Err(format!("Cloudflare Analytics HTTP {}", status.as_u16()));
    }
    payload
        .data
        .and_then(|data| data.viewer)
        .and_then(|viewer| viewer.accounts)
        .and_then(|accounts| accounts.into_iter().next())
        .ok_or_else(|| "Cloudflare Analytics 没有返回这个账户的数据。".to_string())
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

    fn account(json: Value) -> Account {
        serde_json::from_value(json).expect("account")
    }

    #[test]
    fn invalidate_clears_cached_metrics() {
        write_cache("invalidate-test", json!({ "metrics": {} }));
        assert!(read_cache("invalidate-test").is_some());
        invalidate();
        assert!(read_cache("invalidate-test").is_none());
    }

    #[test]
    fn billing_range_uses_account_start_but_rolling_ranges_ignore_it() {
        assert_eq!(query(true).matches("datetime_geq: $start, datetime_lt: $end").count(), 3);
        // 2026-03-17T09:00:00Z
        let now = 1_773_738_000;
        let billing = crate::billing::fallback(now, Some(5));
        let start = super::window_start("mtd", now, billing.start);
        assert_eq!(start % 86_400, 0);
        let days = (start / 86_400) as i64;
        let (year, month, day) = usage::civil_from_days(days);
        assert_eq!((year, month, day), (2026, 3, 5));
        assert!(start <= now);

        // Rolling windows are unaffected; 14d is supported and legacy 90d clamps to 30d.
        assert_eq!(super::window_start("7d", now, billing.start), now - 7 * 86_400);
        assert_eq!(super::window_start("14d", now, billing.start), now - 14 * 86_400);
        assert_eq!(super::parse_range(Some("14d")), "14d");
        assert_eq!(super::parse_range(Some("90d")), "30d");
    }

    #[test]
    fn aggregates_storage_operations_and_bandwidth() {
        let data = account(json!({
            "r2StorageAdaptiveGroups": [
                {"max": {"payloadSize": 100, "metadataSize": 50, "objectCount": 3},
                 "dimensions": {"datetime": "2026-01-01T00:05:00Z", "bucketName": "a"}},
                {"max": {"payloadSize": 200, "metadataSize": 100, "objectCount": 4},
                 "dimensions": {"datetime": "2026-01-01T00:10:00Z", "bucketName": "b"}}
            ],
            "r2OperationsAdaptiveGroups": [
                {"sum": {"requests": 10}, "dimensions": {"actionType": "PutObject", "datetime": "2026-01-01T00:05:00Z"}},
                {"sum": {"requests": 4}, "dimensions": {"actionType": "GetObject", "datetime": "2026-01-01T00:05:00Z"}}
            ],
            "r2BandwidthUsageAdaptiveGroups": [
                {"sum": {"bytesUpload": 1000, "bytesDownload": 2000}, "dimensions": {"datetimeHour": "2026-01-01T00:00:00Z"}}
            ]
        }));

        let value = aggregate(&data, "30d", "start", "end");
        let points = value["points"].as_array().expect("points");
        assert_eq!(points.len(), 1);
        assert_eq!(points[0]["t"], "2026-01-01T00:00:00.000Z");
        // The hourly total is the sum of every bucket's average for the hour:
        // 150 + 300. It must not average the bucket values against each other.
        assert_eq!(points[0]["storageBytes"], 450.0);
        assert_eq!(points[0]["objectCount"], 7.0);
        assert_eq!(value["storageCurrent"], 450.0);
        assert_eq!(value["objectCount"], 7.0);
        assert_eq!(points[0]["classA"], 10.0);
        assert_eq!(points[0]["classB"], 4.0);
        assert_eq!(points[0]["bytesUpload"], 1000.0);
        assert_eq!(points[0]["bytesDownload"], 2000.0);
        assert_eq!(value["classA"], 10.0);
        assert_eq!(value["classB"], 4.0);
        // storageAverage sums each bucket's own mean: 150 + 300.
        assert_eq!(value["storageAverage"], 450.0);
        assert_eq!(value["buckets"].as_array().map(|b| b.len()), Some(2));
    }

    #[test]
    fn hourly_storage_uses_the_hiwater_bucket_snapshot_and_matches_current() {
        let data = account(json!({
            "r2StorageAdaptiveGroups": [
                {"max": {"payloadSize": 100, "objectCount": 2},
                 "dimensions": {"datetime": "2020-01-01T00:05:00Z", "bucketName": "a"}},
                {"max": {"payloadSize": 140, "objectCount": 4},
                 "dimensions": {"datetime": "2020-01-01T00:20:00Z", "bucketName": "a"}},
                {"max": {"payloadSize": 50, "objectCount": 1},
                 "dimensions": {"datetime": "2020-01-01T00:10:00Z", "bucketName": "b"}},
                {"max": {"payloadSize": 70, "objectCount": 3},
                 "dimensions": {"datetime": "2020-01-01T00:30:00Z", "bucketName": "b"}}
            ]
        }));

        let value = aggregate(&data, "30d", "start", "end");
        let point = &value["points"][0];
        // Gauges use each bucket's observed high-water mark, not an average of
        // samples: 140 + 70 = 210 and 4 + 3 = 7 — the same snapshot as
        // storageCurrent here.
        assert_eq!(point["storageBytes"], 210.0);
        assert_eq!(point["objectCount"], 7.0);
        assert_eq!(value["storageCurrent"], 210.0);
        assert_eq!(value["objectCount"], 7.0);
        assert_eq!(value["buckets"][0]["storageBytes"], 140.0);
        assert_eq!(value["buckets"][1]["storageBytes"], 70.0);
    }

    #[test]
    fn ignores_transient_zero_samples_in_hourly_gauges() {
        let data = account(json!({
            "r2StorageAdaptiveGroups": [
                {"max": {"payloadSize": 7004840, "metadataSize": 72, "objectCount": 2},
                 "dimensions": {"datetime": "2026-12-18T10:20:00Z", "bucketName": "a"}},
                // Cloudflare occasionally emits an all-zero adaptive sample for a
                // bucket that still exists; the next hour reports 2 objects again.
                {"max": {"payloadSize": 0, "metadataSize": 0, "objectCount": 0},
                 "dimensions": {"datetime": "2026-12-18T10:40:00Z", "bucketName": "a"}},
                {"max": {"payloadSize": 7004912, "metadataSize": 72, "objectCount": 2},
                 "dimensions": {"datetime": "2026-12-18T11:10:00Z", "bucketName": "a"}}
            ]
        }));

        let value = aggregate_at(&data, "24h", "start", "end", "2026-12-18T12:00:00.000Z");
        let points = value["points"].as_array().expect("points");
        assert_eq!(points.len(), 2);
        assert_eq!(points[0]["objectCount"], 2.0);
        assert_eq!(points[0]["storageBytes"], 7004912.0);
        assert_eq!(points[1]["objectCount"], 2.0);
        assert_eq!(points[1]["storageBytes"], 7004984.0);
        assert_eq!(value["objectCount"], 2.0);
        assert_eq!(value["storageCurrent"], 7004984.0);
    }

    #[test]
    fn ignores_the_partial_current_hour_in_the_gauge_series() {
        let data = account(json!({
            "r2StorageAdaptiveGroups": [
                {"max": {"payloadSize": 120, "metadataSize": 20, "objectCount": 3},
                 "dimensions": {"datetime": "2026-12-17T09:05:00Z", "bucketName": "a"}},
                // The current hour is still partial and temporarily reads low.
                {"max": {"payloadSize": 90, "metadataSize": 10, "objectCount": 1},
                 "dimensions": {"datetime": "2026-12-17T10:05:00Z", "bucketName": "a"}},
                {"max": {"payloadSize": 80, "metadataSize": 0, "objectCount": 2},
                 "dimensions": {"datetime": "2026-12-17T09:10:00Z", "bucketName": "b"}},
                {"max": {"payloadSize": 40, "metadataSize": 0, "objectCount": 1},
                 "dimensions": {"datetime": "2026-12-17T10:05:00Z", "bucketName": "b"}}
            ],
            "r2OperationsAdaptiveGroups": [
                {"sum": {"requests": 5}, "dimensions": {"actionType": "GetObject", "datetime": "2026-12-17T10:05:00Z"}}
            ]
        }));

        let value = aggregate_at(&data, "24h", "start", "end", "2026-12-17T10:00:00.000Z");
        let points = value["points"].as_array().expect("points");
        assert_eq!(points.len(), 2);
        // Both buckets keep their last completed snapshot for the current tick;
        // the partial current-hour sample must not leak into the trend.
        assert_eq!(points[1]["storageBytes"], 220.0);
        assert_eq!(points[1]["objectCount"], 5.0);
        assert_eq!(value["storageCurrent"], 220.0);
        assert_eq!(value["objectCount"], 5.0);
        assert_eq!(points[0]["storageBytes"], 220.0);
        assert_eq!(points[0]["objectCount"], 5.0);
        // Operations are counters, so the current hour still counts toward them.
        assert_eq!(points[1]["classB"], 5.0);
        assert_eq!(value["classB"], 5.0);
    }

    #[test]
    fn carries_storage_forward_and_uses_completed_hour() {
        let data = account(json!({
            "r2StorageAdaptiveGroups": [
                {"max": {"payloadSize": 100, "metadataSize": 0, "objectCount": 1},
                 "dimensions": {"datetime": "2020-01-01T00:05:00Z", "bucketName": "a"}}
            ],
            "r2OperationsAdaptiveGroups": [
                {"sum": {"requests": 2}, "dimensions": {"actionType": "GetObject", "datetime": "2020-01-01T01:05:00Z"}}
            ]
        }));
        let value = aggregate(&data, "24h", "start", "end");
        let points = value["points"].as_array().expect("points");
        assert_eq!(points.len(), 2);
        // Storage carries into the later operations-only hour.
        assert_eq!(points[1]["storageBytes"], 100.0);
        assert_eq!(points[1]["objectCount"], 1.0);
        // Both hours are in the past, so "current" is the completed value.
        assert_eq!(value["storageCurrent"], 100.0);
        assert_eq!(value["objectCount"], 1.0);
    }
}
