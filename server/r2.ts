import "dotenv/config";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Readable } from "node:stream";

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Small wrapper around the R2 S3 API.
 *
 * The point of this file is to keep every credential on the server. The
 * browser only ever receives short-lived presigned URLs.
 */

export type BucketSummary = {
  name: string;
  creationDate?: string;
};

export type FolderSummary = {
  prefix: string;
  name: string;
};

export type FileSummary = {
  key: string;
  name: string;
  size: number;
  lastModified: string;
  etag?: string;
};

export type ObjectListing = {
  prefix: string;
  folders: FolderSummary[];
  files: FileSummary[];
  nextToken?: string;
};

export type MultipartPart = {
  partNumber: number;
  etag: string;
  size: number;
  lastModified: string;
};

export type DeleteObjectsResult = {
  deleted: string[];
  errors: Array<{ key?: string; code?: string; message?: string }>;
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const accountId = process.env.R2_ACCOUNT_ID?.trim() ?? "";
const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim() ?? "";
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim() ?? "";
const pinnedBucket = process.env.R2_BUCKET?.trim() ?? "";
const region = process.env.R2_REGION?.trim() || "auto";
const endpoint = (
  process.env.R2_ENDPOINT?.trim() ||
  (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "")
).replace(/\/+$/, "");
const port = Number.parseInt(process.env.PORT ?? "8787", 10);

const missing: string[] = [];
if (!accessKeyId) missing.push("R2_ACCESS_KEY_ID");
if (!secretAccessKey) missing.push("R2_SECRET_ACCESS_KEY");
if (!endpoint) missing.push("R2_ACCOUNT_ID（或 R2_ENDPOINT）");

export const config = {
  accountId,
  endpoint,
  region,
  pinnedBucket,
  port: Number.isFinite(port) ? port : 8787,
  configured: missing.length === 0,
  missing,
};

export function publicConfig() {
  return {
    configured: config.configured,
    endpoint: config.endpoint || null,
    region: config.region,
    // The account id is not a secret, but there is no need to expose it when
    // the endpoint already tells the browser which account we are talking to.
    accountId: config.accountId || null,
    bucket: config.pinnedBucket || null,
    missing: config.missing,
  };
}

export type R2Target = {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket?: string;
  accountId?: string;
};

const envTarget: R2Target = {
  endpoint,
  region,
  accessKeyId,
  secretAccessKey,
  bucket: pinnedBucket || undefined,
  accountId: accountId || undefined,
};

const targetStorage = new AsyncLocalStorage<R2Target>();
const clients = new Map<string, S3Client>();

export function runWithTarget<T>(target: R2Target, fn: () => T): T {
  return targetStorage.run(target, fn);
}

function currentTarget(): R2Target {
  return targetStorage.getStore() ?? envTarget;
}

export function currentTargetBucket(): string | undefined {
  return currentTarget().bucket;
}

function s3(): S3Client {
  const target = currentTarget();
  if (!target.endpoint || !target.accessKeyId || !target.secretAccessKey) {
    throw new ConfigError("连接缺少 Endpoint、Access Key 或 Secret。");
  }

  const cacheKey = `${target.endpoint}\u0000${target.region}\u0000${target.accessKeyId}`;
  let client = clients.get(cacheKey);
  if (!client) {
    client = new S3Client({
      region: target.region || "auto",
      endpoint: target.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: target.accessKeyId,
        secretAccessKey: target.secretAccessKey,
      },
      // AWS SDK v3 adds CRC32 checksums by default. R2 rejects those headers,
      // so ask the SDK to only add checksums when an operation requires one.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    } satisfies S3ClientConfig);
    clients.set(cacheKey, client);
  }

  return client;
}

export function isConfigured(): boolean {
  return config.configured;
}

export async function listBuckets(): Promise<BucketSummary[]> {
  // A bucket-scoped R2 token is not allowed to call ListBuckets. A pinned
  // bucket lets the app work with the least-privileged token possible.
  const target = currentTarget();
  if (target.bucket) {
    // A pinned bucket avoids ListBuckets, but still needs a real request so
    // connection health and the "test" action are meaningful.
    await s3().send(new HeadBucketCommand({ Bucket: target.bucket }));
    return [{ name: target.bucket }];
  }

  const result = await s3().send(new ListBucketsCommand({}));
  return (result.Buckets ?? []).flatMap((bucket) => {
    if (!bucket.Name) return [];
    return [{ name: bucket.Name, creationDate: bucket.CreationDate?.toISOString() }];
  });
}

export async function createBucket(bucket: string): Promise<void> {
  await s3().send(new CreateBucketCommand({ Bucket: bucket }));
}

export async function deleteBucket(bucket: string): Promise<void> {
  await s3().send(new DeleteBucketCommand({ Bucket: bucket }));
}

export async function listObjects(
  bucket: string,
  prefix: string,
  continuationToken?: string,
): Promise<ObjectListing> {
  const result = await s3().send(
    new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: prefix || undefined,
      Delimiter: "/",
      MaxKeys: 200,
      ContinuationToken: continuationToken,
    }),
  );

  const folders: FolderSummary[] = (result.CommonPrefixes ?? []).flatMap((entry) => {
    if (!entry.Prefix) return [];
    const name = entry.Prefix.slice(prefix.length).replace(/\/$/, "");
    return name ? [{ prefix: entry.Prefix, name }] : [];
  });

  const files: FileSummary[] = (result.Contents ?? []).flatMap((object) => {
    if (!object.Key || object.Key === prefix || object.Key.endsWith("/")) return [];
    return [
      {
        key: object.Key,
        name: object.Key.slice(prefix.length),
        size: object.Size ?? 0,
        lastModified: object.LastModified?.toISOString() ?? "",
        etag: object.ETag?.replaceAll('"', ""),
      },
    ];
  });

  return {
    prefix,
    folders,
    files,
    nextToken: result.IsTruncated ? result.NextContinuationToken : undefined,
  };
}

export type SearchPage = {
  files: FileSummary[];
  nextToken?: string;
  scanned: number;
};

export async function searchObjects(
  bucket: string,
  query: string,
  continuationToken?: string,
  prefix?: string,
): Promise<SearchPage> {
  const result = await s3().send(
    new ListObjectsV2Command({
      Bucket: bucket,
      MaxKeys: 1000,
      ContinuationToken: continuationToken,
      ...(prefix ? { Prefix: prefix } : {}),
    }),
  );

  const needle = query.toLowerCase();
  const contents = result.Contents ?? [];
  const files: FileSummary[] = contents.flatMap((object) => {
    if (!object.Key || object.Key.endsWith("/")) return [];
    if (!object.Key.toLowerCase().includes(needle)) return [];
    return [
      {
        key: object.Key,
        name: object.Key.slice(object.Key.lastIndexOf("/") + 1),
        size: object.Size ?? 0,
        lastModified: object.LastModified?.toISOString() ?? "",
        etag: object.ETag?.replaceAll('"', ""),
      },
    ];
  });

  return {
    files,
    nextToken: result.IsTruncated ? result.NextContinuationToken : undefined,
    scanned: contents.length,
  };
}

export async function getObjectStream(
  bucket: string,
  key: string,
): Promise<Readable> {
  const result = await s3().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!result.Body) throw new Error(`对象 ${key} 没有可读取的内容。`);
  return result.Body as Readable;
}

export type ObjectMetadata = {
  key: string;
  size: number;
  etag?: string;
  lastModified?: string;
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  storageClass?: string;
  metadata: Record<string, string>;
};

export async function headObject(
  bucket: string,
  key: string,
): Promise<ObjectMetadata> {
  const result = await s3().send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  return {
    key,
    size: result.ContentLength ?? 0,
    etag: result.ETag?.replaceAll('"', ""),
    lastModified: result.LastModified?.toISOString(),
    contentType: result.ContentType,
    cacheControl: result.CacheControl,
    contentDisposition: result.ContentDisposition,
    storageClass: result.StorageClass,
    metadata: result.Metadata ?? {},
  };
}

export async function bucketUsage(
  bucket: string,
): Promise<{ bytes: number; objects: number; pages: number }> {
  let token: string | undefined;
  let bytes = 0;
  let objects = 0;
  let pages = 0;

  do {
    const result = await s3().send(
      new ListObjectsV2Command({
        Bucket: bucket,
        MaxKeys: 1000,
        ContinuationToken: token,
      }),
    );
    pages += 1;

    for (const object of result.Contents ?? []) {
      bytes += object.Size ?? 0;
      objects += 1;
    }

    token = result.IsTruncated ? result.NextContinuationToken : undefined;
  } while (token);

  return { bytes, objects, pages };
}

export async function presignUpload(
  bucket: string,
  key: string,
  contentType: string,
): Promise<{ url: string; expiresIn: number }> {
  const expiresIn = 900;
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: contentType,
  });
  const url = await getSignedUrl(s3(), command, { expiresIn });
  return { url, expiresIn };
}

export async function presignDownload(
  bucket: string,
  key: string,
  download: boolean,
  expiresIn: number,
  filename?: string,
): Promise<string> {
  const disposition = filename
    ? `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
    : download
      ? attachmentHeader(key)
      : undefined;
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    ...(disposition ? { ResponseContentDisposition: disposition } : {}),
  });
  return getSignedUrl(s3(), command, { expiresIn });
}

export async function copyObject(
  sourceBucket: string,
  sourceKey: string,
  targetBucket: string,
  destinationKey: string,
  move: boolean,
): Promise<{ key: string; bucket: string; moved: boolean }> {
  const copySource = `/${sourceBucket}/${sourceKey
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;

  await s3().send(
    new CopyObjectCommand({
      Bucket: targetBucket,
      CopySource: copySource,
      Key: destinationKey,
    }),
  );

  if (move) await deleteObject(sourceBucket, sourceKey);
  return { key: destinationKey, bucket: targetBucket, moved: move };
}

export async function deleteObjects(
  bucket: string,
  keys: string[],
): Promise<DeleteObjectsResult> {
  const result = await s3().send(
    new DeleteObjectsCommand({
      Bucket: bucket,
      Delete: {
        Objects: keys.map((key) => ({ Key: key })),
        Quiet: false,
      },
    }),
  );

  return {
    deleted: (result.Deleted ?? []).flatMap((entry) => (entry.Key ? [entry.Key] : [])),
    errors: (result.Errors ?? []).map((entry) => ({
      key: entry.Key,
      code: entry.Code,
      message: entry.Message,
    })),
  };
}

export async function createFolder(bucket: string, prefix: string): Promise<{ key: string }> {
  const key = prefix.endsWith("/") ? prefix : `${prefix}/`;
  await s3().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: "",
    }),
  );
  return { key };
}

export async function deleteObject(bucket: string, key: string): Promise<void> {
  await s3().send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    }),
  );
}

function attachmentHeader(key: string): string {
  const filename = key.split("/").pop() || "download";
  const fallback = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename).replace(/'/g, "%27");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export async function createMultipartUpload(
  bucket: string,
  key: string,
  contentType: string,
): Promise<string> {
  const result = await s3().send(
    new CreateMultipartUploadCommand({
      Bucket: bucket,
      Key: key,
      ContentType: contentType,
    }),
  );

  if (!result.UploadId) throw new Error("R2 没有返回 UploadId。");
  return result.UploadId;
}

export async function presignUploadPart(
  bucket: string,
  key: string,
  uploadId: string,
  partNumber: number,
): Promise<{ url: string; expiresIn: number }> {
  const expiresIn = 3600;
  const command = new UploadPartCommand({
    Bucket: bucket,
    Key: key,
    UploadId: uploadId,
    PartNumber: partNumber,
  });
  return { url: await getSignedUrl(s3(), command, { expiresIn }), expiresIn };
}

export async function completeMultipartUpload(
  bucket: string,
  key: string,
  uploadId: string,
  parts: Array<{ partNumber: number; etag: string }>,
): Promise<{ etag?: string }> {
  const result = await s3().send(
    new CompleteMultipartUploadCommand({
      Bucket: bucket,
      Key: key,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: parts.map((part) => ({
          PartNumber: part.partNumber,
          // S3 wants the ETag exactly as UploadPart returned it, quotes included.
          ETag: `"${part.etag.replaceAll('"', "")}"`,
        })),
      },
    }),
  );

  return { etag: result.ETag?.replaceAll('"', "") };
}

export async function abortMultipartUpload(
  bucket: string,
  key: string,
  uploadId: string,
): Promise<void> {
  await s3().send(
    new AbortMultipartUploadCommand({
      Bucket: bucket,
      Key: key,
      UploadId: uploadId,
    }),
  );
}

export async function listMultipartParts(
  bucket: string,
  key: string,
  uploadId: string,
): Promise<MultipartPart[]> {
  const parts: MultipartPart[] = [];
  let marker: string | undefined;

  for (;;) {
    const result = await s3().send(
      new ListPartsCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
        MaxParts: 1000,
        PartNumberMarker: marker,
      }),
    );

    for (const part of result.Parts ?? []) {
      if (!part.PartNumber || !part.ETag) continue;
      parts.push({
        partNumber: part.PartNumber,
        etag: part.ETag.replaceAll('"', ""),
        size: part.Size ?? 0,
        lastModified: part.LastModified?.toISOString() ?? "",
      });
    }

    if (!result.IsTruncated) break;
    marker = result.NextPartNumberMarker ? String(result.NextPartNumberMarker) : undefined;
    if (!marker) break;
  }

  return parts.sort((left, right) => left.partNumber - right.partNumber);
}
