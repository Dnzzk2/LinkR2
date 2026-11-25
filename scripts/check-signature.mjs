import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { buildPresignedGetUrl } from "./sigv4.mjs";

/**
 * Proof that scripts/sigv4.mjs is correct: freeze the clock, sign the same
 * request with the hand-written code and with the AWS SDK, compare signatures.
 *
 * Fake credentials are fine — signing is entirely local. No network calls.
 */

const fixedDate = new Date("2026-11-20T06:05:16.000Z");
const RealDate = Date;

class FixedDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(fixedDate.getTime());
    else super(...args);
  }

  static now() {
    return fixedDate.getTime();
  }
}

globalThis.Date = FixedDate;

const options = {
  endpoint: "https://testaccount.r2.cloudflarestorage.com",
  bucket: "demo-bucket",
  // Spaces and non-ASCII characters exercise the URI encoding rules.
  key: "images/封面 hero.png",
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "secretkey",
  expiresIn: 300,
  date: fixedDate,
};

const manual = buildPresignedGetUrl(options);

const client = new S3Client({
  region: "auto",
  endpoint: options.endpoint,
  forcePathStyle: true,
  credentials: {
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
  },
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});

const sdkUrl = await getSignedUrl(
  client,
  new GetObjectCommand({ Bucket: options.bucket, Key: options.key }),
  { expiresIn: options.expiresIn },
);
const sdkSignature = new URL(sdkUrl).searchParams.get("X-Amz-Signature");

if (manual.signature !== sdkSignature) {
  console.error("✗ 签名不一致。");
  console.error("  手写:", manual.signature);
  console.error("  SDK :", sdkSignature);
  console.error("\n手写的 URL:\n" + manual.url);
  console.error("\nSDK 的 URL:\n" + sdkUrl);
  process.exit(1);
}

console.log("✓ 手写 SigV4 与 AWS SDK 的签名一致。");
console.log("  key:      ", options.key);
console.log("  signature:", manual.signature);
console.log("\n手写 URL:\n" + manual.url);
