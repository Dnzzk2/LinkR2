import assert from "node:assert/strict";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BillingDetails, BillingPeriod, BillingPeriodSetup } from "../../components/BillingPeriod";
import { KpiValue } from "../../components/KpiValue";
import { SidebarStorage } from "../../components/SidebarStorage";
import { UsageCenter, UsageCenterView } from "../../components/UsageCenter";
import { TooltipProvider } from "../../components/ui/tooltip";
import { CF_API_TOKEN_TEMPLATE_URL, cfApiTokenTemplateUrl } from "../platform";
import { I18nProvider, type Locale } from "../i18n";
import {
  billingRangeLabel, combineAccountUsage, normalizeBillingUsage, storageIsKnown, summarizeStorage, usageScope,
} from "../usage";
import { BUCKET_USAGE_CACHE, clearBucketUsageCache, publishBucketUsage, subscribeBucketUsage } from "../bucketUsageCache";
import { DEFAULT_ACCOUNT_QUOTA } from "../quotaPolicy";
import type { Usage, ConnectionInfo } from "../../types";

const account = "0123456789abcdef0123456789abcdef";
const period: Usage = {
  source: "cloudflare", periodSource: "subscription",
  storageBytes: 162560000, objectCount: 17, bucketCount: 1, classA: 3788, classB: 3549,
  totalOps: 7337, estimatedGBMonths: 0.114, sampleDays: 9,
  periodStart: "2026-12-18T00:00:00Z", periodEnd: "2027-01-18T00:00:00Z",
};
const unknown: Usage = {
  ...period, periodSource: "unknown", periodIssue: "accessDenied",
  periodStart: null, periodEnd: null, classA: null, classB: null,
  totalOps: null, estimatedGBMonths: null, sampleDays: null,
};
const connection: ConnectionInfo = {
  id: "one", accountKey: account, name: "Example", endpoint: "https://example.com", region: "auto",
  quota: DEFAULT_ACCOUNT_QUOTA, hasAnalyticsToken: true, createdAt: "", bucket: "pictures",
};

function render(locale: Locale, child: ReturnType<typeof h>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => locale } });
  try {
    return renderToStaticMarkup(h(I18nProvider, { children: h(TooltipProvider, null, child) }));
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

function line(usage: Usage, locale: Locale = "zh", now = Date.parse("2027-01-01T11:00:00Z")) {
  const trigger = render(locale, h(BillingPeriod, { usage, now }));
  // Radix mounts the portal only while the trigger is open.
  const html = render(locale, h(BillingDetails, { usage, now }));
  return { html, trigger, summary: trigger.replace(/<[^>]*>/g, "") };
}

test("every API token template includes Billing Read once and scopes known accounts", () => {
  const urls = [CF_API_TOKEN_TEMPLATE_URL, cfApiTokenTemplateUrl(account),
    cfApiTokenTemplateUrl(`https://${account}.r2.cloudflarestorage.com`),
    cfApiTokenTemplateUrl(`https://${account}.eu.r2.cloudflarestorage.com/`)];
  for (const [index, link] of urls.entries()) {
    const url = new URL(link);
    assert.equal(url.origin + url.pathname, "https://dash.cloudflare.com/profile/api-tokens");
    assert.equal(url.searchParams.get("accountId"), index ? account : "*");
    const grants: { key: string; type: string }[] = JSON.parse(url.searchParams.get("permissionGroupKeys")!);
    assert.deepEqual(grants.filter(p => p.key === "billing"), [{ key: "billing", type: "read" }]);
    assert.ok(grants.some(p => p.key === "account_analytics" && p.type === "read"));
    assert.ok(grants.some(p => p.key === "workers_r2" && p.type === "edit"));
  }
  assert.equal(cfApiTokenTemplateUrl(`https://${account}.example.com/foo?extra=1`), CF_API_TOKEN_TEMPLATE_URL);
});

test("toolbar shows the renewal date and the popover keeps usage details in both languages", () => {
  const { html, summary } = line(period);
  assert.match(summary, /12月18日 → 1月18日/);
  assert.match(html, /剩 17 天/);
  assert.match(html, /R2 订阅/);
  assert.match(html, /累计约 0.114 GB-month/);
  assert.doesNotMatch(summary, /Analytics|UTC|采样|免费额度|自然月/);
  assert.match(html, /2026-12-18 UTC · 下次续期 2027-01-18 UTC/);
  assert.match(html, /已采样 9 天/);
  assert.doesNotMatch(html, /<details[^>]* open=| title=/);
  const english = line({ ...period, periodSource: "billable" }, "en");
  assert.equal(english.summary, "Dec 18 → Jan 18");
  assert.match(english.html, /R2 billing/);
  assert.doesNotMatch(english.html, /[\u4e00-\u9fff]/);
});

test("toolbar calendar opens a dialog and marks unconfirmed periods without a separate Why button", () => {
  for (const locale of ["zh", "en"] as const) {
    for (const usage of [period, unknown]) {
      const { trigger } = line(usage, locale);
      assert.match(trigger, /aria-haspopup="dialog"/);
      assert.match(trigger, /aria-expanded="false"/);
      assert.match(trigger, /lucide-calendar-days/);
      assert.equal(trigger.includes("bg-amber-500"), usage === unknown);
      assert.doesNotMatch(trigger, /Why\?|查看原因|<summary| title=|GB-month/);
    }
    assert.equal(line(unknown, locale).summary, locale === "zh" ? "账期" : "Billing period");
  }
});

test("UTC offsets, cached dates, day before renewal and expiry stay precise", () => {
  const offset = { ...period, periodEnd: "2027-01-18T06:05:01+08:00" };
  assert.equal(billingRangeLabel(offset, "zh"), "12月18日 → 1月17日");
  assert.match(line(offset).html, /2027-01-17 22:05:01 UTC/);
  assert.match(line({ ...period, periodIssue: "timeout" }).html, /上次同步/);
  assert.match(line(period, "en", Date.parse(period.periodEnd!) - 1).html, /1 day left/);
  assert.match(line(period, "zh", Date.parse(period.periodEnd!)).html, /账期已结束/);
  assert.match(line({ ...period, periodSource: "anchor" }).html, /账号账单日/);
});

test("missing permissions expose an actionable reason without inventing dates or a zero", () => {
  const { summary, html, trigger } = line(unknown);
  assert.match(trigger, /aria-label="账期待确认"/);
  assert.doesNotMatch(summary, /自然月|GB-month|Analytics|剩|Billing Read/);
  assert.match(html, /Billing Read/);
  const manual = line({ ...period, periodSource: "manual", periodIssue: "noToken", source: "local" });
  assert.match(manual.html, /手动账单日/);
  assert.match(manual.html, /没有可用的 Cloudflare API Token/);
  assert.doesNotMatch(manual.summary, /Token/);
  const partial = line({ ...period, legacyOverlap: true, truncated: true });
  assert.match(partial.html, /旧账本.*查询上限/);
  const local = combineAccountUsage([connection], { one: { ...unknown, source: "local" } }, "one", "pictures");
  assert.equal(local?.totalOps, null);
  assert.equal(local?.storageBytes, unknown.storageBytes);
});

test("one account shares billing dates, local bucket scans and other accounts stay isolated", () => {
  const other = { ...connection, id: "two", bucket: "docs" };
  const separate = { ...other, accountKey: "other" };
  const key = (item: ConnectionInfo, cloud: boolean) => usageScope(item, cloud, "one", "pictures");
  assert.equal(key(connection, true), key(other, true));
  assert.notEqual(key(connection, true), key(separate, true));
  assert.notEqual(key(connection, false), key(other, false));
  assert.equal(key(connection, false), key({ ...connection, bucket: "" }, false));
});

test("the usage center renders each account's own period only once", () => {
  const renderCenter = (multi: boolean, first = period) => render("zh", h(UsageCenter, {
    connections: multi ? [connection, { ...connection, id: "two", accountKey: "two" }] : [connection],
    activeBucket: "pictures", activeConnectionId: "one", usages: { one: first, two: unknown },
    errors: {}, loading: false, warningPercent: 80, hardPercent: 90,
    onSync() {}, onSettings() {}, onUse() {},
  }));
  const one = renderCenter(false);
  assert.equal(one.match(/lucide-calendar-days/g)?.length, 1);
  assert.match(one, /data-page-header="true".*?data-page-meta="true".*?>12月18日 → 1月18日<.*?全部同步/s);
  assert.doesNotMatch(one, /<summary|GB-month/);
  assert.doesNotMatch(one, /下方进度按应用限额|UTC 自然月/);
  const missing = renderCenter(false, { ...unknown, bucketCount: 0 }).replace(/<[^>]*>/g, " ");
  assert.doesNotMatch(missing, /—\s*\/\s*0\b/);
  assert.match(missing, /—\s*\/\s*8 GB/);
  assert.match(missing, /—\s*\/\s*800K/);
  assert.match(missing, /—\s*\/\s*8M/);
  const multi = renderCenter(true);
  assert.match(multi, /全部账号/);
  assert.match(multi, /各账号当前账期/);
  assert.match(multi, /已计入 1\/2 个账号/);
  assert.match(multi, />账期</);
  assert.match(multi, />12月18日 → 1月18日</);
  assert.doesNotMatch(multi, /lucide-calendar-days|aria-label="时间范围"/);
  assert.doesNotMatch(one, /全部账号|各账号当前账期|aria-label="账号"/);
  assert.match(multi, /账期待确认/);
});

test("refresh keeps settled values, unconfirmed periods and error rows in place", () => {
  const center = (loading: boolean, usages: Record<string, Usage>, errors: Record<string, string> = {}) =>
    render("zh", h(UsageCenter, {
      connections: [connection], activeBucket: "pictures", activeConnectionId: "one",
      usages, errors, loading, warningPercent: 80, hardPercent: 90,
      onSync() {}, onSettings() {}, onUse() {},
    }));
  const cards = (html: string) => html.split('class="grid gap-5 md:grid-cols-3"')[1].split('data-slot="card-header"')[0];
  assert.match(cards(center(true, {})), /data-slot="skeleton"/);
  for (const usage of [period, unknown, { ...unknown, bucketCount: 0 }]) {
    const before = center(false, { one: usage });
    const pending = center(true, { one: usage });
    assert.equal(cards(pending), cards(before));
    assert.doesNotMatch(cards(pending), /data-slot="skeleton"/);
    const sync = pending.match(/<button[^>]*aria-label="同步中…"[^>]*>.*?<\/button>/s)?.[0] ?? "";
    assert.equal(sync.match(/lucide-refresh-cw/g)?.length, 1);
    assert.match(sync, /全部同步/);
    assert.doesNotMatch(sync, /opacity-0|disabled:opacity/);
  }
  const retry = center(true, {}, { one: "Offline" });
  assert.match(retry, /Offline/);
  assert.doesNotMatch(cards(retry), /data-slot="skeleton"/);
});

test("account scope follows the toolbar even when another account is active", () => {
  const second = { ...connection, id: "two", accountKey: "studio", name: "Studio", bucket: "docs" };
  const snapshot = {
    ...period, storageBytes: 3e9, classA: 123, classB: 456,
    periodStart: "2026-12-05T00:00:00Z", periodEnd: "2027-01-05T00:00:00Z",
  };
  const props = {
    connections: [connection, { ...connection, id: "alias" }, second],
    activeConnectionId: "one", activeBucket: "pictures",
    usages: { one: period, alias: period, two: snapshot },
    errors: {}, loading: false, warningPercent: 80, hardPercent: 90,
    onSync() {}, onSettings() {}, onUse() {}, setAccountFilter() {},
  };
  const view = (accountFilter: string, overrides = {}) => render("en", h(UsageCenterView, {
    ...props, accountFilter, ...overrides,
  }));
  const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const all = view("all");
  assert.match(all, /All accounts/);
  assert.match(text(all), /2 accounts · 2 buckets/);
  assert.match(text(all), /3\.16 GB \/ 16 GB/);
  assert.match(text(all), /3,911 \/ 1\.6M/);
  assert.match(text(all), /4,005 \/ 16M/);
  assert.match(text(all), /Example.*Dec 18 → Jan 18.*Studio.*Dec 5 → Jan 5/);
  assert.doesNotMatch(all, /aria-label="Time range"|[\u4e00-\u9fff]/);
  const studio = view("account:studio", { errors: { one: "Other account failed" } });
  assert.match(text(studio), /Studio.*1 bucket.*Dec 5 → Jan 5/);
  assert.match(text(studio), /3 GB \/ 8 GB/);
  assert.match(text(studio), /123 \/ 800K/);
  assert.match(text(studio), /456 \/ 8M/);
  assert.match(studio, /aria-label="Time range"/);
  assert.doesNotMatch(studio, /Example|Other account failed|Dec 18|162\.56|Each account|[\u4e00-\u9fff]/);
  assert.match(view("account:gone"), /All accounts/);
  const missing = view("all", { usages: { one: period, two: { ...unknown, storageBytes: 3e9, classA: 999 } } });
  assert.match(text(missing), /3\.16 GB \/ 16 GB/);
  assert.match(text(missing), /3,788 \/ 800K/);
  assert.match(text(missing), /1\/2 accounts included/);
  assert.match(text(missing), /Unconfirmed/);
});

test("sidebar keeps storage separate from billing estimates in Chinese and English", () => {
  for (const locale of ["zh", "en"] as const) {
    const storage = (usage?: Usage) => render(locale, h(SidebarStorage, {
      summary: summarizeStorage([connection], usage ? { one: usage } : {}, "one", "pictures"),
      warningPercent: 80, onOpen() {},
    }));
    for (const usage of [period, unknown]) {
      const html = storage(usage);
      assert.match(html, locale === "zh" ? />存储</ : />Storage</);
      assert.match(html.replace(/<[^>]+>/g, ""), /162\.56 MB \/ 8 GB/);
      assert.doesNotMatch(html, /GB-month|账期待确认|Billing period| title=/);
    }
    assert.match(storage({ ...period, storageBytes: 0 }), />0 B</);
    assert.match(storage({ ...period, storageBytes: 7e9 }), /bg-amber-500/);
    assert.match(storage(), locale === "zh" ? /暂无用量数据/ : /No usage data/);
    assert.doesNotMatch(storage(), /0 B|scaleX/);
  }
});

test("KPI values keep their original precision and separate only storage units", () => {
  for (const value of ["155 MB", "162.56 MB", "0 B", "1.5 TB", "1,234,567", "—"]) {
    const html = renderToStaticMarkup(h(KpiValue, { value }));
    assert.equal(html.replace(/<[^>]+>/g, ""), value);
    assert.equal(html.includes("text-muted-foreground"), value.endsWith("B"));
  }
});

test("billing settings give direct actions for missing dates and retain other failure reasons", () => {
  const setup = { disabled: false, onToken() {}, onDay() {} };
  const settings = (usage: Usage, locale: Locale = "zh") => render(locale, h(BillingPeriodSetup, { usage, setup }));
  const missing = settings({ ...unknown, periodIssue: null });
  assert.match(missing, /账期待确认/);
  assert.match(missing, /aria-controls="analytics-token"[^>]*>配置 Billing Read/);
  assert.match(missing, /aria-controls="quota-anchor"[^>]*>填写账单日/);
  assert.doesNotMatch(missing, /<details|查看原因|未能确认| title=/);
  const denied = settings(unknown, "en");
  assert.match(denied, /Billing access denied/);
  assert.match(denied, /Set up Billing Read/);
  assert.doesNotMatch(denied, /[\u4e00-\u9fff]/);
  const conflict = settings({ ...unknown, periodIssue: "conflictingPeriods" });
  assert.match(conflict, /账期信息冲突/);
  assert.match(conflict, /填写账单日/);
  assert.doesNotMatch(conflict, /Billing Read/);
  const loaded = settings(period);
  assert.match(loaded, /12月18日 → 1月18日/);
  assert.match(loaded, /下次续期/);
  assert.doesNotMatch(loaded, /配置 Billing Read|填写账单日|GB-month|data-page-meta/);
});

test("unconfirmed and legacy calendar responses retain observations but discard all period totals", () => {
  const legacy = {
    ...period, periodSource: "calendar", legacyOverlap: true,
    buckets: [{ name: "pictures", storageBytes: 123, objectCount: 4, estimatedGBMonths: 5, sampleDays: 10 }],
  } as unknown as Usage;
  const result = normalizeBillingUsage(legacy);
  assert.equal(result.periodSource, "unknown");
  assert.equal(result.storageBytes, period.storageBytes);
  assert.equal(result.objectCount, period.objectCount);
  assert.equal(result.legacyOverlap, false);
  assert.deepEqual(result.buckets?.[0], { name: "pictures", storageBytes: 123, objectCount: 4, estimatedGBMonths: null, sampleDays: null });
  assert.equal(legacy.buckets?.[0].sampleDays, 10);
  for (const field of ["periodStart", "periodEnd", "classA", "classB", "totalOps", "sampleDays", "estimatedGBMonths"] as const) {
    assert.equal(result[field], null, field);
  }
  assert.equal(normalizeBillingUsage(period), period);
  assert.equal(normalizeBillingUsage(unknown).periodIssue, "accessDenied");
  assert.equal(normalizeBillingUsage({ ...period, periodEnd: period.periodStart }).periodStart, null);
  assert.equal(summarizeStorage([connection], { one: result }, "one", "pictures").periodUnconfirmed, true);
  assert.equal(storageIsKnown({ ...period, bucketCount: 0 }), false);
  assert.equal(storageIsKnown({ ...period, storageBytes: 0 }), true);
});

test("bucket sync isolates accounts, local scans, late snapshots and unmounted views", () => {
  clearBucketUsageCache();
  const ids = new Set(["one", "two"]);
  const changed: string[] = [];
  const subscriptions = ["one:pictures", "one:docs", "two:pictures", "other:pictures"].map(key =>
    subscribeBucketUsage(key, (_, refresh) => changed.push(key + (refresh ? "!" : ""))));
  try {
    BUCKET_USAGE_CACHE.set("two:closed", { usage: unknown, fetchedAt: 0 });
    const local: Usage = { ...period, source: "local", asOf: "2026-12-26T12:00:00Z" };
    publishBucketUsage(ids, "pictures", local);
    assert.deepEqual(changed, ["one:pictures", "two:pictures"]);
    assert.equal(BUCKET_USAGE_CACHE.has("one:docs"), false);
    assert.equal(BUCKET_USAGE_CACHE.get("two:closed")?.usage, unknown);
    changed.length = 0;
    const cloud = { ...period, asOf: "2026-12-26T12:00:03Z" };
    publishBucketUsage(ids, "pictures", cloud, true);
    assert.deepEqual(changed.sort(), ["one:docs!", "one:pictures!", "two:pictures!"]);
    assert.equal(BUCKET_USAGE_CACHE.get("two:closed")?.usage, cloud);
    assert.equal(BUCKET_USAGE_CACHE.has("other:pictures"), false);
    changed.length = 0;
    publishBucketUsage(ids, "pictures", local);
    assert.deepEqual(changed, []);
    assert.equal(BUCKET_USAGE_CACHE.get("one:pictures")?.usage, cloud);
    subscriptions[0]();
    publishBucketUsage(new Set(["one"]), "pictures", { ...local, asOf: "2026-12-26T12:01:00Z" });
    assert.deepEqual(changed, []);
  } finally {
    for (const unsubscribe of subscriptions) unsubscribe();
    clearBucketUsageCache();
  }
});
