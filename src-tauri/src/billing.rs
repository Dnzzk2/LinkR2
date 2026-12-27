//! Account billing windows are half-open [start, end) in UTC. A rolling chart
//! is independent of this window. Never infer a billing date from another plan.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

use crate::{cloudflare, usage, vault};

const DAY: u64 = 86_400;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LookupIssue {
    NoToken,
    AccessDenied,
    Timeout,
    Unavailable,
    NoR2,
    NoCurrentPeriod,
    ConflictingPeriods,
}

impl LookupIssue {
    pub(crate) fn from_status(status: Option<reqwest::StatusCode>) -> Self {
        match status {
            Some(reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN) => {
                Self::AccessDenied
            }
            _ => Self::Unavailable,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Period {
    pub start: u64,
    pub end: u64,
    pub source: &'static str,
    pub issue: Option<LookupIssue>,
}

impl Period {
    pub(crate) fn known(self) -> bool {
        self.source != "unknown"
    }

    fn is_cloudflare(self) -> bool {
        matches!(self.source, "subscription" | "billable" | "anchor")
    }

    fn contains(self, now: u64) -> bool {
        self.start <= now && now < self.end
    }
}

fn anchor(year: i64, month: u32, day: u8) -> u64 {
    let first = usage::days_from_civil(year, month, 1);
    let next = if month == 12 {
        usage::days_from_civil(year + 1, 1, 1)
    } else {
        usage::days_from_civil(year, month + 1, 1)
    };
    (first + i64::from(day) - 1).min(next - 1).max(0) as u64 * 86_400
}

pub(crate) fn fallback(now: u64, manual_day: Option<u8>) -> Period {
    if let Some(day) = manual_day.filter(|n| (1..=31).contains(n)) {
        return monthly(now, day, 0, "manual");
    }

    // No monthly boundary is implied when the account date is unavailable.
    Period {
        start: 0,
        end: 0,
        source: "unknown",
        issue: None,
    }
}

fn monthly(now: u64, day: u8, offset: u64, source: &'static str) -> Period {
    // Project from the original UTC day every time. A Feb 28 clamp must not
    // turn a Jan 31 subscription into a Mar 28 renewal.
    let now = now.saturating_sub(offset);
    let (year, month, _) = usage::civil_from_days((now / DAY) as i64);
    let this = anchor(year, month, day);
    let (start, end) = if now < this {
        let previous = if month == 1 {
            (year - 1, 12)
        } else {
            (year, month - 1)
        };
        (anchor(previous.0, previous.1, day), this)
    } else {
        let next = if month == 12 {
            (year + 1, 1)
        } else {
            (year, month + 1)
        };
        (this, anchor(next.0, next.1, day))
    };
    Period {
        start: start + offset,
        end: end + offset,
        source,
        issue: None,
    }
}

fn timestamp(value: &Value) -> Option<u64> {
    OffsetDateTime::parse(value.as_str()?, &Rfc3339)
        .ok()?
        .unix_timestamp()
        .try_into()
        .ok()
}

fn is_r2(field: &Value) -> bool {
    field.as_str().is_some_and(|s| {
        s.split(|c: char| !c.is_ascii_alphanumeric())
            .any(|word| word.eq_ignore_ascii_case("r2"))
    })
}

fn r2_subscription(item: &Value) -> bool {
    if item["frequency"]
        .as_str()
        .is_some_and(|value| !value.eq_ignore_ascii_case("monthly"))
    {
        return false;
    }
    if item["state"].as_str().is_some_and(|s| {
        ["expired", "failed", "cancelled"]
            .iter()
            .any(|state| s.eq_ignore_ascii_case(state))
    }) {
        return false;
    }
    let plan = &item["rate_plan"];
    // RatePlan.public_name can identify R2 even when the ID is opaque.
    [
        &plan["id"],
        &plan["name"],
        &plan["public_name"],
        &plan["product"]["name"],
    ]
    .into_iter()
    .any(is_r2)
        || plan["sets"]
            .as_array()
            .is_some_and(|sets| sets.iter().any(is_r2))
}

fn unique_current(
    dates: impl Iterator<Item = (Option<u64>, Option<u64>)>,
    now: u64,
    source: &'static str,
) -> Result<Period, LookupIssue> {
    let mut result = None;
    let mut issue = LookupIssue::NoR2;
    for (start, end) in dates {
        issue = LookupIssue::NoCurrentPeriod;
        let (Some(start), Some(end)) = (start, end) else {
            continue;
        };
        let period = Period {
            start,
            end,
            source,
            issue: None,
        };
        if !period.contains(now) {
            continue;
        }
        if result.is_some_and(|other| other != period) {
            return Err(LookupIssue::ConflictingPeriods);
        }
        result = Some(period);
    }
    // Check for conflicts before rejecting implausibly old monthly starts.
    result
        .filter(|period| now - period.start <= 31 * DAY)
        .ok_or(issue)
}

fn items(payload: &Value) -> Result<&[Value], LookupIssue> {
    payload["result"]
        .as_array()
        .map(Vec::as_slice)
        .ok_or(LookupIssue::Unavailable)
}

fn from_subscriptions(payload: &Value, now: u64) -> Result<Period, LookupIssue> {
    let dates = items(payload)?
        .iter()
        .filter(|item| r2_subscription(item))
        .map(|item| {
            (
                timestamp(&item["current_period_start"]),
                timestamp(&item["current_period_end"]),
            )
        });
    unique_current(dates, now, "subscription")
}

// FOCUS ChargePeriodStart/End describe individual daily measurements. Only
// BillingPeriodStart/End identify the enclosing invoice cycle.
fn from_billable(payload: &Value, account: &str, now: u64) -> Result<Period, LookupIssue> {
    let dates = items(payload)?
        .iter()
        .filter(|row| {
            let account_matches = match row["BillingAccountId"].as_str() {
                Some(id) => id.eq_ignore_ascii_case(account),
                None => row["BillingAccountId"].is_null(),
            };
            account_matches
                && row["ChargeClass"].is_null()
                && (is_r2(&row["x_ProductFamilyName"])
                    || (row["x_ProductFamilyName"].is_null()
                        && is_r2(&row["x_BillableMetricName"])))
        })
        .map(|row| {
            (
                timestamp(&row["BillingPeriodStart"]),
                timestamp(&row["BillingPeriodEnd"]),
            )
        });
    unique_current(dates, now, "billable")
}

// /billable-usage/info describes usage-based subscriptions for this account.
// It is useful even when no R2 usage has been published yet. Never infer an
// account anchor from a random plan (annual plans can have a different day).
fn from_account_anchor(payload: &Value, now: u64) -> Result<Period, LookupIssue> {
    let info = &payload["result"];
    if info["covered"] != true {
        return Err(LookupIssue::NoCurrentPeriod);
    }
    let subscriptions = info["subscriptions"]
        .as_array()
        .ok_or(LookupIssue::Unavailable)?;
    let mut current = None;
    for subscription in subscriptions {
        let started =
            timestamp(&subscription["start_timestamp"]).ok_or(LookupIssue::NoCurrentPeriod)?;
        if started > now {
            continue;
        }
        let until = if subscription["end_timestamp"].is_null() {
            None
        } else {
            Some(timestamp(&subscription["end_timestamp"]).ok_or(LookupIssue::NoCurrentPeriod)?)
        };
        if until.is_some_and(|end| end <= now) {
            continue;
        }
        let anchor = timestamp(&subscription["billing_cycle_anchor_timestamp"])
            .ok_or(LookupIssue::NoCurrentPeriod)?;
        let (_, _, day) = usage::civil_from_days((anchor / DAY) as i64);
        let mut period = monthly(now, day as u8, anchor % DAY, "anchor");
        period.start = period.start.max(started);
        if let Some(end) = until {
            period.end = period.end.min(end);
        }
        if current.is_some_and(|other| other != period) {
            return Err(LookupIssue::ConflictingPeriods);
        }
        current = Some(period);
    }
    current.ok_or(LookupIssue::NoCurrentPeriod)
}

async fn lookup(account: &str, token: &str, now: u64) -> Result<Period, LookupIssue> {
    let subscription = cloudflare::billing_get(account, token, "subscriptions")
        .await
        .and_then(|payload| from_subscriptions(&payload, now));
    let Err(subscription_issue) = subscription else {
        return subscription;
    };

    // V2 filters by consumption date, not billing date. Explicitly include
    // the previous month so a query on the 1st still finds the current bill.
    let from = usage::format_iso(now.saturating_sub(30 * DAY));
    let to = usage::format_iso(now);
    let resource = format!("billable/usage?from={}&to={}", &from[..10], &to[..10]);
    let (rows, info) = tokio::join!(
        cloudflare::billing_get(account, token, &resource),
        cloudflare::billing_get(account, token, "billable-usage/info")
    );
    let billable = rows.and_then(|payload| from_billable(&payload, account, now));
    let anchor = info.and_then(|payload| from_account_anchor(&payload, now));
    select_period(subscription_issue, billable, anchor)
}

fn select_period(
    subscription_issue: LookupIssue,
    billable: Result<Period, LookupIssue>,
    anchor: Result<Period, LookupIssue>,
) -> Result<Period, LookupIssue> {
    let Err(billable_issue) = billable else {
        return billable;
    };
    if subscription_issue == LookupIssue::ConflictingPeriods
        || billable_issue == LookupIssue::ConflictingPeriods
    {
        return Err(LookupIssue::ConflictingPeriods);
    }
    let Err(anchor_issue) = anchor else {
        return anchor;
    };
    let issues = [subscription_issue, billable_issue, anchor_issue];
    for issue in [
        LookupIssue::ConflictingPeriods,
        LookupIssue::AccessDenied,
        LookupIssue::Timeout,
        LookupIssue::Unavailable,
    ] {
        if issues.contains(&issue) {
            return Err(issue);
        }
    }
    Err(subscription_issue)
}

// One request per account, even if the usage and charts load concurrently.
// A disconnected in-flight request can't repopulate the cache on invalidation.
type Slot = Arc<tokio::sync::Mutex<Option<(Instant, Period)>>>;
static PERIODS: Mutex<Option<HashMap<String, Slot>>> = Mutex::new(None);

pub(crate) fn invalidate() {
    *PERIODS.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

pub(crate) async fn resolve(
    meta: &vault::ConnectionMeta,
    analytics: Option<&(String, String)>,
    now: u64,
    refresh: bool,
) -> Period {
    let Some((account, token)) = analytics else {
        return Period {
            issue: Some(LookupIssue::NoToken),
            ..fallback(now, meta.manual_anchor_day)
        };
    };
    let slot = {
        let mut cache = PERIODS.lock().unwrap_or_else(|e| e.into_inner());
        cache
            .get_or_insert_with(HashMap::new)
            .entry(account.clone())
            .or_default()
            .clone()
    };
    resolve_cached(&slot, now, meta.manual_anchor_day, refresh, async {
        tokio::time::timeout(Duration::from_secs(6), lookup(account, token, now))
            .await
            .unwrap_or(Err(LookupIssue::Timeout))
    })
    .await
}

async fn resolve_cached(
    slot: &Slot,
    now: u64,
    manual_day: Option<u8>,
    refresh: bool,
    lookup: impl std::future::Future<Output = Result<Period, LookupIssue>>,
) -> Period {
    let requested = Instant::now();
    let mut entry = slot.lock().await;
    let current = entry.filter(|(_, period)| !period.known() || period.contains(now));
    if let Some((checked, period)) = current {
        let ttl = if period.issue.is_none() { 3600 } else { 300 };
        // A manual refresh can join an in-flight lookup, but never reuses
        // a cached failure that predates the click.
        if checked >= requested || (!refresh && checked.elapsed() < Duration::from_secs(ttl)) {
            return if period.is_cloudflare() {
                period
            } else {
                Period {
                    issue: period.issue,
                    ..fallback(now, manual_day)
                }
            };
        }
    }
    let period = lookup.await.unwrap_or_else(|issue| {
        // A temporary outage must not shift the quota window mid-period.
        if matches!(issue, LookupIssue::Timeout | LookupIssue::Unavailable) {
            if let Some((_, previous)) = current.filter(|(_, p)| p.is_cloudflare()) {
                return Period {
                    issue: Some(issue),
                    ..previous
                };
            }
        }
        Period {
            issue: Some(issue),
            ..fallback(now, manual_day)
        }
    });
    *entry = Some((Instant::now(), period));
    period
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn utc(date: &str) -> u64 {
        timestamp(&json!(format!("{date}T00:00:00Z"))).unwrap()
    }

    #[test]
    fn boundary_is_exclusive_and_handles_december_and_february() {
        for (day, now, start, end) in [
            (Some(1), "2026-12-15", "2026-12-01", "2027-01-01"),
            (Some(18), "2027-01-01", "2026-12-18", "2027-01-18"),
            (Some(18), "2027-01-18", "2027-01-18", "2027-02-18"),
            (Some(5), "2027-01-04", "2026-12-05", "2027-01-05"),
            (Some(5), "2027-01-05", "2027-01-05", "2027-02-05"),
            (Some(31), "2027-02-28", "2027-02-28", "2027-03-31"),
            (Some(31), "2028-02-28", "2028-01-31", "2028-02-29"),
            (Some(31), "2028-03-30", "2028-02-29", "2028-03-31"),
        ] {
            let window = fallback(utc(now), day);
            assert_eq!((window.start, window.end), (utc(start), utc(end)));
            assert_eq!(window.source, "manual");
        }
    }

    #[test]
    fn subscription_must_be_current_unambiguous_and_for_r2() {
        let now = utc("2026-12-25");
        let product = |id: &str, start: &str| {
            json!({
                "rate_plan": { "id": id },
                "current_period_start": start,
                "current_period_end": "2027-01-05T00:00:00Z"
            })
        };
        let r2 = product("r2_paid", "2026-12-05T08:00:00+08:00");
        let other = product("worker2", "2026-12-01T00:00:00Z");
        let conflict = product("Cloudflare R2", "2026-12-03T00:00:00Z");
        assert_eq!(
            from_subscriptions(&json!({"result":[other, r2]}), now),
            Ok(Period {
                start: utc("2026-12-05"),
                end: utc("2027-01-05"),
                source: "subscription",
                issue: None,
            })
        );
        for (items, issue) in [
            (json!([other]), LookupIssue::NoR2),
            (json!([r2, conflict]), LookupIssue::ConflictingPeriods),
            (
                json!([product("r2", "invalid")]),
                LookupIssue::NoCurrentPeriod,
            ),
        ] {
            assert_eq!(
                from_subscriptions(&json!({"result": items}), now),
                Err(issue)
            );
        }
        assert_eq!(
            from_subscriptions(&json!({"result":[r2]}), utc("2027-01-05")),
            Err(LookupIssue::NoCurrentPeriod)
        );
    }

    fn subscriptions() -> Value {
        json!({"result": [{
            "rate_plan": { "id": "opaque", "public_name": "Cloudflare R2" },
            "current_period_start": "2026-12-05T09:32:15Z",
            "current_period_end": "2027-01-05T09:32:15Z"
        }]})
    }

    #[test]
    fn product_identifiers_are_scoped_and_incomplete_records_do_not_hide_valid_dates() {
        let now = utc("2026-12-26");
        let mut data = subscriptions();
        let item = data["result"][0].clone();
        let confirmed = from_subscriptions(&data, now).unwrap();
        assert_eq!(confirmed.start, utc("2026-12-05") + 9 * 3600 + 32 * 60 + 15);
        data["result"] = json!([
            { "rate_plan": { "id": "r2_old" }, "current_period_start": "invalid" },
            item, item
        ]);
        assert_eq!(from_subscriptions(&data, now), Ok(confirmed));
        assert!(r2_subscription(
            &json!({"rate_plan":{"sets":["r2_storage"]}})
        ));
        assert!(!r2_subscription(
            &json!({"rate_plan":{"id":"r2"}, "state":"Expired"})
        ));
        assert!(!r2_subscription(&json!({
            "account": { "name": "R2" }, "zone": { "name": "r2.example.com" },
            "rate_plan": { "id": "ar2", "public_name": "R20" }
        })));
        assert_eq!(
            from_subscriptions(&json!({}), now),
            Err(LookupIssue::Unavailable)
        );
        assert_eq!(
            from_subscriptions(&data, confirmed.start - 1),
            Err(LookupIssue::NoCurrentPeriod)
        );
        assert_eq!(from_subscriptions(&data, confirmed.start), Ok(confirmed));
        assert_eq!(
            from_subscriptions(&data, confirmed.end),
            Err(LookupIssue::NoCurrentPeriod)
        );
    }

    #[test]
    fn upstream_failures_only_expose_safe_reason_codes() {
        use reqwest::StatusCode;
        for status in [StatusCode::UNAUTHORIZED, StatusCode::FORBIDDEN] {
            assert_eq!(
                json!(LookupIssue::from_status(Some(status))),
                "accessDenied"
            );
        }
        for status in [
            None,
            Some(StatusCode::BAD_GATEWAY),
            Some(StatusCode::TOO_MANY_REQUESTS),
        ] {
            assert_eq!(json!(LookupIssue::from_status(status)), "unavailable");
        }
        assert_eq!(json!(LookupIssue::NoR2), "noR2");
        assert_eq!(json!(LookupIssue::NoToken), "noToken");
        assert_eq!(json!(LookupIssue::NoCurrentPeriod), "noCurrentPeriod");
        assert_eq!(json!(LookupIssue::ConflictingPeriods), "conflictingPeriods");
    }

    #[tokio::test]
    async fn no_token_uses_the_account_anchor_without_a_request() {
        let meta = vault::ConnectionMeta {
            id: "test".into(),
            account_key: "test".into(),
            bucket: None,
            quota: vault::Quota::default(),
            manual_anchor_day: Some(7),
        };
        let period = resolve(&meta, None, utc("2026-12-26"), true).await;
        assert_eq!(period.start, utc("2026-12-07"));
        assert_eq!(period.issue, Some(LookupIssue::NoToken));
        assert_eq!(period.source, "manual");
    }

    #[tokio::test]
    async fn a_manual_sync_bypasses_failures_and_coalesces_parallel_requests() {
        let slot = Slot::default();
        let now = utc("2026-12-26");
        let denied = resolve_cached(&slot, now, None, false, async {
            Err(LookupIssue::AccessDenied)
        })
        .await;
        assert_eq!(denied.issue, Some(LookupIssue::AccessDenied));
        assert!(!denied.known());
        let cached = resolve_cached(&slot, now, Some(9), false, async {
            panic!("unexpected request")
        })
        .await;
        assert_eq!(cached.start, utc("2026-12-09"));
        assert_eq!(cached.issue, denied.issue);

        let request = || {
            resolve_cached(&slot, now, Some(9), true, async {
                tokio::task::yield_now().await;
                from_subscriptions(&subscriptions(), now)
            })
        };
        let (first, second) = tokio::join!(biased;
            request(),
            resolve_cached(&slot, now, Some(9), true, async { panic!("duplicate lookup") })
        );
        assert_eq!(first, second);
        assert_eq!(first, from_subscriptions(&subscriptions(), now).unwrap());
        let cached = resolve_cached(&slot, now, None, false, async {
            panic!("unexpected request")
        })
        .await;
        assert_eq!(cached, first);
    }

    #[tokio::test]
    async fn outages_keep_only_current_confirmed_dates_and_retry_after_five_minutes() {
        let slot = Slot::default();
        let now = utc("2026-12-26");
        let confirmed = resolve_cached(&slot, now, None, false, async {
            from_subscriptions(&subscriptions(), now)
        })
        .await;
        let cached =
            resolve_cached(&slot, now, None, true, async { Err(LookupIssue::Timeout) }).await;
        assert_eq!(
            cached,
            Period {
                issue: Some(LookupIssue::Timeout),
                ..confirmed
            }
        );
        slot.lock().await.as_mut().unwrap().0 -= Duration::from_secs(301);
        let recovered = resolve_cached(&slot, now, None, false, async {
            from_subscriptions(&subscriptions(), now)
        })
        .await;
        assert_eq!(recovered, confirmed);
        let next = resolve_cached(&slot, confirmed.end, None, false, async {
            Err(LookupIssue::Unavailable)
        })
        .await;
        assert!(!next.known());
        assert_eq!(next.issue, Some(LookupIssue::Unavailable));
    }

    #[test]
    fn billable_dates_belong_to_the_account_and_r2_not_the_daily_measurement() {
        let now = utc("2027-01-01");
        let row = json!({
            "BillingAccountId":"account", "x_ProductFamilyName":"R2",
            "BillingPeriodStart":"2026-12-18T00:00:00Z", "BillingPeriodEnd":"2027-01-18T00:00:00Z",
            "ChargePeriodStart":"2027-01-01T00:00:00Z", "ChargePeriodEnd":"2027-01-02T00:00:00Z"
        });
        let mut conflicting = row.clone();
        conflicting["BillingPeriodStart"] = json!("2026-12-20T00:00:00Z");
        let mut other_account = conflicting.clone();
        other_account["BillingAccountId"] = json!("different");
        let mut other_product = conflicting.clone();
        other_product["x_ProductFamilyName"] = json!("Workers");
        let mut correction = conflicting.clone();
        correction["ChargeClass"] = json!("Correction");
        let mut incomplete = row.clone();
        incomplete["BillingPeriodEnd"] = Value::Null;
        let rows =
            json!({"result":[incomplete, other_product, correction, other_account, row, row]});
        let period = from_billable(&rows, "account", now).unwrap();
        assert_eq!(
            (period.start, period.end, period.source),
            (utc("2026-12-18"), utc("2027-01-18"), "billable")
        );
        assert_eq!(
            from_billable(&json!({"result":[incomplete]}), "account", now),
            Err(LookupIssue::NoCurrentPeriod)
        );
        assert_eq!(
            from_billable(&json!({"result":[row,conflicting]}), "account", now),
            Err(LookupIssue::ConflictingPeriods)
        );
        assert!(from_billable(&json!({"result":[row]}), "account", period.end).is_err());
    }

    #[test]
    fn account_anchor_preserves_utc_time_and_recovers_after_short_months() {
        let info = json!({"result":{"covered":true, "subscriptions":[{
            "start_timestamp":"2025-08-31T05:00:00Z",
            "billing_cycle_anchor_timestamp":"2025-08-31T12:45:00+08:00"
        }]}});
        let time = 4 * 3600 + 45 * 60;
        let renewal = utc("2027-02-28") + time;
        let before = from_account_anchor(&info, renewal - 1).unwrap();
        assert_eq!(
            (before.start, before.end),
            (utc("2027-01-31") + time, renewal)
        );
        let after = from_account_anchor(&info, renewal).unwrap();
        assert_eq!(
            (after.start, after.end),
            (renewal, utc("2027-03-31") + time)
        );
        assert_eq!(after.source, "anchor");
        let leap = from_account_anchor(&info, utc("2028-02-28")).unwrap();
        assert_eq!(leap.end, utc("2028-02-29") + time);
    }

    #[test]
    fn first_partial_period_and_replaced_or_conflicting_subscriptions() {
        let now = utc("2026-12-26");
        let load = |entries: Value| {
            from_account_anchor(
                &json!({"result":{"covered":true, "subscriptions":entries}}),
                now,
            )
        };
        let old = json!({"start_timestamp":"2025-05-02T00:00:00Z","end_timestamp":"2026-12-21T00:00:00Z"});
        let new = json!({"start_timestamp":"2026-12-21T00:00:00Z","billing_cycle_anchor_timestamp":"2025-05-18T00:00:00Z"});
        let other = json!({"start_timestamp":"2025-05-23T00:00:00Z","billing_cycle_anchor_timestamp":"2025-05-23T00:00:00Z"});
        let active = load(json!([old, new])).unwrap();
        assert_eq!(
            (active.start, active.end),
            (utc("2026-12-21"), utc("2027-01-18"))
        );
        assert_eq!(
            load(json!([new, other])),
            Err(LookupIssue::ConflictingPeriods)
        );
        assert_eq!(
            select_period(LookupIssue::NoR2, Err(LookupIssue::NoR2), Ok(active)),
            Ok(active)
        );
        assert_eq!(
            select_period(
                LookupIssue::ConflictingPeriods,
                Err(LookupIssue::NoR2),
                Ok(active)
            ),
            Err(LookupIssue::ConflictingPeriods)
        );
        assert_eq!(
            select_period(
                LookupIssue::NoR2,
                Err(LookupIssue::AccessDenied),
                Err(LookupIssue::NoCurrentPeriod)
            ),
            Err(LookupIssue::AccessDenied)
        );
        assert!(load(json!([old])).is_err());
    }
}
