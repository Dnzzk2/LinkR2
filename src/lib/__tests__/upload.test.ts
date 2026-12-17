import test from "node:test";
import assert from "node:assert/strict";
import {
  MULTIPART_THRESHOLD,
  choosePartSize,
  countResumable,
  isMultipartFile,
  savedUploadState,
  uploadFile,
  type UploadClientDeps,
} from "../upload";

function installMockLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return mockStorage;
}

const storage = installMockLocalStorage();

test("isMultipartFile and choosePartSize enforce R2 thresholds and 10,000-part limit", () => {
  const small = new File(["hello"], "small.txt", { type: "text/plain" });
  const exactThreshold = new File([new Uint8Array(MULTIPART_THRESHOLD)], "big.bin");
  assert.equal(isMultipartFile(small), false);
  assert.equal(isMultipartFile(exactThreshold), true);

  assert.equal(choosePartSize(MULTIPART_THRESHOLD), 8 * 1024 * 1024);
  const hugeSize = 200 * 1024 * 1024 * 1024; // 200 GiB
  const partSize = choosePartSize(hugeSize);
  assert.ok(partSize >= 8 * 1024 * 1024);
  assert.ok(Math.ceil(hugeSize / partSize) <= 10_000);
});

test("countResumable counts active records and prunes expired entries", () => {
  storage.clear();
  const now = Date.now();
  storage.setItem(
    "r2lab:multipart:active",
    JSON.stringify({ uploadId: "u1", partSize: MULTIPART_THRESHOLD, createdAt: now - 1_000 }),
  );
  storage.setItem(
    "r2lab:multipart:expired",
    JSON.stringify({
      uploadId: "u2",
      partSize: MULTIPART_THRESHOLD,
      createdAt: now - 8 * 24 * 60 * 60 * 1000,
    }),
  );
  storage.setItem("r2lab:multipart:corrupt", "{bad-json");
  storage.setItem("unrelated:key", "keep");

  assert.equal(countResumable(), 1);
  assert.equal(storage.getItem("r2lab:multipart:expired"), null);
  assert.equal(storage.getItem("unrelated:key"), "keep");
});

test("uploadFile performs single presigned PUT for files below MULTIPART_THRESHOLD", async () => {
  storage.clear();
  const file = new File([new Uint8Array(1024)], "note.txt", { type: "text/plain" });
  const progressEvents: number[] = [];
  let presignedArgs: unknown[] = [];
  const completed: unknown[] = [];
  const released: unknown[] = [];

  const deps: Partial<UploadClientDeps> = {
    completeSingleUpload: async (bucket, key, connectionId) => {
      completed.push([bucket, key, connectionId]);
      return { ok: true };
    },
    releaseSingleUpload: async (bucket, key, connectionId) => {
      released.push([bucket, key, connectionId]);
      return { ok: true, released: true };
    },
    presignUpload: async (bucket, key, contentType, size, connectionId) => {
      presignedArgs = [bucket, key, contentType, size, connectionId];
      return {
        url: "https://example.invalid/put",
        key,
        contentType,
        expiresIn: 900,
      };
    },
    putFile: async (_url, _blob, _contentType, onProgress) => {
      onProgress(0.5);
      onProgress(1);
      return { etag: '"single-etag"' };
    },
  };

  const result = await uploadFile({
    bucket: "assets",
    key: "docs/note.txt",
    file,
    contentType: "text/plain",
    connectionId: "conn-1",
    signal: new AbortController().signal,
    onProgress: (p) => progressEvents.push(p),
    deps,
  });

  assert.deepEqual(presignedArgs, ["assets", "docs/note.txt", "text/plain", 1024, "conn-1"]);
  assert.deepEqual(result, { mode: "single", parts: 1, resumedParts: 0 });
  assert.ok(progressEvents.includes(1));
  assert.deepEqual(completed, [["assets", "docs/note.txt", "conn-1"]]);
  assert.deepEqual(released, []);
});

test("failed or cancelled single PUT releases its reservation", async () => {
  storage.clear();
  const file = new File([new Uint8Array(512)], "note.txt", { type: "text/plain" });
  const released: unknown[] = [];
  let completed = 0;
  const deps: Partial<UploadClientDeps> = {
    presignUpload: async (_bucket, key, contentType, _size, _connectionId) => ({
      url: "https://example.invalid/put",
      key,
      contentType,
      expiresIn: 900,
    }),
    completeSingleUpload: async () => {
      completed += 1;
      return { ok: true };
    },
    releaseSingleUpload: async (bucket, key, connectionId) => {
      released.push([bucket, key, connectionId]);
      return { ok: true, released: true };
    },
    putFile: async () => {
      throw new DOMException("上传已取消", "AbortError");
    },
  };

  await assert.rejects(
    uploadFile({
      bucket: "assets",
      key: "docs/note.txt",
      file,
      contentType: "text/plain",
      connectionId: "conn-1",
      signal: new AbortController().signal,
      onProgress: () => {},
      deps,
    }),
    /上传已取消/,
  );
  assert.deepEqual(released, [["assets", "docs/note.txt", "conn-1"]]);
  assert.equal(completed, 0);
});

test("uploadFile runs multipart flow, passes exact part size, and clears state", async () => {
  storage.clear();
  const totalBytes = MULTIPART_THRESHOLD + 512;
  const file = new File([new Uint8Array(totalBytes)], "archive.bin", {
    type: "application/octet-stream",
  });
  const partSizes: Array<{ partNumber: number; size: number }> = [];
  let completedParts: Array<{ partNumber: number; etag: string }> = [];

  const deps: Partial<UploadClientDeps> = {
    createMultipart: async (_bucket, key, contentType) => ({
      uploadId: "up-123",
      key,
      contentType,
    }),
    presignPart: async (_bucket, _key, _uploadId, partNumber, size) => {
      partSizes.push({ partNumber, size });
      return {
        url: `https://example.invalid/part/${partNumber}`,
        partNumber,
        expiresIn: 900,
      };
    },
    putFile: async (url, _blob, _contentType, onProgress) => {
      onProgress(1);
      const partNo = url.split("/").pop() ?? "1";
      return { etag: `"etag-${partNo}"` };
    },
    completeMultipart: async (_bucket, key, _uploadId, parts) => {
      completedParts = parts;
      return { key, etag: '"final-mp-etag"' };
    },
  };

  const result = await uploadFile({
    bucket: "assets",
    key: "backups/archive.bin",
    file,
    contentType: "application/octet-stream",
    connectionId: "conn-1",
    signal: new AbortController().signal,
    onProgress: () => {},
    deps,
  });

  assert.deepEqual(result, { mode: "multipart", parts: 2, resumedParts: 0 });
  assert.deepEqual(partSizes, [
    { partNumber: 1, size: MULTIPART_THRESHOLD },
    { partNumber: 2, size: 512 },
  ]);
  assert.deepEqual(completedParts, [
    { partNumber: 1, etag: "etag-1" },
    { partNumber: 2, etag: "etag-2" },
  ]);
  assert.equal(countResumable(), 0);
});

test("an unconfirmed multipart completion keeps resume state instead of marking the upload complete", async () => {
  storage.clear();
  const totalBytes = MULTIPART_THRESHOLD + 512;
  const file = new File([new Uint8Array(totalBytes)], "resume.bin", {
    type: "application/octet-stream",
  });
  let aborted = 0;
  const deps: Partial<UploadClientDeps> = {
    createMultipart: async (_bucket, key, contentType) => ({
      uploadId: "up-resume",
      key,
      contentType,
    }),
    presignPart: async (_bucket, _key, _uploadId, partNumber) => ({
      url: `https://example.invalid/part/${partNumber}`,
      partNumber,
      expiresIn: 900,
    }),
    putFile: async (url, _blob, _contentType, onProgress) => {
      onProgress(1);
      const partNo = url.split("/").pop() ?? "1";
      return { etag: `"etag-${partNo}"` };
    },
    completeMultipart: async () => {
      throw new Error(
        "无法确认分片上传是否完成：S3 返回了 Error: InternalError。已保留恢复记录",
      );
    },
    abortMultipart: async () => {
      aborted += 1;
      return { aborted: true };
    },
  };

  await assert.rejects(
    uploadFile({
      bucket: "assets",
      key: "backups/resume.bin",
      file,
      contentType: "application/octet-stream",
      connectionId: "conn-1",
      signal: new AbortController().signal,
      onProgress: () => {},
      deps,
    }),
    /无法确认分片上传是否完成/,
  );

  // The server rejected the ambiguous completion. Keep the uploadId so a retry
  // can reconcile/complete it; never abort on this error and never clear state.
  assert.equal(aborted, 0);
  assert.equal(countResumable(), 1);
  assert.equal(
    savedUploadState("assets", "backups/resume.bin", file, "conn-1")?.uploadId,
    "up-resume",
  );
});

test("a 429 part upload honors Retry-After, retries once, and completes exactly once", async () => {
  storage.clear();
  const file = new File([new Uint8Array(MULTIPART_THRESHOLD)], "retry-429.bin");
  let putAttempts = 0;
  let presignCalls = 0;
  let completeCalls = 0;
  const waits: number[] = [];
  const retryWaits: Array<{ attempt: number; delayMs: number; retryAt: number }> = [];
  const presignArgs: Array<{ uploadId: string; partNumber: number; size: number }> = [];
  const deps: Partial<UploadClientDeps> = {
    createMultipart: async (_bucket, key, contentType) => ({
      uploadId: "up-429",
      key,
      contentType,
    }),
    presignPart: async (_bucket, _key, uploadId, partNumber, size) => {
      presignCalls += 1;
      presignArgs.push({ uploadId, partNumber, size });
      return {
        url: `https://example.invalid/part/${partNumber}`,
        partNumber,
        expiresIn: 900,
      };
    },
    putFile: async (_url, _blob, _contentType, onProgress) => {
      putAttempts += 1;
      if (putAttempts === 1) {
        throw Object.assign(new Error("R2 返回 HTTP 429（TooManyRequests）：slow down"), {
          status: 429,
          retryAfterMs: 2000,
        });
      }
      onProgress(1);
      return { etag: '"etag-after-429"' };
    },
    completeMultipart: async (_bucket, key) => {
      completeCalls += 1;
      return { key, etag: '"final-etag"' };
    },
    sleep: async (ms) => {
      waits.push(ms);
    },
    random: () => 0.5,
    now: () => 1000,
  };

  const result = await uploadFile({
    bucket: "assets",
    key: "backups/retry-429.bin",
    file,
    contentType: "application/octet-stream",
    connectionId: "conn-1",
    signal: new AbortController().signal,
    onProgress: () => {},
    onRetryWait: (wait) => retryWaits.push(wait),
    deps,
  });

  assert.deepEqual(result, { mode: "multipart", parts: 1, resumedParts: 0 });
  assert.equal(putAttempts, 2);
  assert.equal(presignCalls, 2);
  assert.deepEqual(presignArgs, [
    { uploadId: "up-429", partNumber: 1, size: MULTIPART_THRESHOLD },
    { uploadId: "up-429", partNumber: 1, size: MULTIPART_THRESHOLD },
  ]);
  assert.deepEqual(waits, [2000]);
  assert.deepEqual(retryWaits, [{ attempt: 1, delayMs: 2000, retryAt: 3000 }]);
  assert.equal(completeCalls, 1);
  assert.equal(countResumable(), 0);
});

test("consecutive 503 responses stop at three attempts with jittered exponential waits", async () => {
  storage.clear();
  const file = new File([new Uint8Array(MULTIPART_THRESHOLD)], "retry-503.bin");
  let putAttempts = 0;
  let completeCalls = 0;
  const waits: number[] = [];
  const deps: Partial<UploadClientDeps> = {
    createMultipart: async (_bucket, key, contentType) => ({
      uploadId: "up-503",
      key,
      contentType,
    }),
    presignPart: async (_bucket, _key, _uploadId, partNumber) => ({
      url: `https://example.invalid/part/${partNumber}`,
      partNumber,
      expiresIn: 900,
    }),
    putFile: async () => {
      putAttempts += 1;
      throw Object.assign(new Error("R2 返回 HTTP 503（ServiceUnavailable）：busy"), {
        status: 503,
      });
    },
    completeMultipart: async () => {
      completeCalls += 1;
      return { key: "x", etag: '"never"' };
    },
    sleep: async (ms) => {
      waits.push(ms);
    },
    random: () => 0.5,
  };

  await assert.rejects(
    uploadFile({
      bucket: "assets",
      key: "backups/retry-503.bin",
      file,
      contentType: "application/octet-stream",
      connectionId: "conn-1",
      signal: new AbortController().signal,
      onProgress: () => {},
      deps,
    }),
    /503/,
  );

  assert.equal(putAttempts, 3);
  assert.deepEqual(waits, [300, 600]);
  assert.equal(completeCalls, 0);
  assert.equal(countResumable(), 1);
});

test("cancelling during a retry wait rejects without another attempt", async () => {
  storage.clear();
  const file = new File([new Uint8Array(MULTIPART_THRESHOLD)], "retry-cancel.bin");
  let putAttempts = 0;
  let sleepCalls = 0;
  let aborted = 0;
  let enteredSleep: (() => void) | null = null;
  const sleepEntered = new Promise<void>((resolve) => {
    enteredSleep = resolve;
  });
  const controller = new AbortController();
  const deps: Partial<UploadClientDeps> = {
    createMultipart: async (_bucket, key, contentType) => ({
      uploadId: "up-cancel",
      key,
      contentType,
    }),
    presignPart: async (_bucket, _key, _uploadId, partNumber) => ({
      url: `https://example.invalid/part/${partNumber}`,
      partNumber,
      expiresIn: 900,
    }),
    putFile: async () => {
      putAttempts += 1;
      throw Object.assign(new Error("R2 返回 HTTP 429"), {
        status: 429,
        retryAfterMs: 60_000,
      });
    },
    sleep: (_ms, signal) => {
      sleepCalls += 1;
      enteredSleep?.();
      return new Promise<void>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("上传已取消", "AbortError")),
          { once: true },
        );
      });
    },
    abortMultipart: async () => {
      aborted += 1;
      return { aborted: true };
    },
  };

  const pending = uploadFile({
    bucket: "assets",
    key: "backups/retry-cancel.bin",
    file,
    contentType: "application/octet-stream",
    connectionId: "conn-1",
    signal: controller.signal,
    onProgress: () => {},
    deps,
  });
  await sleepEntered;
  controller.abort();

  await assert.rejects(pending, (cause: unknown) => {
    assert.ok(cause instanceof DOMException);
    assert.equal(cause.name, "AbortError");
    return true;
  });
  assert.equal(putAttempts, 1);
  assert.equal(sleepCalls, 1);
  assert.equal(aborted, 1);
  assert.equal(countResumable(), 0);
});

test("403 and 412 fail immediately without any retry or wait", async () => {
  for (const status of [403, 412]) {
    storage.clear();
    const file = new File([new Uint8Array(MULTIPART_THRESHOLD)], `retry-${status}.bin`);
    let putAttempts = 0;
    let presignCalls = 0;
    let sleepCalls = 0;
    const deps: Partial<UploadClientDeps> = {
      createMultipart: async (_bucket, key, contentType) => ({
        uploadId: `up-${status}`,
        key,
        contentType,
      }),
      presignPart: async (_bucket, _key, _uploadId, partNumber) => {
        presignCalls += 1;
        return {
          url: `https://example.invalid/part/${partNumber}`,
          partNumber,
          expiresIn: 900,
        };
      },
      putFile: async () => {
        putAttempts += 1;
        throw Object.assign(new Error(`R2 返回 HTTP ${status}`), {
          status,
          retryAfterMs: 10,
        });
      },
      sleep: async () => {
        sleepCalls += 1;
      },
    };

    await assert.rejects(
      uploadFile({
        bucket: "assets",
        key: `backups/retry-${status}.bin`,
        file,
        contentType: "application/octet-stream",
        connectionId: "conn-1",
        signal: new AbortController().signal,
        onProgress: () => {},
        deps,
      }),
      new RegExp(String(status)),
    );

    assert.equal(putAttempts, 1);
    assert.equal(presignCalls, 1);
    assert.equal(sleepCalls, 0);
  }
});

test("a 429 while listing parts keeps resume state instead of starting a new upload", async () => {
  storage.clear();
  const file = new File([new Uint8Array(MULTIPART_THRESHOLD)], "resume-429.bin", {
    lastModified: 1234567890,
  });
  const key = "backups/resume-429.bin";
  const storageKey = `r2lab:multipart:${encodeURIComponent("conn-1")}:${encodeURIComponent("assets")}:${encodeURIComponent(key)}:${file.size}:${file.lastModified}`;
  storage.setItem(
    storageKey,
    JSON.stringify({
      uploadId: "up-saved",
      bucket: "assets",
      key,
      size: file.size,
      lastModified: file.lastModified,
      partSize: MULTIPART_THRESHOLD,
      createdAt: Date.now(),
    }),
  );

  let createCalls = 0;
  let completeCalls = 0;
  const deps: Partial<UploadClientDeps> = {
    listParts: async () => {
      throw new Error("S3 429 (SlowDown): rate limited");
    },
    createMultipart: async (_bucket, key, contentType) => {
      createCalls += 1;
      return { uploadId: "up-new", key, contentType };
    },
    completeMultipart: async () => {
      completeCalls += 1;
      return { key, etag: '"never"' };
    },
  };

  await assert.rejects(
    uploadFile({
      bucket: "assets",
      key,
      file,
      contentType: "application/octet-stream",
      connectionId: "conn-1",
      signal: new AbortController().signal,
      onProgress: () => {},
      deps,
    }),
    /429/,
  );

  assert.equal(createCalls, 0);
  assert.equal(completeCalls, 0);
  assert.equal(countResumable(), 1);
  assert.equal(
    savedUploadState("assets", key, file, "conn-1")?.uploadId,
    "up-saved",
  );
});

test("a NoSuchUpload listParts response still discards stale resume state", async () => {
  storage.clear();
  const file = new File([new Uint8Array(MULTIPART_THRESHOLD)], "resume-stale.bin", {
    lastModified: 1234567891,
  });
  const key = "backups/resume-stale.bin";
  const storageKey = `r2lab:multipart:${encodeURIComponent("conn-1")}:${encodeURIComponent("assets")}:${encodeURIComponent(key)}:${file.size}:${file.lastModified}`;
  storage.setItem(
    storageKey,
    JSON.stringify({
      uploadId: "up-stale",
      bucket: "assets",
      key,
      size: file.size,
      lastModified: file.lastModified,
      partSize: MULTIPART_THRESHOLD,
      createdAt: Date.now(),
    }),
  );

  let createCalls = 0;
  const deps: Partial<UploadClientDeps> = {
    listParts: async () => {
      throw new Error("S3 404 (NoSuchUpload): The specified upload does not exist.");
    },
    createMultipart: async (_bucket, key, contentType) => {
      createCalls += 1;
      return { uploadId: "up-replacement", key, contentType };
    },
    presignPart: async (_bucket, _key, _uploadId, partNumber) => ({
      url: `https://example.invalid/part/${partNumber}`,
      partNumber,
      expiresIn: 900,
    }),
    putFile: async () => ({ etag: '"replacement-etag"' }),
    completeMultipart: async (_bucket, key) => ({ key, etag: '"replacement-final"' }),
  };

  const result = await uploadFile({
    bucket: "assets",
    key,
    file,
    contentType: "application/octet-stream",
    connectionId: "conn-1",
    signal: new AbortController().signal,
    onProgress: () => {},
    deps,
  });
  assert.deepEqual(result, { mode: "multipart", parts: 1, resumedParts: 0 });
  assert.equal(createCalls, 1);
});
