import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyConnectionFailure,
  classifyUploadFailure,
  groupUploadFailures,
  isUploadRectVisible,
  isUploadTaskVisible,
  rectVisibilityRatio,
  sanitizeErrorDetail,
  shortUploadFailureReason,
  uploadBatchToastId,
  uploadProgressToastId,
  uploadTaskToastId,
} from "../errorFeedback";
import type { UploadItem } from "../../types";

function failed(id: string, overrides: Partial<UploadItem> = {}): UploadItem {
  return {
    id,
    name: `${id}.jpg`,
    key: `photos/${id}.jpg`,
    progress: 0,
    status: "error",
    mode: "single",
    error: "上传失败",
    batchId: "batch-1",
    batchTotal: 3,
    ...overrides,
  };
}

test("upload failures group by batch id and keep same-named tasks distinct", () => {
  const groups = groupUploadFailures([
    failed("task-a", { name: "same.jpg", batchId: "batch-1", batchTotal: 12 }),
    failed("task-b", { name: "same.jpg", batchId: "batch-1", batchTotal: 12 }),
    failed("task-c", { batchId: "batch-2", batchTotal: 4 }),
    { ...failed("done"), status: "done" },
  ]);

  assert.equal(groups.length, 2);
  const first = groups.find((group) => group.batchId === "batch-1");
  assert.ok(first);
  assert.equal(first.total, 12);
  assert.deepEqual(first.failed.map((item) => item.id), ["task-a", "task-b"]);
  // Same filename does not collapse the two tasks.
  assert.equal(first.failed.length, 2);
  const second = groups.find((group) => group.batchId === "batch-2");
  assert.equal(second?.total, 4);
});

test("upload failure copy only names the network cause when it is known", () => {
  assert.equal(classifyUploadFailure("网络连接已断开"), "network");
  assert.equal(classifyUploadFailure("Network connection lost"), "network");
  assert.equal(classifyUploadFailure("Failed to fetch"), "network");
  assert.equal(classifyUploadFailure("上传被额度偏好阻止"), "unknown");
  assert.equal(classifyUploadFailure(undefined), "unknown");

  assert.equal(
    shortUploadFailureReason("网络连接已断开", "connection lost", "upload failed"),
    "connection lost",
  );
  assert.equal(
    shortUploadFailureReason("上传被拒绝：AccessDenied", "connection lost", "upload failed"),
    "上传被拒绝：AccessDenied",
  );
  assert.equal(
    shortUploadFailureReason(undefined, "connection lost", "upload failed"),
    "upload failed",
  );
});

test("upload visibility requires a location match and membership in the visible task set", () => {
  const task = failed("task-visible", {
    connectionId: "studio",
    bucket: "design-review",
    prefix: "",
  });
  const current = { connectionId: "studio", bucket: "design-review", prefix: "" };
  assert.equal(isUploadTaskVisible(task, current, new Set(["task-visible"])), true);
  // Being in the objects view is not enough: a filtered or scrolled-out task
  // must not suppress its notification.
  assert.equal(isUploadTaskVisible(task, current, new Set()), false);
  assert.equal(
    isUploadTaskVisible({ ...task, bucket: "other-bucket" }, current, new Set(["task-visible"])),
    false,
  );
  assert.equal(
    isUploadTaskVisible({ ...task, prefix: "archive/" }, current, new Set(["task-visible"])),
    false,
  );
});

test("upload row visibility uses the overlap ratio with its scroll viewport", () => {
  const viewport = { top: 100, left: 0, bottom: 500, right: 1000 };
  const full = { top: 120, left: 0, bottom: 220, right: 100 };
  const half = { top: 50, left: 0, bottom: 150, right: 100 };
  const mostlyHidden = { top: 480, left: 0, bottom: 580, right: 100 };
  const hidden = { top: 520, left: 0, bottom: 620, right: 100 };

  assert.equal(rectVisibilityRatio(full, viewport), 1);
  assert.equal(rectVisibilityRatio(half, viewport), 0.5);
  assert.equal(isUploadRectVisible(full, viewport), true);
  assert.equal(isUploadRectVisible(half, viewport), true);
  assert.equal(isUploadRectVisible(mostlyHidden, viewport), false);
  assert.equal(isUploadRectVisible(hidden, viewport), false);
});

test("connection failures distinguish timeout, network and unknown", () => {
  assert.equal(classifyConnectionFailure("连接超时"), "timeout");
  assert.equal(classifyConnectionFailure("request timed out"), "timeout");
  assert.equal(classifyConnectionFailure("网络连接已断开"), "network");
  assert.equal(classifyConnectionFailure("Network connection lost"), "network");
  assert.equal(classifyConnectionFailure("AccessDenied"), "unknown");
});

test("error details redact signed URLs, raw headers, credentials and traces", () => {
  const raw = [
    "GET https://example.com/object?X-Amz-Signature=abcdef&X-Amz-Credential=secret#fragment failed",
    "Authorization: Bearer very-secret-token",
    "Cookie: session=session-secret; csrf=csrf-secret",
    "X-Amz-Security-Token: security-token-value",
    "token=abc123; api_key=kkk999; Signature=query-secret",
    "AKIAABCDEFGHIJKLMNOP",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signaturevalue",
    "    at uploadFile (src/lib/upload.ts:10:2)",
  ].join("\n");

  const safe = sanitizeErrorDetail(raw);
  assert.match(safe, /https:\/\/example\.com\/object\?…/);
  assert.doesNotMatch(safe, /fragment/);
  assert.doesNotMatch(safe, /X-Amz-Signature|abcdef|X-Amz-Credential|secret failed/);
  assert.doesNotMatch(safe, /very-secret-token/);
  assert.doesNotMatch(safe, /session-secret|csrf-secret|security-token-value/);
  assert.doesNotMatch(safe, /abc123|kkk999|query-secret/);
  assert.doesNotMatch(safe, /AKIAABCDEFGHIJKLMNOP/);
  assert.doesNotMatch(safe, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(safe, /at uploadFile/);
  assert.match(safe, /Authorization: …/);
  assert.match(safe, /Cookie: …/);
});

test("error details redact quoted JSON secrets from a server response", () => {
  const raw = JSON.stringify({
    error: "upstream failed",
    Authorization: "Bearer json-bearer-secret",
    Cookie: "session=json-session-secret",
    token: "json-token-secret",
    password: "json-password-secret",
    "x-amz-security-token": "json-security-token",
    requestId: "req-123",
  });
  const safe = sanitizeErrorDetail(raw);
  assert.doesNotMatch(safe, /json-bearer-secret|json-session-secret/);
  assert.doesNotMatch(safe, /json-token-secret|json-password-secret|json-security-token/);
  assert.match(safe, /"Authorization":"…"/);
  assert.match(safe, /"requestId":"req-123"/);
});

test("error details keep short Chinese messages and cap oversized server output", () => {
  assert.equal(sanitizeErrorDetail("对象读取中断，复制未完成。"), "对象读取中断，复制未完成。");
  assert.equal(sanitizeErrorDetail("   "), "");
  const long = sanitizeErrorDetail(
    "错误" +
      "很长".repeat(200) +
      ' "Authorization": "Bearer hidden" ' +
      "https://example.com/signed?X-Amz-Signature=hidden",
  );
  assert.ok(long.length <= 240);
  assert.ok(long.endsWith("…"));
  assert.doesNotMatch(long, /hidden|X-Amz-Signature/);
});

test("upload toast ids are stable per task but distinct for another task or batch", () => {
  assert.equal(uploadTaskToastId("task-a"), uploadTaskToastId("task-a"));
  assert.notEqual(uploadTaskToastId("task-a"), uploadTaskToastId("task-b"));
  assert.notEqual(uploadBatchToastId("batch-1"), uploadTaskToastId("batch-1"));
  assert.equal(uploadProgressToastId("batch-1"), uploadProgressToastId("batch-1"));
  assert.notEqual(uploadProgressToastId("batch-1"), uploadBatchToastId("batch-1"));
});
