import { useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";
import { logActivity } from "@/lib/activity";
import {
  normalizeSpaceSubpath,
  type DownloadDestination,
} from "@/lib/downloadDestination";
import { messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { notify, notifyStructured } from "@/lib/notify";
import {
  downloadItems, downloadResult, unknownResult,
  type DownloadPlan, type ReportResult, type RetryPlan,
} from "@/lib/operationResults";
import type { FileEntry, LocalSpaceSummary } from "@/types";

type DownloadsInput = {
  ready: boolean;
  report: ReportResult;
  onSaved: (spaceId: string) => void;
  t: Translate;
  activeConnectionId: string;
  bucket: string;
  prefix: string;
  selected: Set<string>;
  visibleFiles: FileEntry[];
  localSpaces: LocalSpaceSummary[];
};

const MAX_DOWNLOAD_FILES = 100;

/**
 * Reverse downloads: pick an existing local material folder (local space +
 * subfolder) or another local folder, then let the backend stream the selected
 * cloud objects into that folder instead of the browser's default directory.
 */
export function useDownloads({
  ready,
  report,
  onSaved,
  t,
  activeConnectionId,
  bucket,
  prefix,
  selected,
  visibleFiles,
  localSpaces,
}: DownloadsInput) {
  const busyRef = useRef(false);
  const [pendingDownload, setPendingDownload] = useState<DownloadPlan | null>(
    null,
  );

  const generation = useRef(0);
  useEffect(() => {
    if (ready) return;
    generation.current++;
    busyRef.current = false;
    setPendingDownload(null);
  }, [ready]);

  function describeDestination(destination: DownloadDestination): string {
    if (destination.kind === "folder") return destination.path;
    const space = localSpaces.find((item) => item.id === destination.spaceId);
    const subpath = normalizeSpaceSubpath(destination.subpath);
    if (!space) return destination.spaceId;
    return subpath ? `${space.name} / ${subpath}` : space.name;
  }

  async function performDownload(
    pending: DownloadPlan,
    destination: DownloadDestination,
  ) {
    const { files, bucket: targetBucket } = pending;
    const run = ++generation.current;
    const toastId = "download-to-folder";
    const destinationLabel = describeDestination(destination);
    notifyStructured({
      id: toastId,
      tone: "loading",
      title: t("正在下载到文件夹…"),
      description: destinationLabel,
    });

    const fileByKey = new Map(files.map((file) => [file.key, file]));
    const items = downloadItems(pending);

    try {
      const outcome = await api.downloadToFolder(
        targetBucket,
        items,
        destination,
        pending.connectionId || undefined,
      );
      if (run !== generation.current) return;
      const result = downloadResult(pending, destination, destinationLabel, outcome);
      const action = report(result);
      if (destination.kind === "space" && outcome.saved.length > 0) {
        onSaved(destination.spaceId);
      }
      for (const saved of outcome.saved) {
        if (!pending.connectionId) continue;
        logActivity({
          type: "download",
          connectionId: pending.connectionId,
          bucket: targetBucket,
          key: saved.key,
          size: saved.size,
        });
      }
      for (const failed of outcome.errors) {
        if (!pending.connectionId) continue;
        logActivity({
          type: "download",
          status: "failed",
          connectionId: pending.connectionId,
          bucket: targetBucket,
          key: failed.key,
          size: fileByKey.get(failed.key)?.size ?? 0,
          error: failed.message,
        });
      }

      const saved = result.rows.filter(row => row.status === "ok");
      const failed = result.rows.length - saved.length;
      notifyStructured({
        id: toastId,
        tone: !saved.length ? "error" : failed ? "warning" : "success",
        title: !saved.length ? t("下载失败")
          : failed ? t("已下载 {count} 个文件，{failed} 个失败", { count: saved.length, failed })
          : saved.length === 1 ? t("已下载 {name}", { name: saved[0].name! })
          : t("已下载 {count} 个文件到文件夹", { count: saved.length }),
        description: failed ? t(outcome.errors[0]?.message ?? "请核对目标文件夹。") : destinationLabel,
        action,
      });
    } catch (cause) {
      if (run !== generation.current) return;
      const message = messageOf(cause);
      if (pending.connectionId && files.length === 1) {
        logActivity({
          type: "download",
          status: "failed",
          connectionId: pending.connectionId,
          bucket: targetBucket,
          key: files[0].key,
          size: files[0].size,
          error: message,
        });
      }
      notifyStructured({
        id: toastId,
        tone: "error",
        title: t("下载结果未确认"),
        description: message,
        action: report(unknownResult("download", destinationLabel, items.map(item => item.key), message)),
      });
    } finally {
      if (run === generation.current) busyRef.current = false;
    }
  }

  function requestDownload(files: FileEntry[], preserveStructure: boolean) {
    if (!bucket || files.length === 0) return;
    if (files.length > MAX_DOWNLOAD_FILES) {
      notify(t("一次最多下载 100 个文件。"), "warning");
      return;
    }
    if (busyRef.current) {
      notify(t("正在下载，请稍候。"), "warning");
      return;
    }
    if (pendingDownload) return;
    setPendingDownload({
      files,
      preserveStructure,
      bucket,
      prefix,
      connectionId: activeConnectionId,
    });
  }

  function confirmDestination(destination: DownloadDestination) {
    const pending = pendingDownload;
    if (!pending || busyRef.current) return;
    setPendingDownload(null);
    busyRef.current = true;
    void performDownload(pending, destination);
  }

  function retryDownload(retry: Extract<RetryPlan, { kind: "download" }>, onConfirmed: () => void): boolean {
    if (!ready || busyRef.current || pendingDownload) {
      notify(t("正在下载，请稍候。"), "warning");
      return false;
    }
    busyRef.current = true;
    onConfirmed();
    void performDownload(retry.plan, retry.destination);
    return true;
  }

  function closeDestinationDialog() {
    if (!busyRef.current) setPendingDownload(null);
  }

  function downloadFile(file: FileEntry) {
    requestDownload([file], false);
  }

  function downloadFiles(files: FileEntry[]) {
    requestDownload(files, files.length > 1);
  }

  function downloadSelected() {
    if (!bucket || selected.size === 0) return;
    downloadFiles(visibleFiles.filter((file) => selected.has(file.key)));
  }

  return {
    downloadFile,
    retryDownload,
    downloadFiles,
    downloadSelected,
    destinationDialog: {
      open: pendingDownload !== null,
      count: pendingDownload?.files.length ?? 0,
      onClose: closeDestinationDialog,
      onConfirm: confirmDestination,
    },
  };
}
