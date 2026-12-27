import test from "node:test";
import assert from "node:assert/strict";
import {
  billingDates, combineAccountUsage, formatGBMonths, formatStorage, guardedStorage, storageIsKnown, summarizeStorage,
} from "../usage";
import { DEFAULT_ACCOUNT_QUOTA, DEFAULT_QUOTA_POLICY } from "../quotaPolicy";
import type { ConnectionInfo, Usage } from "../../types";

const snapshot: Usage = {
  source: "local", storageBytes: 0, objectCount: 0, classA: 4, classB: 2, totalOps: 6, bucketCount: 1,
  estimatedGBMonths: 0.5, sampleDays: 2, periodSource: "manual",
  periodStart: "2026-12-05T00:00:00Z", periodEnd: "2027-01-05T00:00:00Z",
};
function connection(id: string, bucket: string): ConnectionInfo {
  return { id, bucket, name: id, accountKey: "acct", endpoint: "https://example.com",
    region: "auto", quota: DEFAULT_ACCOUNT_QUOTA, hasAnalyticsToken: false, createdAt: "" };
}

test("billing periods display the UTC renewal date and count days to the exclusive boundary", () => {
  const now = Date.parse("2026-12-25T01:23:00Z");
  assert.deepEqual(billingDates(snapshot, now), {
    start: "2026-12-05", end: "2027-01-05", daysLeft: 11, dateOnly: true,
  });
  assert.equal(billingDates(snapshot, Date.parse(snapshot.periodEnd!))?.daysLeft, 0);
  assert.equal(billingDates({ ...snapshot, periodEnd: null }, now), null);
  assert.equal(billingDates({ ...snapshot, periodEnd: "2027-01-05T03:02:01+02:00" }, now)?.end, "2027-01-05 01:02:01");
});

test("decimal current bytes and accrued estimates remain separate, including absent data", () => {
  assert.equal(formatStorage(8_000_000_000), "8 GB");
  assert.equal(formatStorage(100_000_000), "100 MB");
  assert.equal(formatGBMonths(0), "0 GB-month");
  assert.equal(formatGBMonths(0.00004), "<0.001 GB-month");
  assert.equal(formatGBMonths(null), "—");
  assert.equal(guardedStorage(snapshot), 500_000_000);
  assert.equal(guardedStorage({ ...snapshot, storageBytes: 6e9 }), 6e9);
  assert.equal(storageIsKnown({ ...snapshot, bucketCount: 0 }), false);
  assert.equal(DEFAULT_ACCOUNT_QUOTA.storageGB, 8);
  assert.equal(DEFAULT_QUOTA_POLICY.hardPercent, 90);
});

test("local bucket observations deduplicate storage and share account counters", () => {
  const connections = [connection("1","a"), connection("2","b"), connection("3","b")];
  const second = { ...snapshot, classA: 5, estimatedGBMonths: 0.25, storageBytes: 100 };
  const usages = { "1": snapshot, "2": second, "3": second };
  const result = combineAccountUsage(connections, usages, "", "");
  assert.equal(result?.storageBytes, 100);
  assert.equal(result?.bucketCount, 2);
  assert.equal(result?.classA, 5);
  assert.equal(result?.totalOps, 7);
  assert.equal(result?.estimatedGBMonths, 0.75);
  const cloud: Usage = { ...snapshot, source: "cloudflare", storageBytes: 120 };
  assert.equal(combineAccountUsage(connections, { ...usages, "2": cloud }, "", ""), cloud);
});

test("the sidebar counts an account once and distinguishes incomplete totals from zero", () => {
  const conns = [connection("a", "one"), connection("b", "two"), connection("c", "one"),
    { ...connection("d", "one"), accountKey: "other" }];
  const values = {
    a: { ...snapshot, storageBytes: 5e9 }, b: { ...snapshot, storageBytes: 1e9 },
    c: { ...snapshot, storageBytes: 5e9 },
  };
  assert.deepEqual(summarizeStorage(conns, values, "", ""), {
    usedBytes: 6e9, quotaGB: 8, estimate: 1, pct: 75, hasUsage: true, partial: true, periodUnconfirmed: false,
  });
  const all = summarizeStorage(conns, { ...values, d: snapshot }, "", "");
  assert.equal(all.quotaGB, 16);
  assert.equal(all.partial, false);
  assert.equal(all.estimate, 1.5);
  assert.equal(summarizeStorage(conns, {}, "", "").hasUsage, false);
});
