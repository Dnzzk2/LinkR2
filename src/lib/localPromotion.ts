import type { LocalPromoteResult, UploadReceipt } from "../types";
import { copyPromotionText } from "./localPromotionPlan";
import type { Translate } from "./i18n";
import { receiptChecks } from "./localReceiptChecks";
import { api } from "./api";
import { messageOf } from "./format";
import { notify, notifyStructured } from "./notify";

export async function reportPromotion(result: LocalPromoteResult, copy: boolean, t: Translate) {
  const { items, errors, warnings } = result;
  const copied = await copyPromotionText(copy, result, (value) => navigator.clipboard.writeText(value));
  const uploaded = items.filter((item) => !item.reusedExisting).length;
  const trashed = items.filter((item) => item.trashedLocal).length;
  const summary = [
    uploaded && t("已上传 {count} 项", { count: uploaded }),
    trashed && t("{count} 项原件已移入废纸篓", { count: trashed }),
    copied && t("已复制 {count} 条链接", { count: items.length }),
    copy && items.length > 0 && !copied && t("未能写入剪贴板"),
    errors.length && t("{count} 项失败", { count: errors.length }),
    warnings.length && t("{count} 项需检查", { count: warnings.length }),
  ].filter(Boolean).join(" · ");
  const issues = [...errors, ...warnings];
  if (issues.length) {
    notifyStructured({
      title: summary,
      tone: items.length ? "warning" : "error",
      description: messageOf(issues[0]!.message),
      details: { fields: issues.map(({ path, message }) => ({ label: path, value: messageOf(message) })) },
    });
  } else {
    notify(summary, copy && !copied ? "warning" : "success");
  }
}

export async function copyReceiptLink(spaceId: string, relativePath: string, receipt: UploadReceipt, t: Translate) {
  try {
    const result = await api.promoteLocalFiles({
      spaceId,
      relativePaths: [relativePath],
      target: { connectionId: receipt.connectionId, bucket: receipt.bucket, directory: "" },
      receiptKey: receipt.key,
      expectedUploadIds: receipt.uploadId ? { [relativePath]: receipt.uploadId } : undefined,
      reuseExistingLink: true,
      copyClipboard: true,
    });
    if (result.errors.length) receiptChecks.invalidate(receipt);
    await reportPromotion(result, true, t);
  } catch (cause) {
    notify(messageOf(cause), "error");
  }
}
