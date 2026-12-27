//! UTC daily observations, independent of the current account billing anchor.
//! Local scans only observe peaks while LinkR2 is running, never a full bill.
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{billing::Period, private_fs, usage, vault};

static LEDGER_LOCK: Mutex<()> = Mutex::new(());
const DAY: u64 = 86_400;
const RETAIN_DAYS: u64 = 93;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyEntry {
    period: String,
    class_a: u64,
    class_b: u64,
    updated_at: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Daily {
    class_a: u64,
    class_b: u64,
    // Never store a plaintext bucket name in this file.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    peaks: BTreeMap<String, u64>,
}

#[derive(Default, Serialize, Deserialize)]
struct Account {
    days: BTreeMap<String, Daily>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    legacy: Option<LegacyEntry>,
}

#[derive(Serialize, Deserialize)]
struct LedgerFile {
    version: u32,
    accounts: BTreeMap<String, Account>,
}

#[derive(Debug, Default)]
pub(crate) struct Snapshot {
    pub class_a: u64,
    pub class_b: u64,
    pub legacy_overlap: bool,
    pub byte_days: f64,
    pub sample_days: u32,
}

pub(crate) fn ledger_path() -> PathBuf {
    if let Ok(value) = std::env::var("LEDGER_PATH") {
        if !value.trim().is_empty() {
            return PathBuf::from(value);
        }
    }
    vault::vault_path()
        .parent()
        .map(|parent| parent.join("usage-ledger.json"))
        .unwrap_or_else(|| PathBuf::from(".data/usage-ledger.json"))
}

fn read_file(path: &Path) -> io::Result<LedgerFile> {
    let raw = match fs::read(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(LedgerFile {
                version: 2,
                accounts: BTreeMap::new(),
            });
        }
        Err(e) => return Err(e),
    };
    #[derive(Deserialize)]
    struct Version {
        version: u32,
    }
    #[derive(Deserialize)]
    struct OldFile {
        accounts: BTreeMap<String, LegacyEntry>,
    }
    match serde_json::from_slice::<Version>(&raw)?.version {
        1 => {
            let old: OldFile = serde_json::from_slice(&raw)?;
            let accounts = old
                .accounts
                .into_iter()
                .map(|(key, entry)| {
                    (
                        key,
                        Account {
                            legacy: Some(entry),
                            ..Account::default()
                        },
                    )
                })
                .collect();
            Ok(LedgerFile {
                version: 2,
                accounts,
            })
        }
        2 => Ok(serde_json::from_slice(&raw)?),
        _ => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unknown usage ledger version",
        )),
    }
}

fn date(secs: u64) -> String {
    usage::format_iso(secs)[..10].to_owned()
}

fn aggregate(account: &Account, period: Period, bucket_id: &str) -> Snapshot {
    let mut snapshot = Snapshot::default();
    if !period.known() {
        // Keep recording observations, but don't attribute them until a
        // billing date is available. They will be regrouped on the next read.
        return snapshot;
    }
    let first = date(period.start);
    let last = date(period.end.saturating_sub(1));
    if let Some(legacy) = &account.legacy {
        // v1 has no timestamps per operation. Include the whole overlapping
        // block conservatively, flag it, and never fabricate daily history.
        let start = format!("{}-01", legacy.period);
        let updated = legacy.updated_at.get(..10).unwrap_or(&start);
        if updated >= first.as_str() && start <= last {
            snapshot.class_a = legacy.class_a;
            snapshot.class_b = legacy.class_b;
            snapshot.legacy_overlap = start < first || updated > last.as_str();
        }
    }
    for (_, day) in account.days.range(first..=last) {
        snapshot.class_a = snapshot.class_a.saturating_add(day.class_a);
        snapshot.class_b = snapshot.class_b.saturating_add(day.class_b);
        if let Some(peak) = day.peaks.get(bucket_id) {
            snapshot.byte_days += *peak as f64;
            snapshot.sample_days += 1;
        }
    }
    snapshot
}

fn update(
    path: &Path,
    account_key: &str,
    now: u64,
    kind: char,
    count: u64,
    scan: Option<(Period, &str, u64)>,
) -> io::Result<Snapshot> {
    let _guard = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _lock = private_fs::lock(path)?;
    let mut file = read_file(path)?;
    let account = file.accounts.entry(account_key.to_owned()).or_default();
    let cutoff = date(now.saturating_sub(RETAIN_DAYS * DAY));
    let mut changed = false;
    account.days.retain(|day, _| {
        changed |= *day < cutoff;
        *day >= cutoff
    });
    let today = date(now);
    if count != 0 {
        let day = account.days.entry(today.clone()).or_default();
        let counter = if kind == 'A' {
            &mut day.class_a
        } else {
            &mut day.class_b
        };
        *counter = counter.saturating_add(count);
        changed = true;
    }
    let snapshot = if let Some((period, bucket, bytes)) = scan {
        let id = format!("{:x}", Sha256::digest(bucket.as_bytes()));
        if !bucket.is_empty() {
            let peaks = &mut account.days.entry(today).or_default().peaks;
            if !peaks.get(&id).is_some_and(|peak| *peak >= bytes) {
                peaks.insert(id.clone(), bytes);
                changed = true;
            }
        }
        aggregate(account, period, &id)
    } else {
        Snapshot::default()
    };
    if changed {
        private_fs::write_atomic(path, &serde_json::to_vec(&file)?)?;
    }
    Ok(snapshot)
}

pub fn record_operation(account_key: &str, kind: char, count: u64) {
    if !account_key.is_empty()
        && count > 0
        && update(
            &ledger_path(),
            account_key,
            usage::now_secs(),
            kind,
            count,
            None,
        )
        .is_err()
    {
        // A previously committed R2 write cannot be rolled back on log failure.
        eprintln!("LinkR2: cannot update the local usage ledger");
    }
}

pub(crate) fn observe(
    key: &str,
    period: Period,
    now: u64,
    bucket: &str,
    bytes: u64,
    pages: u64,
) -> io::Result<Snapshot> {
    update(
        &ledger_path(),
        key,
        now,
        'A',
        pages,
        Some((period, bucket, bytes)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::billing::fallback;

    fn at(month: u32, day: u32) -> u64 {
        usage::days_from_civil(2026, month, day) as u64 * DAY
    }

    #[test]
    fn unknown_dates_keep_daily_observations_and_do_not_reset_at_new_year() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ledger.json");
        let jan = usage::days_from_civil(2027, 1, 1) as u64 * DAY;
        for (day, count) in [
            (at(12, 17), 100),
            (at(12, 18), 2),
            (at(12, 31), 3),
            (jan, 4),
        ] {
            let snap = update(
                &path,
                "one",
                day,
                'A',
                count,
                Some((fallback(day, None), "assets", count)),
            )
            .unwrap();
            assert_eq!(snap.class_a, 0);
        }
        let read = |now| {
            update(
                &path,
                "one",
                now,
                'A',
                0,
                Some((fallback(now, Some(18)), "assets", 0)),
            )
            .unwrap()
        };
        let current = read(jan);
        assert_eq!(
            (current.class_a, current.byte_days, current.sample_days),
            (9, 9., 3)
        );
        assert_eq!(read(jan + 17 * DAY - 1).class_a, 9);
        assert_eq!(read(jan + 17 * DAY).class_a, 0);
    }

    #[test]
    fn changing_anchor_reaggregates_days_without_discarding_them() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ledger.json");
        let now = at(12, 13);
        let query = |day| Some((fallback(now, Some(day)), "private-bucket", 50));
        update(&path, "acct", at(11, 28), 'A', 7, None).unwrap();
        update(&path, "acct", at(12, 5), 'B', 3, None).unwrap();
        update(
            &path,
            "acct",
            now,
            'A',
            1,
            Some((fallback(now, None), "private-bucket", 120)),
        )
        .unwrap();
        let snap = update(&path, "acct", now, 'A', 2, query(6)).unwrap();
        assert_eq!((snap.class_a, snap.class_b), (3, 0));
        assert_eq!((snap.byte_days, snap.sample_days), (120., 1));
        let snap = update(&path, "acct", now, 'A', 0, query(25)).unwrap();
        assert_eq!((snap.class_a, snap.class_b), (10, 3));
        assert!(!fs::read_to_string(&path)
            .unwrap()
            .contains("private-bucket"));
    }

    #[test]
    fn legacy_totals_remain_separate_and_unknown_versions_are_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ledger.json");
        fs::write(&path, r#"{"version":1,"accounts":{"x":{"period":"2026-12","classA":21,"classB":4,"updatedAt":"2026-12-09T12:00:00Z"}}}"#).unwrap();
        let now = at(12, 17);
        let read = |day| {
            update(
                &path,
                "x",
                now,
                'A',
                1,
                Some((fallback(now, Some(day)), "", 0)),
            )
            .unwrap()
        };
        let snap = read(5);
        assert!(snap.legacy_overlap);
        assert_eq!((snap.class_a, snap.class_b), (22, 4));
        let snap = read(10);
        assert_eq!((snap.class_a, snap.class_b), (2, 0));
        let snap = read(1);
        assert!(!snap.legacy_overlap);
        assert_eq!((snap.class_a, snap.class_b), (24, 4));
        for bad in [r#"{"version":3,"accounts":{}}"#, "{"] {
            fs::write(&path, bad).unwrap();
            assert!(update(&path, "x", now, 'B', 3, None).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), bad);
        }
    }
}
