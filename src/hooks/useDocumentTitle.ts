import { useEffect } from "react";

import type { Translate } from "@/lib/i18n";
import type { AppView } from "@/types";

type DocumentTitleInput = {
  usageDialogOpen: boolean;
  connectionDialogOpen: boolean;
  editingConnection: boolean;
  previewOpen: boolean;
  view: AppView;
  bucket: string;
  prefix: string;
  runningUploads: number;
};

/**
 * The tab title follows the current screen and prefixes running uploads with
 * an arrow counter (`↑2 · …`).
 */
export function useDocumentTitle(input: DocumentTitleInput, t: Translate) {
  const {
    usageDialogOpen,
    connectionDialogOpen,
    editingConnection,
    previewOpen,
    view,
    bucket,
    prefix,
    runningUploads,
  } = input;

  useEffect(() => {
    const title = usageDialogOpen
      ? "用量与额度"
      : connectionDialogOpen
        ? editingConnection
          ? "编辑连接"
          : "添加连接"
        : previewOpen
          ? "预览"
          : view === "usage"
            ? "用量与监控"
            : view === "activity"
              ? "操作记录"
              : view === "preferences"
                ? "偏好设置"
                : bucket
                  ? prefix
                    ? `${bucket} / ${prefix.replace(/\/+$/, "").split("/").pop()}`
                    : bucket
                  : "概览";
    document.title = `${runningUploads > 0 ? `↑${runningUploads} · ` : ""}${t(title)} - LinkR2`;
  }, [
    usageDialogOpen,
    connectionDialogOpen,
    editingConnection,
    previewOpen,
    view,
    bucket,
    prefix,
    runningUploads,
    t,
  ]);
}
