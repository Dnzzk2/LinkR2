//! In-flight upload reservations and completed-but-unobserved increments.
//!
//! Observed usage (Analytics or local scan) lags behind uploads. This service
//! keeps two account-keyed layers on top of it:
//!
//! * in-flight reservations: bytes for a single presigned PUT or one multipart
//!   part, identified by connection, bucket, object key, uploadId and part;
//! * pending completions: bytes of a finished multipart upload that are held
//!   until a later usage observation shows the increase. Those bytes are then
//!   released, which avoids counting them twice.
//!
//! The quota boundary is the Cloudflare account. Checks and updates happen in
//! the same critical section; network fetches and signing happen outside it.
//! All values are estimates: other S3 clients are invisible, analytics is
//! delayed, and an overwrite still reserves its full part size.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::usage::{evaluate_quota, QuotaAction};
use crate::vault;

/// A part can be resumed for a week; abandon it and the placeholder expires.
pub const PART_RESERVATION_TTL: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// Presigned single PUTs stay valid for 15 minutes.
pub const SINGLE_RESERVATION_TTL: Duration = Duration::from_secs(15 * 60);
/// Completed uploads are held at most this long if usage never catches up.
pub const PENDING_COMPLETION_TTL: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ReservationKey {
    pub account_key: String,
    pub connection_id: String,
    pub bucket: String,
    pub object_key: String,
    pub upload_id: String,
    pub part_number: Option<u32>,
}

impl ReservationKey {
    /// Each copy is a distinct write, not a re-sign of an existing upload.
    pub fn copy(account: &str, connection: &str, bucket: &str, object_key: &str) -> Self {
        Self {
            upload_id: format!("copy:{}", uuid::Uuid::new_v4()),
            ..Self::single(account, connection, bucket, object_key)
        }
    }

    pub fn part(
        account_key: &str,
        connection_id: &str,
        bucket: &str,
        object_key: &str,
        upload_id: &str,
        part_number: u32,
    ) -> Self {
        Self {
            account_key: account_key.to_string(),
            connection_id: connection_id.to_string(),
            bucket: bucket.to_string(),
            object_key: object_key.to_string(),
            upload_id: upload_id.to_string(),
            part_number: Some(part_number),
        }
    }

    pub fn single(
        account_key: &str,
        connection_id: &str,
        bucket: &str,
        object_key: &str,
    ) -> Self {
        Self {
            account_key: account_key.to_string(),
            connection_id: connection_id.to_string(),
            bucket: bucket.to_string(),
            object_key: object_key.to_string(),
            upload_id: String::new(),
            part_number: None,
        }
    }

    fn is_multipart_part(&self) -> bool {
        self.part_number.is_some() && !self.upload_id.is_empty()
    }
}

/// Identifies reservations already owned by an upload that is being resumed.
/// A non-empty `upload_id` matches every part of that multipart upload; an
/// empty one matches the single-PUT placeholder for the same object key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReservationClaim {
    pub connection_id: String,
    pub bucket: String,
    pub object_key: String,
    pub upload_id: String,
}

impl ReservationClaim {
    fn matches(&self, key: &ReservationKey) -> bool {
        if key.connection_id != self.connection_id
            || key.bucket != self.bucket
            || key.object_key != self.object_key
        {
            return false;
        }
        if self.upload_id.is_empty() {
            key.upload_id.is_empty() && key.part_number.is_none()
        } else {
            key.upload_id == self.upload_id && key.part_number.is_some()
        }
    }
}

#[derive(Clone, Debug)]
pub struct ReservationGrant {
    pub key: ReservationKey,
    /// Bytes actually added by this request (0 on a re-sign of the same part).
    pub added_bytes: u64,
    pub skipped: bool,
    previous_bytes: u64,
    previous_expires_at: Option<Instant>,
    generation: u64,
}

impl ReservationGrant {
    pub fn skipped(key: ReservationKey) -> Self {
        Self {
            key,
            added_bytes: 0,
            skipped: true,
            previous_bytes: 0,
            previous_expires_at: None,
            generation: 0,
        }
    }
}

pub struct ReservationRequest<'a> {
    pub action: QuotaAction,
    pub key: ReservationKey,
    pub bytes: u64,
    pub ttl: Duration,
    /// False when usage is unknown and the policy allows continuing: record
    /// the bytes but skip the quota comparison.
    pub enforce: bool,
    pub observed_storage: f64,
    pub class_a: Option<f64>,
    pub class_b: Option<f64>,
    pub policy: &'a vault::QuotaPolicy,
    pub quota: &'a vault::Quota,
    pub now: Instant,
}

#[derive(Clone)]
struct InFlight {
    bytes: u64,
    expires_at: Instant,
    generation: u64,
}

struct PendingCompletion {
    bytes: u64,
    scope: String,
    completed_at: Instant,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct PendingKey {
    account_key: String,
    connection_id: String,
    upload_id: String,
}

#[derive(Default)]
struct State {
    in_flight: HashMap<ReservationKey, InFlight>,
    pending: HashMap<PendingKey, PendingCompletion>,
    /// Last observed storage per usage scope (analytics account or local bucket).
    observed: HashMap<String, f64>,
}

impl State {
    fn prune(&mut self, now: Instant) {
        self.in_flight
            .retain(|_, entry| entry.expires_at > now);
        self.pending.retain(|_, entry| {
            entry.completed_at + PENDING_COMPLETION_TTL > now
        });
    }

    fn in_flight_bytes(&self, account_key: &str) -> u64 {
        self.in_flight
            .iter()
            .filter(|(key, _)| key.account_key == account_key)
            .map(|(_, entry)| entry.bytes)
            .sum()
    }

    fn pending_bytes(&self, account_key: &str) -> u64 {
        self.pending
            .iter()
            .filter(|(key, _)| key.account_key == account_key)
            .map(|(_, entry)| entry.bytes)
            .sum()
    }
}

#[derive(Default)]
pub struct ReservationBook {
    inner: Mutex<State>,
}

static BOOK: OnceLock<ReservationBook> = OnceLock::new();

pub fn book() -> &'static ReservationBook {
    BOOK.get_or_init(ReservationBook::new)
}

impl ReservationBook {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clear(&self) {
        if let Ok(mut state) = self.inner.lock() {
            *state = State::default();
        }
    }

    /// Atomically compare the projected account usage and update the in-flight
    /// reservation. The caller signs the URL after this returns; a signing
    /// failure must call [`rollback`](Self::rollback).
    pub fn reserve(&self, request: ReservationRequest<'_>) -> Result<ReservationGrant, String> {
        let mut state = self
            .inner
            .lock()
            .map_err(|_| "额度预留状态暂时不可用。".to_string())?;
        state.prune(request.now);

        let previous = state.in_flight.get(&request.key).cloned();
        let previous_bytes = previous.as_ref().map(|entry| entry.bytes).unwrap_or(0);
        let added = request.bytes.saturating_sub(previous_bytes);

        if request.enforce {
            let reserved = state.in_flight_bytes(&request.key.account_key);
            let pending = state.pending_bytes(&request.key.account_key);
            let projected =
                request.observed_storage + (reserved.saturating_add(pending)) as f64;
            evaluate_quota(
                request.policy,
                request.quota,
                projected,
                request.class_a,
                request.class_b,
                request.action,
                added,
            )?;
        }

        // Zero-growth overwrites still need operation and storage checks.
        if request.bytes == 0 {
            return Ok(ReservationGrant::skipped(request.key));
        }
        let generation = previous
            .as_ref()
            .map(|entry| entry.generation)
            .unwrap_or(0)
            + 1;
        state.in_flight.insert(
            request.key.clone(),
            InFlight {
                bytes: request.bytes,
                expires_at: request.now + request.ttl,
                generation,
            },
        );
        Ok(ReservationGrant {
            key: request.key,
            added_bytes: added,
            skipped: false,
            previous_bytes,
            previous_expires_at: previous.as_ref().map(|entry| entry.expires_at),
            generation,
        })
    }

    /// Undo the reservation made by one failed signing attempt. If another
    /// request changed the same key in the meantime the stale rollback is
    /// ignored, so it cannot erase the newer reservation.
    pub fn rollback(&self, grant: &ReservationGrant, now: Instant) {
        if grant.skipped {
            return;
        }
        let Ok(mut state) = self.inner.lock() else {
            return;
        };
        state.prune(now);
        let Some(current) = state.in_flight.get(&grant.key).cloned() else {
            return;
        };
        if current.generation != grant.generation {
            return;
        }
        if grant.previous_bytes == 0 {
            state.in_flight.remove(&grant.key);
            return;
        }
        state.in_flight.insert(
            grant.key.clone(),
            InFlight {
                bytes: grant.previous_bytes,
                expires_at: grant.previous_expires_at.unwrap_or(now),
                generation: current.generation + 1,
            },
        );
    }

    /// Convert an upload's part reservations into one pending completion.
    /// Pending bytes remain counted against the quota until
    /// [`observe`](Self::observe) sees matching storage growth.
    pub fn complete(
        &self,
        account_key: &str,
        connection_id: &str,
        upload_id: &str,
        scope: &str,
        now: Instant,
    ) -> u64 {
        let Ok(mut state) = self.inner.lock() else {
            return 0;
        };
        state.prune(now);
        let keys: Vec<ReservationKey> = state
            .in_flight
            .keys()
            .filter(|key| {
                key.is_multipart_part()
                    && key.account_key == account_key
                    && key.connection_id == connection_id
                    && key.upload_id == upload_id
            })
            .cloned()
            .collect();
        let mut total = 0u64;
        for key in &keys {
            if let Some(entry) = state.in_flight.remove(key) {
                total = total.saturating_add(entry.bytes);
            }
        }
        if total > 0 {
            let pending_key = PendingKey {
                account_key: account_key.to_string(),
                connection_id: connection_id.to_string(),
                upload_id: upload_id.to_string(),
            };
            state.pending.entry(pending_key).or_insert(PendingCompletion {
                bytes: total,
                scope: scope.to_string(),
                completed_at: now,
            });
        }
        total
    }

    /// Server-side (quick upload) single PUT succeeded: move its reservation
    /// into the pending layer instead of releasing it instantly.
    pub fn complete_single(
        &self,
        key: &ReservationKey,
        scope: &str,
        now: Instant,
    ) -> u64 {
        let Ok(mut state) = self.inner.lock() else {
            return 0;
        };
        state.prune(now);
        let Some(entry) = state.in_flight.remove(key) else {
            return 0;
        };
        let pending_key = PendingKey {
            account_key: key.account_key.clone(),
            connection_id: key.connection_id.clone(),
            upload_id: if key.upload_id.is_empty() {
                format!("single:{}:{}", key.bucket, key.object_key)
            } else {
                key.upload_id.clone()
            },
        };
        state.pending.entry(pending_key).or_insert(PendingCompletion {
            bytes: entry.bytes,
            scope: scope.to_string(),
            completed_at: now,
        });
        entry.bytes
    }

    /// Release one single-PUT reservation. Used after a failed or cancelled
    /// presigned PUT; a repeated call returns false and touches nothing else.
    pub fn release_single(&self, key: &ReservationKey, now: Instant) -> bool {
        let Ok(mut state) = self.inner.lock() else {
            return false;
        };
        state.prune(now);
        state.in_flight.remove(key).is_some()
    }

    /// Bytes of in-flight reservations that belong to a resumed upload and
    /// must not be counted a second time when previewing the expected size.
    pub fn reserved_for(
        &self,
        account_key: &str,
        claims: &[ReservationClaim],
        now: Instant,
    ) -> u64 {
        let Ok(mut state) = self.inner.lock() else {
            return 0;
        };
        state.prune(now);
        state
            .in_flight
            .iter()
            .filter(|(key, _)| {
                key.account_key == account_key
                    && claims.iter().any(|claim| claim.matches(key))
            })
            .map(|(_, entry)| entry.bytes)
            .sum()
    }

    /// Confirmed abort removes only that upload's reservations. Pending
    /// completions are left alone, and a repeated call is a no-op.
    pub fn release_upload(
        &self,
        account_key: &str,
        connection_id: &str,
        upload_id: &str,
        now: Instant,
    ) {
        let Ok(mut state) = self.inner.lock() else {
            return;
        };
        state.prune(now);
        state.in_flight.retain(|key, _| {
            !(key.is_multipart_part()
                && key.account_key == account_key
                && key.connection_id == connection_id
                && key.upload_id == upload_id)
        });
    }

    /// Record an observed storage value for a usage scope. Growth is applied
    /// to the oldest pending completions first; each byte is released at most
    /// once, so a later refresh cannot count it twice.
    pub fn observe(&self, scope: &str, storage_bytes: f64, now: Instant) {
        let Ok(mut state) = self.inner.lock() else {
            return;
        };
        state.prune(now);
        let previous = state.observed.insert(scope.to_string(), storage_bytes);
        let Some(previous) = previous else {
            return;
        };
        let mut growth = (storage_bytes - previous).max(0.0);
        if growth <= 0.0 {
            return;
        }
        let mut keys: Vec<(PendingKey, Instant)> = state
            .pending
            .iter()
            .filter(|(_, entry)| entry.scope == scope)
            .map(|(key, entry)| (key.clone(), entry.completed_at))
            .collect();
        keys.sort_by_key(|(_, completed_at)| *completed_at);
        for (key, _) in keys {
            if growth <= 0.0 {
                break;
            }
            let Some(entry) = state.pending.get_mut(&key) else {
                continue;
            };
            if growth >= entry.bytes as f64 {
                growth -= entry.bytes as f64;
                state.pending.remove(&key);
            } else {
                let released = growth.floor() as u64;
                entry.bytes = entry.bytes.saturating_sub(released);
                if entry.bytes == 0 {
                    state.pending.remove(&key);
                }
                growth = 0.0;
            }
        }
    }

    pub fn reserved_bytes(&self, account_key: &str, now: Instant) -> u64 {
        let Ok(mut state) = self.inner.lock() else {
            return 0;
        };
        state.prune(now);
        state.in_flight_bytes(account_key)
    }

    pub fn pending_bytes(&self, account_key: &str, now: Instant) -> u64 {
        let Ok(mut state) = self.inner.lock() else {
            return 0;
        };
        state.prune(now);
        state.pending_bytes(account_key)
    }

    /// Total projected bytes that are not in the observed snapshot yet.
    pub fn overhead(&self, account_key: &str, now: Instant) -> (u64, u64) {
        let Ok(mut state) = self.inner.lock() else {
            return (0, 0);
        };
        state.prune(now);
        (
            state.in_flight_bytes(account_key),
            state.pending_bytes(account_key),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier};
    use std::thread;

    fn quota(storage_gb: f64) -> vault::Quota {
        vault::Quota {
            storage_gb,
            class_a: 100_000.0,
            class_b: 100_000.0,
        }
    }

    fn policy() -> vault::QuotaPolicy {
        vault::QuotaPolicy::default()
    }

    fn part(account: &str, number: u32, upload_id: &str) -> ReservationKey {
        ReservationKey::part(account, "c1", "bucket", "big.bin", upload_id, number)
    }

    fn request<'a>(
        key: ReservationKey,
        bytes: u64,
        policy: &'a vault::QuotaPolicy,
        quota: &'a vault::Quota,
        now: Instant,
    ) -> ReservationRequest<'a> {
        ReservationRequest {
            action: QuotaAction::Upload,
            key,
            bytes,
            ttl: PART_RESERVATION_TTL,
            enforce: true,
            observed_storage: 0.0,
            class_a: Some(0.0),
            class_b: Some(0.0),
            policy,
            quota,
            now,
        }
    }

    const PART: u64 = 8 * 1024 * 1024;

    #[test]
    fn copy_uses_its_own_policy_and_only_adds_new_bytes_across_writers() {
        let book = ReservationBook::new();
        let policy = vault::QuotaPolicy {
            block_uploads: false, block_copies: true, hard_percent: 100, ..policy()
        };
        let quota = quota(1.0);
        let now = Instant::now();
        let reserve = |bytes| {
            let key = ReservationKey::copy("acct", "c1", "bucket", "target");
            let mut input = request(key, bytes, &policy, &quota, now);
            input.action = QuotaAction::Copy;
            input.observed_storage = 900_000_000.;
            book.reserve(input)
        };
        assert!(reserve(500_000_000).unwrap_err().contains("复制"));
        assert!(reserve(0).unwrap().skipped);
        let first = reserve(60_000_000).unwrap();
        assert!(reserve(50_000_000).is_err());
        let second = reserve(20_000_000).unwrap();
        assert_ne!(first.key, second.key);
        book.rollback(&second, now);
        book.complete_single(&first.key, "scope", now);
        assert_eq!(book.overhead("acct", now), (0, 60_000_000));
        assert!(reserve(50_000_000).is_err());
        let third = reserve(30_000_000).unwrap();
        book.complete_single(&third.key, "scope", now);
        assert_eq!(book.overhead("acct", now), (0, 90_000_000));
    }

    #[test]
    fn re_signing_the_same_part_reserves_bytes_once() {
        let book = ReservationBook::new();
        let policy = policy();
        let quota = quota(1.0);
        let now = Instant::now();

        for _ in 0..3 {
            let grant = book
                .reserve(request(part("acc", 1, "up1"), PART, &policy, &quota, now))
                .unwrap();
            assert!(!grant.skipped);
        }
        assert_eq!(book.reserved_bytes("acc", now), PART);
        assert_eq!(book.overhead("acc", now), (PART, 0));

        book.reserve(request(part("acc", 2, "up1"), PART, &policy, &quota, now))
            .unwrap();
        assert_eq!(book.reserved_bytes("acc", now), PART * 2);
    }

    #[test]
    fn signing_failure_rolls_back_without_leaving_new_bytes() {
        let book = ReservationBook::new();
        let policy = policy();
        let quota = quota(1.0);
        let now = Instant::now();

        let first = book
            .reserve(request(part("acc", 1, "up1"), PART, &policy, &quota, now))
            .unwrap();
        book.rollback(&first, now);
        assert_eq!(book.reserved_bytes("acc", now), 0);

        // A failed re-sign restores the earlier reservation instead of adding.
        let first = book
            .reserve(request(part("acc", 1, "up1"), PART, &policy, &quota, now))
            .unwrap();
        let second = book
            .reserve(request(part("acc", 1, "up1"), PART, &policy, &quota, now))
            .unwrap();
        assert_eq!(second.added_bytes, 0);
        book.rollback(&second, now);
        assert_eq!(book.reserved_bytes("acc", now), PART);
        assert!(!first.skipped);
    }

    #[test]
    fn concurrent_requests_cannot_both_pass_a_hard_limit() {
        let book = Arc::new(ReservationBook::new());
        let policy = Arc::new(policy());
        // 10 MB limit; two 8 MiB parts cannot both fit.
        let quota = Arc::new(quota(0.01));
        let now = Instant::now();
        let barrier = Arc::new(Barrier::new(2));

        let mut handles = Vec::new();
        for number in 1..=2 {
            let book = Arc::clone(&book);
            let policy = Arc::clone(&policy);
            let quota = Arc::clone(&quota);
            let barrier = Arc::clone(&barrier);
            handles.push(thread::spawn(move || {
                barrier.wait();
                book.reserve(request(part("acc", number, "up1"), PART, &policy, &quota, now))
                    .is_ok()
            }));
        }
        let results: Vec<bool> = handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect();
        assert!(results.iter().filter(|ok| **ok).count() <= 1);
        assert_eq!(book.reserved_bytes("acc", now), PART);
    }

    #[test]
    fn completion_moves_reservations_to_pending_and_refresh_releases_once() {
        let book = ReservationBook::new();
        let policy = policy();
        let quota = quota(1.0);
        let now = Instant::now();
        book.reserve(request(part("acc", 1, "up1"), PART, &policy, &quota, now))
            .unwrap();
        book.reserve(request(part("acc", 2, "up1"), PART, &policy, &quota, now))
            .unwrap();
        book.reserve(request(part("acc", 3, "other"), PART, &policy, &quota, now))
            .unwrap();

        let moved = book.complete("acc", "c1", "up1", "scope", now);
        assert_eq!(moved, PART * 2);
        assert_eq!(book.reserved_bytes("acc", now), PART);
        assert_eq!(book.pending_bytes("acc", now), PART * 2);

        // A refresh that has not caught up must not release anything.
        book.observe("scope", 1_000.0, now);
        book.observe("scope", 1_000.0, now);
        assert_eq!(book.pending_bytes("acc", now), PART * 2);

        // Once observed storage grows by the completed bytes, release exactly once.
        book.observe("scope", 1_000.0 + (PART * 2) as f64, now);
        assert_eq!(book.pending_bytes("acc", now), 0);
        book.observe("scope", 1_000.0 + (PART * 3) as f64, now);
        assert_eq!(book.pending_bytes("acc", now), 0);
        assert_eq!(book.reserved_bytes("acc", now), PART);
    }

    #[test]
    fn resume_after_refresh_reuses_reservations_and_other_uploads_are_isolated() {
        let book = ReservationBook::new();
        let policy = policy();
        let quota = quota(1.0);
        let now = Instant::now();
        book.reserve(request(part("acc", 1, "up1"), PART, &policy, &quota, now))
            .unwrap();

        // ListParts recovery followed by a re-sign of part 1 and a new part 2.
        let refresh_now = now + Duration::from_secs(60);
        book.observe("local:acc:bucket", 0.0, refresh_now);
        let resigned = book
            .reserve(request(part("acc", 1, "up1"), PART, &policy, &quota, refresh_now))
            .unwrap();
        assert_eq!(resigned.added_bytes, 0);
        book.reserve(request(part("acc", 2, "up1"), PART, &policy, &quota, refresh_now))
            .unwrap();
        assert_eq!(book.reserved_bytes("acc", refresh_now), PART * 2);

        // Confirmed abort is idempotent and never touches another upload.
        book.release_upload("acc", "c1", "up1", refresh_now);
        book.release_upload("acc", "c1", "up1", refresh_now);
        assert_eq!(book.reserved_bytes("acc", refresh_now), 0);
        assert_eq!(book.reserved_bytes("acc", refresh_now), 0);
    }

    #[test]
    fn expired_reservations_and_pending_entries_are_pruned() {
        let book = ReservationBook::new();
        let policy = policy();
        let quota = quota(1.0);
        let now = Instant::now();
        book.reserve(request(part("acc", 1, "up1"), PART, &policy, &quota, now))
            .unwrap();
        assert_eq!(book.reserved_bytes("acc", now), PART);
        let later = now + PART_RESERVATION_TTL + Duration::from_secs(1);
        assert_eq!(book.reserved_bytes("acc", later), 0);

        book.reserve(request(part("acc", 1, "up2"), PART, &policy, &quota, now))
            .unwrap();
        book.complete("acc", "c1", "up2", "scope", now);
        assert_eq!(book.pending_bytes("acc", now), PART);
        let much_later = now + PENDING_COMPLETION_TTL + Duration::from_secs(1);
        assert_eq!(book.pending_bytes("acc", much_later), 0);
    }

    #[test]
    fn resume_claims_credit_only_the_matching_upload() {
        let book = ReservationBook::new();
        let policy = policy();
        let quota = quota(1.0);
        let now = Instant::now();
        book.reserve(request(part("acc", 1, "up1"), PART, &policy, &quota, now))
            .unwrap();
        book.reserve(request(part("acc", 2, "up1"), PART, &policy, &quota, now))
            .unwrap();
        book.reserve(request(part("acc", 1, "up2"), PART, &policy, &quota, now))
            .unwrap();
        let single_key = ReservationKey::single("acc", "c1", "bucket", "small.bin");
        book.reserve(request(single_key.clone(), 100, &policy, &quota, now))
            .unwrap();

        let up1 = ReservationClaim {
            connection_id: "c1".to_string(),
            bucket: "bucket".to_string(),
            object_key: "big.bin".to_string(),
            upload_id: "up1".to_string(),
        };
        let up2 = ReservationClaim {
            upload_id: "up2".to_string(),
            ..up1.clone()
        };
        let single = ReservationClaim {
            connection_id: "c1".to_string(),
            bucket: "bucket".to_string(),
            object_key: "small.bin".to_string(),
            upload_id: String::new(),
        };
        assert_eq!(book.reserved_for("acc", &[up1.clone()], now), PART * 2);
        assert_eq!(book.reserved_for("acc", &[up2], now), PART);
        assert_eq!(book.reserved_for("acc", &[single], now), 100);
        // Claims for another account or another object cannot credit these bytes.
        assert_eq!(book.reserved_for("other", &[up1], now), 0);
    }

    #[test]
    fn single_completion_and_release_are_idempotent_and_isolated() {
        let book = ReservationBook::new();
        let policy = policy();
        let quota = quota(1.0);
        let now = Instant::now();
        let single_key = ReservationKey::single("acc", "c1", "bucket", "small.bin");
        let other_key = ReservationKey::single("acc", "c1", "bucket", "other.bin");
        book.reserve(request(single_key.clone(), 100, &policy, &quota, now))
            .unwrap();
        book.reserve(request(other_key.clone(), 200, &policy, &quota, now))
            .unwrap();

        // A failed PUT releases only its own single placeholder.
        assert!(book.release_single(&single_key, now));
        assert!(!book.release_single(&single_key, now));
        assert_eq!(book.reserved_bytes("acc", now), 200);

        // Completing the remaining reservation moves it to pending exactly once.
        book.reserve(request(single_key.clone(), 100, &policy, &quota, now))
            .unwrap();
        assert_eq!(book.complete_single(&single_key, "scope", now), 100);
        assert_eq!(book.complete_single(&single_key, "scope", now), 0);
        assert_eq!(book.reserved_bytes("acc", now), 200);
        assert_eq!(book.pending_bytes("acc", now), 100);
        // Releasing after completion must not touch the pending increment.
        assert!(!book.release_single(&single_key, now));
        assert_eq!(book.pending_bytes("acc", now), 100);
    }

    #[test]
    fn a_part_that_would_exceed_the_limit_is_rejected_without_reserving() {
        let book = ReservationBook::new();
        let policy = policy();
        let quota = quota(0.01); // 10 MB
        let now = Instant::now();
        book.reserve(request(part("acc", 1, "up1"), PART, &policy, &quota, now))
            .unwrap();
        let error = book
            .reserve(request(part("acc", 2, "up1"), PART, &policy, &quota, now))
            .unwrap_err();
        assert!(error.contains("存储"));
        assert_eq!(book.reserved_bytes("acc", now), PART);
    }
}
