//! Monthly local operation ledger for connections without a Cloudflare
//! Analytics Token. Byte-compatible with the Node sidecar's
//! `.data/usage-ledger.json` format.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::usage;
use crate::vault;

static LEDGER_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LedgerEntry {
    period: String,
    class_a: u64,
    class_b: u64,
    updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LedgerFile {
    version: u32,
    accounts: BTreeMap<String, LedgerEntry>,
}

#[derive(Debug, Clone)]
pub struct LedgerSnapshot {
    pub period: String,
    pub class_a: u64,
    pub class_b: u64,
    pub updated_at: Option<String>,
    pub period_start: String,
    pub period_end: String,
}

fn empty_file() -> LedgerFile {
    LedgerFile {
        version: 1,
        accounts: BTreeMap::new(),
    }
}

fn ledger_path() -> PathBuf {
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

fn read_file(path: &PathBuf) -> LedgerFile {
    let Ok(raw) = fs::read_to_string(path) else {
        return empty_file();
    };
    match serde_json::from_str::<LedgerFile>(&raw) {
        Ok(file) if file.version == 1 => file,
        _ => empty_file(),
    }
}

fn write_file(path: &PathBuf, file: &LedgerFile) {
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let Ok(body) = serde_json::to_string_pretty(file) else {
        return;
    };
    let temp = path.with_extension("json.tmp");
    if fs::write(&temp, body).is_err() {
        return;
    }
    #[cfg(unix)]
    let _ = fs::set_permissions(&temp, fs::Permissions::from_mode(0o600));
    let _ = fs::rename(&temp, path);
    #[cfg(unix)]
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

pub fn period_info_at(now_secs: u64) -> (String, String, String) {
    let days = (now_secs / 86_400) as i64;
    let (year, month, _) = usage::civil_from_days(days);
    let start_days = usage::days_from_civil(year, month, 1);
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let end_days = usage::days_from_civil(next_year, next_month, 1);
    let period = format!("{year:04}-{month:02}");
    let period_start = usage::format_iso(start_days as u64 * 86_400);
    let period_end = usage::format_iso(end_days as u64 * 86_400);
    (period, period_start, period_end)
}

pub fn record_operation(account_key: &str, kind: char, count: u64) {
    if account_key.is_empty() || count == 0 {
        return;
    }
    let _guard = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = ledger_path();
    let now = usage::now_secs();
    let (period, _, _) = period_info_at(now);
    let now_iso = usage::format_iso(now);

    let mut file = read_file(&path);
    let entry = file
        .accounts
        .entry(account_key.to_string())
        .or_insert_with(|| LedgerEntry {
            period: period.clone(),
            class_a: 0,
            class_b: 0,
            updated_at: now_iso.clone(),
        });

    if entry.period != period {
        entry.period = period;
        entry.class_a = 0;
        entry.class_b = 0;
    }

    if kind == 'A' {
        entry.class_a = entry.class_a.saturating_add(count);
    } else {
        entry.class_b = entry.class_b.saturating_add(count);
    }
    entry.updated_at = now_iso;
    write_file(&path, &file);
}

pub fn read_ledger(account_key: &str) -> LedgerSnapshot {
    let _guard = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = ledger_path();
    let (period, period_start, period_end) = period_info_at(usage::now_secs());
    let file = read_file(&path);
    match file.accounts.get(account_key) {
        Some(entry) if entry.period == period => LedgerSnapshot {
            period,
            class_a: entry.class_a,
            class_b: entry.class_b,
            updated_at: Some(entry.updated_at.clone()),
            period_start,
            period_end,
        },
        _ => LedgerSnapshot {
            period,
            class_a: 0,
            class_b: 0,
            updated_at: None,
            period_start,
            period_end,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_month_boundaries_including_december_rollover() {
        // 2026-12-15T12:00:00Z
        let dec_secs = usage::days_from_civil(2026, 12, 15) as u64 * 86_400 + 43_200;
        let (period, start, end) = period_info_at(dec_secs);
        assert_eq!(period, "2026-12");
        assert_eq!(start, "2026-12-01T00:00:00.000Z");
        assert_eq!(end, "2027-01-01T00:00:00.000Z");
    }

    #[test]
    fn records_and_reads_operations_on_disk() {
        let tmp = std::env::temp_dir().join(format!("r2lab-ledger-test-{}.json", uuid::Uuid::new_v4()));
        std::env::set_var("LEDGER_PATH", &tmp);

        record_operation("acct-test", 'A', 3);
        record_operation("acct-test", 'B', 7);
        record_operation("acct-test", 'A', 2);

        let snap = read_ledger("acct-test");
        assert_eq!(snap.class_a, 5);
        assert_eq!(snap.class_b, 7);
        assert!(snap.updated_at.is_some());

        let _ = fs::remove_file(&tmp);
        std::env::remove_var("LEDGER_PATH");
    }
}
