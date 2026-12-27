//! Process-local scheduling and retry primitives for upstream rate limits.
//!
//! The scheduler has two independent axes:
//! - an account + interface-class lane (Cloudflare management REST, R2 reads,
//!   R2 writes) with a bounded number of concurrent permits;
//! - a FIFO per-account/bucket/object-key write lock so two writes cannot race
//!   on the same object.
//!
//! Retry helpers only describe safe backoff. Callers must only use them for
//! operations that are safe to repeat (GET reads and the same multipart part).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tokio::sync::{OwnedMutexGuard, OwnedSemaphorePermit, Semaphore};

pub const MAX_ATTEMPTS: usize = 3;
pub const BASE_RETRY_DELAY_MS: u64 = 400;
pub const R2_READ_CONCURRENCY: usize = 8;
pub const R2_WRITE_CONCURRENCY: usize = 4;
pub const CLOUDFLARE_CONCURRENCY: usize = 4;

fn lanes() -> &'static Mutex<HashMap<String, Arc<Semaphore>>> {
    static LANES: OnceLock<Mutex<HashMap<String, Arc<Semaphore>>>> = OnceLock::new();
    LANES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Wait for one permit in the `key` lane. Lanes are bounded and independent,
/// so a Cloudflare management request never consumes an R2 object permit.
pub async fn acquire_lane(key: &str, limit: usize) -> OwnedSemaphorePermit {
    let semaphore = {
        let mut map = lanes()
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        map.entry(key.to_string())
            .or_insert_with(|| Arc::new(Semaphore::new(limit.max(1))))
            .clone()
    };
    semaphore
        .acquire_owned()
        .await
        .expect("rate-limit semaphore is never closed")
}

type AsyncMutex = tokio::sync::Mutex<()>;

fn key_locks() -> &'static Mutex<HashMap<String, Arc<AsyncMutex>>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<AsyncMutex>>>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub struct WriteLockGuard {
    key: String,
    lock: Arc<AsyncMutex>,
    guard: Option<OwnedMutexGuard<()>>,
}

impl Drop for WriteLockGuard {
    fn drop(&mut self) {
        self.guard.take();
        let mut map = key_locks()
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        // The map entry and `self.lock` are two references when nobody is
        // waiting. If another task cloned the mutex while waiting, keep it.
        let removable = map
            .get(&self.key)
            .map(|existing| {
                Arc::ptr_eq(existing, &self.lock) && Arc::strong_count(existing) == 2
            })
            .unwrap_or(false);
        if removable {
            map.remove(&self.key);
        }
    }
}

/// Serialize writes to the same account/bucket/object key. Acquiring in a
/// different order from another key would only reduce throughput, never corrupt
/// state, because each operation holds exactly one key lock.
pub async fn lock_write_key(key: &str) -> WriteLockGuard {
    let lock = {
        let mut map = key_locks()
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        map.entry(key.to_string())
            .or_insert_with(|| Arc::new(AsyncMutex::new(())))
            .clone()
    };
    let guard = lock.clone().lock_owned().await;
    WriteLockGuard {
        key: key.to_string(),
        lock,
        guard: Some(guard),
    }
}

pub fn account_key_for_connection(connection_id: &str) -> String {
    crate::vault::connection_meta(Some(connection_id))
        .map(|meta| meta.account_key)
        .filter(|key| !key.is_empty())
        .unwrap_or_else(|| connection_id.to_string())
}

pub fn retryable_status(status: u16) -> bool {
    matches!(status, 429 | 503)
}

fn month_number(month: &str) -> Option<i32> {
    match month {
        "Jan" => Some(1),
        "Feb" => Some(2),
        "Mar" => Some(3),
        "Apr" => Some(4),
        "May" => Some(5),
        "Jun" => Some(6),
        "Jul" => Some(7),
        "Aug" => Some(8),
        "Sep" => Some(9),
        "Oct" => Some(10),
        "Nov" => Some(11),
        "Dec" => Some(12),
        _ => None,
    }
}

/// Parse the IMF-fixdate form used by HTTP Retry-After, for example
/// `Wed, 21 Oct 2015 07:28:00 GMT`, into Unix seconds.
fn parse_http_date_seconds(value: &str) -> Option<i64> {
    let parts: Vec<&str> = value.split_whitespace().collect();
    if parts.len() != 6 || parts[5] != "GMT" {
        return None;
    }
    let day = parts[1].parse::<i32>().ok()?;
    let month = month_number(parts[2])?;
    let year = parts[3].parse::<i32>().ok()?;
    let time: Vec<&str> = parts[4].split(':').collect();
    if time.len() != 3 {
        return None;
    }
    let hour = time[0].parse::<i32>().ok()?;
    let minute = time[1].parse::<i32>().ok()?;
    let second = time[2].parse::<i32>().ok()?;
    if !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    // Howard Hinnant's civil-date conversion, valid for the Gregorian calendar.
    let year_adjusted = year - if month <= 2 { 1 } else { 0 };
    let era = (if year_adjusted >= 0 {
        year_adjusted
    } else {
        year_adjusted - 399
    }) / 400;
    let year_of_era = year_adjusted - era * 400;
    let month_prime = (month + 9) % 12;
    let day_of_year = (153 * month_prime + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = era as i64 * 146_097 + day_of_era as i64 - 719_468;
    Some(days * 86_400 + hour as i64 * 3_600 + minute as i64 * 60 + second as i64)
}

pub fn parse_retry_after_at(value: &str, now: SystemTime) -> Option<Duration> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.bytes().all(|byte| byte.is_ascii_digit()) {
        let seconds = trimmed.parse::<u64>().ok()?;
        return Some(Duration::from_secs(seconds));
    }
    let at = parse_http_date_seconds(trimmed)?;
    let now_seconds = now.duration_since(UNIX_EPOCH).ok()?.as_secs() as i64;
    if at < now_seconds {
        return None;
    }
    Some(Duration::from_secs((at - now_seconds) as u64))
}

pub fn parse_retry_after(value: &str) -> Option<Duration> {
    parse_retry_after_at(value, SystemTime::now())
}

/// Zero-based exponential backoff with bounded jitter in [0.5, 1.0] of the
/// exponential delay. A caller can pass a fixed random value in tests.
pub fn backoff_delay(attempt: u32, base_ms: u64, random: f64) -> Duration {
    let exponent = attempt.min(20) as i32;
    let base = base_ms as f64 * 2_f64.powi(exponent);
    let jitter = 0.5 + random.clamp(0.0, 1.0) * 0.5;
    Duration::from_millis((base * jitter).round() as u64)
}

pub fn retry_delay(attempt: u32, retry_after: Option<&str>) -> Duration {
    retry_after
        .and_then(parse_retry_after)
        .map(|delay| delay.min(Duration::from_secs(10)))
        .unwrap_or_else(|| backoff_delay(attempt, BASE_RETRY_DELAY_MS, rand::random::<f64>()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[test]
    fn retry_after_parses_seconds_and_http_dates() {
        let now = UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        assert_eq!(
            parse_retry_after_at("2", now),
            Some(Duration::from_secs(2))
        );
        assert_eq!(parse_retry_after_at("0", now), Some(Duration::ZERO));
        assert_eq!(
            parse_http_date_seconds("Fri, 15 Jan 2027 08:00:00 GMT"),
            Some(1_800_000_000)
        );
        assert_eq!(
            parse_retry_after_at("Fri, 15 Jan 2027 08:00:03 GMT", now),
            Some(Duration::from_secs(3))
        );
        assert_eq!(
            parse_retry_after_at("Fri, 15 Jan 2027 07:59:59 GMT", now),
            None
        );
        assert_eq!(parse_retry_after_at("not-a-date", now), None);
        assert_eq!(parse_retry_after_at("1.5", now), None);
        assert_eq!(parse_retry_after_at("", now), None);
    }

    #[test]
    fn retryable_status_and_backoff_follow_the_policy() {
        assert!(retryable_status(429));
        assert!(retryable_status(503));
        for status in [400, 401, 403, 404, 409, 412, 500] {
            assert!(!retryable_status(status), "status {status}");
        }
        assert_eq!(backoff_delay(0, 400, 0.0), Duration::from_millis(200));
        assert_eq!(backoff_delay(0, 400, 1.0), Duration::from_millis(400));
        assert_eq!(backoff_delay(1, 400, 0.5), Duration::from_millis(600));
        assert_eq!(backoff_delay(2, 400, 0.5), Duration::from_millis(1200));
        assert_eq!(
            retry_delay(0, Some("7")),
            Duration::from_secs(7),
            "valid Retry-After wins over jitter"
        );
    }

    #[tokio::test]
    async fn account_lane_limits_concurrent_requests() {
        let first = acquire_lane("test-lane:read", 1).await;
        let acquired = Arc::new(AtomicBool::new(false));
        let flag = acquired.clone();
        let waiter = tokio::spawn(async move {
            let _second = acquire_lane("test-lane:read", 1).await;
            flag.store(true, Ordering::SeqCst);
        });
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(!acquired.load(Ordering::SeqCst));
        drop(first);
        tokio::time::timeout(Duration::from_secs(2), waiter)
            .await
            .expect("waiter should acquire after release")
            .unwrap();
        assert!(acquired.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn same_object_key_writes_are_serialized() {
        let first = lock_write_key("test-account:bucket:key").await;
        let acquired = Arc::new(AtomicBool::new(false));
        let flag = acquired.clone();
        let waiter = tokio::spawn(async move {
            let _second = lock_write_key("test-account:bucket:key").await;
            flag.store(true, Ordering::SeqCst);
        });
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(!acquired.load(Ordering::SeqCst));
        drop(first);
        tokio::time::timeout(Duration::from_secs(2), waiter)
            .await
            .expect("waiter should acquire after release")
            .unwrap();
        assert!(acquired.load(Ordering::SeqCst));
    }
}
