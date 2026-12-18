import { api } from "@/lib/api";
import type { UseArchiveApi } from "@/hooks/useArchive";
import { logActivity } from "@/lib/activity";
import { messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import type { FileEntry } from "@/types";

type DownloadsInput = {
  t: Translate;
  activeConnectionId: string;
  bucket: string;
  prefix: string;
  selected: Set<string>;
  visibleFiles: FileEntry[];
  startArchive: UseArchiveApi["startArchive"];
};

/**
 * Direct presigned download for one file, a streamed ZIP for a batch, and the
 * selection shortcut that feeds them.
 */
export function useDownloads({
  t,
  activeConnectionId,
  bucket,
  prefix,
  selected,
  visibleFiles,
  startArchive,
}: DownloadsInput) {
  async function downloadFile(file: FileEntry) {
    try {
      const { url } = await api.presignDownload(bucket, file.key, true);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.rel = "noopener";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      if (activeConnectionId) {
        logActivity({
          type: "download",
          connectionId: activeConnectionId,
          bucket,
          key: file.key,
          size: file.size,
        });
      }
    } catch (cause) {
      const message = messageOf(cause);
      if (activeConnectionId) {
        logActivity({
          type: "download",
          status: "failed",
          connectionId: activeConnectionId,
          bucket,
          key: file.key,
          size: file.size,
          error: message,
        });
      }
      notify(message, "error");
    }
  }

  function downloadFiles(files: FileEntry[], zipPrefix: string) {
    if (!bucket || files.length === 0) return;
    if (files.length === 1) {
      void downloadFile(files[0]);
      return;
    }
    if (files.length > 100) {
      notify(t("一次最多打包 100 个文件。"), "warning");
      return;
    }
    void startArchive(bucket, files, zipPrefix);
  }

  function downloadSelected() {
    if (!bucket || selected.size === 0) return;
    downloadFiles(
      visibleFiles.filter((file) => selected.has(file.key)),
      prefix,
    );
  }


  return { downloadFile, downloadFiles, downloadSelected };
}

export type UseDownloadsApi = ReturnType<typeof useDownloads>;
