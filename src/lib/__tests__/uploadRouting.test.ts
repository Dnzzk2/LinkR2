import test from "node:test";
import assert from "node:assert/strict";
import {
  ROUTING_MIGRATION_NOTICE_KEY,
  ROUTING_STORAGE_KEY,
  buildUploadQuotaBlockedNotice,
  buildUploadRoutePlan,
  migrateHeadroomRouting,
  resolveRouteConfirmation,
  selectManualTarget,
  selectManualTargetForConnections,
} from "../uploadRouting";
import type { ConnectionInfo } from "../../types";

function connection(
  id: string,
  accountKey: string,
  bucket?: string,
  extra: Partial<ConnectionInfo> = {},
): ConnectionInfo {
  return {
    id,
    name: id,
    accountKey,
    endpoint: "https://example.r2.cloudflarestorage.com",
    region: "auto",
    bucket,
    quota: { storageGB: 10, classA: 1_000_000, classB: 10_000_000 },
    hasAnalyticsToken: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function fakeStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  };
}

test("manual target always stays on the chosen connection and bucket", () => {
  const a = connection("a1", "acc-a", "a-bucket");
  const other = connection("b1", "acc-b", "b-bucket");
  const choice = selectManualTarget(a, "current-view");
  assert.deepEqual(choice, { ok: true, connection: a, bucket: "a-bucket" });
  assert.notEqual(choice.ok && choice.connection.id, other.id);

  // The current view's bucket is used only when the active connection has no pin.
  const unpinned = selectManualTarget(connection("a2", "acc-a"), "current-view");
  assert.equal(unpinned.ok && unpinned.bucket, "current-view");

  const missingConnection = selectManualTarget(null, "current-view");
  assert.deepEqual(missingConnection, { ok: false, code: "no-connection" });
  const missingBucket = selectManualTarget(connection("a1", "acc-a"), "");
  assert.deepEqual(missingBucket, { ok: false, code: "no-bucket" });
});

test("a missing active connection never falls through to another configured account", () => {
  const a = connection("a1", "acc-a", "a-bucket");
  const b = connection("b1", "acc-b", "b-bucket");
  assert.deepEqual(selectManualTargetForConnections([a, b], "a1", ""), {
    ok: true,
    connection: a,
    bucket: "a-bucket",
  });
  assert.deepEqual(selectManualTargetForConnections([a, b], "missing", ""), {
    ok: false,
    code: "no-connection",
  });
});

test("headroom preference migrates to manual once and preserves unrelated settings", () => {
  const storage = fakeStorage({
    [ROUTING_STORAGE_KEY]: "headroom",
    "linkr2:locale": "en",
    "linkr2:bucket-alias": "team",
  });

  assert.deepEqual(migrateHeadroomRouting(storage), { explain: true });
  assert.equal(storage.getItem(ROUTING_STORAGE_KEY), "manual");
  assert.equal(storage.getItem("linkr2:locale"), "en");
  assert.equal(storage.getItem("linkr2:bucket-alias"), "team");
  assert.equal(storage.getItem(ROUTING_MIGRATION_NOTICE_KEY), "1");

  assert.deepEqual(migrateHeadroomRouting(storage), { explain: false });
  assert.equal(storage.getItem(ROUTING_STORAGE_KEY), "manual");
});

test("manual and missing routing preferences do not trigger the migration notice", () => {
  const manual = fakeStorage({ [ROUTING_STORAGE_KEY]: "manual" });
  assert.deepEqual(migrateHeadroomRouting(manual), { explain: false });
  assert.equal(manual.getItem(ROUTING_STORAGE_KEY), "manual");
  assert.equal(manual.getItem(ROUTING_MIGRATION_NOTICE_KEY), null);

  const missing = fakeStorage();
  assert.deepEqual(migrateHeadroomRouting(missing), { explain: false });
  assert.equal(missing.getItem(ROUTING_STORAGE_KEY), null);
  assert.equal(missing.getItem(ROUTING_MIGRATION_NOTICE_KEY), null);
});

test("a blocked upload notice names the account, target bucket, reason and quota action", () => {
  const conn = connection("a1", "acc-a", "team-bucket", {
    name: "Personal connection",
    accountLabel: "Personal account",
    bucketAliases: { "team-bucket": "Team bucket alias" },
  });
  const notice = buildUploadQuotaBlockedNotice(
    conn,
    "a1",
    "team-bucket",
    "存储已达到 80% 上限。",
  );
  assert.equal(notice.title, "当前账号已达到本地上传上限。文件尚未上传。");
  assert.deepEqual(notice.fields, [
    { label: "账号", value: "Personal account" },
    { label: "目标桶", value: "Team bucket alias" },
    { label: "原因", value: "存储已达到 80% 上限。" },
  ]);
  assert.equal(notice.actionLabel, "查看账号额度");

  const partial = buildUploadQuotaBlockedNotice(
    conn,
    "a1",
    "team-bucket",
    "存储已达到 80% 上限。",
    false,
  );
  assert.equal(
    partial.title,
    "当前账号已达到本地上传上限。本次重试未上传文件，请查看现有上传结果。",
  );
  assert.notEqual(partial.title, "当前账号已达到本地上传上限。文件尚未上传。");

  const unnamed = buildUploadQuotaBlockedNotice(null, "missing-id", "bucket", "");
  assert.equal(unnamed.fields[0].value, "missing-id");
  assert.equal(unnamed.fields[2].value, "额度校验未通过。");
});

test("route plans preserve the relative directory and flag manual target changes", () => {
  const source = connection("a1", "acc-a", "source");
  const current = { connectionId: source.id, bucket: "source", prefix: "photos/2026/" };

  const crossBucket = buildUploadRoutePlan(
    { connection: source, bucket: "target" },
    current,
    "用户手动切换目标",
  );
  assert.equal(crossBucket.prefix, "photos/2026/");
  assert.equal(crossBucket.changed, true);
  assert.equal(crossBucket.target.bucket, "target");

  const same = buildUploadRoutePlan(
    { connection: source, bucket: "source" },
    current,
    "手动指定当前连接与存储桶。",
  );
  assert.equal(same.changed, false);
  assert.equal(same.prefix, "photos/2026/");
});

test("cancelling the route confirmation suppresses the upload plan", () => {
  const source = connection("a1", "acc-a", "source");
  const plan = buildUploadRoutePlan(
    { connection: source, bucket: "target" },
    { connectionId: source.id, bucket: "source", prefix: "logs/" },
    "手动指定",
  );
  const cancelled = resolveRouteConfirmation(plan, false);
  assert.equal(cancelled.proceed, false);
  assert.equal("plan" in cancelled, false);
  const confirmed = resolveRouteConfirmation(plan, true);
  assert.equal(confirmed.proceed, true);
  if (confirmed.proceed) {
    assert.equal(confirmed.plan.target.bucket, "target");
    assert.equal(confirmed.plan.prefix, "logs/");
  }
});
