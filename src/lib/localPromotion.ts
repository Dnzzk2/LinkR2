import type { LocalPromoteResult, UploadReceipt } from "../types";
import { api } from "./api";
import { messageOf } from "./format";
import { notify, notifyStructured } from "./notify";

export async function reportPromotion(result: LocalPromoteResult) {
  const { items, errors, warnings, clipboardText } = result;
  let copied = result.copied;
  if (clipboardText && !copied && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(clipboardText);
      copied = true;
    } catch {
      // Report the clipboard failure separately from a completed upload.
    }
  }
  const uploaded = items.filter((item) => !item.reusedExisting).length;
  const trashed = items.filter((item) => item.trashedLocal).length;
  const summary = [
    uploaded && `已上传 ${uploaded} 项`,
    trashed && `${trashed} 项原图已移入废纸篓`,
    copied && `已复制 ${items.length} 条链接`,
    clipboardText && !copied && "未能写入剪贴板",
    errors.length && `${errors.length} 项失败`,
    warnings.length && `${warnings.length} 项需检查`,
  ].filter(Boolean).join("，");
  const issues = [...errors, ...warnings];
  if (issues.length) {
    notifyStructured({
      title: summary,
      tone: items.length ? "warning" : "error",
      description: issues[0]!.message,
      details: { fields: issues.map(({ path, message }) => ({ label: path, value: message })) },
    });
  } else {
    notify(summary, copied ? "success" : "warning");
  }
}

export async function copyReceiptLink(spaceId: string, relativePath: string, receipt: UploadReceipt) {
  try {
    const result = await api.promoteLocalFiles({
      spaceId,
      relativePaths: [relativePath],
      target: { connectionId: receipt.connectionId, bucket: receipt.bucket, directory: "" },
      receiptKey: receipt.key,
      reuseExistingLink: true,
      copyClipboard: true,
    });
    await reportPromotion(result);
  } catch (cause) {
    notify(messageOf(cause), "error");
  }
}
