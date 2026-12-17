import { api, putFile } from "./api";
import {
  RETRY_MAX_ATTEMPTS,
  backoffDelayMs,
  classifyRetry,
  sleepWithAbort,
} from "./retry";

/**
 * Multipart upload + resume.
 *
 * - Files below 8 MiB use one presigned PUT.
 * - Bigger files are sliced into parts, uploaded 3 at a time, retried
 *   independently, and completed with the ETags returned by R2.
 * - The uploadId and part size are stored in localStorage, keyed by the file's
 *   name/size/lastModified. Re-select the same file after a refresh and the
 *   uploader will ask R2 which parts already exist and continue from there.
 */

export const MULTIPART_THRESHOLD = 8 * 1024 * 1024;
const DEFAULT_PART_SIZE = 8 * 1024 * 1024;
const MIN_PART_SIZE = 5 * 1024 * 1024;
const MAX_PARTS = 10_000;
const CONCURRENCY = 3;
const STORAGE_PREFIX = "r2lab:multipart:";
const STATE_TTL = 7 * 24 * 60 * 60 * 1000;

type SavedUpload = {
  uploadId: string;
  bucket: string;
  key: string;
  size: number;
  lastModified: number;
  partSize: number;
  createdAt: number;
};

type CompletedPart = {
  etag: string;
  size: number;
};

type PartRange = {
  partNumber: number;
  start: number;
  end: number;
};

export type UploadClientDeps = {
  presignUpload: typeof api.presignUpload;
  listParts: typeof api.listParts;
  createMultipart: typeof api.createMultipart;
  presignPart: typeof api.presignPart;
  completeMultipart: typeof api.completeMultipart;
  abortMultipart: typeof api.abortMultipart;
  putFile: typeof putFile;
  completeSingleUpload: typeof api.completeSingleUpload;
  releaseSingleUpload: typeof api.releaseSingleUpload;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  random: () => number;
  now: () => number;
};

const defaultDeps: UploadClientDeps = {
  presignUpload: api.presignUpload,
  listParts: api.listParts,
  createMultipart: api.createMultipart,
  presignPart: api.presignPart,
  completeMultipart: api.completeMultipart,
  abortMultipart: api.abortMultipart,
  putFile,
  completeSingleUpload: api.completeSingleUpload,
  releaseSingleUpload: api.releaseSingleUpload,
  sleep: sleepWithAbort,
  random: Math.random,
  now: Date.now,
};

export type UploadFileOptions = {
  bucket: string;
  key: string;
  file: File;
  contentType: string;
  connectionId?: string;
  signal: AbortSignal;
  onProgress: (progress: number, detail?: string) => void;
  onRetryWait?: (wait: { attempt: number; delayMs: number; retryAt: number }) => void;
  deps?: Partial<UploadClientDeps>;
};

export type UploadFileResult = {
  mode: "single" | "multipart";
  parts: number;
  resumedParts: number;
};

export function isMultipartFile(file: File): boolean {
  return file.size >= MULTIPART_THRESHOLD;
}

export function countResumable(): number {
  try {
    let count = 0;
    for (let index = 0; index < localStorage.length; index += 1) {
      const storageKey = localStorage.key(index);
      if (storageKey?.startsWith(STORAGE_PREFIX) && readSaved(storageKey)) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

/** Saved multipart state for this exact file selection, if resumable. */
export function savedUploadState(
  bucket: string,
  key: string,
  file: File,
  connectionId?: string,
): { uploadId: string; partSize: number } | null {
  const saved = readSaved(storageKeyFor(bucket, key, file, connectionId));
  return saved ? { uploadId: saved.uploadId, partSize: saved.partSize } : null;
}

export async function uploadFile(options: UploadFileOptions): Promise<UploadFileResult> {
  const client: UploadClientDeps = { ...defaultDeps, ...options.deps };
  if (!isMultipartFile(options.file)) {
    const { url } = await client.presignUpload(
      options.bucket,
      options.key,
      options.contentType,
      options.file.size,
      options.connectionId,
    );
    try {
      await client.putFile(url, options.file, options.contentType, options.onProgress, {
        signal: options.signal,
      });
    } catch (cause) {
      // The direct PUT failed or was cancelled: drop the single reservation now
      // instead of leaving it for the TTL (which would overlap a usage refresh).
      await settleReservation(
        client.releaseSingleUpload(options.bucket, options.key, options.connectionId),
      );
      throw cause;
    }
    // The object exists now. Convert the reservation into a pending increment
    // so the next observed-usage refresh releases it exactly once.
    await settleReservation(
      client.completeSingleUpload(options.bucket, options.key, options.connectionId),
    );
    return { mode: "single", parts: 1, resumedParts: 0 };
  }

  return uploadMultipart(options, client);
}

async function settleReservation(result: Promise<unknown>): Promise<void> {
  try {
    await result;
  } catch {
    // Upload success/failure is what the caller reports; the reservation TTL is
    // the last-resort cleanup if this bookkeeping call cannot reach the API.
  }
}

async function uploadMultipart(
  {
    bucket,
    key,
    file,
    contentType,
    connectionId,
    signal,
    onProgress,
    onRetryWait,
  }: UploadFileOptions,
  client: UploadClientDeps,
): Promise<UploadFileResult> {
  const storageKey = storageKeyFor(bucket, key, file, connectionId);
  const saved = readSaved(storageKey);
  const partSize = saved?.partSize ?? choosePartSize(file.size);
  const totalParts = Math.max(1, Math.ceil(file.size / partSize));

  if (totalParts > MAX_PARTS) {
    throw new Error(`文件太大：需要 ${totalParts} 个分片，超过 S3 的 ${MAX_PARTS} 上限。`);
  }

  let uploadId = saved?.uploadId;
  const completed = new Map<number, CompletedPart>();
  let resumedParts = 0;

  if (uploadId) {
    try {
      const { parts } = await client.listParts(bucket, key, uploadId, connectionId);
      for (const part of parts) {
        if (part.partNumber <= totalParts) {
          completed.set(part.partNumber, { etag: part.etag, size: part.size });
        }
      }
      resumedParts = completed.size;
    } catch (cause) {
      if (!isStaleMultipartUploadError(cause)) {
        // A rate limit, permission failure or network drop does not prove the
        // uploadId is stale. Keep the resume record and let the user retry the
        // same target instead of creating a second multipart upload.
        throw cause;
      }
      // The server explicitly said this uploadId no longer exists. Start a
      // fresh multipart upload instead of failing the file.
      uploadId = undefined;
      completed.clear();
      resumedParts = 0;
      clearSaved(storageKey);
    }
  }

  if (!uploadId) {
    const created = await client.createMultipart(bucket, key, contentType, file.size, connectionId);
    uploadId = created.uploadId;
    writeSaved(storageKey, {
      uploadId,
      bucket,
      key,
      size: file.size,
      lastModified: file.lastModified,
      partSize,
      createdAt: Date.now(),
    });
  }

  const currentUploadId = uploadId;
  if (!currentUploadId) throw new Error("没有拿到 uploadId。");

  const partProgress = new Map<number, number>();

  const report = (detail?: string) => {
    let loaded = 0;
    for (const part of completed.values()) loaded += part.size;
    for (const [partNumber, bytes] of partProgress) {
      if (!completed.has(partNumber)) loaded += bytes;
    }
    onProgress(
      Math.min(0.999, loaded / Math.max(1, file.size)),
      detail ?? `分片 ${completed.size}/${totalParts}`,
    );
  };

  report(resumedParts > 0 ? `恢复 ${resumedParts}/${totalParts} 片` : `分片 0/${totalParts}`);

  try {
    const pending: PartRange[] = [];
    for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
      if (completed.has(partNumber)) continue;
      pending.push({
        partNumber,
        start: (partNumber - 1) * partSize,
        end: Math.min(file.size, partNumber * partSize),
      });
    }

    if (pending.length > 0) {
      let failure: unknown = null;
      const queue = [...pending];

      const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
        while (queue.length > 0 && !signal.aborted && !failure) {
          const part = queue.shift();
          if (!part) break;

          try {
            const result = await uploadPartWithRetry(
              {
                bucket,
                key,
                uploadId: currentUploadId,
                file,
                connectionId,
                part,
                signal,
                onPartProgress: (bytes) => {
                  partProgress.set(part.partNumber, bytes);
                  report();
                },
                onRetryWait,
              },
              client,
            );

            completed.set(part.partNumber, result);
            partProgress.delete(part.partNumber);
            report();
          } catch (error) {
            failure = error;
          }
        }
      });

      await Promise.all(workers);

      if (signal.aborted) {
        throw new DOMException("上传已取消", "AbortError");
      }
      if (failure) throw failure;
    }

    const parts = [...completed.entries()]
      .sort(([left], [right]) => left - right)
      .map(([partNumber, part]) => ({ partNumber, etag: part.etag }));

    if (parts.length !== totalParts) {
      throw new Error(`分片不完整：${parts.length}/${totalParts}。`);
    }

    await client.completeMultipart(bucket, key, currentUploadId, parts, connectionId);
    clearSaved(storageKey);
    onProgress(
      1,
      `完成 · ${totalParts} 片${resumedParts > 0 ? `（恢复 ${resumedParts} 片）` : ""}`,
    );

    return { mode: "multipart", parts: totalParts, resumedParts };
  } catch (error) {
    if (signal.aborted) {
      // Cancelling should not leave an unfinished multipart upload behind.
      try {
        await client.abortMultipart(bucket, key, currentUploadId, connectionId);
      } catch {
        // It may already be gone; nothing else to do.
      }
      clearSaved(storageKey);
    }

    throw error;
  }
}

async function uploadPartWithRetry(
  options: {
    bucket: string;
    key: string;
    uploadId: string;
    file: File;
    connectionId?: string;
    part: PartRange;
    signal: AbortSignal;
    onPartProgress: (bytes: number) => void;
    onRetryWait?: (wait: { attempt: number; delayMs: number; retryAt: number }) => void;
  },
  client: UploadClientDeps,
): Promise<CompletedPart> {
  const {
    bucket,
    key,
    uploadId,
    file,
    connectionId,
    part,
    signal,
    onPartProgress,
    onRetryWait,
  } = options;
  const blob = file.slice(part.start, part.end);
  let lastError: unknown;

  for (let attempt = 0; attempt < RETRY_MAX_ATTEMPTS; attempt += 1) {
    if (signal.aborted) throw new DOMException("上传已取消", "AbortError");

    try {
      const { url } = await client.presignPart(
        bucket,
        key,
        uploadId,
        part.partNumber,
        blob.size,
        connectionId,
      );
      const result = await client.putFile(
        url,
        blob,
        "application/octet-stream",
        (ratio) => onPartProgress(Math.round(ratio * blob.size)),
        { signal },
      );

      onPartProgress(blob.size);
      return { etag: cleanEtag(result.etag), size: blob.size };
    } catch (error) {
      if (signal.aborted) throw new DOMException("上传已取消", "AbortError");
      lastError = error;
      if (attempt === RETRY_MAX_ATTEMPTS - 1) break;
      const decision = classifyRetry(error);
      if (!decision.retryable) break;
      const delayMs =
        decision.retryAfterMs ?? backoffDelayMs(attempt, client.random());
      const retryAt = client.now() + delayMs;
      onRetryWait?.({ attempt: attempt + 1, delayMs, retryAt });
      await client.sleep(delayMs, signal);
    }
  }

  throw lastError instanceof Error ? lastError : new Error("分片上传失败。");
}

export function choosePartSize(size: number): number {
  const needed = Math.ceil(size / MAX_PARTS);
  return Math.max(DEFAULT_PART_SIZE, Math.ceil(needed / MIN_PART_SIZE) * MIN_PART_SIZE);
}

function cleanEtag(raw: string | null): string {
  const etag = raw?.trim().replace(/^W\//, "").replace(/^"|"$/g, "");
  if (!etag) {
    throw new Error("没有拿到 ETag。检查桶 CORS 的 ExposeHeaders 是否包含 ETag。");
  }
  return etag;
}

function isStaleMultipartUploadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /NoSuchUpload|S3 404|The specified upload does not exist|上传.*不存在/i.test(
    message,
  );
}

function storageKeyFor(
  bucket: string,
  key: string,
  file: File,
  connectionId?: string,
): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(connectionId || "active")}:${encodeURIComponent(bucket)}:${encodeURIComponent(key)}:${file.size}:${file.lastModified}`;
}

function readSaved(storageKey: string): SavedUpload | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;

    const value = JSON.parse(raw) as Partial<SavedUpload>;
    if (typeof value.uploadId !== "string" || !value.uploadId) return null;
    if (typeof value.partSize !== "number" || value.partSize < MIN_PART_SIZE) return null;
    if (typeof value.createdAt !== "number") return null;

    if (Date.now() - value.createdAt > STATE_TTL) {
      localStorage.removeItem(storageKey);
      return null;
    }

    return value as SavedUpload;
  } catch {
    return null;
  }
}

function writeSaved(storageKey: string, value: SavedUpload): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // Private mode / quota exceeded: the upload still works, just without resume.
  }
}

function clearSaved(storageKey: string): void {
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // Ignore.
  }
}
