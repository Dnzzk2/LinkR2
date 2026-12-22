import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const BINARY =
  process.env.R2LAB_API_BIN ||
  path.join(ROOT, "src-tauri/target/debug/r2lab-api");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const EXTENSION_ORIGIN = `chrome-extension://${"a".repeat(32)}`;

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function startFakeS3() {
  const uploads = [];
  const requests = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      requests.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
      });
      if (request.method === "HEAD") {
        response.writeHead(404, { "content-type": "application/xml" });
        response.end();
        return;
      }
      if (request.method === "PUT") {
        uploads.push({ url: request.url, headers: request.headers, body });
        response.writeHead(200, {
          "content-type": "application/xml",
          ETag: '"test-etag"',
        });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "application/xml" });
      response.end();
    });
  });
  const port = await listen(server);
  return { server, port, uploads, requests };
}

async function startApi(env) {
  const child = spawn(BINARY, [], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const port = await new Promise((resolve, reject) => {
    let stdout = "";
    const timer = setTimeout(() => {
      reject(new Error(`LinkR2 API did not start in time. stderr: ${stderr}`));
    }, 15_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      const match = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(
        new Error(
          `LinkR2 API exited early (${code}/${signal}). stderr: ${stderr}`,
        ),
      );
    });
  });
  return { child, port };
}

async function jsonRequest(baseUrl, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (
    body !== undefined &&
    typeof body !== "string" &&
    !Buffer.isBuffer(body)
  ) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(body);
  }
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || "GET",
    headers,
    body,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return { response, payload, text };
}

test("capture grant uploads through LinkR2 without exposing desktop credentials", async (t) => {
  let binaryExists = true;
  try {
    await fs.access(BINARY);
  } catch {
    binaryExists = false;
  }
  assert.ok(binaryExists, `Build the API first: ${BINARY}`);

  const tempDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "linkr2-capture-e2e-"),
  );
  const s3 = await startFakeS3();
  const apiEnv = {
    ...process.env,
    VAULT_PATH: path.join(tempDir, "vault.json"),
    R2LAB_ENV_FILE: path.join(tempDir, "no-env-file"),
    R2LAB_TEST_DIRECT_DELETE: "1",
    SESSION_SECRET: "capture-e2e-session-secret",
    COOKIE_SECURE: "0",
    R2_ENDPOINT: `http://127.0.0.1:${s3.port}`,
    R2_BUCKET: "capture-bucket",
    R2_ACCESS_KEY_ID: "capture-e2e-access",
    R2_SECRET_ACCESS_KEY: "capture-e2e-secret",
    R2_ACCOUNT_ID: "capture-e2e-account",
    R2_REGION: "auto",
  };
  const api = await startApi(apiEnv);
  const baseUrl = `http://127.0.0.1:${api.port}`;
  const desktopHeaders = {
    origin: baseUrl,
  };

  t.after(async () => {
    api.child.kill("SIGTERM");
    await new Promise((resolve) => {
      if (api.child.exitCode !== null) resolve();
      else api.child.once("exit", resolve);
    });
    await new Promise((resolve) => s3.server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const setup = await jsonRequest(baseUrl, "/api/vault/setup", {
    method: "POST",
    headers: desktopHeaders,
    body: { password: "capture-e2e-password" },
  });
  assert.equal(setup.response.status, 200, setup.text);
  const cookieHeader =
    setup.response.headers.getSetCookie?.()[0] ||
    setup.response.headers.get("set-cookie") ||
    "";
  const cookie = cookieHeader.split(";")[0];
  assert.match(cookie, /^r2lab_session=/);
  const connectionId = setup.payload.connections[0].id;
  assert.ok(connectionId);
  const desktopSessionHeaders = {
    ...desktopHeaders,
    cookie,
  };

  const config = await jsonRequest(baseUrl, "/api/quick-upload/config", {
    method: "PATCH",
    headers: desktopSessionHeaders,
    body: {
      enabled: true,
      connectionId,
      bucket: "capture-bucket",
      prefix: "capture-test/",
      pathTemplate: "",
      fileNameTemplate: "{name}.{ext}",
      outputFormat: "original",
      maxWidth: 0,
      stripExif: false,
      linkFormat: "markdown",
    },
  });
  assert.equal(config.response.status, 200, config.text);

  const pair = await jsonRequest(baseUrl, "/api/quick-upload/pair", {
    method: "POST",
    headers: desktopSessionHeaders,
  });
  assert.equal(pair.response.status, 200, pair.text);
  const [portText, token] = pair.payload.code.split(":");
  assert.equal(Number(portText), api.port);
  assert.match(token, /^[a-f0-9]{64}$/);

  const extensionHeaders = {
    origin: EXTENSION_ORIGIN,
    authorization: `Bearer ${token}`,
  };

  const preflight = await fetch(`${baseUrl}/api/capture/status`, {
    method: "OPTIONS",
    headers: {
      origin: EXTENSION_ORIGIN,
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    EXTENSION_ORIGIN,
  );

  const fontUpdate = await jsonRequest(baseUrl, "/api/desktop/fonts", {
    method: "PUT",
    headers: desktopSessionHeaders,
    body: { ui: "local:LXGW WenKai", mono: "jetbrains" },
  });
  assert.equal(fontUpdate.response.status, 200, fontUpdate.text);

  const status = await jsonRequest(baseUrl, "/api/capture/status", {
    method: "POST",
    headers: extensionHeaders,
  });
  assert.equal(status.response.status, 200, status.text);
  assert.deepEqual(status.payload, {
    bucket: "capture-bucket",
    directory: "capture-test/",
    fonts: { ui: "local:LXGW WenKai", mono: "jetbrains" },
  });

  const targets = await jsonRequest(baseUrl, "/api/capture/targets", {
    method: "POST",
    headers: extensionHeaders,
  });
  assert.equal(targets.response.status, 200, targets.text);
  assert.equal(targets.payload.defaultTarget.bucket, "capture-bucket");
  assert.deepEqual(targets.payload.fonts, {
    ui: "local:LXGW WenKai",
    mono: "jetbrains",
  });
  assert.equal(targets.payload.connections.length, 1);
  assert.equal(targets.payload.connections[0].buckets[0].name, "capture-bucket");

  const upload = await jsonRequest(
    baseUrl,
    `/api/capture/image?name=${encodeURIComponent("人物 头像.png")}&directory=${encodeURIComponent("custom-folder/")}`,
    {
      method: "POST",
      headers: {
        ...extensionHeaders,
        "content-type": "image/png",
      },
      body: PNG,
    },
  );
  assert.equal(upload.response.status, 200, upload.text);
  assert.match(upload.payload.key, /^custom-folder\//);
  assert.match(upload.payload.key, /\.png$/);
  assert.equal(upload.payload.isPresigned, true);
  assert.match(upload.payload.formattedLink, /^!\[/);
  assert.equal(s3.uploads.length, 1);
  assert.equal(s3.uploads[0].headers["content-type"], "image/png");
  assert.deepEqual(s3.uploads[0].body, PNG);
  assert.match(s3.uploads[0].url, /\/capture-bucket\//);
  assert.match(s3.uploads[0].url, /custom-folder/);

  // Locking desktop vault returns 423 Locked and preserves permanent pairing upon unlock.
  const lockRes = await jsonRequest(baseUrl, "/api/logout", {
    method: "POST",
    headers: desktopSessionHeaders,
  });
  assert.equal(lockRes.response.status, 200, lockRes.text);
  const lockedStatus = await jsonRequest(baseUrl, "/api/capture/status", {
    method: "POST",
    headers: extensionHeaders,
  });
  assert.equal(lockedStatus.response.status, 423, lockedStatus.text);
  assert.equal(lockedStatus.payload.locked, true);

  const unlockRes = await jsonRequest(baseUrl, "/api/vault/unlock", {
    method: "POST",
    headers: desktopHeaders,
    body: { password: "capture-e2e-password" },
  });
  assert.equal(unlockRes.response.status, 200, unlockRes.text);
  const unlockedCookie = (
    unlockRes.response.headers.getSetCookie?.()[0] ||
    unlockRes.response.headers.get("set-cookie") ||
    ""
  ).split(";")[0];
  const unlockedDesktopHeaders = { ...desktopHeaders, cookie: unlockedCookie };
  const resumedStatus = await jsonRequest(baseUrl, "/api/capture/status", {
    method: "POST",
    headers: extensionHeaders,
  });
  assert.equal(resumedStatus.response.status, 200, resumedStatus.text);

  const wrongToken = await jsonRequest(baseUrl, "/api/capture/status", {
    method: "POST",
    headers: {
      origin: EXTENSION_ORIGIN,
      authorization: `Bearer ${"b".repeat(64)}`,
    },
  });
  assert.equal(wrongToken.response.status, 401);

  const wrongOrigin = await jsonRequest(baseUrl, "/api/capture/status", {
    method: "POST",
    headers: {
      origin: "https://evil.example",
      authorization: `Bearer ${token}`,
    },
  });
  assert.equal(wrongOrigin.response.status, 403);

  const notImage = await jsonRequest(
    baseUrl,
    "/api/capture/image?name=not-image.png",
    {
      method: "POST",
      headers: { ...extensionHeaders, "content-type": "image/png" },
      body: "not an image",
    },
  );
  assert.equal(notImage.response.status, 400, notImage.text);
  assert.equal(s3.uploads.length, 1);

  const desktopRoute = await jsonRequest(baseUrl, "/api/buckets", {
    headers: {
      origin: EXTENSION_ORIGIN,
      authorization: `Bearer ${token}`,
    },
  });
  assert.equal(desktopRoute.response.status, 403, desktopRoute.text);

  // Local inspiration space + dual-target capture + Upload Receipt + dual delete
  const localRoot = path.join(tempDir, "local-root");
  await fs.mkdir(localRoot, { recursive: true });
  const createdSpace = await jsonRequest(baseUrl, "/api/local/spaces", {
    method: "POST",
    headers: unlockedDesktopHeaders,
    body: { mode: "create", name: "UI灵感", parentPath: localRoot },
  });
  assert.equal(createdSpace.response.status, 200, createdSpace.text);
  const spaceId = createdSpace.payload.space.id;
  const spaceRootPath = createdSpace.payload.space.rootPath;
  assert.ok(spaceId);

  const targetsWithLocal = await jsonRequest(baseUrl, "/api/capture/targets", {
    method: "POST",
    headers: extensionHeaders,
  });
  assert.equal(targetsWithLocal.response.status, 200, targetsWithLocal.text);
  assert.equal(targetsWithLocal.payload.localSpaces.length, 1);
  assert.equal(targetsWithLocal.payload.localSpaces[0].id, spaceId);
  assert.equal(targetsWithLocal.payload.localSpaces[0].name, "UI灵感");
  assert.equal(
    "rootPath" in targetsWithLocal.payload.localSpaces[0],
    false,
    "extension targets must never leak host filesystem paths",
  );

  const createdFolder = await jsonRequest(baseUrl, "/api/local/folder", {
    method: "POST",
    headers: unlockedDesktopHeaders,
    body: { spaceId, subpath: "", name: "cards" },
  });
  assert.equal(createdFolder.response.status, 200, createdFolder.text);

  const localFolderList = await jsonRequest(baseUrl, "/api/capture/folders", {
    method: "POST",
    headers: extensionHeaders,
    body: { targetKind: "local", spaceId, prefix: "" },
  });
  assert.equal(localFolderList.response.status, 200, localFolderList.text);
  assert.deepEqual(localFolderList.payload.folders, ["cards/"]);

  // Capture image directly into local folder (zero S3 upload!)
  const localSave = await jsonRequest(
    baseUrl,
    `/api/capture/image?name=${encodeURIComponent("mood.png")}&targetKind=local&spaceId=${encodeURIComponent(spaceId)}&directory=${encodeURIComponent("cards/")}&pageUrl=${encodeURIComponent("https://example.com/pin/42")}&pageTitle=${encodeURIComponent("UI Card")}`,
    {
      method: "POST",
      headers: {
        ...extensionHeaders,
        "content-type": "image/png",
      },
      body: PNG,
    },
  );
  assert.equal(localSave.response.status, 200, localSave.text);
  assert.equal(localSave.payload.savedLocal, true);
  assert.equal(localSave.payload.spaceId, spaceId);
  assert.equal(localSave.payload.key, "cards/mood.png");
  assert.equal(s3.uploads.length, 1, "local capture must NOT trigger any S3 upload");

  const diskBytes = await fs.readFile(path.join(spaceRootPath, "cards/mood.png"));
  assert.deepEqual(diskBytes, PNG);

  const listedLocal = await jsonRequest(
    baseUrl,
    `/api/local/list?spaceId=${encodeURIComponent(spaceId)}&subpath=${encodeURIComponent("cards/")}`,
    { headers: unlockedDesktopHeaders },
  );
  assert.equal(listedLocal.response.status, 200, listedLocal.text);
  assert.equal(listedLocal.payload.files.length, 1);
  assert.equal(listedLocal.payload.files[0].sourcePageUrl, "https://example.com/pin/42");
  assert.equal(listedLocal.payload.files[0].sourceTitle, "UI Card");
  assert.deepEqual(listedLocal.payload.files[0].uploads, []);

  // Path traversal must be rejected
  const traversal = await jsonRequest(
    baseUrl,
    `/api/local/file?spaceId=${encodeURIComponent(spaceId)}&relativePath=${encodeURIComponent("../../etc/passwd")}`,
    { headers: unlockedDesktopHeaders },
  );
  assert.equal(traversal.response.status, 400);

  // Promote local file to R2 -> uploads to S3 and records Upload Receipt
  const promoted = await jsonRequest(baseUrl, "/api/local/promote", {
    method: "POST",
    headers: unlockedDesktopHeaders,
    body: {
      spaceId,
      relativePaths: ["cards/mood.png"],
      target: { connectionId, bucket: "capture-bucket", directory: "promoted/" },
      trashLocalAfter: false,
      reuseExistingLink: false,
      copyClipboard: false,
    },
  });
  assert.equal(promoted.response.status, 200, promoted.text);
  assert.equal(promoted.payload.items.length, 1);
  assert.equal(s3.uploads.length, 2);
  const promotedKey = promoted.payload.items[0].key;
  assert.match(promotedKey, /^promoted\//);

  // Reuse existing link does NOT re-upload to S3
  const reused = await jsonRequest(baseUrl, "/api/local/promote", {
    method: "POST",
    headers: unlockedDesktopHeaders,
    body: {
      spaceId,
      relativePaths: ["cards/mood.png"],
      reuseExistingLink: true,
      copyClipboard: false,
    },
  });
  assert.equal(reused.response.status, 200, reused.text);
  assert.equal(reused.payload.items[0].reusedExisting, true);
  assert.equal(s3.uploads.length, 2, "reuseExistingLink must not re-upload");

  // Reverse receipt lookup finds local origin from R2 object coordinates
  const reverse = await jsonRequest(baseUrl, "/api/local/receipts/by-remote", {
    method: "POST",
    headers: unlockedDesktopHeaders,
    body: { connectionId, bucket: "capture-bucket", keys: [promotedKey] },
  });
  assert.equal(reverse.response.status, 200, reverse.text);
  assert.equal(reverse.payload.matches.length, 1);
  assert.equal(reverse.payload.matches[0].spaceId, spaceId);
  assert.equal(reverse.payload.matches[0].relativePath, "cards/mood.png");

  // One-step dual delete removes both local disk file and R2 object
  const deleteBefore = s3.requests.filter((r) => r.method === "DELETE").length;
  const dualDelete = await jsonRequest(baseUrl, "/api/local/delete", {
    method: "POST",
    headers: unlockedDesktopHeaders,
    body: {
      spaceId,
      relativePaths: ["cards/mood.png"],
      alsoDeleteRemote: [{ connectionId, bucket: "capture-bucket", key: promotedKey }],
    },
  });
  assert.equal(dualDelete.response.status, 200, dualDelete.text);
  assert.deepEqual(dualDelete.payload.trashed, ["cards/mood.png"]);
  assert.equal(dualDelete.payload.remoteDeleted, 1);
  assert.equal(
    s3.requests.filter((r) => r.method === "DELETE").length,
    deleteBefore + 1,
  );
  await assert.rejects(fs.access(path.join(spaceRootPath, "cards/mood.png")));

  // Unlinking local space removes it from LinkR2 config WITHOUT deleting disk directory
  const unlinked = await jsonRequest(
    baseUrl,
    `/api/local/spaces/${encodeURIComponent(spaceId)}`,
    { method: "DELETE", headers: unlockedDesktopHeaders },
  );
  assert.equal(unlinked.response.status, 200, unlinked.text);
  await fs.access(spaceRootPath);

  const revoke = await jsonRequest(baseUrl, "/api/quick-upload/pair", {
    method: "DELETE",
    headers: unlockedDesktopHeaders,
  });
  assert.equal(revoke.response.status, 200, revoke.text);
  const revokedStatus = await jsonRequest(baseUrl, "/api/capture/status", {
    method: "POST",
    headers: extensionHeaders,
  });
  assert.equal(revokedStatus.response.status, 401);
});
