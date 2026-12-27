#!/usr/bin/env node
/**
 * One-command local mode:
 *
 *   npm run local
 *
 * Downloads SeaweedFS on first use, starts its S3 gateway on 127.0.0.1:8333,
 * creates the `r2-lab` bucket, then starts the API and Vite with local
 * credentials injected. No Cloudflare account, no card, no .env required.
 */

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CreateBucketCommand, HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const localDir = join(root, ".local-s3");
const binDir = join(localDir, "bin");
const dataDir = join(localDir, "data");
const logPath = join(localDir, "seaweedfs.log");

const S3_PORT = 8333;
const BUCKET = "r2-lab";
const ACCESS_KEY = "r2lab";
const SECRET_KEY = "r2labsecret";
const VERSION = process.env.SEAWEEDFS_VERSION || "4.54";
const ORIGINS = [
  "http://127.0.0.1:5173",
  "http://localhost:5173",
  "http://127.0.0.1:8788",
  "http://localhost:8788",
].join(",");

if (process.platform === "win32") {
  console.error("本脚本目前只支持 macOS / Linux。Windows 可以走 WSL。");
  process.exit(1);
}

const platform = {
  "darwin-arm64": "darwin_arm64",
  "darwin-x64": "darwin_amd64",
  "linux-x64": "linux_amd64",
  "linux-arm64": "linux_arm64",
}[`${process.platform}-${process.arch}`];

function findWeed() {
  const candidates = [process.env.SEAWEEDFS_BIN, join(binDir, "weed")].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }

  const result = spawnSync("which", ["weed"], { encoding: "utf8" });
  if (result.status === 0 && result.stdout.trim()) return result.stdout.trim();
  return null;
}

async function downloadWeed() {
  if (!platform) {
    throw new Error(`没有为 ${process.platform}-${process.arch} 找到 SeaweedFS 下载包。`);
  }

  const url = `https://github.com/seaweedfs/seaweedfs/releases/download/${VERSION}/${platform}.tar.gz`;
  console.log(`\n首次运行：下载 SeaweedFS ${VERSION}（约 44 MB）`);
  console.log(`  ${url}\n`);

  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);

  mkdirSync(binDir, { recursive: true });
  const archive = join(binDir, `seaweedfs-${VERSION}.tar.gz`);
  writeFileSync(archive, Buffer.from(await response.arrayBuffer()));

  const extract = spawnSync("tar", ["-xzf", archive, "-C", binDir], { stdio: "inherit" });
  rmSync(archive, { force: true });

  if (extract.status !== 0) throw new Error("解压 SeaweedFS 失败。");

  const binary = join(binDir, "weed");
  if (!existsSync(binary)) throw new Error("压缩包里没有找到 weed 可执行文件。");

  chmodSync(binary, 0o755);
  console.log("SeaweedFS 下载完成。\n");
  return binary;
}

async function waitForS3() {
  const deadline = Date.now() + 30_000;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${S3_PORT}/`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  throw new Error("SeaweedFS 没有在 30 秒内启动。");
}

async function ensureBucket() {
  const client = new S3Client({
    region: "us-east-1",
    endpoint: `http://127.0.0.1:${S3_PORT}`,
    forcePathStyle: true,
    credentials: { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });

  try {
    await client.send(new HeadBucketCommand({ Bucket: BUCKET }));
  } catch {
    await client.send(new CreateBucketCommand({ Bucket: BUCKET }));
  }
}

const children = [];
let shuttingDown = false;

function signalGroups(signal) {
  for (const child of children) {
    if (!child || child.exitCode !== null) continue;
    try {
      // Each child gets its own process group, so this also stops cargo/vite's
      // grandchildren instead of leaving ports 8788/5173 behind.
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        // Already gone.
      }
    }
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log("\n正在关闭本地 S3、API 和 Vite…");

  signalGroups("SIGTERM");

  // SeaweedFS can take a moment to stop its master/volume/filer subprocesses.
  // Escalate to SIGKILL so Ctrl+C never leaves ports 9333/8080/8888 behind.
  setTimeout(() => {
    signalGroups("SIGKILL");
    process.exit(code);
  }, 2000);
}

function tailLog(lines = 20) {
  try {
    return readFileSync(logPath, "utf8").trim().split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

function track(child, name) {
  children.push(child);
  child.on("error", (error) => {
    console.error(`[${name}] 启动失败：${error.message}`);
    shutdown(1);
  });
  child.on("exit", (code) => {
    if (!shuttingDown) {
      console.error(`[${name}] 已退出（code ${code}），关闭其余进程。`);
      shutdown(code ?? 1);
    }
  });
  return child;
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

let weed = findWeed();

if (!weed) {
  try {
    weed = await downloadWeed();
  } catch (error) {
    console.error(`\n无法自动下载 SeaweedFS：${error.message}`);
    console.error("你可以手动安装后再运行：");
    console.error("  brew install seaweedfs");
    console.error("  SEAWEEDFS_BIN=$(which weed) npm run local\n");
    process.exit(1);
  }
}

mkdirSync(dataDir, { recursive: true });

const logFd = openSync(logPath, "a");

const s3Process = track(
  spawn(
    weed,
    [
      "server",
      `-dir=${dataDir}`,
      "-s3",
      `-s3.port=${S3_PORT}`,
      `-s3.allowedOrigins=${ORIGINS}`,
      "-ip=127.0.0.1",
      "-ip.bind=127.0.0.1",
      "-master.telemetry=false",
    ],
    { cwd: root, detached: true, stdio: ["ignore", logFd, logFd] },
  ),
  "seaweedfs",
);
closeSync(logFd);

try {
  await waitForS3();
  await ensureBucket();
} catch (error) {
  console.error(`\n本地 S3 启动失败：${error.message}`);
  const tail = tailLog();
  if (tail) console.error(`\nSeaweedFS 最近的日志：\n${tail}`);
  shutdown(1);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  process.exit(1);
}

// Detached children lose their controlling terminal. Generate the API code
// here and send it only to the terminal and the API, never to Vite or logs.
const apiEnv = {
  ...process.env,
  R2LAB_DESKTOP_TOKEN: process.env.R2LAB_DESKTOP_TOKEN || randomBytes(32).toString("hex"),
};
if (!process.env.R2LAB_DESKTOP_TOKEN) {
  try {
    writeFileSync("/dev/tty", "LinkR2 本次运行的浏览器访问码（请勿分享） " + apiEnv.R2LAB_DESKTOP_TOKEN + "\n", { flag: "a" });
  } catch {
    console.error("没有可用终端。请为本次运行提供 R2LAB_DESKTOP_TOKEN。");
    shutdown(1);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    process.exit(1);
  }
}
Object.assign(apiEnv, {
  R2_ENDPOINT: `http://127.0.0.1:${S3_PORT}`,
  R2_REGION: "us-east-1",
  R2_ACCESS_KEY_ID: ACCESS_KEY,
  R2_SECRET_ACCESS_KEY: SECRET_KEY,
  R2_BUCKET: BUCKET,
  R2_ACCOUNT_ID: "",
});
const webEnv = { ...process.env };
delete webEnv.R2LAB_DESKTOP_TOKEN;

track(spawn("npm", ["run", "dev:api"], { cwd: root, detached: true, stdio: "inherit", env: apiEnv }), "api");
track(spawn("npm", ["run", "dev:web"], { cwd: root, detached: true, stdio: "inherit", env: webEnv }), "web");

console.log(`
  r2-lab 本地模式

  S3       http://127.0.0.1:${S3_PORT}
  Bucket   ${BUCKET}
  Web      http://127.0.0.1:5173

  数据在 .local-s3/data，删掉它就重置。
  SeaweedFS 日志在 .local-s3/seaweedfs.log。
  按 Ctrl+C 关闭全部进程。
`);
