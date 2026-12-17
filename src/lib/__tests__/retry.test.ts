import test from "node:test";
import assert from "node:assert/strict";
import {
  RETRY_BASE_DELAY_MS,
  backoffDelayMs,
  classifyRetry,
  parseRetryAfter,
} from "../retry";

test("Retry-After accepts delta seconds and HTTP dates and rejects invalid or past values", () => {
  const now = Date.UTC(2026, 11, 17, 8, 0, 0);
  assert.equal(parseRetryAfter("2", now), 2000);
  assert.equal(parseRetryAfter("0", now), 0);
  assert.equal(parseRetryAfter("Wed, 17 Dec 2026 08:00:03 GMT", now), 3000);
  assert.equal(parseRetryAfter("Wed, 17 Dec 2026 07:59:59 GMT", now), null);
  assert.equal(parseRetryAfter("not-a-date", now), null);
  assert.equal(parseRetryAfter("1.5", now), null);
  assert.equal(parseRetryAfter("", now), null);
  assert.equal(parseRetryAfter(null, now), null);
});

test("only 429, 503 and transient network failures are retryable", () => {
  const withMeta = (status: number, retryAfterMs?: number) =>
    Object.assign(new Error(`HTTP ${status}`), { status, retryAfterMs });

  assert.deepEqual(classifyRetry(withMeta(429, 1500)), {
    retryable: true,
    retryAfterMs: 1500,
  });
  assert.deepEqual(classifyRetry(withMeta(503)), {
    retryable: true,
    retryAfterMs: null,
  });
  assert.deepEqual(classifyRetry(withMeta(403)), {
    retryable: false,
    retryAfterMs: null,
  });
  assert.deepEqual(classifyRetry(withMeta(412, 1500)), {
    retryable: false,
    retryAfterMs: null,
  });
  assert.equal(classifyRetry(withMeta(400)).retryable, false);
  assert.equal(classifyRetry(new Error("网络错误，连接已断开")).retryable, true);
  assert.equal(classifyRetry(new Error("S3 429 (SlowDown): slow down")).retryable, true);
  assert.equal(classifyRetry(new Error("S3 503 (SlowDown): unavailable")).retryable, true);

  const abort = new DOMException("上传已取消", "AbortError");
  assert.deepEqual(classifyRetry(abort), { retryable: false, retryAfterMs: null });
  assert.equal(classifyRetry(new Error("上传被拒绝（403 AccessDenied）")).retryable, false);
});

test("exponential backoff is bounded and includes deterministic jitter", () => {
  assert.equal(backoffDelayMs(0, 0), Math.round(RETRY_BASE_DELAY_MS * 0.5));
  assert.equal(backoffDelayMs(0, 1), RETRY_BASE_DELAY_MS);
  assert.equal(backoffDelayMs(1, 0.5), Math.round(RETRY_BASE_DELAY_MS * 2 * 0.75));
  assert.equal(backoffDelayMs(2, 0.5), Math.round(RETRY_BASE_DELAY_MS * 4 * 0.75));
  assert.ok(backoffDelayMs(3, 0.25) >= backoffDelayMs(2, 0.25));
});
