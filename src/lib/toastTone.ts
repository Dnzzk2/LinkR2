export type ToastTone = "success" | "error" | "info" | "warning" | "loading";

/**
 * Server messages arrive in Chinese; derive a tone from the text so callers do
 * not have to repeat it. Anything unrecognised stays informational.
 */
export function inferToastTone(text: string): ToastTone {
  if (/(失败|无法|错误|failed|unable|error|couldn't)/i.test(text)) return "error";
  if (/(跳过|最多|先输入|没有余量|不是空的|skipped|up to|no bucket|already uploading)/i.test(text)) {
    return "warning";
  }
  if (/(^已|连接正常|已复制|已保存|^Deleted|^Renamed|^Created|^Moved|^Copied|^Connection OK|^Share link|^Refreshed|^Uploaded)/i.test(text)) {
    return "success";
  }
  return "info";
}
