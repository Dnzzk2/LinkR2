import { randomBytes } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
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
const EXTENSION_DIR = path.join(ROOT, "extension");
const API_BINARY =
  process.env.R2LAB_API_BIN ||
  path.join(ROOT, "src-tauri/target/debug/r2lab-api");
const PNG_128 = await fs.readFile(path.join(EXTENSION_DIR, "assets/128.png"));
const PNG_256 = await fs.readFile(
  path.join(ROOT, "src-tauri/icons/128x128@2x.png"),
);
const PNG_32 = await fs.readFile(path.join(EXTENSION_DIR, "assets/32.png"));
const EXTENSION_ID = extensionIdForPath(EXTENSION_DIR);

function extensionIdForPath(directory) {
  const hash = crypto
    .createHash("sha256")
    .update(directory)
    .digest("hex")
    .slice(0, 32);
  return [...hash]
    .map((character) => String.fromCharCode(97 + parseInt(character, 16)))
    .join("");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  check,
  { timeout = 10_000, interval = 100, label = "condition" } = {},
) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      const value = await check();
      if (value) return value;
    } catch (cause) {
      lastError = cause;
    }
    await sleep(interval);
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`,
  );
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function findChromeBinary() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const candidates = [
    "/tmp/chrome-for-testing",
    path.join(os.homedir(), ".cache/puppeteer"),
    "/Applications",
  ];
  const names = new Set(["Google Chrome for Testing", "Chromium", "chrome"]);
  async function walk(directory, depth) {
    if (depth > 7) return null;
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isFile() && names.has(entry.name)) return full;
      if (entry.isDirectory() && entry.name !== "node_modules") {
        const found = await walk(full, depth + 1);
        if (found) return found;
      }
    }
    return null;
  }
  for (const candidate of candidates) {
    const found = await walk(candidate, 0);
    if (found) return found;
  }
  throw new Error(
    "Chrome for Testing / Chromium not found. Set CHROME_BIN or install with: npx @puppeteer/browsers install chrome@stable --path /tmp/chrome-for-testing",
  );
}

function createCdp(wsUrl) {
  const socket = new WebSocket(wsUrl);
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  const exceptions = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (!waiter) return;
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
      return;
    }
    if (message.method === "Runtime.exceptionThrown") {
      exceptions.push(
        message.params?.exceptionDetails?.exception?.description ||
          message.params?.exceptionDetails?.text ||
          "Uncaught exception",
      );
    }
  });
  const api = {
    exceptions,
    async send(method, params = {}) {
      await ready;
      const id = ++nextId;
      const response = new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
      });
      socket.send(JSON.stringify({ id, method, params }));
      return response;
    },
    close() {
      socket.close();
    },
  };
  return api;
}

async function openTarget(debugPort, url) {
  const response = await fetch(
    `http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`,
    { method: "PUT" },
  );
  if (!response.ok) {
    throw new Error(`Could not open ${url}: HTTP ${response.status}`);
  }
  const target = await response.json();
  const cdp = createCdp(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  return cdp;
}

async function listTargets(debugPort) {
  const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  return response.json();
}

async function evaluate(cdp, expression) {
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        "Runtime.evaluate failed",
    );
  }
  return result.result.value;
}

async function waitForPage(cdp) {
  await waitFor(
    async () => (await evaluate(cdp, "document.readyState")) === "complete",
    {
      label: "page load",
    },
  );
}

async function startFakeS3() {
  const uploads = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      if (request.method === "HEAD") {
        response.writeHead(404, { "content-type": "application/xml" });
        response.end();
        return;
      }
      if (request.method === "GET") {
        const parsed = new URL(request.url, "http://127.0.0.1");
        if (parsed.pathname === "/" || parsed.pathname === "") {
          response.writeHead(200, { "content-type": "application/xml" });
          response.end(`<?xml version="1.0" encoding="UTF-8"?>
<ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Buckets>
    <Bucket><Name>capture-bucket</Name><CreationDate>2026-01-01T00:00:00.000Z</CreationDate></Bucket>
    <Bucket><Name>mem-bucket</Name><CreationDate>2026-01-01T00:00:00.000Z</CreationDate></Bucket>
  </Buckets>
</ListAllMyBucketsResult>`);
          return;
        }
        response.writeHead(200, { "content-type": "application/xml" });
        response.end(`<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Name>capture-bucket</Name>
  <KeyCount>0</KeyCount>
  <IsTruncated>false</IsTruncated>
</ListBucketResult>`);
        return;
      }
      if (request.method === "PUT") {
        uploads.push({ url: request.url, headers: request.headers, body });
        response.writeHead(200, {
          "content-type": "application/xml",
          ETag: '"browser-smoke-etag"',
        });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "application/xml" });
      response.end();
    });
  });
  const port = await listen(server);
  return { server, port, uploads };
}

async function startPageServer() {
  const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <title>人物参考页面</title>
    <style>
      body { margin: 24px; font-family: sans-serif; }
      img { display: block; margin: 12px 0; }
    </style>
  </head>
  <body>
    <h1>人物参考页面</h1>
    <div style="display:flex; flex-wrap:wrap; gap:12px; align-items:flex-start;">
      <img id="portrait-img" src="/img/portrait.png" alt="人物头像" width="240" height="180" style="margin:0; border-radius:14px;">
      <div style="position:relative; display:inline-block; width:240px; height:180px;">
        <img src="/img/thumb.png" data-original="/img/portrait-hd.png" alt="高清参考" width="240" height="180" style="margin:0;">
        <button type="button" style="position:absolute; right:10px; bottom:10px; width:36px; height:36px; border:0; border-radius:999px; background:#fff;">★</button>
      </div>
      <img src="/img/tiny.png" alt="小图标" width="32" height="32" style="margin:0;">
      <div id="x-photo-card" data-testid="tweetPhoto" style="position:relative; display:inline-block; width:220px; height:160px; overflow:hidden; border-radius:16px;">
        <div style="position:absolute; inset:0; background-image:url('/img/portrait.png'); background-size:cover; background-position:center;"></div>
        <img id="x-photo-img" src="/img/portrait.png" alt="X 帖子图片" width="220" height="160" style="position:absolute; inset:0; margin:0; opacity:0;">
      </div>
      <div id="css-bg-card" aria-label="背景图卡片" style="display:inline-block; width:200px; height:140px; background-image:url('/img/portrait.png'); background-size:cover; background-repeat:no-repeat;"></div>
      <div id="lazy-hover-card" style="position:relative; display:inline-block; width:200px; height:140px;">
        <img id="lazy-hover-img" src="/img/portrait.png" alt="懒加载悬停卡" width="200" height="140" style="margin:0;">
      </div>
      <div id="autoplay-card" style="position:relative; display:inline-block; width:200px; height:140px; overflow:hidden;">
        <img id="autoplay-cover-img" src="/img/portrait.png" alt="自动播放封面" width="200" height="140" style="margin:0; display:block;">
        <video id="autoplay-preview-video" width="200" height="140" muted playsinline style="display:none; position:absolute; inset:0; width:100%; height:100%;"></video>
      </div>
      <div id="dy-swiper-card" style="position:relative; display:inline-block; width:240px; height:160px; overflow:hidden; background:#111;">
        <img src="/img/portrait.png" alt="" width="240" height="160" style="position:absolute; inset:0; margin:0; filter:blur(60px); opacity:0.8; pointer-events:none;">
        <img src="/img/portrait.png" alt="" width="120" height="160" style="position:absolute; left:900px; top:0; margin:0; pointer-events:none;">
        <img src="/img/portrait.png" alt="" width="120" height="160" style="position:absolute; left:1200px; top:0; margin:0; pointer-events:none;">
        <img src="/img/portrait.png" alt="" width="120" height="160" style="position:absolute; left:1500px; top:0; margin:0; pointer-events:none;">
        <img src="/img/portrait.png" alt="" width="120" height="160" style="position:absolute; left:1800px; top:0; margin:0; pointer-events:none;">
        <img src="/img/portrait.png" alt="" width="120" height="160" style="position:absolute; left:2100px; top:0; margin:0; pointer-events:none;">
        <img src="/img/portrait.png" alt="" width="120" height="160" style="position:absolute; left:2400px; top:0; margin:0; pointer-events:none;">
        <img src="/img/portrait.png" alt="" width="120" height="160" style="position:absolute; left:2700px; top:0; margin:0; pointer-events:none;">
        <img src="/img/portrait.png" alt="" width="120" height="160" style="position:absolute; left:3000px; top:0; margin:0; pointer-events:none;">
        <img id="dy-sharp-slide" src="/img/portrait-hd.png" alt="抖音图文轮播图" width="120" height="160" style="position:absolute; left:60px; top:0; margin:0; pointer-events:none;">
        <button id="dy-slide-overlay-btn" type="button" style="position:absolute; inset:0; width:100%; height:100%; background:transparent; border:0; z-index:2;"></button>
      </div>
    </div>
    <div style="display:flex; gap:12px; align-items:flex-start; margin-top:12px;">
      <video id="sample-video" width="240" height="160" muted playsinline></video>
      <div id="custom-player" class="video-js" style="position:relative; width:260px; height:160px; background:#000;">
        <img id="player-blur-bg" src="/img/portrait.png" alt="模糊背景" width="260" height="160" style="position:absolute; inset:0; margin:0; filter:blur(40px); opacity:0.8;">
        <video id="bar-video" width="260" height="160" muted playsinline style="position:relative; width:100%; height:100%; display:block;"></video>
        <div class="vjs-control-bar" style="position:absolute; left:0; right:0; bottom:0; height:34px; display:flex; align-items:center; justify-content:flex-end; gap:6px; background:rgba(0,0,0,0.65); padding:0 8px;">
          <button type="button" class="vjs-mute-control" style="width:26px; height:26px;">M</button>
          <button type="button" class="vjs-fullscreen-control" style="width:26px; height:26px;">F</button>
        </div>
      </div>
      <div id="heuristic-player" style="position:relative; width:240px; height:160px; background:#111;">
        <video id="heuristic-video" width="240" height="160" muted playsinline style="width:100%; height:100%; display:block;"></video>
        <div class="my-bottom-controls" style="position:absolute; left:0; right:0; bottom:0; height:34px; display:flex; align-items:center; justify-content:space-between; background:rgba(0,0,0,0.65); padding:0 8px;">
          <button type="button" style="width:24px; height:24px;">P</button>
          <button type="button" style="width:24px; height:24px;">S</button>
          <button type="button" style="width:24px; height:24px;">F</button>
        </div>
      </div>
      <video id="native-controls-video" width="220" height="160" muted playsinline controls></video>
    </div>
    <div id="test-lightbox" role="dialog" aria-modal="true" style="display:none; position:fixed; inset:0; z-index:9999; background:rgba(0,0,0,0.82); align-items:center; justify-content:center;">
      <img id="lightbox-img" src="/img/portrait-hd.png" alt="灯箱大图" width="420" height="300" style="margin:0;">
    </div>
    <div id="opaque-popover" style="display:none; position:fixed; left:140px; top:60px; width:260px; height:240px; z-index:5000; background:#252632; color:#fff; border-radius:12px; padding:16px; box-sizing:border-box;">
      <div>浮层个人卡片</div>
    </div>
    <script>
      (() => {
        const lazyCard = document.getElementById("lazy-hover-card");
        lazyCard.addEventListener("mouseover", () => {
          if (lazyCard.querySelector(".lazy-site-btn")) return;
          setTimeout(() => {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "lazy-site-btn";
            b.textContent = "↑";
            b.style.cssText = "position:absolute; right:8px; bottom:8px; width:34px; height:34px; border:0; border-radius:999px; background:#fff;";
            lazyCard.appendChild(b);
          }, 25);
        });
      })();
      (() => {
        const c = document.createElement("canvas");
        c.width = 240;
        c.height = 160;
        const ctx = c.getContext("2d");
        const grad = ctx.createLinearGradient(0, 0, 240, 160);
        grad.addColorStop(0, "#257cf5");
        grad.addColorStop(1, "#0c0d10");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 240, 160);
        const videoIds = ["sample-video", "bar-video", "heuristic-video", "native-controls-video"];
        if (typeof c.captureStream === "function") {
          Promise.all(videoIds.map((id) => {
            const v = document.getElementById(id);
            v.srcObject = c.captureStream(1);
            return v.play().then(() => new Promise((r) => setTimeout(() => { v.pause(); r(); }, 120))).catch(() => {});
          })).then(() => {
            window.__sampleVideoReady = true;
          });
        }
      })();
    </script>
  </body>
</html>`;
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    if (pathname === "/page.html") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (pathname === "/img/missing.png") {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("missing");
      return;
    }
    const body =
      pathname === "/img/tiny.png"
        ? PNG_32
        : pathname === "/img/portrait-hd.png"
          ? PNG_256
          : pathname === "/img/portrait.png" || pathname === "/img/thumb.png"
            ? PNG_128
            : null;
    if (!body) {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
      return;
    }
    response.writeHead(200, {
      "content-type": "image/png",
      "content-length": body.length,
      "cache-control": "no-store",
    });
    response.end(body);
  });
  const port = await listen(server);
  return { server, port };
}

async function startApi(env) {
  const child = spawn(API_BINARY, [], {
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
      reject(new Error(`LinkR2 API did not start. stderr: ${stderr}`));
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

test("unpacked extension captures hovered image and updates popup", async (t) => {
  let binaryExists = true;
  try {
    await fs.access(API_BINARY);
  } catch {
    binaryExists = false;
  }
  assert.ok(
    binaryExists,
    `Build the API first: cargo build --offline --manifest-path src-tauri/Cargo.toml --bin r2lab-api`,
  );
  const chromeBinary = await findChromeBinary();
  const tempDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "linkr2-chrome-e2e-"),
  );
  const profileDir = path.join(tempDir, "profile");
  const s3 = await startFakeS3();
  const pageServer = await startPageServer();
  const apiEnv = {
    ...process.env,
    VAULT_PATH: path.join(tempDir, "vault.json"),
    R2LAB_DESKTOP_TOKEN: randomBytes(32).toString("hex"),
    ACTIVITY_PATH: path.join(tempDir, "activity.jsonl"),
    LEDGER_PATH: path.join(tempDir, "usage-ledger.json"),
    THUMB_CACHE_DIR: path.join(tempDir, "thumbnails"),
    R2LAB_ENV_FILE: path.join(tempDir, "no-env-file"),
    SESSION_SECRET: "browser-smoke-session-secret",
    COOKIE_SECURE: "0",
    R2_ENDPOINT: `http://127.0.0.1:${s3.port}`,
    R2_ACCESS_KEY_ID: "browser-smoke-access",
    R2_SECRET_ACCESS_KEY: "browser-smoke-secret",
    R2_ACCOUNT_ID: "browser-smoke-account",
    R2_REGION: "auto",
  };
  const api = await startApi(apiEnv);
  const apiBase = `http://127.0.0.1:${api.port}`;
  const desktopHeaders = { origin: apiBase, "x-linkr2-desktop-token": apiEnv.R2LAB_DESKTOP_TOKEN };
  const setup = await jsonRequest(apiBase, "/api/vault/setup", {
    method: "POST",
    headers: desktopHeaders,
    body: { password: "browser-smoke-password" },
  });
  assert.equal(setup.response.status, 200, setup.text);
  const sessionCookie = (
    setup.response.headers.getSetCookie?.()[0] ||
    setup.response.headers.get("set-cookie") ||
    ""
  ).split(";")[0];
  const desktopSessionHeaders = { ...desktopHeaders, cookie: sessionCookie };
  const connectionId = setup.payload.connections[0].id;
  const config = await jsonRequest(apiBase, "/api/quick-upload/config", {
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
  const fontSync = await jsonRequest(apiBase, "/api/desktop/fonts", {
    method: "PUT",
    headers: desktopSessionHeaders,
    body: { ui: "plex", mono: "plex" },
  });
  assert.equal(fontSync.response.status, 200, fontSync.text);
  const pair = await jsonRequest(apiBase, "/api/quick-upload/pair", {
    method: "POST",
    headers: desktopSessionHeaders,
  });
  assert.equal(pair.response.status, 200, pair.text);
  const pairingCode = pair.payload.code;

  const debugPort = await new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
  const chrome = spawn(
    chromeBinary,
    [
      "--headless=new",
      "--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1",
      "--disable-gpu",
      "--disable-crash-reporter",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let chromeStderr = "";
  chrome.stderr.on("data", (chunk) => {
    chromeStderr += chunk;
  });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    chrome.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => chrome.once("exit", resolve)),
      sleep(2000),
    ]);
    if (chrome.exitCode === null) chrome.kill("SIGKILL");
    api.child.kill("SIGTERM");
    await new Promise((resolve) => {
      if (api.child.exitCode !== null) resolve();
      else api.child.once("exit", resolve);
    });
    await new Promise((resolve) => s3.server.close(resolve));
    await new Promise((resolve) => pageServer.server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  await waitFor(
    async () => {
      try {
        const response = await fetch(
          `http://127.0.0.1:${debugPort}/json/version`,
        );
        return response.ok;
      } catch {
        return false;
      }
    },
    {
      timeout: 15_000,
      label: `Chrome DevTools (stderr: ${chromeStderr.slice(-1000)})`,
    },
  );

  const popup = await openTarget(
    debugPort,
    `chrome-extension://${EXTENSION_ID}/popup/popup.html`,
  );
  clients.push(popup);
  await waitForPage(popup);
  const initial = await evaluate(
    popup,
    `({
      status: document.getElementById("status-text")?.textContent,
      pairCardHidden: document.getElementById("pair-card")?.hidden,
      pairedCardHidden: document.getElementById("paired-card")?.hidden,
      shotActionsHidden: document.getElementById("shot-actions")?.hidden,
      hasRecentSection: Boolean(document.getElementById("recent-section")),
      logo: (() => {
        const box = document.querySelector(".brand-logo").getBoundingClientRect();
        return { width: box.width, height: box.height };
      })(),
      wordmark: document.querySelector(".wordmark")?.textContent,
      codeFont: getComputedStyle(document.querySelector(".code-input")).fontFamily,
      wordmarkFont: getComputedStyle(document.querySelector(".wordmark")).fontFamily
    })`,
  );
  assert.equal(initial.status, "未连接", JSON.stringify(initial));
  assert.equal(initial.pairCardHidden, false);
  assert.equal(initial.pairedCardHidden, true);
  assert.equal(initial.shotActionsHidden, true);
  assert.equal(initial.hasRecentSection, false);
  assert.deepEqual(initial.logo, { width: 22, height: 22 });
  assert.equal(initial.wordmark, "LinkR2");
  assert.match(initial.codeFont, /^ui-monospace, ["']?SF Mono/);
  assert.match(initial.wordmarkFont, /LinkR2 Instrument Sans/);
  await popup.send("Emulation.setDeviceMetricsOverride", {
    width: 300,
    height: 300,
    deviceScaleFactor: 2,
    mobile: false,
  });
  assert.equal(
    await evaluate(
      popup,
      "document.documentElement.scrollWidth <= window.innerWidth",
    ),
    true,
    "popup should not overflow horizontally",
  );
  const popupScreenshot = await popup.send("Page.captureScreenshot", {
    format: "png",
  });
  await fs.writeFile(
    "/tmp/linkr2-capture-popup.png",
    Buffer.from(popupScreenshot.data, "base64"),
  );

  const pageUrl = `http://127.0.0.1:${pageServer.port}/page.html`;
  const testPage = await openTarget(debugPort, pageUrl);
  clients.push(testPage);
  await waitForPage(testPage);
  await waitFor(
    async () =>
      await evaluate(
        testPage,
        `document.images.length >= 5 &&
         document.images[0].complete &&
         document.images[0].naturalWidth === 128`,
      ),
    { label: "test page images" },
  );
  await testPage.send("Page.bringToFront");
  await testPage.send("Emulation.setDeviceMetricsOverride", {
    width: 1120,
    height: 760,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const hover = async (alt, { altKey = false } = {}) => {
    await evaluate(
      testPage,
      `(() => {
        const img = Array.from(document.images).find((item) => item.alt === ${JSON.stringify(alt)});
        const r = img.getBoundingClientRect();
        img.dispatchEvent(new MouseEvent("mouseover", {
          bubbles: true,
          composed: true,
          altKey: ${Boolean(altKey)},
          clientX: Math.round(r.left + r.width / 2),
          clientY: Math.round(r.top + r.height / 2),
          view: window
        }));
        return true;
      })()`,
    );
    await sleep(80);
  };
  const releaseAlt = async () => {
    await evaluate(
      testPage,
      `document.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", altKey: false, bubbles: true })); true`,
    );
    await sleep(60);
  };
  const overlayState = () =>
    evaluate(
      testPage,
      `(() => {
        const root = document.getElementById("linkr2-capture-root")?.shadowRoot;
        const reticle = root?.querySelector(".l2-reticle");
        const tag = root?.querySelector(".l2-cursor-tag");
        const box = reticle?.getBoundingClientRect();
        return {
          hasLegacySaveBtn: Boolean(root?.querySelector(".l2-save")),
          rootCount: document.querySelectorAll("#linkr2-capture-root").length,
          show: reticle?.dataset.show,
          kind: reticle?.dataset.kind,
          mediaKind: reticle?.dataset.mediaKind,
          alt: reticle?.dataset.alt,
          borderRadius: reticle?.style.borderRadius,
          tagShow: tag?.dataset.show,
          tagKind: tag?.dataset.kind,
          tagAction: root?.querySelector(".l2-tag-action")?.textContent,
          tagDest: root?.querySelector(".l2-tag-dest")?.textContent,
          tagLogo: root?.querySelector(".l2-tag-logo")?.src,
          rect: box ? {
            left: Math.round(box.left),
            top: Math.round(box.top),
            width: Math.round(box.width),
            height: Math.round(box.height)
          } : null
        };
      })()`,
    );

  await hover("人物头像", { altKey: true });
  assert.equal(
    (await overlayState()).show,
    "false",
    "unpaired pages should not show focus reticle even when holding Option",
  );
  await releaseAlt();

  await evaluate(
    popup,
    `(() => {
      const input = document.getElementById("pair-code");
      input.value = ${JSON.stringify(pairingCode)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("pair-form").requestSubmit();
      return true;
    })()`,
  );
  await waitFor(
    async () =>
      (await evaluate(
        popup,
        `document.getElementById("status-text").textContent`,
      )) === "已连接",
    { timeout: 12_000, label: "popup pairing" },
  ).catch(async (error) => {
    console.error(
      "Popup after failed pairing:",
      await evaluate(popup, "document.body.innerText"),
    );
    throw error;
  });
  assert.equal(
    await evaluate(
      popup,
      `document.getElementById("target-label").textContent`,
    ),
    "capture-bucket / capture-test",
  );
  // First-time font sync consent modal must appear and wait for explicit consent!
  await waitFor(
    async () =>
      await evaluate(
        popup,
        `!document.getElementById("font-consent-modal").hidden`,
      ),
    { timeout: 5_000, label: "first-time font consent dialog" },
  );
  const beforeConsent = await evaluate(
    popup,
    `({
      desc: document.getElementById("font-consent-desc").textContent,
      popupFamily: getComputedStyle(document.body).fontFamily,
      monoFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono").trim(),
      popupFontVar: document.documentElement.style.getPropertyValue("--font")
    })`,
  );
  assert.match(beforeConsent.desc, /IBM Plex/);
  assert.match(beforeConsent.popupFamily, /SF Pro/);
  assert.doesNotMatch(beforeConsent.popupFamily, /IBM Plex Sans/);
  assert.match(beforeConsent.monoFamily, /^ui-monospace, ["']?SF Mono/);
  const overlayFonts = await evaluate(
    testPage,
    `(() => {
      const style = getComputedStyle(document.getElementById("linkr2-capture-root"));
      return {
        ui: style.getPropertyValue("--l2-font"),
        mono: style.getPropertyValue("--l2-mono").trim(),
      };
    })()`,
  );
  assert.match(overlayFonts.ui, /SF Pro/);
  assert.doesNotMatch(overlayFonts.ui, /IBM Plex Sans/);
  assert.match(overlayFonts.mono, /^ui-monospace, ["']?SF Mono/);
  assert.equal(
    beforeConsent.popupFontVar,
    "",
    "fonts must NOT apply before user agrees",
  );
  await popup.send("Page.bringToFront");
  await sleep(180);
  const consentShot = await popup.send("Page.captureScreenshot", {
    format: "png",
  });
  await fs.writeFile(
    "/tmp/linkr2-capture-font-consent.png",
    Buffer.from(consentShot.data, "base64"),
  );
  // Agree to font sync -> popup AND open webpage overlays both sync immediately
  await evaluate(popup, `document.getElementById("font-agree-btn").click(); true`);
  await waitFor(
    async () =>
      await evaluate(
        popup,
        `document.getElementById("font-consent-modal").hidden &&
         document.documentElement.style.getPropertyValue("--font").includes("LinkR2 IBM Plex Sans") &&
         document.documentElement.style.getPropertyValue("--mono").includes("LinkR2 IBM Plex Mono")`,
      ),
    { timeout: 5_000, label: "popup synced desktop font after consent" },
  );
  await waitFor(
    async () =>
      await evaluate(
        testPage,
        `document.getElementById("linkr2-capture-root").style.getPropertyValue("--l2-sync-ui-font").includes("LinkR2 IBM Plex Sans") &&
         document.getElementById("linkr2-capture-root").style.getPropertyValue("--l2-sync-mono-font").includes("LinkR2 IBM Plex Mono")`,
      ),
    { timeout: 5_000, label: "content overlay synced desktop font after consent" },
  );
  const loadedFonts = await evaluate(
    popup,
    `(async () => {
      const families = [
        "LinkR2 Instrument Sans",
        "LinkR2 IBM Plex Sans",
        "LinkR2 IBM Plex Mono",
        "LinkR2 UI SC",
      ];
      await Promise.all([
        document.fonts.load('600 14.5px "LinkR2 Instrument Sans"', "LinkR2"),
        document.fonts.load('500 13px "LinkR2 IBM Plex Sans"', "LinkR2"),
        document.fonts.load('400 12px "LinkR2 IBM Plex Mono"', "LinkR2"),
        document.fonts.load('500 12px "LinkR2 IBM Plex Mono"', "LinkR2"),
        document.fonts.load('400 13px "LinkR2 UI SC"', "素材"),
        document.fonts.load('500 13px "LinkR2 UI SC"', "素材"),
        document.fonts.load('600 13px "LinkR2 UI SC"', "素材"),
      ]);
      return Array.from(document.fonts)
        .filter((face) => families.includes(face.family.replaceAll('"', "")))
        .map((face) => \`\${face.family.replaceAll('"', "")}|\${face.weight}|\${face.status}\`)
        .sort();
    })()`,
  );
  assert.deepEqual(loadedFonts, [
    "LinkR2 IBM Plex Mono|400|loaded",
    "LinkR2 IBM Plex Mono|500|loaded",
    "LinkR2 IBM Plex Sans|100 700|loaded",
    "LinkR2 Instrument Sans|400 700|loaded",
    "LinkR2 UI SC|400|loaded",
    "LinkR2 UI SC|500|loaded",
    "LinkR2 UI SC|600|loaded",
  ]);
  const workerTarget = await waitFor(
    async () => {
      const targets = await listTargets(debugPort);
      return targets.find(
        (target) =>
          target.type === "service_worker" &&
          target.url.includes(`chrome-extension://${EXTENSION_ID}/`),
      );
    },
    { label: "extension service worker" },
  );
  const worker = createCdp(workerTarget.webSocketDebuggerUrl);
  clients.push(worker);
  await worker.send("Runtime.enable");
  const menuState = await evaluate(
    worker,
    `new Promise((resolve) => {
      chrome.contextMenus.update("linkr2-capture-image", {}, () => {
        resolve(chrome.runtime.lastError ? chrome.runtime.lastError.message : "ok");
      });
    })`,
  );
  assert.equal(
    menuState,
    "ok",
    "image context menu should exist after pairing",
  );

  // Zero-intrusion default: normal hovering over images shows NO floating button or reticle!
  await hover("人物头像");
  const quietHover = await overlayState();
  assert.equal(quietHover.hasLegacySaveBtn, false, "legacy floating corner button must not exist");
  assert.equal(quietHover.rootCount, 1);
  assert.equal(quietHover.show, "false", "normal hover must stay completely quiet");
  assert.equal(quietHover.tagShow, "false");

  // Pressing Option/Alt while cursor rests over 人物头像 immediately locks the concentric focus reticle!
  await evaluate(
    testPage,
    `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true, bubbles: true })); true`,
  );
  await waitFor(
    async () => (await overlayState()).show === "true",
    { timeout: 3_000, label: "Option/Alt focus reticle on portrait" },
  );
  await sleep(260);
  const reticleOnPortrait = await overlayState();
  assert.equal(reticleOnPortrait.kind, "r2");
  assert.equal(reticleOnPortrait.mediaKind, "img");
  assert.equal(reticleOnPortrait.alt, "人物头像");
  assert.equal(reticleOnPortrait.borderRadius, "16px");
  assert.equal(reticleOnPortrait.tagShow, "true");
  assert.equal(reticleOnPortrait.tagAction, "右键");
  assert.equal(reticleOnPortrait.tagDest, "capture-bucket");
  assert.match(reticleOnPortrait.tagLogo || "", /assets\/linkr2-icon\.svg$/);
  // Reticle hugs portrait-img (240x180) with a 2px breathing gap -> 244x184
  assert.equal(reticleOnPortrait.rect.width, 244);
  assert.equal(reticleOnPortrait.rect.height, 184);

  const overlayScreenshot = await testPage.send("Page.captureScreenshot", {
    format: "png",
  });
  await fs.writeFile(
    "/tmp/linkr2-capture-overlay.png",
    Buffer.from(overlayScreenshot.data, "base64"),
  );

  // Sweeping onto a tiny icon hides reticle cleanly
  await hover("小图标", { altKey: true });
  await waitFor(async () => (await overlayState()).show === "false", {
    timeout: 3_000,
    label: "tiny image hides reticle",
  });

  // Normal right-click (without Option/Alt) is NEVER intercepted
  await releaseAlt();
  const normalRightClickPrevented = await evaluate(
    testPage,
    `(() => {
      const img = document.getElementById("portrait-img");
      const r = img.getBoundingClientRect();
      const ev = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        altKey: false,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      });
      img.dispatchEvent(ev);
      return ev.defaultPrevented;
    })()`,
  );
  assert.equal(
    normalRightClickPrevented,
    false,
    "plain right-click must NOT be intercepted",
  );

  // Option + Right-Click immediately suppresses native menu, plays micro-feedback, and uploads!
  await hover("人物头像", { altKey: true });
  await waitFor(async () => (await overlayState()).show === "true", {
    label: "reticle locked before Option+Right-Click",
  });
  const altRightClickPrevented = await evaluate(
    testPage,
    `(() => {
      const img = document.getElementById("portrait-img");
      const r = img.getBoundingClientRect();
      const ev = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      });
      img.dispatchEvent(ev);
      return ev.defaultPrevented;
    })()`,
  );
  assert.equal(
    altRightClickPrevented,
    true,
    "Option + Right-Click on an image must suppress the browser context menu",
  );
  await releaseAlt();
  await waitFor(() => s3.uploads.length === 1, {
    timeout: 12_000,
    label: "Option + Right-Click upload",
  });
  await waitFor(
    async () =>
      (
        await evaluate(
          testPage,
          `document.getElementById("linkr2-capture-root").shadowRoot.querySelector(".l2-toast-text").textContent`,
        )
      ).includes("已上传到 LinkR2"),
    { timeout: 5_000, label: "success toast" },
  );
  assert.equal(s3.uploads[0].headers["content-type"], "image/png");
  assert.deepEqual(s3.uploads[0].body, PNG_128);
  assert.match(s3.uploads[0].url, /capture-test/);

  // Verify popup displays minimal flat UI (no hover-policy controls, no Recent Captures)
  await popup.send("Page.bringToFront");
  const pairedPopupState = await evaluate(
    popup,
    `({
      shotActionsVisible: !document.getElementById("shot-actions").hidden,
      hasRecentSection: Boolean(document.getElementById("recent-section")),
      hasHoverPolicy: Boolean(document.getElementById("hover-policy-group")),
      footerHint: document.getElementById("footer-hint")?.textContent,
      bucketCount: document.querySelectorAll("#bucket-pills .choice-pill").length,
      shellHeight: Math.round(document.querySelector(".shell").getBoundingClientRect().height)
    })`,
  );
  assert.equal(pairedPopupState.shotActionsVisible, true);
  assert.equal(pairedPopupState.hasRecentSection, false);
  assert.equal(pairedPopupState.hasHoverPolicy, false);
  assert.match(pairedPopupState.footerHint || "", /^拖拽 · (?:Option|Alt)\+右键 · 截图$/);
  assert.equal(pairedPopupState.bucketCount, 2);
  await popup.send("Emulation.setDeviceMetricsOverride", {
    width: 300,
    height: Math.max(200, pairedPopupState.shellHeight),
    deviceScaleFactor: 2,
    mobile: false,
  });
  await popup.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });
  await sleep(220);
  const pairedLightShot = await popup.send("Page.captureScreenshot", {
    format: "png",
  });
  await fs.writeFile(
    "/tmp/linkr2-capture-popup-light.png",
    Buffer.from(pairedLightShot.data, "base64"),
  );
  await popup.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  await sleep(220);
  const pairedDarkShot = await popup.send("Page.captureScreenshot", {
    format: "png",
  });
  await fs.writeFile(
    "/tmp/linkr2-capture-popup.png",
    Buffer.from(pairedDarkShot.data, "base64"),
  );
  // Capture expanded folder drawer in dark mode to verify clean spacing
  await evaluate(popup, `document.getElementById("dest-trigger").click(); true`);
  await sleep(160);
  const expandedHeight = await evaluate(
    popup,
    `Math.round(document.querySelector(".shell").getBoundingClientRect().height)`,
  );
  await popup.send("Emulation.setDeviceMetricsOverride", {
    width: 300,
    height: Math.max(260, expandedHeight),
    deviceScaleFactor: 2,
    mobile: false,
  });
  const expandedShot = await popup.send("Page.captureScreenshot", {
    format: "png",
  });
  await fs.writeFile(
    "/tmp/linkr2-capture-popup-expanded.png",
    Buffer.from(expandedShot.data, "base64"),
  );
  await evaluate(popup, `document.getElementById("dest-trigger").click(); true`);

  // Verify zero-jump reopen: reopening popup paints full paired UI immediately with 0px height delta
  const popupReopen = await openTarget(
    debugPort,
    `chrome-extension://${EXTENSION_ID}/popup/popup.html`,
  );
  clients.push(popupReopen);
  await waitForPage(popupReopen);
  const reopenImmediate = await evaluate(
    popupReopen,
    `({
      pairedVisible: !document.getElementById("paired-card").hidden,
      consentHidden: document.getElementById("font-consent-modal").hidden,
      fontVar: document.documentElement.style.getPropertyValue("--font"),
      status: document.getElementById("status-text").textContent,
      bucketCount: document.querySelectorAll("#bucket-pills .choice-pill").length,
      height: Math.round(document.querySelector(".shell").getBoundingClientRect().height)
    })`,
  );
  assert.equal(reopenImmediate.pairedVisible, true);
  assert.equal(reopenImmediate.consentHidden, true);
  assert.match(reopenImmediate.fontVar, /LinkR2 IBM Plex Sans/);
  assert.equal(reopenImmediate.status, "已连接");
  assert.equal(reopenImmediate.bucketCount, 2);
  await sleep(300);
  const reopenSettledHeight = await evaluate(
    popupReopen,
    `Math.round(document.querySelector(".shell").getBoundingClientRect().height)`,
  );
  assert.equal(
    reopenSettledHeight,
    reopenImmediate.height,
    "popup height must not jump after reopen verification",
  );

  // Verify Drag-to-Bucket Top Dynamic Drop Island + HD data-original upgrade!
  await testPage.send("Page.bringToFront");
  const dropDockState = await evaluate(
    testPage,
    `(() => {
      const img = Array.from(document.images).find((item) => item.alt === "高清参考");
      const dt = new DataTransfer();
      img.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
      const root = document.getElementById("linkr2-capture-root").shadowRoot;
      const island = root.querySelector(".l2-toast");
      const slots = Array.from(root.querySelectorAll(".l2-drop-slot")).map((s) => s.dataset.bucket);
      return { mode: island.dataset.mode, show: island.dataset.show, slots };
    })()`,
  );
  assert.equal(dropDockState.mode, "drop");
  assert.equal(dropDockState.show, "true");
  assert.deepEqual(dropDockState.slots, ["capture-bucket", "mem-bucket"]);

  await evaluate(
    testPage,
    `(() => {
      const root = document.getElementById("linkr2-capture-root").shadowRoot;
      const memSlot = Array.from(root.querySelectorAll(".l2-drop-slot")).find((s) => s.dataset.bucket === "mem-bucket");
      const dt = new DataTransfer();
      memSlot.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
      memSlot.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      return true;
    })()`,
  );
  await waitFor(() => s3.uploads.length === 2, {
    timeout: 12_000,
    label: "drag-to-bucket HD upload",
  });
  assert.match(s3.uploads[1].url, /\/mem-bucket\//);
  assert.deepEqual(
    s3.uploads[1].body,
    PNG_256,
    "should upgrade from 128px thumb to 256px data-original HD image",
  );
  await waitFor(
    async () =>
      (
        await evaluate(
          testPage,
          `document.getElementById("linkr2-capture-root").shadowRoot.querySelector(".l2-toast-text").textContent`,
        )
      ).includes("已上传到 mem-bucket · 高清原图"),
    { timeout: 5_000, label: "drag-drop HD success toast" },
  );

  // Verify Area Screenshot capture -> OffscreenCanvas crop -> upload to mem-bucket!
  await evaluate(
    worker,
    `(async () => {
      const tabs = await chrome.tabs.query({ url: ${JSON.stringify(pageUrl)} });
      await chrome.tabs.update(tabs[0].id, { active: true });
      await chrome.tabs.sendMessage(tabs[0].id, { type: "START_AREA_CAPTURE" });
      return true;
    })()`,
  );
  await waitFor(
    async () =>
      await evaluate(
        testPage,
        `!document.getElementById("linkr2-capture-root").shadowRoot.querySelector(".l2-shot-layer").hidden`,
      ),
    { timeout: 5_000, label: "area screenshot overlay visible" },
  );
  await evaluate(
    testPage,
    `(() => {
      const root = document.getElementById("linkr2-capture-root").shadowRoot;
      const layer = root.querySelector(".l2-shot-layer");
      layer.dispatchEvent(new PointerEvent("pointerdown", { clientX: 40, clientY: 80, button: 0, bubbles: true }));
      layer.dispatchEvent(new PointerEvent("pointermove", { clientX: 280, clientY: 240, button: 0, bubbles: true }));
      layer.dispatchEvent(new PointerEvent("pointerup", { clientX: 280, clientY: 240, button: 0, bubbles: true }));
      return !root.querySelector(".l2-shot-bar").hidden;
    })()`,
  );
  await sleep(180);
  const shotOverlayPng = await testPage.send("Page.captureScreenshot", {
    format: "png",
  });
  await fs.writeFile(
    "/tmp/linkr2-capture-shot-overlay.png",
    Buffer.from(shotOverlayPng.data, "base64"),
  );
  await evaluate(
    testPage,
    `(() => {
      const root = document.getElementById("linkr2-capture-root").shadowRoot;
      const memBtn = Array.from(root.querySelectorAll(".l2-shot-pill")).find((b) => b.textContent === "mem-bucket");
      memBtn.click();
      return true;
    })()`,
  );
  await waitFor(async () => {
    if (s3.uploads.length === 3) return true;
    const feedback = await evaluate(testPage, `document.getElementById("linkr2-capture-root")
      ?.shadowRoot.querySelector(".l2-toast[data-tone=error] .l2-toast-text")?.textContent?.trim()`);
    if (feedback) throw new Error(feedback);
    return false;
  }, {
    timeout: 12_000,
    label: "area screenshot upload",
  });
  assert.equal(s3.uploads[2].headers["content-type"], "image/png");
  assert.match(s3.uploads[2].url, /\/mem-bucket\/shot-\d{8}-\d{6}\.png/);
  assert.ok(s3.uploads[2].body.length > 200, "cropped PNG should be non-empty");
  await waitFor(
    async () =>
      (
        await evaluate(
          testPage,
          `document.getElementById("linkr2-capture-root").shadowRoot.querySelector(".l2-toast-text").textContent`,
        )
      ).includes("截图已上传到 mem-bucket"),
    { timeout: 5_000, label: "area screenshot success toast" },
  );

  // Verify paused <video> Option + Right-Click frame capture -> native resolution PNG upload + hide on play!
  await waitFor(
    async () =>
      await evaluate(
        testPage,
        `Boolean(window.__sampleVideoReady && document.getElementById("sample-video").paused && document.getElementById("sample-video").readyState >= 2)`,
      ),
    { timeout: 5_000, label: "paused sample video ready" },
  );
  await evaluate(
    testPage,
    `(() => {
      const video = document.getElementById("sample-video");
      const r = video.getBoundingClientRect();
      video.dispatchEvent(new MouseEvent("mouseover", {
        bubbles: true,
        composed: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      }));
      return true;
    })()`,
  );
  await waitFor(
    async () => {
      const st = await overlayState();
      return st.show === "true" && st.mediaKind === "video" && st.tagAction === "右键截帧";
    },
    { timeout: 5_000, label: "paused video focus reticle" },
  );
  await evaluate(
    testPage,
    `(() => {
      const video = document.getElementById("sample-video");
      const r = video.getBoundingClientRect();
      video.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      }));
      return true;
    })()`,
  );
  await waitFor(() => s3.uploads.length === 4, {
    timeout: 12_000,
    label: "paused video frame upload",
  });
  assert.equal(s3.uploads[3].headers["content-type"], "image/png");
  assert.match(s3.uploads[3].url, /\/capture-bucket\/capture-test\/frame-/);
  await waitFor(
    async () =>
      (
        await evaluate(
          testPage,
          `document.getElementById("linkr2-capture-root").shadowRoot.querySelector(".l2-toast-text").textContent`,
        )
      ).includes("已上传视频帧 · 240×160"),
    { timeout: 5_000, label: "video frame success toast" },
  );
  // Resuming playback while holding Alt should immediately hide the reticle
  await evaluate(
    testPage,
    `(() => {
      const v = document.getElementById("sample-video");
      const r = v.getBoundingClientRect();
      v.dispatchEvent(new MouseEvent("mouseover", {
        bubbles: true,
        composed: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      }));
      v.play();
      return true;
    })()`,
  );
  await waitFor(async () => (await overlayState()).show === "false", {
    timeout: 3_000,
    label: "video reticle hidden when playing",
  });
  await releaseAlt();

  // --- Unified Media Discovery under Option/Alt Aiming & Drag ---

  // 1. X / Twitter style opacity:0 <img> + visible background-image sibling inside border-radius:16px clipped card
  await evaluate(
    testPage,
    `(() => {
      const card = document.getElementById("x-photo-card");
      const r = card.getBoundingClientRect();
      const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) || card;
      target.dispatchEvent(new MouseEvent("mouseover", {
        bubbles: true,
        composed: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      }));
      return true;
    })()`,
  );
  await waitFor(
    async () => {
      const st = await overlayState();
      return st.show === "true" && st.borderRadius === "18px";
    },
    { timeout: 3_000, label: "X-style opacity:0 img mirrors parent card concentric radius (16+2=18px)" },
  );
  await releaseAlt();
  const xDragState = await evaluate(
    testPage,
    `(() => {
      const img = document.getElementById("x-photo-img");
      const dt = new DataTransfer();
      img.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
      const root = document.getElementById("linkr2-capture-root").shadowRoot;
      const island = root.querySelector(".l2-toast");
      const res = { mode: island.dataset.mode, show: island.dataset.show };
      img.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
      return res;
    })()`,
  );
  assert.equal(xDragState.mode, "drop");
  assert.equal(xDragState.show, "true");

  // 2. Pure CSS background-image photo card (no <img>)
  await evaluate(
    testPage,
    `(() => {
      const card = document.getElementById("css-bg-card");
      const r = card.getBoundingClientRect();
      card.dispatchEvent(new MouseEvent("mouseover", {
        bubbles: true,
        composed: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      }));
      return true;
    })()`,
  );
  await waitFor(
    async () => (await overlayState()).show === "true",
    { timeout: 3_000, label: "CSS background-image card locks focus reticle" },
  );
  await releaseAlt();

  // 3. Opaque floating popover (e.g. Douyin profile menu) must NEVER be pierced!
  await evaluate(
    testPage,
    `(() => {
      const pop = document.getElementById("opaque-popover");
      const img = document.getElementById("portrait-img");
      const r = img.getBoundingClientRect();
      pop.style.left = Math.round(r.left + r.width * 0.48) + "px";
      pop.style.top = Math.round(r.top - 10) + "px";
      pop.style.display = "block";
      const pr = pop.getBoundingClientRect();
      pop.dispatchEvent(new MouseEvent("mouseover", {
        bubbles: true,
        composed: true,
        altKey: true,
        clientX: Math.round(pr.left + 40),
        clientY: Math.round(pr.top + 60),
        view: window
      }));
      return true;
    })()`,
  );
  await waitFor(async () => (await overlayState()).show === "false", {
    timeout: 2_000,
    label: "opaque popover must NOT pierce through to hidden background image",
  });
  await evaluate(
    testPage,
    `(() => { document.getElementById("opaque-popover").style.display = "none"; return true; })()`,
  );
  await releaseAlt();

  // 4. Hover-autoplay video preview mounting over a cover <img> must NEVER pierce through to buried cover <img>!
  await evaluate(
    testPage,
    `(() => {
      const c = document.createElement("canvas");
      c.width = 200;
      c.height = 140;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#181a24";
      ctx.fillRect(0, 0, 200, 140);
      const v = document.getElementById("autoplay-preview-video");
      v.style.display = "block";
      if (typeof c.captureStream === "function") {
        v.srcObject = c.captureStream(1);
        v.play().catch(() => {});
      }
      return true;
    })()`,
  );
  await sleep(140);
  await evaluate(
    testPage,
    `(() => {
      const card = document.getElementById("autoplay-card");
      const r = card.getBoundingClientRect();
      const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) || card;
      target.dispatchEvent(new MouseEvent("mouseover", {
        bubbles: true,
        composed: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      }));
      return true;
    })()`,
  );
  await sleep(140);
  assert.equal(
    (await overlayState()).show,
    "false",
    "playing hover-preview <video> must block piercing through to buried cover <img>",
  );
  await evaluate(
    testPage,
    `(() => { const v = document.getElementById("autoplay-preview-video"); v.pause(); v.style.display = "none"; return true; })()`,
  );
  await releaseAlt();

  // 5. Video bottom control-bar embedding (Video.js + Heuristic) + resize stability + reticle suppression
  const barMountCheck = await evaluate(
    testPage,
    `(() => {
      const vjsBtn = document.querySelector("#custom-player .vjs-control-bar [data-linkr2-bar-btn='videojs']");
      const heurBtn = document.querySelector("#heuristic-player .my-bottom-controls [data-linkr2-bar-btn='heuristic']");
      const fsBtn = document.querySelector("#custom-player .vjs-fullscreen-control");
      const logoSrc = vjsBtn?.shadowRoot?.querySelector(".l2-bar-logo")?.src || "";
      return {
        vjsMounted: Boolean(vjsBtn),
        vjsBeforeFullscreen: Boolean(vjsBtn && vjsBtn.nextElementSibling === fsBtn),
        vjsUsesLogo: logoSrc.endsWith("assets/linkr2-icon.svg"),
        heurMounted: Boolean(heurBtn)
      };
    })()`,
  );
  assert.equal(barMountCheck.vjsMounted, true, "Video.js bottom bar button should be mounted");
  assert.equal(barMountCheck.vjsBeforeFullscreen, true, "Video.js button should sit right before fullscreen control");
  assert.equal(barMountCheck.vjsUsesLogo, true, "video bar button should display LinkR2 logo");
  assert.equal(barMountCheck.heurMounted, true, "Heuristic bottom bar button should be mounted on unknown player");

  // Aiming with Alt over #bar-video OR its blurred backdrop <img> inside #custom-player must NOT show a duplicate reticle!
  await evaluate(
    testPage,
    `(() => {
      const bg = document.getElementById("player-blur-bg");
      bg.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, composed: true, altKey: true, view: window }));
      const v = document.getElementById("bar-video");
      const r = v.getBoundingClientRect();
      v.dispatchEvent(new MouseEvent("mouseover", {
        bubbles: true,
        composed: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      }));
      return true;
    })()`,
  );
  await sleep(120);
  assert.equal(
    (await overlayState()).show,
    "false",
    "reticle must stay hidden when video has embedded bottom bar button",
  );
  await releaseAlt();

  // Resizing #custom-player keeps embedded button naturally aligned inside bottom bar
  const barAlignAfterResize = await evaluate(
    testPage,
    `(() => {
      const player = document.getElementById("custom-player");
      player.style.width = "420px";
      player.style.height = "260px";
      const bar = player.querySelector(".vjs-control-bar").getBoundingClientRect();
      const btn = player.querySelector("[data-linkr2-bar-btn='videojs']").getBoundingClientRect();
      return {
        insideBar: btn.left >= bar.left && btn.right <= bar.right + 1 && btn.top >= bar.top - 1 && btn.bottom <= bar.bottom + 1
      };
    })()`,
  );
  assert.equal(barAlignAfterResize.insideBar, true, "embedded bar button must stay inside control bar when video resizes");

  // Clicking embedded bar button uploads a video frame!
  await evaluate(
    testPage,
    `document.querySelector("#custom-player [data-linkr2-bar-btn='videojs']").shadowRoot.querySelector(".l2-bar-btn").click(); true`,
  );
  await waitFor(() => s3.uploads.length === 5, {
    timeout: 12_000,
    label: "embedded video bar frame upload",
  });
  assert.equal(s3.uploads[4].headers["content-type"], "image/png");

  // 6. Native <video controls> (paused, no custom DOM bar) locks cleanly under Option/Alt
  await evaluate(
    testPage,
    `(() => {
      const v = document.getElementById("native-controls-video");
      const r = v.getBoundingClientRect();
      v.dispatchEvent(new MouseEvent("mouseover", {
        bubbles: true,
        composed: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      }));
      return true;
    })()`,
  );
  await waitFor(
    async () => {
      const st = await overlayState();
      return st.show === "true" && st.mediaKind === "video" && st.tagAction === "右键截帧";
    },
    { timeout: 3_000, label: "native controls video locks reticle on Option/Alt" },
  );
  await releaseAlt();

  const failedCapture = await evaluate(
    popup,
    `(async () => {
      const response = await chrome.runtime.sendMessage({
        type: "CAPTURE_IMAGE",
        url: "http://127.0.0.1:${pageServer.port}/img/missing.png",
        alt: "失效图片"
      });
      return response;
    })()`,
  );
  assert.equal(failedCapture.ok, false);
  assert.match(failedCapture.error, /下载原图失败（HTTP 404）/);
  assert.equal(s3.uploads.length, 5);

  // 7. Dual Local Inspiration Folder + R2 Bucket slots in Popup and Top Drop Island!
  const localRootDir = path.join(tempDir, "local-inspirations");
  await fs.mkdir(localRootDir, { recursive: true });
  const createLocalRes = await jsonRequest(apiBase, "/api/local/spaces", {
    method: "POST",
    headers: desktopSessionHeaders,
    body: { mode: "create", name: "灵感收集", parentPath: localRootDir },
  });
  assert.equal(createLocalRes.response.status, 200, createLocalRes.text);
  const localSpaceId = createLocalRes.payload.space.id;
  const localSpaceRoot = createLocalRes.payload.space.rootPath;

  await popup.send("Page.bringToFront");
  await evaluate(popup, `document.getElementById("refresh-targets-btn").click(); true`);
  await waitFor(
    async () =>
      await evaluate(
        popup,
        `!document.getElementById("local-group").hidden &&
         Array.from(document.querySelectorAll("#local-pills .choice-pill")).some((el) => el.textContent.includes("灵感收集"))`,
      ),
    { timeout: 6_000, label: "popup shows local inspiration folder pills" },
  );

  await testPage.send("Page.bringToFront");
  await waitFor(
    async () => {
      const state = await evaluate(
        testPage,
        `(() => {
          const img = Array.from(document.images).find((item) => item.alt === "高清参考");
          const dt = new DataTransfer();
          img.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
          const root = document.getElementById("linkr2-capture-root").shadowRoot;
          const slots = Array.from(root.querySelectorAll(".l2-drop-slot")).map((s) => ({
            kind: s.dataset.kind,
            label: s.dataset.label,
            spaceId: s.dataset.spaceId,
            bucket: s.dataset.bucket
          }));
          const hasDivider = Boolean(root.querySelector(".l2-drop-divider"));
          return { slots, hasDivider };
        })()`,
      );
      return (
        state.hasDivider &&
        state.slots.some((s) => s.kind === "local" && s.spaceId === localSpaceId) &&
        state.slots.some((s) => s.kind === "r2" && s.bucket === "mem-bucket")
      );
    },
    { timeout: 6_000, label: "Drop Island shows both local folder & R2 bucket slots with divider" },
  );

  // Drop directly onto local folder slot -> saves to disk with sourcePageUrl and ZERO S3 upload!
  await evaluate(
    testPage,
    `(() => {
      const root = document.getElementById("linkr2-capture-root").shadowRoot;
      const localSlot = Array.from(root.querySelectorAll(".l2-drop-slot")).find((s) => s.dataset.kind === "local");
      const dt = new DataTransfer();
      localSlot.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
      localSlot.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      return true;
    })()`,
  );
  await waitFor(
    async () =>
      (
        await evaluate(
          testPage,
          `document.getElementById("linkr2-capture-root").shadowRoot.querySelector(".l2-toast-text").textContent`,
        )
      ).includes("已存入本地 · 灵感收集"),
    { timeout: 8_000, label: "drop to local folder success toast" },
  );
  assert.equal(
    s3.uploads.length,
    5,
    "dropping image into local inspiration folder must NOT upload to R2",
  );
  const localFiles = await fs.readdir(localSpaceRoot);
  assert.equal(localFiles.length, 1, `expected 1 saved local file, got ${JSON.stringify(localFiles)}`);
  const localListed = await jsonRequest(
    apiBase,
    `/api/local/list?spaceId=${encodeURIComponent(localSpaceId)}`,
    { headers: desktopSessionHeaders },
  );
  assert.equal(localListed.response.status, 200, localListed.text);
  assert.equal(localListed.payload.files.length, 1);
  assert.equal(localListed.payload.files[0].sourcePageUrl, pageUrl);
  assert.equal(localListed.payload.files[0].sourceTitle, "人物参考页面");

  // 8. Douyin-style pointer-events:none multi-slide carousel (>8 imgs + full click button) IS discoverable!
  await evaluate(
    testPage,
    `(() => {
      const btn = document.getElementById("dy-slide-overlay-btn");
      const r = btn.getBoundingClientRect();
      btn.dispatchEvent(new MouseEvent("mouseover", {
        bubbles: true,
        composed: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      }));
      return true;
    })()`,
  );
  await waitFor(
    async () => {
      const st = await overlayState();
      return st.show === "true" && st.alt === "抖音图文轮播图";
    },
    { timeout: 3_000, label: "Douyin-style pointer-events:none carousel image locks reticle" },
  );
  await releaseAlt();

  // 9. Embedded video bar button aligns vertically to sibling icon center (<= 1.5px delta)
  const barAlignDelta = await evaluate(
    testPage,
    `(() => {
      const bar = document.querySelector("#custom-player .vjs-control-bar");
      const btn = bar?.querySelector("[data-linkr2-bar-btn]");
      const logo = btn?.shadowRoot?.querySelector(".l2-bar-logo");
      const sib = bar?.querySelector(".vjs-mute-control");
      if (!logo || !sib) return 999;
      const lr = logo.getBoundingClientRect();
      const sr = sib.getBoundingClientRect();
      return Math.abs((lr.top + lr.height / 2) - (sr.top + sr.height / 2));
    })()`,
  );
  assert.ok(
    barAlignDelta <= 1.5,
    `embedded video bar button should align within 1.5px of sibling center, got ${barAlignDelta}px`,
  );

  // 10. Switching default target to Local Inspiration Folder turns reticle teal & saves directly on Option+Right-Click!
  await popup.send("Page.bringToFront");
  await evaluate(
    popup,
    `Array.from(document.querySelectorAll("#local-pills .choice-pill")).find((el) => el.textContent.includes("灵感收集")).click(); true`,
  );
  await testPage.send("Page.bringToFront");
  await waitFor(
    async () => {
      await hover("人物头像", { altKey: true });
      const st = await overlayState();
      return st.show === "true" && st.kind === "local" && st.tagDest === "灵感收集";
    },
    { timeout: 5_000, label: "reticle switches to teal local-folder theme when local space is default" },
  );
  await evaluate(
    testPage,
    `(() => {
      const img = document.getElementById("portrait-img");
      const r = img.getBoundingClientRect();
      img.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        altKey: true,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        view: window
      }));
      return true;
    })()`,
  );
  await releaseAlt();
  await waitFor(
    async () => (await fs.readdir(localSpaceRoot)).length === 2,
    { timeout: 8_000, label: "Option + Right-Click saves directly to local folder" },
  );
  assert.equal(s3.uploads.length, 5, "local Option+Right-Click must NOT upload to R2");

  // 11. Re-injecting content.js (simulating extension reload) cleanly replaces old instance with ZERO duplicates!
  await evaluate(
    worker,
    `(async () => {
      const tabs = await chrome.tabs.query({ url: ${JSON.stringify(pageUrl)} });
      await chrome.scripting.executeScript({
        target: { tabId: tabs[0].id },
        files: ["content/content.js"]
      });
      return true;
    })()`,
  );
  await waitFor(
    async () =>
      await evaluate(
        testPage,
        `document.querySelectorAll("#linkr2-capture-root").length === 1 &&
         document.querySelectorAll("#custom-player [data-linkr2-bar-btn]").length === 1`,
      ),
    { timeout: 4_000, label: "re-injected content script leaves exactly 1 root and 1 bar button" },
  );

  // A per-host pause removes existing overlays, blocks direct requests, and
  // survives navigation. The popup is a test tab, so explicitly select the webpage.
  await evaluate(worker, `(async () => {
    const [page] = await chrome.tabs.query({ url: ${JSON.stringify(pageUrl)} });
    await chrome.tabs.update(page.id, {active: true});
    return true;
  })()`);
  await waitFor(async () => await evaluate(popup, `
    document.getElementById("site-host").textContent === "127.0.0.1" &&
    document.getElementById("site-enabled").checked`), { label: "active page site control" });
  await evaluate(popup, 'document.getElementById("site-enabled").click(); true');
  await waitFor(async () => await evaluate(testPage, `!document.querySelector("#linkr2-capture-root,[data-linkr2-bar-btn]")`),
    { label: "paused site removes all capture controls" });
  assert.deepEqual(await evaluate(worker, '(async () => (await chrome.storage.local.get("disabledCaptureSites")).disabledCaptureSites)()'),
    ["127.0.0.1"]);
  for (const type of ["CAPTURE_IMAGE", "CAPTURE_VIDEO_FRAME", "START_AREA_CAPTURE_ACTIVE_TAB"]) {
    const denied = await evaluate(popup, `chrome.runtime.sendMessage({
      type: ${JSON.stringify(type)}, url: ${JSON.stringify(pageUrl)}, pageUrl: "https://another.example/"
    })`);
    assert.equal(denied.ok, false);
    assert.match(denied.error, /此站点已暂停/);
  }
  await testPage.send("Page.reload", { ignoreCache: true });
  await waitForPage(testPage);
  await sleep(320);
  assert.equal((await overlayState()).rootCount, 0);
  assert.equal(s3.uploads.length, 5);
  await evaluate(popup, 'document.getElementById("site-enabled").click(); true');
  await waitFor(async () => (await overlayState()).rootCount === 1, {label: "resume without a page reload"});
  await hover("人物头像", { altKey: true });
  await waitFor(async () => (await overlayState()).show === "true", {label: "resumed capture"});
  await releaseAlt();

  // The same grant resumes after locking, including across a popup reopen.
  const locked = await jsonRequest(apiBase, "/api/vault/lock", {
    method: "POST", headers: desktopSessionHeaders,
  });
  assert.equal(locked.response.status, 200);
  await evaluate(popup, 'document.getElementById("retry-btn").click(); true');
  await waitFor(async () => await evaluate(popup, 'document.getElementById("status-text").textContent === "已锁定"'),
    {label:"popup pauses on 423"});
  assert.ok(await evaluate(popup, 'document.getElementById("area-shot-btn").disabled'));
  const unlocked = await jsonRequest(apiBase, "/api/vault/unlock", {
    method: "POST", headers: desktopHeaders, body: { password: "browser-smoke-password" },
  });
  assert.equal(unlocked.response.status, 200);
  await evaluate(popup, 'document.getElementById("retry-btn").click(); true');
  await waitFor(async () => await evaluate(popup, 'document.getElementById("status-text").textContent === "已连接"'),
    { label: "same pairing after unlock" });

  await popup.send("Page.bringToFront");
  await evaluate(
    popup,
    `document.getElementById("forget-pair-btn").click(); true`,
  );
  await waitFor(
    async () =>
      (await evaluate(
        popup,
        `document.getElementById("status-text").textContent`,
      )) === "未连接",
    { timeout: 5_000, label: "forget pairing" },
  );
  await waitFor(async () => (await overlayState()).show === "false", {
    timeout: 5_000,
    label: "overlay hidden after forgetting pairing",
  });
  await waitFor(
    async () =>
      (await evaluate(
        testPage,
        `document.querySelectorAll("[data-linkr2-bar-btn]").length`,
      )) === 0,
    { timeout: 3_000, label: "embedded video bar buttons unmounted after forgetting pairing" },
  );

  await popup.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  assert.equal(
    await evaluate(popup, "matchMedia('(prefers-color-scheme: dark)').matches"),
    true,
  );
  assert.equal(
    await evaluate(
      popup,
      "document.documentElement.scrollWidth <= window.innerWidth",
    ),
    true,
    "dark popup should not overflow horizontally",
  );
  assert.deepEqual(popup.exceptions, []);
  assert.deepEqual(testPage.exceptions, []);

  console.log(
    `Browser smoke passed with ${chromeBinary}. Screenshots: /tmp/linkr2-capture-popup.png, /tmp/linkr2-capture-overlay.png`,
  );
});
