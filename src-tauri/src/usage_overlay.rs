//! Local-first storage/object-count deltas for values Cloudflare Analytics has
//! not published yet.
//!
//! The Analytics API is the source of truth, but its storage buckets are
//! hourly and can lag well behind a successful upload/copy/delete. We keep a
//! small in-memory delta per account and apply it to usage responses until a
//! later observed snapshot moves in the expected direction. Once that happens
//! the delta is consumed exactly once, matching how the quota reservation book
//! already handles in-flight uploads.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::vault;

/// A local estimate may survive this long if Analytics never catches up.
const OVERLAY_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const EPSILON: f64 = 0.5;

#[derive(Default, Clone, Copy)]
struct Delta {
    storage: f64,
    objects: f64,
}

#[derive(Default)]
struct AccountOverlay {
    pending_storage: f64,
    pending_objects: f64,
    buckets: HashMap<String, Delta>,
    baseline_storage: Option<f64>,
    baseline_objects: Option<f64>,
    updated_at: Option<Instant>,
}

impl AccountOverlay {
    fn expire_if_stale(&mut self, now: Instant) {
        if self
            .updated_at
            .is_some_and(|updated| now.duration_since(updated) > OVERLAY_TTL)
        {
            self.pending_storage = 0.0;
            self.pending_objects = 0.0;
            self.buckets.clear();
            self.baseline_storage = None;
            self.baseline_objects = None;
            self.updated_at = None;
        }
    }

    fn has_pending(&self) -> bool {
        self.pending_storage.abs() > EPSILON || self.pending_objects.abs() > EPSILON
    }
}

static OVERLAYS: Mutex<Option<HashMap<String, AccountOverlay>>> = Mutex::new(None);

fn with_overlays<T>(f: impl FnOnce(&mut HashMap<String, AccountOverlay>) -> T) -> Option<T> {
    let mut guard = OVERLAYS.lock().ok()?;
    let map = guard.get_or_insert_with(HashMap::new);
    Some(f(map))
}

fn account_key(connection_id: &str) -> Option<String> {
    vault::connection_meta(Some(connection_id)).map(|meta| meta.account_key)
}

/// Record a local delta for a successful UI operation.
fn record_delta(
    account: &str,
    bucket: &str,
    storage: f64,
    objects: f64,
    affects_account_total: bool,
) {
    if !storage.is_finite() || !objects.is_finite() {
        return;
    }
    with_overlays(|map| {
        let state = map.entry(account.to_string()).or_default();
        let now = Instant::now();
        state.expire_if_stale(now);
        if affects_account_total {
            state.pending_storage += storage;
            state.pending_objects += objects;
        }
        if !bucket.is_empty() {
            let entry = state.buckets.entry(bucket.to_string()).or_default();
            entry.storage += storage;
            entry.objects += objects;
        }
        state.updated_at = Some(now);
    });
}

/// Derive the storage/object delta from a successful activity event. Activity
/// is emitted by every successful mutation (including quick uploads), which
/// makes it the single place that knows both source and destination.
pub fn record_activity(event: &Value) {
    if event.get("status").and_then(Value::as_str) == Some("failed") {
        return;
    }
    let Some(kind) = event.get("type").and_then(Value::as_str) else {
        return;
    };
    let Some(connection_id) = event.get("connectionId").and_then(Value::as_str) else {
        return;
    };
    let Some(bucket) = event.get("bucket").and_then(Value::as_str) else {
        return;
    };
    let Some(account) = account_key(connection_id) else {
        return;
    };
    let size = event.get("size").and_then(Value::as_f64);
    match kind {
        "upload" => record_delta(&account, bucket, size.unwrap_or(0.0), 1.0, true),
        "copy" => record_delta(&account, bucket, size.unwrap_or(0.0), 1.0, true),
        // A delete without a recorded size (e.g. legacy entries or a folder
        // marker) cannot update storage accurately; do not guess a byte count.
        "delete" => {
            if let Some(size) = size {
                record_delta(&account, bucket, -size, -1.0, true);
            }
        }
        "move" => {
            let source_bucket = event.get("sourceBucket").and_then(Value::as_str);
            if let (Some(source), Some(size)) = (source_bucket, size) {
                if source != bucket {
                    record_delta(&account, source, -size, -1.0, false);
                    record_delta(&account, bucket, size, 1.0, false);
                }
            }
        }
        _ => {}
    }
}

/// Reconcile pending account totals against a fresh observed snapshot and
/// return the delta that should still be applied to it.
fn apply_account(account: &str, observed_storage: f64, observed_objects: f64) -> (f64, f64) {
    if !observed_storage.is_finite() || !observed_objects.is_finite() {
        return (0.0, 0.0);
    }
    let now = Instant::now();
    with_overlays(|map| {
        let Some(state) = map.get_mut(account) else {
            return (0.0, 0.0);
        };
        state.expire_if_stale(now);
        if !state.has_pending() {
            let observed_changed = state
                .baseline_storage
                .is_some_and(|baseline| (observed_storage - baseline).abs() > EPSILON)
                || state
                    .baseline_objects
                    .is_some_and(|baseline| (observed_objects - baseline).abs() > EPSILON);
            if observed_changed {
                // A move only changes bucket attribution. Once the account
                // snapshot advances, drop those bucket-only estimates too.
                state.buckets.clear();
            }
            state.baseline_storage = Some(observed_storage);
            state.baseline_objects = Some(observed_objects);
            return (0.0, 0.0);
        }

        let Some(base_storage) = state.baseline_storage else {
            // First observation after a delta was recorded (for example after
            // a cold start): establish the baseline without consuming it.
            state.baseline_storage = Some(observed_storage);
            state.baseline_objects = Some(observed_objects);
            return (state.pending_storage, state.pending_objects);
        };

        if state.pending_storage.abs() > EPSILON {
            let diff = observed_storage - base_storage;
            if diff * state.pending_storage > 0.0 {
                let consumed = diff.abs().min(state.pending_storage.abs())
                    * state.pending_storage.signum();
                state.pending_storage -= consumed;
                if state.pending_storage.abs() < EPSILON {
                    state.pending_storage = 0.0;
                }
            }
        }
        let base_objects = state.baseline_objects.unwrap_or(observed_objects);
        if state.pending_objects.abs() > EPSILON {
            let diff = observed_objects - base_objects;
            if diff * state.pending_objects > 0.0 {
                let consumed = diff.abs().min(state.pending_objects.abs())
                    * state.pending_objects.signum();
                state.pending_objects -= consumed;
                if state.pending_objects.abs() < EPSILON {
                    state.pending_objects = 0.0;
                }
            }
        }
        state.baseline_storage = Some(observed_storage);
        state.baseline_objects = Some(observed_objects);

        if !state.has_pending() {
            // Analytics now contains the changes the delta represented. Bucket
            // estimates are dropped together with the account delta.
            state.buckets.clear();
            return (0.0, 0.0);
        }
        (state.pending_storage, state.pending_objects)
    })
    .unwrap_or((0.0, 0.0))
}

fn bucket_delta(account: &str, bucket: &str) -> Delta {
    with_overlays(|map| {
        let Some(state) = map.get_mut(account) else {
            return Delta::default();
        };
        state.expire_if_stale(Instant::now());
        *state.buckets.get(bucket).unwrap_or(&Delta::default())
    })
    .unwrap_or_default()
}

fn all_bucket_deltas(account: &str) -> Vec<(String, Delta)> {
    with_overlays(|map| {
        let Some(state) = map.get_mut(account) else {
            return Vec::new();
        };
        state.expire_if_stale(Instant::now());
        state
            .buckets
            .iter()
            .map(|(bucket, delta)| (bucket.clone(), *delta))
            .collect()
    })
    .unwrap_or_default()
}

/// Apply the optimistic delta to `/api/connections/{id}/usage`'s response.
pub fn apply_usage_payload(connection_id: &str, payload: &mut Value) {
    let Some(account) = account_key(connection_id) else {
        return;
    };
    apply_usage_payload_for_account(&account, payload);
}

fn apply_usage_payload_for_account(account: &str, payload: &mut Value) {
    let Some(usage) = payload.get_mut("usage") else {
        return;
    };
    if usage.get("source").and_then(Value::as_str) != Some("cloudflare") {
        return;
    }
    let Some(storage) = usage.get("storageBytes").and_then(Value::as_f64) else {
        return;
    };
    let objects = usage
        .get("objectCount")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let (storage_delta, object_delta) = apply_account(account, storage, objects);
    if storage_delta.abs() > EPSILON {
        usage["storageBytes"] = serde_json::json!(storage.max(0.0) + storage_delta);
    }
    if object_delta.abs() > EPSILON {
        usage["objectCount"] = serde_json::json!((objects + object_delta).max(0.0));
    }
    if storage_delta.abs() > EPSILON || object_delta.abs() > EPSILON {
        usage["localDeltaBytes"] = serde_json::json!(storage_delta);
        usage["localDeltaObjects"] = serde_json::json!(object_delta);
    }
    // The bucket strip reads the per-bucket snapshots, so keep those in step
    // with the same pending local mutations as the account-level numbers.
    if let Some(buckets) = usage.get_mut("buckets").and_then(Value::as_array_mut) {
        apply_bucket_deltas(buckets, &all_bucket_deltas(account));
    }
}

fn apply_bucket_deltas(buckets: &mut Vec<Value>, deltas: &[(String, Delta)]) {
    for (name, delta) in deltas {
        if delta.storage.abs() <= EPSILON && delta.objects.abs() <= EPSILON {
            continue;
        }
        if let Some(bucket) = buckets
            .iter_mut()
            .find(|bucket| bucket.get("name").and_then(Value::as_str) == Some(name.as_str()))
        {
            if let Some(value) = bucket.get("storageBytes").and_then(Value::as_f64) {
                bucket["storageBytes"] = serde_json::json!((value + delta.storage).max(0.0));
            }
            if let Some(value) = bucket.get("objectCount").and_then(Value::as_f64) {
                bucket["objectCount"] = serde_json::json!((value + delta.objects).max(0.0));
            }
        } else {
            buckets.push(serde_json::json!({
                "name": name,
                "storageBytes": delta.storage.max(0.0),
                "objectCount": delta.objects.max(0.0),
            }));
        }
    }
}

/// Apply the same overlay to metrics (Overview and Usage -> charts). The
/// account-wide call reconciles; a single-bucket call reads that bucket's
/// pending part without pretending its scoped value is an account snapshot.
pub fn apply_metrics_payload(connection_id: &str, payload: &mut Value, bucket_scope: &str) {
    let Some(account) = account_key(connection_id) else {
        return;
    };
    apply_metrics_payload_for_account(&account, payload, bucket_scope);
}

fn apply_metrics_payload_for_account(account: &str, payload: &mut Value, bucket_scope: &str) {
    let Some(metrics) = payload.get_mut("metrics") else {
        return;
    };
    let Some(storage) = metrics.get("storageCurrent").and_then(Value::as_f64) else {
        return;
    };
    let objects = metrics
        .get("objectCount")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let (storage_delta, object_delta) = if bucket_scope.is_empty() {
        apply_account(account, storage, objects)
    } else {
        let delta = bucket_delta(account, bucket_scope);
        (delta.storage, delta.objects)
    };
    let total_bucket_deltas = if bucket_scope.is_empty() {
        all_bucket_deltas(account)
    } else {
        vec![(bucket_scope.to_string(), Delta { storage: storage_delta, objects: object_delta })]
    };
    if storage_delta.abs() <= EPSILON
        && object_delta.abs() <= EPSILON
        && total_bucket_deltas.is_empty()
    {
        return;
    }

    if storage_delta.abs() > EPSILON {
        metrics["storageCurrent"] = serde_json::json!((storage + storage_delta).max(0.0));
        metrics["localDeltaBytes"] = serde_json::json!(storage_delta);
    }
    if object_delta.abs() > EPSILON {
        metrics["objectCount"] = serde_json::json!((objects + object_delta).max(0.0));
        metrics["localDeltaObjects"] = serde_json::json!(object_delta);
    }

    if let Some(points) = metrics.get_mut("points").and_then(Value::as_array_mut) {
        if let Some(last) = points.last_mut() {
            if let Some(value) = last.get("storageBytes").and_then(Value::as_f64) {
                last["storageBytes"] = serde_json::json!((value + storage_delta).max(0.0));
            }
            if let Some(value) = last.get("objectCount").and_then(Value::as_f64) {
                last["objectCount"] = serde_json::json!((value + object_delta).max(0.0));
            }
        }
    }

    if let Some(buckets) = metrics.get_mut("buckets").and_then(Value::as_array_mut) {
        apply_bucket_deltas(buckets, &total_bucket_deltas);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;

    static TEST_LOCK: StdMutex<()> = StdMutex::new(());

    fn clear(account: &str) {
        with_overlays(|map| {
            map.remove(account);
        });
    }

    #[test]
    fn pending_upload_is_consumed_once_when_analytics_catches_up() {
        let _guard = TEST_LOCK.lock().unwrap();
        let account = "test-upload-account";
        clear(account);
        record_delta(account, "mem", 100.0, 1.0, true);
        assert_eq!(apply_account(account, 1000.0, 10.0), (100.0, 1.0));
        assert_eq!(apply_account(account, 1000.0, 10.0), (100.0, 1.0));
        assert_eq!(apply_account(account, 1100.0, 11.0), (0.0, 0.0));
        assert_eq!(apply_account(account, 1100.0, 11.0), (0.0, 0.0));
        clear(account);
    }

    #[test]
    fn negative_delete_delta_stays_visible_until_analytics_drops() {
        let _guard = TEST_LOCK.lock().unwrap();
        let account = "test-delete-account";
        clear(account);
        record_delta(account, "mem", -25.0, -1.0, true);
        assert_eq!(apply_account(account, 1000.0, 10.0), (-25.0, -1.0));
        assert_eq!(apply_account(account, 975.0, 9.0), (0.0, 0.0));
        clear(account);
    }

    #[test]
    fn bucket_deltas_are_visible_for_metrics_and_cleared_on_reconcile() {
        let _guard = TEST_LOCK.lock().unwrap();
        let account = "test-bucket-account";
        clear(account);
        record_delta(account, "mem", 100.0, 1.0, true);
        let (storage, objects) = apply_account(account, 1000.0, 10.0);
        assert_eq!((storage, objects), (100.0, 1.0));
        let delta = bucket_delta(account, "mem");
        assert_eq!((delta.storage, delta.objects), (100.0, 1.0));
        assert_eq!(apply_account(account, 1100.0, 11.0), (0.0, 0.0));
        let delta = bucket_delta(account, "mem");
        assert_eq!((delta.storage, delta.objects), (0.0, 0.0));
        clear(account);
    }

    #[test]
    fn move_keeps_account_total_and_reports_bucket_route() {
        let _guard = TEST_LOCK.lock().unwrap();
        let account = "test-move-account";
        clear(account);
        record_delta(account, "src", -100.0, -1.0, false);
        record_delta(account, "dst", 100.0, 1.0, false);
        assert_eq!(apply_account(account, 1000.0, 10.0), (0.0, 0.0));
        assert_eq!(bucket_delta(account, "src").storage, -100.0);
        assert_eq!(bucket_delta(account, "dst").storage, 100.0);
        clear(account);
    }

    #[test]
    fn usage_and_metrics_payloads_show_the_delta_until_the_snapshot_catches_up() {
        let _guard = TEST_LOCK.lock().unwrap();
        let account = "test-payload-account";
        clear(account);
        record_delta(account, "mem", 100.0, 1.0, true);

        let mut usage = serde_json::json!({
            "usage": {
                "source": "cloudflare",
                "storageBytes": 1000.0,
                "objectCount": 10.0,
                "buckets": [
                    {"name": "mem", "storageBytes": 1000.0, "objectCount": 10.0, "averageStorageBytes": 500.0}
                ]
            }
        });
        apply_usage_payload_for_account(account, &mut usage);
        assert_eq!(usage["usage"]["storageBytes"], 1100.0);
        assert_eq!(usage["usage"]["objectCount"], 11.0);
        assert_eq!(usage["usage"]["localDeltaBytes"], 100.0);
        assert_eq!(usage["usage"]["buckets"][0]["storageBytes"], 1100.0);
        assert_eq!(usage["usage"]["buckets"][0]["objectCount"], 11.0);

        let mut metrics = serde_json::json!({
            "metrics": {
                "storageCurrent": 1000.0,
                "objectCount": 10.0,
                "points": [{"storageBytes": 1000.0, "objectCount": 10.0}],
                "buckets": [{"name": "mem", "storageBytes": 1000.0, "objectCount": 10.0}]
            }
        });
        apply_metrics_payload_for_account(account, &mut metrics, "");
        assert_eq!(metrics["metrics"]["storageCurrent"], 1100.0);
        assert_eq!(metrics["metrics"]["objectCount"], 11.0);
        assert_eq!(metrics["metrics"]["points"][0]["storageBytes"], 1100.0);
        assert_eq!(metrics["metrics"]["buckets"][0]["storageBytes"], 1100.0);
        assert_eq!(metrics["metrics"]["buckets"][0]["objectCount"], 11.0);

        let mut caught_up = serde_json::json!({
            "usage": {"source": "cloudflare", "storageBytes": 1100.0, "objectCount": 11.0}
        });
        apply_usage_payload_for_account(account, &mut caught_up);
        assert_eq!(caught_up["usage"]["storageBytes"], 1100.0);
        assert_eq!(caught_up["usage"].get("localDeltaBytes"), None);
        clear(account);
    }
}
