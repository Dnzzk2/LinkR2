import test from "node:test";
import assert from "node:assert/strict";
import {
  MULTIPART_THRESHOLD,
  choosePartSize,
  countResumable,
  isMultipartFile,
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

  const deps: Partial<UploadClientDeps> = {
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
