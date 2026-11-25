import { createHash, createHmac } from "node:crypto";

/**
 * A hand-written AWS Signature V4 presigner for a single S3 GET request.
 *
 * This exists for the lab, not for production. Reading it top to bottom is
 * the point: every value that ends up in the URL is derived here, with no SDK
 * and no hidden magic.
 */

const ALGORITHM = "AWS4-HMAC-SHA256";
const SERVICE = "s3";
const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

function rfc3986(value) {
  // encodeURIComponent leaves !'()* alone; AWS wants those escaped too.
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function hmac(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function amzDate(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/**
 * @param {object} options
 * @param {string} options.endpoint  https://<account>.r2.cloudflarestorage.com
 * @param {string} options.bucket
 * @param {string} options.key
 * @param {string} options.accessKeyId
 * @param {string} options.secretAccessKey
 * @param {string} [options.region]
 * @param {number} [options.expiresIn]
 * @param {Date} [options.date]
 */
export function buildPresignedGetUrl({
  endpoint,
  bucket,
  key,
  accessKeyId,
  secretAccessKey,
  region = "auto",
  expiresIn = 3600,
  date = new Date(),
}) {
  const endpointUrl = new URL(endpoint);
  const host = endpointUrl.host;
  const origin = endpointUrl.origin;
  const stamp = amzDate(date);
  const dateStamp = stamp.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${SERVICE}/aws4_request`;

  // Every query parameter except the signature itself, sorted by name. The
  // SDK also adds X-Amz-Content-Sha256 and x-id; including them keeps this
  // output byte-for-byte comparable with the SDK presigner.
  const params = [
    ["X-Amz-Algorithm", ALGORITHM],
    ["X-Amz-Content-Sha256", UNSIGNED_PAYLOAD],
    ["X-Amz-Credential", `${accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", stamp],
    ["X-Amz-Expires", String(expiresIn)],
    ["X-Amz-SignedHeaders", "host"],
    ["x-id", "GetObject"],
  ];

  const canonicalQuery = params
    .map(([name, value]) => [rfc3986(name), rfc3986(value)])
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");

  // Path-style endpoint: /<bucket>/<key>, with each segment URI-encoded and
  // the slashes kept.
  const canonicalUri = `/${rfc3986(bucket)}/${key.split("/").map(rfc3986).join("/")}`;

  // A presigned GET signs only the host header. The payload is not part of the
  // request, hence UNSIGNED-PAYLOAD.
  const canonicalHeaders = `host:${host}\n`;
  const signedHeaders = "host";

  const canonicalRequest = [
    "GET",
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    UNSIGNED_PAYLOAD,
  ].join("\n");

  const stringToSign = [
    ALGORITHM,
    stamp,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), region), SERVICE),
    "aws4_request",
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");

  const url = `${origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;

  return {
    url,
    signature,
    canonicalRequest,
    stringToSign,
    credentialScope,
    amzDate: stamp,
  };
}
