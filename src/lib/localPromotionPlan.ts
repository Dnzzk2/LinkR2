import type { LocalFileEntry } from "../types";

export type PromotionAction = "original" | "webp" | "archive";
export const MAX_PROMOTE_FILES = 20;
export const MAX_PROMOTE_BYTES = 50 * 1024 * 1024;

type Entry = Pick<LocalFileEntry, "size" | "version" | "metadataPending">;
export type DraggedFile = Pick<Entry, "size" | "version"> & { relativePath: string };

export function planPromotion(
  paths: readonly string[],
  files: ReadonlyMap<string, Entry>,
  options: { action?: PromotionAction; link?: boolean; versions?: Record<string, string> } = {},
) {
  const issues: { path: string; reason: string }[] = [];
  const versions: Record<string, string> = Object.create(null);
  const unique = [...new Set(paths)];
  const tooMany = unique.length > MAX_PROMOTE_FILES;
  let bytes = 0;
  for (const path of unique) {
    const file = files.get(path);
    let reason: string | undefined;
    const validSize = file && Number.isSafeInteger(file.size) && file.size >= 0;
    if (validSize) bytes += file.size;
    if (!file?.version || (options.versions && options.versions[path] !== file.version) || !validSize) {
      reason = "文件已变更，请刷新后重新选择。";
    } else if (file.size > MAX_PROMOTE_BYTES) {
      reason = "文件超过 50 MiB 上限。";
    } else if (options.link && file.metadataPending) {
      reason = "正在核对本地文件版本…";
    } else if (options.action === "webp" && !/\.(png|jpe?g)$/i.test(path)) {
      reason = "处理版仅支持可解码的 PNG 和 JPEG 图片。";
    } else {
      versions[path] = file.version;
    }
    if (reason) issues.push({ path, reason });
  }
  return { paths: unique, issues, versions, bytes, tooMany, valid: !!unique.length && !tooMany && !issues.length };
}

export type PromotionPlan = ReturnType<typeof planPromotion>;

/** A legacy receipt can be outside the viewport. Resolve just this selection
 * before deciding which files would be uploaded on "Get cloud links". */
export async function inspectLinkSelection(
  plan: PromotionPlan,
  files: ReadonlyMap<string, LocalFileEntry>,
  inspect: (pending: { relativePath: string; version: string }[]) => Promise<LocalFileEntry[]>,
) {
  if (!plan.valid) throw new Error("文件已变更，请刷新后重新选择。");
  const pending = plan.paths.filter(path => files.get(path)?.metadataPending)
    .map(relativePath => ({ relativePath, version: plan.versions[relativePath] }));
  if (!pending.length) return files;
  const results = new Map((await inspect(pending)).map(file => [file.relativePath, file]));
  const resolved = new Map(files);
  for (const { relativePath, version } of pending) {
    const file = results.get(relativePath);
    if (!file || file.metadataPending || file.version !== version) {
      throw new Error("文件已变更，请刷新后重新选择。");
    }
    resolved.set(relativePath, file);
  }
  return resolved;
}

/** The backend and browser fallback must both honor the explicit user action. */
export async function copyPromotionText(
  requested: boolean,
  result: { copied: boolean; clipboardText: string },
  write: (value: string) => Promise<void>,
) {
  if (!requested || !result.clipboardText) return false;
  if (result.copied) return true;
  try {
    await write(result.clipboardText);
    return true;
  } catch {
    return false;
  }
}
