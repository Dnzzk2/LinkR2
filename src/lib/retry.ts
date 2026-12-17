import { classifyUploadFailure } from "./errorFeedback";

export const RETRY_MAX_ATTEMPTS = 3;
export const RETRY_BASE_DELAY_MS = 400;

export type RetryDecision = {
  retryable: boolean;
  retryAfterMs: number | null;
};

function validDelay(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

/**
 * Parse a Retry-After response header. RFC 7231 allows either delta-seconds
 * (a non-negative integer) or an HTTP-date; past dates and invalid text are
 * deliberately ignored so the caller falls back to jittered backoff.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  now = Date.now(),
): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.floor(seconds * 1000);
  }
  const at = Date.parse(trimmed);
  if (!Number.isFinite(at)) return null;
  const delta = at - now;
  return delta >= 0 ? delta : null;
}

/**
 * Retry only operations whose outcome is safe to repeat: a 429/503 response
 * or a transient network failure. 403, 412 and every other client error must
 * be surfaced immediately without retrying.
 */
export function classifyRetry(error: unknown): RetryDecision {
  if (error instanceof DOMException && error.name === "AbortError") {
    return { retryable: false, retryAfterMs: null };
  }
  const value = error as {
    name?: unknown;
    message?: unknown;
    status?: unknown;
    retryAfterMs?: unknown;
    transientNetwork?: unknown;
  } | null;
  if (value && typeof value === "object" && value.name === "AbortError") {
    return { retryable: false, retryAfterMs: null };
  }
  const status = typeof value?.status === "number" ? value.status : undefined;
  if (status === 403 || status === 412) {
    return { retryable: false, retryAfterMs: null };
  }
  if (status === 429 || status === 503) {
    return {
      retryable: true,
      retryAfterMs: validDelay(value?.retryAfterMs),
    };
  }

  const message = typeof value?.message === "string" ? value.message : "";
  if (value?.transientNetwork === true || status === 0) {
    return { retryable: true, retryAfterMs: validDelay(value?.retryAfterMs) };
  }
  if (/(?:S3|HTTP)\s*(?:429|503)\b|TooManyRequests|ServiceUnavailable/i.test(message)) {
    return { retryable: true, retryAfterMs: validDelay(value?.retryAfterMs) };
  }
  if (classifyUploadFailure(message) === "network") {
    return { retryable: true, retryAfterMs: validDelay(value?.retryAfterMs) };
  }
  return { retryable: false, retryAfterMs: null };
}

/**
 * Exponential backoff with bounded jitter. `attempt` is zero-based. The
 * result is always between half and all of `base * 2^attempt`.
 */
export function backoffDelayMs(
  attempt: number,
  random: number = Math.random(),
): number {
  const normalized = Number.isFinite(random) ? Math.min(1, Math.max(0, random)) : 0.5;
  const base = RETRY_BASE_DELAY_MS * 2 ** Math.max(0, Math.floor(attempt));
  return Math.round(base * (0.5 + normalized * 0.5));
}

export function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("上传已取消", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("上传已取消", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
