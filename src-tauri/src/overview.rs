//! Overview aggregation: per-connection bucket lists plus each account's 30d
//! metrics, merged into the shape the overview page renders.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::metrics;
use crate::s3;
use crate::sigv4;
use crate::vault;

const TTL: Duration = Duration::from_secs(300);
const PARTIAL_TTL: Duration = Duration::from_secs(20);

static CACHE: Mutex<Option<(Instant, Value, Duration)>> = Mutex::new(None);

fn text(value: &Value, name: &str) -> Option<String> {
    value.get(name).and_then(Value::as_str).map(str::to_string)
}

/// Drop the cached overview so the next read reflects the current workspace.
pub fn invalidate() {
    if let Ok(mut guard) = CACHE.lock() {
        *guard = None;
    }
}

pub async fn fetch(refresh: bool) -> Value {
    if !refresh {
        if let Ok(guard) = CACHE.lock() {
            if let Some((stamp, value, ttl)) = guard.as_ref() {
                if stamp.elapsed() < *ttl {
                    return value.clone();
                }
            }
        }
    }

    let connections = vault::list_connections();
    let mut groups: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for connection in &connections {
        let account_key = text(connection, "accountKey").unwrap_or_default();
        groups.entry(account_key).or_default().push(connection.clone());
    }

    let mut rows: Vec<Value> = Vec::new();
    let mut overview_buckets: Vec<Value> = Vec::new();
    let mut bucket_lists: HashMap<String, Vec<(String, Option<String>)>> = HashMap::new();
    let mut errors: HashMap<String, String> = HashMap::new();
    let mut seen_buckets: HashSet<(String, String)> = HashSet::new();

    for connection in &connections {
        let Some(id) = text(connection, "id") else {
            continue;
        };
        let mut list = Vec::new();
        match vault::target(Some(&id)) {
            Some(target) => match s3::list_buckets(&target).await {
                Ok(buckets) => {
                    list = buckets
                        .iter()
                        .map(|bucket| (bucket.name.clone(), bucket.creation_date.clone()))
                        .collect();
                }
                Err(cause) => {
                    errors.insert(id.clone(), cause);
                }
            },
            None => {
                errors.insert(id.clone(), "Vault 未解锁。".to_string());
            }
        }
        bucket_lists.insert(id.clone(), list);
    }

    let mut storage_bytes = 0.0;
    let mut object_count = 0.0;
    let mut accounts_with_analytics = 0;
    let mut storage_available = false;
    let mut objects_available = false;
    let mut activity: BTreeMap<String, (f64, f64)> = BTreeMap::new();
    let mut storage_by_date: BTreeMap<String, f64> = BTreeMap::new();
    let mut objects_by_date: BTreeMap<String, f64> = BTreeMap::new();
    let mut action_totals: BTreeMap<String, f64> = BTreeMap::new();
    // Metrics are account scoped, while bucket names are only unique inside an
    // account. Key by (account, bucket) so two accounts with a bucket named
    // "assets" do not display each other's storage and object counts.
    let mut metric_buckets: HashMap<(String, String), (f64, f64)> = HashMap::new();

    for (account_key, group) in &groups {
        let primary = group
            .iter()
            .find(|connection| connection.get("hasAnalyticsToken").and_then(Value::as_bool) == Some(true))
            .or_else(|| group.first());
        let mut account_metrics: Option<Value> = None;
        if let Some(primary) = primary {
            let Some(primary_id) = text(primary, "id") else {
                continue;
            };
            if primary.get("hasAnalyticsToken").and_then(Value::as_bool) == Some(true) {
                if let Ok(payload) = metrics::for_connection(&primary_id, "30d", "", refresh).await {
                    account_metrics = payload.get("metrics").cloned();
                }
            }
        }

        if let Some(metrics) = &account_metrics {
            accounts_with_analytics += 1;
            storage_bytes += metrics.get("storageCurrent").and_then(Value::as_f64).unwrap_or(0.0);
            object_count += metrics.get("objectCount").and_then(Value::as_f64).unwrap_or(0.0);
            storage_available = true;
            objects_available = true;

            let points = metrics.get("points").and_then(Value::as_array);
            let mut account_storage: BTreeMap<String, f64> = BTreeMap::new();
            let mut account_objects: BTreeMap<String, f64> = BTreeMap::new();
            for point in points.into_iter().flatten() {
                let Some(time) = point.get("t").and_then(Value::as_str) else {
                    continue;
                };
                let date = time.get(..10).unwrap_or(time).to_string();
                let class_a = point.get("classA").and_then(Value::as_f64).unwrap_or(0.0);
                let class_b = point.get("classB").and_then(Value::as_f64).unwrap_or(0.0);
                let entry = activity.entry(date.clone()).or_insert((0.0, 0.0));
                entry.0 += class_a;
                entry.1 += class_b;
                account_storage.insert(date.clone(), point.get("storageBytes").and_then(Value::as_f64).unwrap_or(0.0));
                account_objects.insert(date.clone(), point.get("objectCount").and_then(Value::as_f64).unwrap_or(0.0));
            }
            for (date, value) in account_storage {
                *storage_by_date.entry(date).or_insert(0.0) += value;
            }
            for (date, value) in account_objects {
                *objects_by_date.entry(date).or_insert(0.0) += value;
            }
            for action in metrics.get("actions").and_then(Value::as_array).into_iter().flatten() {
                let Some(name) = action.get("action").and_then(Value::as_str) else {
                    continue;
                };
                let requests = action.get("requests").and_then(Value::as_f64).unwrap_or(0.0);
                *action_totals.entry(name.to_string()).or_insert(0.0) += requests;
            }
            for bucket in metrics.get("buckets").and_then(Value::as_array).into_iter().flatten() {
                let Some(name) = bucket.get("name").and_then(Value::as_str) else {
                    continue;
                };
                metric_buckets.insert(
                    (account_key.clone(), name.to_string()),
                    (
                        bucket.get("storageBytes").and_then(Value::as_f64).unwrap_or(0.0),
                        bucket.get("objectCount").and_then(Value::as_f64).unwrap_or(0.0),
                    ),
                );
            }
        }

        for connection in group {
            let Some(id) = text(connection, "id") else {
                continue;
            };
            let mut row = Map::new();
            row.insert("id".into(), json!(id));
            row.insert("name".into(), json!(text(connection, "name").unwrap_or_default()));
            row.insert("accountKey".into(), json!(account_key));
            if let Some(value) = text(connection, "accountId") {
                row.insert("accountId".into(), json!(value));
            }
            if let Some(value) = text(connection, "accountLabel") {
                row.insert("accountLabel".into(), json!(value));
            }
            row.insert(
                "bucketCount".into(),
                json!(bucket_lists.get(&id).map(Vec::len).unwrap_or(0)),
            );
            row.insert(
                "hasAnalytics".into(),
                json!(connection.get("hasAnalyticsToken").and_then(Value::as_bool) == Some(true)),
            );
            if let Some(error) = errors.get(&id) {
                row.insert("error".into(), json!(error));
            }
            rows.push(Value::Object(row));

            for (name, creation_date) in bucket_lists.get(&id).cloned().unwrap_or_default() {
                // The same bucket can be reachable from more than one connection
                // in an account. Count and chart it once, just like usage does.
                if !seen_buckets.insert((account_key.clone(), name.clone())) {
                    continue;
                }
                let metric = metric_buckets.get(&(account_key.clone(), name.clone()));
                let mut bucket = Map::new();
                bucket.insert("name".into(), json!(name));
                bucket.insert("connectionId".into(), json!(id));
                bucket.insert(
                    "connectionName".into(),
                    json!(text(connection, "name").unwrap_or_default()),
                );
                if let Some(value) = creation_date {
                    bucket.insert("creationDate".into(), json!(value));
                }
                bucket.insert(
                    "storageBytes".into(),
                    json!(metric.map(|item| item.0)),
                );
                bucket.insert("objectCount".into(), json!(metric.map(|item| item.1)));
                overview_buckets.push(Value::Object(bucket));
            }
        }
    }

    // Analytics is present but every account reported zero storage: Cloudflare
    // can briefly return an empty snapshot while the newest hour settles. Ask
    // the UI to retry once instead of painting a permanent 0 B chart.
    let partial = accounts_with_analytics > 0 && storage_bytes <= 0.0;
    // BTreeMap iteration is alphabetical; rank by request count so the UI's
    // "Top 5" really is the top five operations.
    let mut actions: Vec<(String, f64)> = action_totals.into_iter().collect();
    actions.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let action_rows: Vec<Value> = actions
        .into_iter()
        .map(|(action, requests)| json!({ "action": action, "requests": requests }))
        .collect();

    let data = json!({
        "asOf": sigv4::now_iso(),
        "range": "30d",
        "connections": rows,
        "buckets": overview_buckets,
        "totals": {
            "connections": connections.len(),
            "buckets": overview_buckets.len(),
            "objects": if objects_available { json!(object_count) } else { Value::Null },
            "storageBytes": if storage_available { json!(storage_bytes) } else { Value::Null },
            "accountsWithAnalytics": accounts_with_analytics,
            "accountsTotal": groups.len(),
        },
        "activity": activity
            .iter()
            .map(|(date, (class_a, class_b))| json!({ "date": date, "classA": class_a, "classB": class_b }))
            .collect::<Vec<_>>(),
        "actions": action_rows,
        "storage": storage_by_date
            .iter()
            .map(|(date, bytes)| json!({ "date": date, "bytes": bytes }))
            .collect::<Vec<_>>(),
        "objects": objects_by_date
            .iter()
            .map(|(date, count)| json!({ "date": date, "objects": count }))
            .collect::<Vec<_>>(),
        "partial": partial,
    });

    if let Ok(mut guard) = CACHE.lock() {
        *guard = Some((
            Instant::now(),
            data.clone(),
            if partial { PARTIAL_TTL } else { TTL },
        ));
    }
    data
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalidate_drops_cached_overview() {
        if let Ok(mut guard) = CACHE.lock() {
            *guard = Some((Instant::now(), json!({ "buckets": [] }), TTL));
        }
        invalidate();
        assert!(CACHE.lock().map(|guard| guard.is_none()).unwrap_or(false));
    }
}