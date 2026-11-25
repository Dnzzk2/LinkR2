import "dotenv/config";

import { buildPresignedGetUrl } from "./sigv4.mjs";

const args = process.argv.slice(2);
const explainIndex = args.indexOf("--explain");
const explain = explainIndex >= 0;
if (explain) args.splice(explainIndex, 1);

const [bucketArg, keyArg, expiresArg] = args;
const accountId = process.env.R2_ACCOUNT_ID?.trim();
const endpoint = (process.env.R2_ENDPOINT?.trim() || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "")).replace(/\/+$/, "");
const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
const bucket = bucketArg || process.env.R2_BUCKET?.trim();

if (!endpoint || !accessKeyId || !secretAccessKey) {
  console.error("缺少 R2_ENDPOINT（或 R2_ACCOUNT_ID）、R2_ACCESS_KEY_ID、R2_SECRET_ACCESS_KEY。");
  console.error("先在 .env 里填好，再运行。");
  process.exit(1);
}

if (!bucket || !keyArg) {
  console.error("用法：node scripts/presign.mjs <bucket> <key> [expiresIn] [--explain]");
  console.error("例如：node scripts/presign.mjs demo-assets images/hero.png 600 --explain");
  process.exit(1);
}

const expiresIn = Number.parseInt(expiresArg ?? "3600", 10);
if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 604800) {
  console.error("expiresIn 必须是 1 到 604800 之间的整数秒（SigV4 上限 7 天）。");
  process.exit(1);
}

const result = buildPresignedGetUrl({
  endpoint,
  bucket,
  key: keyArg,
  accessKeyId,
  secretAccessKey,
  region: process.env.R2_REGION?.trim() || "auto",
  expiresIn,
});

console.log(result.url);

if (explain) {
  console.log("\n--- canonical request -------------------------------");
  console.log(result.canonicalRequest);
  console.log("\n--- string to sign ---------------------------------");
  console.log(result.stringToSign);
  console.log("\n--- credential scope -------------------------------");
  console.log(result.credentialScope);
  console.log("\n--- signature --------------------------------------");
  console.log(result.signature);
  console.log("\n把上面的 URL 交给 curl：");
  console.log(`curl -sS -o /dev/null -w '%{http_code}\\n' '${result.url}'`);
}
