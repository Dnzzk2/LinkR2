/**
 * Object-key helpers shared by the upload queue, the file list and drag-and-drop.
 * Every function works on "/"-separated S3 keys, where "dir/" keeps the trailing
 * slash and files never end with one.
 */

export function normalizeDroppedPath(path: string): string {
  return path.replace(/^\/+/, "").replace(/\/+/g, "/");
}

/** "a/b/c.txt" -> "a/b/"; "a.txt" -> "" */
export function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash + 1) : "";
}

/** "a/b/c.txt" -> "c.txt" */
export function baseOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(slash + 1) : path;
}

/**
 * Relative name an object should use when downloaded into a local folder.
 * A single file keeps only its basename; a batch keeps the folder structure
 * beneath the prefix the user is currently browsing.
 */
export function downloadRelativePath(
  key: string,
  prefix: string,
  preserveStructure: boolean,
): string {
  if (!preserveStructure) return baseOf(key);
  const normalizedPrefix =
    prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix.replace(/^\/+/, "");
  if (normalizedPrefix) {
    if (key.startsWith(normalizedPrefix)) {
      const relative = key.slice(normalizedPrefix.length);
      if (relative) return relative;
    }
    return baseOf(key);
  }
  return key.replace(/^\/+/, "");
}

/** "a/b/c.txt" -> ["a/b/", "a/"] */
export function folderAncestors(path: string): string[] {
  const result: string[] = [];
  let current = parentOf(path);
  while (current) {
    result.push(current);
    const trimmed = current.replace(/\/+$/, "");
    const next = parentOf(trimmed);
    if (!next || next === current) break;
    current = next;
  }
  return result;
}

/** Build a properly percent-encoded permanent public URL for an object key. */
export function buildPublicUrl(publicBaseUrl: string, key: string): string {
  const base = publicBaseUrl.trim().replace(/\/+$/, "");
  const encodedKey = key
    .replace(/^\/+/, "")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${base}/${encodedKey}`;
}

/** Resolve the effective public base URL for a specific bucket on a connection. */
export function resolvePublicBaseUrl(
  connection: { publicBaseUrl?: string; publicBaseUrls?: Record<string, string> } | null | undefined,
  bucket: string,
): string | undefined {
  if (!connection) return undefined;
  if (bucket && connection.publicBaseUrls?.[bucket]) {
    return connection.publicBaseUrls[bucket];
  }
  return connection.publicBaseUrl || undefined;
}

/** Resolve the local-only display alias for a bucket, if one is set. */
export function bucketAliasOf(
  connection: { bucketAliases?: Record<string, string> } | null | undefined,
  bucket: string,
): string | undefined {
  if (!connection || !bucket) return undefined;
  const alias = connection.bucketAliases?.[bucket]?.trim();
  return alias || undefined;
}

/** Return the local alias when set, otherwise the real bucket name. */
export function bucketDisplayName(
  connection: { bucketAliases?: Record<string, string> } | null | undefined,
  bucket: string,
): string {
  return bucketAliasOf(connection, bucket) ?? bucket;
}

const MIME_BY_EXT: Record<string, string> = {
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  mdx: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
  jsonl: "application/x-ndjson; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8",
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  cjs: "text/javascript; charset=utf-8",
  ts: "text/typescript; charset=utf-8",
  tsx: "text/typescript; charset=utf-8",
  jsx: "text/javascript; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml; charset=utf-8",
  yaml: "text/yaml; charset=utf-8",
  yml: "text/yaml; charset=utf-8",
  toml: "application/toml; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};

/** Infer a sensible UTF-8 Content-Type when saving an edited text/code object. */
export function contentTypeForFilename(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "text/plain; charset=utf-8";
  const ext = name.slice(dot + 1).toLowerCase();
  return MIME_BY_EXT[ext] ?? "text/plain; charset=utf-8";
}
