import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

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
  const objects = new Map();
  const faults = {};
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
      const id = decodeURIComponent(request.url.split("?")[0]);
      if (request.method === "GET" && faults.busyObject === id) {
        response.writeHead(503, { "Retry-After": "0" }).end();
        return;
      }
      const params = new URL(request.url, "http://127.0.0.1").searchParams;
      if (request.method === "GET" && params.has("uploads") && faults.pages) {
        const page = params.has("key-marker") && !faults.repeatPage ? 1 : 0;
        response.writeHead(200, { "content-type": "application/xml" }).end(faults.pages[page]);
        return;
      }
      if (request.method === "DELETE" && params.has("uploadId")) {
        response.writeHead(204).end();
        return;
      }
      if (request.method === "GET" && faults.largeArchive === id) {
        response.writeHead(200, { "content-length": 4294967295, "connection": "close" });
        response.end();
        return;
      }
      if (request.method === "GET" && faults.missingArchive === id) {
        response.writeHead(404).end();
        return;
      }
      if (request.method === "GET" && faults.storage != null && request.url.includes("list-type=2")) {
        response.writeHead(200, { "content-type": "application/xml" });
        response.end(`<ListBucketResult><Contents><Key>usage.bin</Key><Size>${faults.storage}</Size></Contents></ListBucketResult>`);
        return;
      }
      if (request.method === "GET" && objects.has(id)) {
        const object = objects.get(id);
        const range = request.headers.range?.match(/^bytes=(\d+)-(\d+)$/);
        const start = range ? Number(range[1]) : 0;
        const end = range ? Math.min(Number(range[2]), object.body.length - 1) : object.body.length - 1;
        const result = object.body.subarray(start, end + 1);
        response.writeHead(range ? 206 : 200, {
          "accept-ranges": "bytes", "content-type": "text/html",
          "content-length": result.length,
          ...(range ? { "content-range": `bytes ${start}-${end}/${object.body.length}` } : {}),
        }).end(result);
        return;
      }
      if (request.method === "HEAD") {
        const object = objects.get(id);
        if (id.includes("/batch-lane-") && object) {
          faults.activeHeads = (faults.activeHeads ?? 0) + 1;
          faults.maxHeads = Math.max(faults.activeHeads, faults.maxHeads ?? 0);
          setTimeout(() => {
            faults.activeHeads--;
            response.writeHead(200, { ETag: object.etag, "content-length": 1 }).end();
          }, 30);
          return;
        }
        response.writeHead(faults.head ?? (object ? 200 : 404), object ? {
          ETag: object.etag, "content-length": object.size ?? object.body.length,
        } : {});
        response.end();
        return;
      }
      if (request.method === "PUT") {
        if (request.headers["x-amz-copy-source"]) {
          const source = decodeURIComponent(request.headers["x-amz-copy-source"]);
          faults.beforeCopy?.(source, id);
          const entry = objects.get(source);
          const existing = objects.get(id);
          const expected = request.headers["cf-copy-destination-if-match"];
          if (!entry || request.headers["x-amz-copy-source-if-match"] !== entry.etag ||
              (expected && existing?.etag !== expected) ||
              (request.headers["cf-copy-destination-if-none-match"] === "*" && existing)) {
            response.writeHead(412).end();
            return;
          }
          objects.set(id, { ...entry, etag: '"copied"' });
          response.writeHead(200, { "content-type": "application/xml" });
          response.end('<CopyObjectResult><ETag>"copied"</ETag></CopyObjectResult>');
          return;
        }
        if (request.headers["if-none-match"] === "*" && objects.has(id)) {
          response.writeHead(412).end();
          return;
        }
        uploads.push({ url: request.url, headers: request.headers, body });
        const etag = '"v' + uploads.length + '"';
        objects.set(id, { body, etag });
        response.writeHead(200, { ETag: etag }).end();
        return;
      }
      if (request.method === "DELETE") {
        faults.beforeDelete?.(id);
        const match = request.headers["if-match"];
        if (!faults.ignoreCondition && match && objects.get(id)?.etag !== match) {
          response.writeHead(412).end();
          return;
        }
        if (faults.reject === id) {
          response.writeHead(403).end();
          return;
        }
        objects.delete(id);
        if (faults.dropReply) response.destroy();
        else response.writeHead(204).end();
        return;
      }
      response.writeHead(200, { "content-type": "application/xml" });
      response.end();
    });
  });
  const port = await listen(server);
  return { server, port, uploads, requests, objects, faults };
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
    R2LAB_DESKTOP_TOKEN: randomBytes(32).toString("hex"),
    ACTIVITY_PATH: path.join(tempDir, "activity.jsonl"),
    LEDGER_PATH: path.join(tempDir, "usage-ledger.json"),
    THUMB_CACHE_DIR: path.join(tempDir, "thumbnails"),
    R2LAB_ENV_FILE: path.join(tempDir, "no-env-file"),
    R2LAB_TEST_DIRECT_DELETE: "1",
    R2LAB_TEST_CONDITIONAL_ENDPOINT: 'http://127.0.0.1:' + s3.port,
    SESSION_SECRET: "capture-e2e-session-secret",
    COOKIE_SECURE: "0",
    R2_ENDPOINT: `http://127.0.0.1:${s3.port}`,
    R2_BUCKET: "capture-bucket",
    R2_ACCESS_KEY_ID: "capture-e2e-access",
    R2_SECRET_ACCESS_KEY: "capture-e2e-secret",
    R2_ACCOUNT_ID: "capture-e2e-account",
    R2_REGION: "auto",
  };
  await fs.mkdir(apiEnv.THUMB_CACHE_DIR);
  const unrelatedIndex = path.join(apiEnv.THUMB_CACHE_DIR, "index.json");
  await fs.writeFile(unrelatedIndex, "not a LinkR2 file");
  let api = await startApi(apiEnv);
  let baseUrl = `http://127.0.0.1:${api.port}`;
  const desktopHeaders = {
    origin: baseUrl,
    "x-linkr2-desktop-token": apiEnv.R2LAB_DESKTOP_TOKEN,
  };

  async function stopApi() {
    if (api.child.exitCode !== null || api.child.signalCode !== null) return;
    await new Promise(resolve => {
      api.child.once("exit", resolve);
      api.child.kill("SIGTERM");
    });
  }
  t.after(async () => {
    await stopApi();
    await new Promise((resolve) => s3.server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const health = await fetch(baseUrl + "/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  const policy = health.headers.get("content-security-policy");
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /script-src 'self'/);
  assert.doesNotMatch(policy, /script-src[^;]*'unsafe-inline'/);
  const desktopOnly = await jsonRequest(baseUrl, "/api/vault/unlock/biometrics", {
    method: "POST", headers: { origin: baseUrl },
  });
  assert.equal(desktopOnly.response.status, 403);
  assert.equal(desktopOnly.payload.code, "DESKTOP_AUTH_REQUIRED");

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
  assert.ok(cookie.startsWith(`r2lab_session_${api.port}=`));
  const connectionId = setup.payload.connections[0].id;
  assert.ok(connectionId);
  const desktopSessionHeaders = {
    ...desktopHeaders,
    cookie,
  };
  const sync = await jsonRequest(baseUrl, "/api/desktop/sync-session", {
    method: "POST", headers: desktopSessionHeaders,
  });
  assert.equal(sync.response.status, 200);
  assert.equal(sync.response.headers.get("set-cookie"), null, "keep active media grants when opening the tray");

  assert.deepEqual(setup.payload.connections[0].quota, { storageGB: 8, classA: 800000, classB: 8000000 });
  const preferences = await jsonRequest(baseUrl, "/api/preferences", { headers: desktopSessionHeaders });
  assert.equal(preferences.payload.preferences.hardPercent, 90);
  const accountPath = `/api/connections/${connectionId}`;
  const updateAccount = body => jsonRequest(baseUrl, accountPath, {
    method: "PATCH", headers: desktopSessionHeaders, body,
  });
  const readUsage = () => jsonRequest(baseUrl, accountPath + "/usage", { headers: desktopSessionHeaders });
  const unconfirmed = await readUsage();
  assert.equal(unconfirmed.response.status, 200, unconfirmed.text);
  assert.equal(unconfirmed.payload.usage.periodSource, "unknown");
  assert.equal(unconfirmed.payload.usage.periodIssue, "noToken");
  for (const field of ["periodStart", "periodEnd", "classA", "classB", "totalOps", "estimatedGBMonths"]) {
    assert.equal(unconfirmed.payload.usage[field], null, field);
  }
  assert.equal((await updateAccount({ manualAnchorDay: 32 })).response.status, 400);
  const anchored = await updateAccount({ manualAnchorDay: 5, quota: { storageGB: 10 } });
  assert.equal(anchored.payload.connection.manualAnchorDay, 5);
  const manual = await readUsage();
  assert.equal(manual.payload.usage.periodSource, "manual");
  assert.match(manual.payload.usage.periodStart, /-05T00:00:00/);
  assert.equal(manual.payload.usage.estimatedGBMonths, 0);
  const revert = await updateAccount({ manualAnchorDay: null });
  assert.equal(revert.payload.connection.quota.storageGB, 10);
  assert.equal((await readUsage()).payload.usage.periodSource, "unknown");
  // The local quota checks below require an explicitly selected billing day.
  assert.equal((await updateAccount({ manualAnchorDay: 18 })).response.status, 200);
  const cycle = (await readUsage()).payload.usage;
  assert.match(cycle.periodStart, /-18T00:00:00/);
  assert.match(cycle.periodEnd, /-18T00:00:00/);
  assert.ok(Date.parse(cycle.periodStart) <= Date.now() && Date.now() < Date.parse(cycle.periodEnd));

  const cookieOnly = await jsonRequest(baseUrl, "/api/vault/lock", {
    method: "POST", headers: { cookie, origin: baseUrl },
  });
  assert.equal(cookieOnly.response.status, 403);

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

  const vaultOnDisk = await fs.readFile(apiEnv.VAULT_PATH, "utf8");
  assert.ok(!vaultOnDisk.includes(token), "the pairing bearer must not be persisted");
  assert.match(JSON.parse(vaultOnDisk).capturePairing.tokenHash, /^[a-f0-9]{64}$/);
  if (process.platform !== "win32") {
    assert.equal((await fs.stat(apiEnv.VAULT_PATH)).mode & 0o777, 0o600);
  }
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

  const initialStatus = await jsonRequest(baseUrl, "/api/capture/status", {
    method: "POST",
    headers: extensionHeaders,
  });
  assert.equal(initialStatus.response.status, 200, initialStatus.text);
  assert.deepEqual(initialStatus.payload.fonts, { ui: "sf-pro", mono: "system" });

  const fontUpdate = await jsonRequest(baseUrl, "/api/desktop/fonts", {
    method: "PUT",
    headers: desktopSessionHeaders,
    body: { ui: "local:LXGW WenKai", mono: "local:Menlo" },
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
    fonts: { ui: "local:LXGW WenKai", mono: "local:Menlo" },
  });

  const targets = await jsonRequest(baseUrl, "/api/capture/targets", {
    method: "POST",
    headers: extensionHeaders,
  });
  assert.equal(targets.response.status, 200, targets.text);
  assert.equal(targets.payload.defaultTarget.bucket, "capture-bucket");
  assert.deepEqual(targets.payload.fonts, {
    ui: "local:LXGW WenKai",
    mono: "local:Menlo",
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
  let unlockedDesktopHeaders = { ...desktopHeaders, cookie: unlockedCookie };
  const oldSession = await jsonRequest(baseUrl, "/api/connections", { headers: desktopSessionHeaders });
  assert.equal(oldSession.response.status, 401);
  async function restartDesktop(enableConditions) {
    await stopApi();
    const env = { ...apiEnv };
    if (!enableConditions) delete env.R2LAB_TEST_CONDITIONAL_ENDPOINT;
    api = await startApi(env);
    baseUrl = "http://127.0.0.1:" + api.port;
    const unlock = await jsonRequest(baseUrl, "/api/vault/unlock", {
      method: "POST", headers: { ...desktopHeaders, origin: baseUrl }, body: { password: "capture-e2e-password" },
    });
    assert.equal(unlock.response.status, 200, unlock.text);
    const cookie = unlock.response.headers.get("set-cookie").split(";")[0];
    unlockedDesktopHeaders = { ...desktopHeaders, origin: baseUrl, cookie };
  }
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

  // Preview direct reads are session + desktop protected. Native elements
  // receive only a short-lived grant bound to a single resource.
  const previewFiles = [
    ["example.html", Buffer.from("<p>text only</p>")],
    ["icon.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" />')],
    ["broken.png", Buffer.from("not a png")],
    ["sample.mp4", Buffer.from("0123456789")],
  ];
  for (const [name, bytes] of previewFiles) {
    await fs.writeFile(path.join(spaceRootPath, name), bytes);
  }
  const resources = previewFiles.map(([name]) => `/preview-media/local/file?spaceId=${spaceId}&relativePath=${name}`);
  const grants = await jsonRequest(baseUrl, "/api/media", {
    method: "POST", headers: unlockedDesktopHeaders, body: resources,
  });
  assert.equal(grants.response.status, 200, grants.text);
  const native = { cookie: unlockedCookie, origin: baseUrl };
  assert.equal((await fetch(baseUrl + resources[0], { headers: native })).status, 403);
  for (const i of [0, 1]) {
    assert.equal(grants.payload[i].includes(apiEnv.R2LAB_DESKTOP_TOKEN), false);
    const raw = await fetch(baseUrl + grants.payload[i], { headers: native });
    assert.equal(raw.status, 200);
    assert.equal(raw.headers.get("content-disposition"), "attachment");
    assert.match(raw.headers.get("content-security-policy"), /sandbox; default-src 'none'/);
    assert.equal(raw.headers.get("x-content-type-options"), "nosniff");
    assert.equal(raw.headers.get("referrer-policy"), "no-referrer");
    assert.match(raw.headers.get("cache-control"), /no-store/);
    assert.equal(raw.headers.get("content-type"), i === 0 ? "text/plain; charset=utf-8" : "image/svg+xml");
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), previewFiles[i][1]);
  }
  const thumbFailure = await fetch(baseUrl + `/api/local/thumb?spaceId=${spaceId}&relativePath=broken.png`, { headers: unlockedDesktopHeaders });
  assert.equal(thumbFailure.status, 415);
  assert.match(thumbFailure.headers.get("content-type"), /json/);
  const movie = await fetch(baseUrl + grants.payload[3], { headers: { ...native, range: "bytes=2-5" } });
  assert.equal(movie.status, 206);
  assert.equal(movie.headers.get("content-range"), "bytes 2-5/10");
  assert.equal(await movie.text(), "2345");
  const outside = await fetch(baseUrl + grants.payload[3], { headers: { ...native, range: "bytes=12-24" } });
  assert.equal(outside.status, 416);

  // Simultaneous preference writes must not lose independently created spaces.
  const parallel = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    jsonRequest(baseUrl, "/api/local/spaces", { method: "POST", headers: unlockedDesktopHeaders,
      body: { mode: "create", name: "Concurrent " + i, parentPath: localRoot } })));
  for (const response of parallel) assert.equal(response.response.status, 200, response.text);
  const allSpaces = await jsonRequest(baseUrl, "/api/local/spaces", { headers: unlockedDesktopHeaders });
  assert.equal(allSpaces.payload.spaces.length, 13);
  const removed = await Promise.all(parallel.map(({payload}) =>
    jsonRequest(baseUrl, "/api/local/spaces/" + payload.space.id, { method: "DELETE", headers: unlockedDesktopHeaders })));
  for (const response of removed) assert.equal(response.response.status, 200, response.text);
  assert.equal(JSON.parse(await fs.readFile(apiEnv.VAULT_PATH, "utf8")).localSpaces.length, 1);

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

  const cloudResource = "/preview-media/buckets/capture-bucket/object/content?" +
    new URLSearchParams({ key: promotedKey, connection: connectionId });
  const cloudGrant = await jsonRequest(baseUrl, "/api/media", {
    method: "POST", headers: unlockedDesktopHeaders, body: [cloudResource],
  });
  assert.equal(cloudGrant.response.status, 200, cloudGrant.text);
  const cloudRange = await fetch(baseUrl + cloudGrant.payload[0], { headers: { ...native, range: "bytes=0-7" } });
  assert.equal(cloudRange.status, 206);
  assert.equal(cloudRange.headers.get("content-type"), "image/png");
  assert.equal(cloudRange.headers.get("content-range"), `bytes 0-7/${PNG.length}`);
  assert.deepEqual(Buffer.from(await cloudRange.arrayBuffer()), PNG.subarray(0, 8));
  assert.ok(s3.requests.every(r => !r.headers["x-linkr2-desktop-token"] && !r.headers.cookie));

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

  const post = async (name, body) => (await jsonRequest(baseUrl, "/api/local/" + name, {
    method: "POST", headers: unlockedDesktopHeaders, body,
  })).payload;
  const list = async () => (await jsonRequest(baseUrl,
    "/api/local/list?spaceId=" + spaceId + "&subpath=cards", {headers: unlockedDesktopHeaders})).payload;
  const localPath = path.join(spaceRootPath, "cards/mood.png");
  const ref = { connectionId, bucket: "capture-bucket", key: promotedKey };
  const id = "/" + ref.bucket + "/" + ref.key;
  const original = s3.objects.get(id);
  const replacement = { body: Buffer.from("replacement"), etag: '"V2"' };
  const entry = (await list()).files[0];
  const receipt = entry.uploads[0];
  const input = {spaceId, relativePath:entry.relativePath, uploadId:receipt.uploadId, ...ref};
  const plan = {spaceId, items:[{
    path:entry.relativePath, version:entry.version, fingerprint:reverse.payload.matches[0].fingerprint,
    intent:"both", remotes:[{...ref, etag:receipt.etag, uploadId:receipt.uploadId}],
  }]};
  const deletes = () => s3.requests.filter(r => r.method === "DELETE");
  const legacy = {spaceId, relativePaths:[entry.relativePath], alsoDeleteRemote:[ref]};
  const first = deletes().length;
  // A previously saved receipt or client must never move or rebind by name.
  const oldReceipt = { ...input, uploadId: "previous-upload" };
  assert.equal((await post("receipt/verify", oldReceipt)).code, "receipt_changed");
  const accountUpdate = body => jsonRequest(baseUrl, accountPath, {
    method: "PATCH", headers: unlockedDesktopHeaders, body,
  });
  const quotaEdit = await accountUpdate({ quota: { classB: 1 } });
  assert.equal(quotaEdit.response.status, 200, quotaEdit.text);
  const beforePaused = s3.requests.length;
  assert.equal((await post("receipt/verify", input)).code, "quota_paused");
  assert.equal((await list()).files.length, 1);
  assert.equal(s3.requests.length, beforePaused, "paused checks and local listing must not cause HEAD or LIST");
  // A failed object GET consumes its own attempt. With room for one attempt
  // below the stop threshold, no retry or concurrent preview may slip through.
  const setPolicy = body => jsonRequest(baseUrl, "/api/preferences", {
    method: "PATCH", headers: unlockedDesktopHeaders, body,
  });
  const currentB = async () => (await jsonRequest(baseUrl, accountPath + "/usage", {
    headers: unlockedDesktopHeaders,
  })).payload.usage.classB;
  assert.equal((await setPolicy({ blockDownloads: true, hardPercent: 100 })).response.status, 200);
  const bBefore = await currentB();
  assert.equal((await accountUpdate({ quota: { classB: bBefore + 2 } })).response.status, 200);
  s3.faults.busyObject = id;
  const seenReads = () => s3.requests.filter(r =>
    r.method === "GET" && decodeURIComponent(r.url.split("?")[0]) === id).length;
  const beforeRead = seenReads();
  const previews = await Promise.all([0, 1].map(() => fetch(baseUrl + cloudGrant.payload[0], {
    headers: { ...native, range: "bytes=0-7" },
  })));
  assert.deepEqual(previews.map(r => r.status), [403, 403]);
  assert.equal(seenReads(), beforeRead + 1, "only the first attempt fits the Class B budget");
  assert.equal(await currentB(), bBefore + 1);
  delete s3.faults.busyObject;
  assert.equal((await setPolicy(preferences.payload.preferences)).response.status, 200);
  await accountUpdate({ quota: { classB: 8000000 } });
  const beforeMove = s3.requests.length;
  for (const [route, fields] of [
    ["object/copy", { sourceKey: ref.key, destinationKey: "renamed.png" }],
    ["objects/copy", { keys: [ref.key], targetPrefix: "archive/" }],
  ]) {
    const move = await jsonRequest(baseUrl, "/api/buckets/" + ref.bucket + "/" + route, {
      method: "POST", headers: unlockedDesktopHeaders, body: { ...fields, move: true },
    });
    assert.equal(move.response.status, 409, move.text);
  }
  await post("receipt/relocate", input);
  assert.equal(s3.requests.length, beforeMove);
  assert.deepEqual((await list()).files[0].uploads, [receipt]);
  const reuse = () => post("promote", {
    spaceId, relativePaths: [entry.relativePath], reuseExistingLink: true, copyClipboard: false,
    expectedUploadIds: { [entry.relativePath]: receipt.uploadId },
  });
  s3.objects.delete(id);
  const gone = await reuse();
  assert.equal(gone.items.length, 0);
  assert.equal(gone.clipboardText, "");
  assert.match(gone.errors[0].message, /不存在/);
  s3.objects.set(id,replacement);
  const changedLink = await reuse();
  assert.equal(changedLink.items.length, 0);
  assert.match(changedLink.errors[0].message, /版本已变化/);
  assert.equal(s3.uploads.length, 2);
  for (let i=0; i<2; i++) {
    assert.equal((await post("receipt/verify",input)).status,"changed");
    assert.equal((await list()).files[0].uploads[0].etag,receipt.etag);
  }
  assert.equal(receipt.etag, "v2");
  // Re-read the temporary vault and index in a fresh process. A server that
  // ignores conditions must see zero linked DELETEs without explicit opt-in.
  await restartDesktop(false);
  s3.faults.ignoreCondition = true;
  const restarted = await post("receipt/verify", input);
  assert.equal(restarted.uploadEtag, receipt.etag);
  assert.equal(restarted.status, "changed");
  assert.equal(restarted.conditionalDelete, false);
  assert.deepEqual((await list()).files[0].uploads, [receipt]);
  // The local confirmation expired on restart. Reconfirm before testing
  // provider capability independently of the stale local version guard.
  assert.equal((await post("delete", plan)).items[0].code, "local_changed");
  plan.items[0].version = (await list()).files[0].version;
  assert.equal((await post("delete", plan)).items[0].code, "unsupported");
  assert.equal(deletes().length, first);
  assert.equal(s3.objects.get(id), replacement);
  assert.deepEqual(await fs.readFile(localPath), PNG);
  delete s3.faults.ignoreCondition;
  await restartDesktop(true);
  plan.items[0].version = (await list()).files[0].version;
  assert.equal((await post("delete",plan)).items[0].code,"remote_changed");
  await post("delete",legacy);
  await post("remote-delete",ref);
  assert.equal(deletes().length,first);
  assert.equal(s3.objects.get(id),replacement);
  s3.objects.set(id,original);
  for (const code of [403, 404, 408]) {
    s3.faults.head=code;
    assert.equal((await post("receipt/verify",input)).status, code === 404 ? "missing" : "error");
    assert.equal((await post("delete",plan)).trashed.length,0);
  }
  delete s3.faults.head;
  assert.equal(deletes().length,first);
  s3.faults.beforeDelete = key => s3.objects.set(key,replacement);
  assert.equal((await post("delete",plan)).items[0].code,"remote_changed");
  assert.equal(deletes().length,first+1);
  assert.equal(deletes().at(-1).headers["if-match"],original.etag);
  assert.equal(s3.objects.get(id),replacement);
  delete s3.faults.beforeDelete;
  s3.objects.set(id,original);
  await fs.writeFile(localPath,"changed locally");
  await post("delete",legacy);
  assert.equal((await post("delete",plan)).items[0].code,"local_changed");
  assert.equal(deletes().length,first+1);
  assert.equal(await fs.readFile(localPath,"utf8"),"changed locally");
  await fs.writeFile(localPath,PNG);
  plan.items[0].version=(await list()).files[0].version;
  assert.ok(receipt.uploadId);
  assert.deepEqual(original.body, s3.uploads[1].body);
  s3.faults.dropReply = true;
  const unknown = await post("delete", plan);
  assert.equal(unknown.items[0].code, "outcome_unknown");
  assert.equal(unknown.remoteDeleted, 0);
  assert.equal(deletes().length, first + 2);
  assert.equal(s3.objects.has(id), false);
  assert.deepEqual(await fs.readFile(localPath), PNG);
  assert.deepEqual((await list()).files[0].uploads, [receipt]);
  delete s3.faults.dropReply;
  // Restore only the mock for a separate partial-success scenario.
  s3.objects.set(id, original);
  const extra = await post("promote", {
    spaceId, relativePaths: [entry.relativePath], copyClipboard: false,
    target: { connectionId, bucket: ref.bucket, directory: "extra/" },
  });
  const other = (await list()).files[0].uploads.find(r => r.key === extra.items[0].key);
  const otherId = "/" + other.bucket + "/" + other.key;
  plan.items[0].remotes.unshift({
    connectionId, bucket: other.bucket, key: other.key, etag: other.etag, uploadId: other.uploadId,
  });
  s3.faults.reject = id;
  const partial = await post("delete", plan);
  assert.deepEqual(partial.items[0].remotes.map(r => r.code), ["deleted", "failed"]);
  assert.equal(partial.remoteDeleted, 1);
  assert.equal(s3.objects.has(otherId), false);
  assert.equal(s3.objects.get(id), original);
  assert.deepEqual(await fs.readFile(localPath), PNG);
  assert.deepEqual((await list()).files[0].uploads, [receipt]);
  assert.equal(deletes().length, first + 4);
  delete s3.faults.reject;
  plan.items[0].remotes.shift();
  const dualDelete=await post("delete",plan);
  assert.deepEqual(dualDelete.trashed,[entry.relativePath]);
  assert.equal(dualDelete.remoteDeleted,1);
  assert.equal(s3.objects.has(id),false);
  assert.equal(deletes().length,first+5);
  assert.deepEqual((await list()).files,[]);
  await assert.rejects(fs.access(localPath));

  // A successful conditional delete cannot authorize trashing a replacement.
  await fs.writeFile(localPath, PNG);
  const again = await post("promote", {
    spaceId, relativePaths: [entry.relativePath], copyClipboard: false,
    target: { connectionId, bucket: ref.bucket, directory: "race/" },
  });
  const pending = (await list()).files[0];
  const latest = pending.uploads.find(r => r.key === again.items[0].key);
  s3.faults.beforeDelete = () => writeFileSync(localPath, "replacement during DELETE");
  const raced = await post("delete", { spaceId, items: [{
    path: pending.relativePath, version: pending.version, fingerprint: pending.fingerprint,
    intent: "both", remotes: [{ connectionId, bucket: latest.bucket, key: latest.key,
      etag: latest.etag, uploadId: latest.uploadId }],
  }] });
  delete s3.faults.beforeDelete;
  assert.equal(raced.remoteDeleted, 1);
  assert.equal(raced.items[0].code, "local_changed");
  assert.equal(s3.objects.has("/" + latest.bucket + "/" + latest.key), false);
  assert.equal(await fs.readFile(localPath, "utf8"), "replacement during DELETE");
  assert.deepEqual((await list()).files[0].uploads, []);

  // Cloud-only partial success leaves the local item and its receipt untouched.
  await fs.writeFile(localPath, PNG);
  const cloudUpload = await post("promote", {
    spaceId, relativePaths: [entry.relativePath], copyClipboard: false,
    target: { connectionId, bucket: ref.bucket, directory: "cloud-only/" },
  });
  const cloudFile = (await list()).files[0];
  const cloudKey = cloudUpload.items[0].key;
  const cloudReceipt = cloudFile.uploads.find(r => r.key === cloudKey);
  const batch = await jsonRequest(baseUrl, "/api/buckets/" + ref.bucket + "/objects/delete", {
    method: "POST", headers: unlockedDesktopHeaders,
    body: { keys: [cloudKey, "absent.png"], versions: { [cloudKey]: cloudReceipt.etag, "absent.png": "v0" } },
  });
  assert.equal(batch.response.status, 200, batch.text);
  assert.deepEqual(batch.payload.deleted, [cloudKey]);
  assert.deepEqual(batch.payload.errors.map(e => e.key), ["absent.png"]);
  assert.equal(batch.payload.errors[0].code, "missing");
  assert.equal(batch.payload.errors[0].retryable, false);
  assert.deepEqual((await list()).files[0].uploads, cloudFile.uploads);
  assert.deepEqual(await fs.readFile(localPath), PNG);

  const bucketApi = "/api/buckets/" + ref.bucket;
  const uploadElement = "<Upload><Key>pic &amp; 1</Key><UploadId>a+/=</UploadId></Upload>";
  const listUploads = () => jsonRequest(baseUrl, bucketApi + "/multipart/uploads", {
    headers: unlockedDesktopHeaders,
  });
  s3.faults.pages = [
    "<ListMultipartUploadsResult>" + uploadElement +
      "<IsTruncated>true</IsTruncated><NextKeyMarker>pic &amp; 1</NextKeyMarker>" +
      "<NextUploadIdMarker>a+/=</NextUploadIdMarker></ListMultipartUploadsResult>",
    "<ListMultipartUploadsResult>" + uploadElement +
      "<Upload><Key>pic &amp; 1</Key><UploadId>b</UploadId></Upload>" +
      "<IsTruncated>false</IsTruncated></ListMultipartUploadsResult>",
  ];
  const pageRequests = () => s3.requests.filter(r => r.method === "GET" && r.url.includes("uploads="));
  const pages = await listUploads();
  assert.equal(pages.response.status, 200, pages.text);
  assert.deepEqual(pages.payload.uploads.map(u => u.uploadId), ["a+/=", "b"]);
  const markers = new URL(pageRequests().at(-1).url, "http://127.0.0.1").searchParams;
  assert.equal(markers.get("key-marker"), "pic & 1");
  assert.equal(markers.get("upload-id-marker"), "a+/=");
  s3.faults.repeatPage = true;
  const cyclic = await listUploads();
  assert.equal(cyclic.response.status, 502, cyclic.text);
  const priorPageCount = pageRequests().length;
  const abortPath = bucketApi + "/multipart/abort-all";
  const abort = await jsonRequest(baseUrl, abortPath, {
    method: "POST", headers: unlockedDesktopHeaders, body: [pages.payload.uploads[0]],
  });
  assert.equal(abort.payload.aborted, 1, abort.text);
  assert.equal(pageRequests().length, priorPageCount, "never scan for new multipart targets on confirmation");
  const abortedIds = deletes().filter(r => r.url.includes("uploadId="));
  assert.equal(abortedIds.length, 1);
  assert.equal(new URL(abortedIds[0].url, baseUrl).searchParams.get("uploadId"), "a+/=");
  delete s3.faults.pages;
  delete s3.faults.repeatPage;

  const laneKeys = Array.from({length: 24}, (_, i) => "batch-lane-" + i);
  for (const key of laneKeys) s3.objects.set("/" + ref.bucket + "/" + key, { body: PNG, etag: '"ok"' });
  const versions = Object.fromEntries(laneKeys.map(k => [k, "ok"]));
  versions[laneKeys[7]] = "stale";
  delete versions[laneKeys[16]];
  const pipelined = await jsonRequest(baseUrl, bucketApi + "/objects/delete", {
    method: "POST", headers: unlockedDesktopHeaders, body: { keys: [...laneKeys, laneKeys[1]], versions },
  });
  assert.equal(pipelined.response.status, 200, pipelined.text);
  assert.ok(s3.faults.maxHeads > 1 && s3.faults.maxHeads <= 8);
  assert.deepEqual(pipelined.payload.deleted, laneKeys.filter(k => versions[k] === "ok"));
  assert.deepEqual(pipelined.payload.errors.map(e => e.key), [laneKeys[7], laneKeys[16]]);
  assert.deepEqual(pipelined.payload.errors.map(e => e.code), ["remote_changed", "version_missing"]);
  assert.ok(pipelined.payload.errors.every(e => !e.retryable));
  const versionedDeletes = deletes().filter(r => r.url.includes("/batch-lane-"));
  assert.equal(versionedDeletes.length, 22);
  assert.ok(versionedDeletes.every(r => r.headers["if-match"] === '"ok"'));

  const archiveFetch = keys => fetch(baseUrl + bucketApi + "/archive?" +
    new URLSearchParams(keys.map(key => ["key", key])), { headers: unlockedDesktopHeaders });
  const archiveInput = randomBytes(2 * 1024 * 1024 + 19);
  s3.objects.set("/" + ref.bucket + "/docs/paper.txt:copy", { body: archiveInput, etag: '"doc"' });
  s3.objects.set("/" + ref.bucket + "/docs/icon.png", { body: PNG, etag: '"pic"' });
  const beforeZip = await currentB();
  const archiveResult = await archiveFetch(["docs/paper.txt:copy", "docs/icon.png", "docs/icon.png"]);
  assert.equal(archiveResult.status, 200);
  assert.equal(archiveResult.headers.get("content-type"), "application/zip");
  const zip = new Uint8Array(await archiveResult.arrayBuffer());
  assert.equal(zip.length, Number(archiveResult.headers.get("content-length")));
  const entries = unzipSync(zip);
  assert.deepEqual(Object.keys(entries), ["docs/paper.txt_copy", "docs/icon.png"]);
  assert.deepEqual(Buffer.from(entries["docs/paper.txt_copy"]), archiveInput);
  assert.deepEqual(Buffer.from(entries["docs/icon.png"]), PNG);
  assert.equal(await currentB(), beforeZip + 2, "charge each distinct object GET exactly once");
  s3.faults.largeArchive = "/" + ref.bucket + "/huge";
  s3.faults.missingArchive = "/" + ref.bucket + "/missing";
  assert.equal((await archiveFetch(["huge"])).status, 413);
  assert.equal((await archiveFetch(["docs/icon.png", "missing"])).status, 502);

  const saveDir = path.join(tempDir, "reverse-downloads");
  await fs.mkdir(path.join(saveDir, "docs"), { recursive: true });
  await fs.writeFile(path.join(saveDir, "docs/icon.png"), "local original");
  const downloads = await jsonRequest(baseUrl, bucketApi + "/download-to-folder", {
    method: "POST", headers: unlockedDesktopHeaders,
    body: { destinationDir: saveDir, items: [
      { key: "docs/icon.png", name: "docs/icon.png" },
      { key: "missing", name: "docs/missing.bin" },
      { key: "unsafe", name: "../unsafe" },
    ] },
  });
  assert.equal(downloads.response.status, 200, downloads.text);
  assert.deepEqual(downloads.payload.errors.map(item => item.code), ["download_failed", "invalid_name"]);
  const [fileResult] = downloads.payload.saved;
  assert.equal(fileResult.name, "icon-1.png");
  assert.equal(fileResult.relativePath, "docs/icon-1.png");
  assert.equal(fileResult.path, path.join(await fs.realpath(saveDir), fileResult.relativePath));
  assert.equal(fileResult.size, PNG.length);
  assert.deepEqual(await fs.readFile(fileResult.path), PNG);
  assert.equal(await fs.readFile(path.join(saveDir, "docs/icon.png"), "utf8"), "local original");
  assert.deepEqual((await fs.readdir(path.join(saveDir, "docs"))).sort(), ["icon-1.png", "icon.png"]);
  const reveal = body => jsonRequest(baseUrl, "/api/downloads/reveal", {
    method: "POST", headers: unlockedDesktopHeaders, body,
  });
  assert.equal(typeof fileResult.revealId, "string");
  assert.equal((await reveal({ id: "no-such-grant" })).response.status, 410);
  assert.equal((await reveal({ path: fileResult.path })).response.status, 422);
  // Never launch Finder in tests. A replacement must fail before invoking the native UI.
  await fs.writeFile(fileResult.path, "changed");
  assert.equal((await reveal({ id: fileResult.revealId })).response.status, 409);

  // Manual promotion preserves the original regardless of tray settings.
  const setQuick = settings => jsonRequest(baseUrl, "/api/quick-upload/config", {
    method: "PATCH", headers: unlockedDesktopHeaders, body: { ...config.payload.config, ...settings },
  });
  const disabled = await setQuick({ enabled: false, outputFormat: "jpeg", stripExif: true });
  assert.equal(disabled.response.status, 200, disabled.text);
  assert.equal(disabled.payload.config.enabled, false);
  const originalName = "Sample [2026].PNG";
  const originalBytes = await fs.readFile(path.join(ROOT, "extension/assets/128.png"));
  const originalPath = path.join(spaceRootPath, originalName);
  await fs.writeFile(originalPath, originalBytes);
  const thumbnailUrl = baseUrl + "/api/local/thumb?" + new URLSearchParams({
    spaceId, relativePath: originalName, size: "96",
  });
  const thumbs = await Promise.all(Array.from({ length: 8 }, async () => {
    const response = await fetch(thumbnailUrl, { headers: unlockedDesktopHeaders });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/webp");
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(8, 12).toString(), "WEBP");
    return { bytes, cache: response.headers.get("x-thumb-cache") };
  }));
  assert.equal(thumbs.filter(result => result.cache === "miss").length, 1);
  assert.equal(thumbs.filter(result => result.cache === "hit").length, 7);
  assert.ok(thumbs.every(result => result.bytes.equals(thumbs[0].bytes)));
  const cache = path.join(apiEnv.THUMB_CACHE_DIR, "linkr2-thumbnails");
  assert.equal((await fs.readdir(cache)).filter(file => file.endsWith(".thumb")).length, 1);
  assert.ok(!(await fs.readFile(path.join(cache, "index.json"), "utf8")).includes(originalName));
  const bookmark = path.join(cache, "bookmark.tmp");
  await fs.writeFile(bookmark, "keep");
  const cleared = await jsonRequest(baseUrl, "/api/cache/thumbnails", {
    method: "DELETE", headers: unlockedDesktopHeaders,
  });
  assert.equal(cleared.payload.removedCount, 1, cleared.text);
  assert.equal(await fs.readFile(bookmark, "utf8"), "keep");
  assert.equal(await fs.readFile(unrelatedIndex, "utf8"), "not a LinkR2 file");
  const getOriginal = async () => (await jsonRequest(baseUrl, "/api/local/list?spaceId=" + spaceId,
    { headers: unlockedDesktopHeaders })).payload.files.find(file => file.relativePath === originalName);
  const manualVersion = (await getOriginal()).version;
  const promoteManual = options => jsonRequest(baseUrl, "/api/local/promote", {
    method: "POST", headers: unlockedDesktopHeaders,
    body: {
      spaceId, relativePaths: [originalName], copyClipboard: false,
      target: { connectionId, bucket: ref.bucket, directory: "manual/" },
      expectedVersions: { [originalName]: manualVersion }, ...options,
    },
  });
  const uploadsBefore = s3.uploads.length;
  await fs.writeFile(path.join(spaceRootPath, "too-big.bin"), "");
  await fs.truncate(path.join(spaceRootPath, "too-big.bin"), 50 * 1024 * 1024 + 1);
  for (const invalid of [
    { expectedVersions: { [originalName]: "old-version" } },
    { publishWebp: true, trashLocalAfter: true },
    { trashLocalAfter: true, expectedVersions: {} },
    { publishWebp: true, relativePaths: [originalName, "broken.png"] },
    { relativePaths: Array(21).fill(originalName) },
    { relativePaths: [originalName, "too-big.bin"] },
  ]) {
    const rejected = await promoteManual(invalid);
    assert.equal(rejected.response.status, 400, rejected.text);
    assert.equal(s3.uploads.length, uploadsBefore, "invalid selection must fail before the first PUT");
  }
  const preserved = await promoteManual({});
  assert.equal(preserved.response.status, 200, preserved.text);
  assert.equal(preserved.payload.items[0].key, "manual/" + originalName);
  assert.equal(preserved.payload.copied, false);
  assert.equal(preserved.payload.clipboardText, "");
  assert.equal(s3.uploads.length, uploadsBefore + 1);
  assert.deepEqual(s3.uploads.at(-1).body, originalBytes);
  assert.equal(s3.uploads.at(-1).headers["content-type"], "image/png");
  const published = await promoteManual({ publishWebp: true });
  assert.equal(published.response.status, 200, published.text);
  assert.equal(published.payload.copied, false);
  assert.equal(published.payload.clipboardText, "");
  assert.match(published.payload.items[0].key, /^manual\/.*\.webp$/);
  assert.equal(s3.uploads.at(-1).headers["content-type"], "image/webp");
  assert.equal(s3.uploads.at(-1).body.subarray(8, 12).toString(), "WEBP");
  assert.deepEqual(await fs.readFile(originalPath), originalBytes);
  const manualReceipts = (await getOriginal()).uploads;
  assert.equal(manualReceipts.find(r => r.key === published.payload.items[0].key).processed, true);
  assert.ok(!manualReceipts.find(r => r.key === preserved.payload.items[0].key).processed);
  const second = await promoteManual({});
  assert.equal(second.payload.items[0].key, "manual/Sample [2026]-1.PNG");
  assert.equal((await setQuick({})).response.status, 200);

  // 1 GB at a 90% stop, 0.8 GB observed. Sizes are HEAD metadata only.
  const prefix = "/" + ref.bucket + "/";
  const fixture = (name, size) => s3.objects.set(prefix + name, {
    body: Buffer.alloc(0), size, etag: '"' + name + '"',
  });
  s3.faults.storage = 800_000_000;
  fixture("large", 500_000_000);
  fixture("overwrite", 460_000_000);
  fixture("small", 35_000_000);
  fixture("race", 55_000_000);
  assert.equal((await accountUpdate({quota: { storageGB: 1 }})).response.status, 200);
  const copy = (sourceKey, destinationKey, extra = {}) =>
    jsonRequest(baseUrl, "/api/buckets/" + ref.bucket + "/object/copy", {
      method: "POST", headers: unlockedDesktopHeaders, body: { sourceKey, destinationKey, ...extra },
    });
  const largeCopy = await copy("large", "new", { size: 1 });
  assert.equal(largeCopy.response.status, 403, largeCopy.text);
  assert.equal(s3.objects.has(prefix + "new"), false);
  s3.faults.beforeCopy = () => { s3.objects.get(prefix + "race").etag = '"replaced"'; };
  const changed = await copy("race", "temp");
  assert.equal(changed.response.status, 409, changed.text);
  assert.equal(s3.objects.has(prefix + "temp"), false);
  delete s3.faults.beforeCopy;
  const overwrite = await copy("large", "overwrite");
  assert.equal(overwrite.response.status, 200, overwrite.text);
  assert.equal(s3.objects.get(prefix + "overwrite").size, 500_000_000);
  const attempts = await Promise.all([copy("small", "first"), copy("small", "second")]);
  assert.deepEqual(attempts.map(result => result.response.status).sort(), [200, 403]);
  const partialCopy = await jsonRequest(baseUrl, "/api/buckets/" + ref.bucket + "/objects/copy", {
    method: "POST", headers: unlockedDesktopHeaders,
    body: { items: [
      { sourceKey: "large", destinationKey: "full" },
      { sourceKey: "small", destinationKey: "overwrite" },
    ] },
  });
  assert.equal(partialCopy.response.status, 200, partialCopy.text);
  assert.deepEqual(partialCopy.payload.items.map(item => item.status), ["copy_failed", "copied"]);
  assert.equal(s3.objects.has(prefix + "full"), false);
  assert.equal(s3.objects.get(prefix + "overwrite").size, 35_000_000);
  assert.ok(s3.objects.has(prefix + "large"));

  // Unlinking local space removes it from LinkR2 config WITHOUT deleting disk directory
  const unlinked = await jsonRequest(
    baseUrl,
    `/api/local/spaces/${encodeURIComponent(spaceId)}`,
    { method: "DELETE", headers: unlockedDesktopHeaders },
  );
  assert.equal(unlinked.response.status, 200, unlinked.text);
  await fs.access(spaceRootPath);
});
