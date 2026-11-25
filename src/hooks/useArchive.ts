import { useRef, useState } from "react";

import { logActivity } from "@/lib/activity";
import type { Translate } from "@/lib/i18n";
import { messageOf } from "@/lib/format";
import { notify } from "@/lib/notify";
import type { ArchiveJob, FileEntry } from "@/types";

type ArchiveInput = {
  activeConnectionId: string;
  prefix: string;
  t: Translate;
};

/**
 * Streams a server-built ZIP of the selected keys and tracks download progress
 * in a corner notice. One archive at a time; a second request is refused.
 */
export function useArchive({ activeConnectionId, prefix, t }: ArchiveInput) {
  const [archiveJob, setArchiveJob] = useState<ArchiveJob | null>(null);
  const archiveController = useRef<AbortController | null>(null);

  async function startArchive(targetBucket: string, files: FileEntry[], zipPrefix = prefix) {
    if (archiveJob?.status === "running") {
      notify(t("正在打包，请等待完成。"), "warning");
      return;
    }
    const controller = new AbortController();
    archiveController.current = controller;
    setArchiveJob({ count: files.length, bytes: 0, status: "running" });

    const params = new URLSearchParams();
    for (const file of files) params.append("key", file.key);
    if (zipPrefix) params.set("prefix", zipPrefix);
    if (activeConnectionId) params.set("connection", activeConnectionId);

    try {
      const response = await fetch(
        `/api/buckets/${encodeURIComponent(targetBucket)}/archive?${params.toString()}`,
        { signal: controller.signal },
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error || `HTTP ${response.status}`);
      }
      const reader = response.body?.getReader();
      const chunks: BlobPart[] = [];
      let bytes = 0;
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            bytes += value.byteLength;
            setArchiveJob((current) => (current ? { ...current, bytes } : current));
          }
        }
      }
      const blob = new Blob(chunks, { type: "application/zip" });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `${targetBucket}${prefix ? `-${prefix.replace(/\/+$/, "").split("/").pop()}` : ""}.zip`;
      anchor.rel = "noopener";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
      setArchiveJob(null);
      if (activeConnectionId) {
        logActivity({
          type: "archive",
          connectionId: activeConnectionId,
          bucket: targetBucket,
          size: bytes,
          count: files.length,
        });
      }
      notify(t("已打包 {count} 个文件", { count: files.length }), "success");
    } catch (cause) {
      if (controller.signal.aborted) {
        setArchiveJob(null);
        notify(t("已取消打包。"), "info");
      } else {
        const message = messageOf(cause);
        setArchiveJob({ count: files.length, bytes: 0, status: "error", error: message });
        notify(message, "error");
      }
    } finally {
      if (archiveController.current === controller) archiveController.current = null;
    }
  }

  function cancelArchive() {
    archiveController.current?.abort();
  }

  return { archiveJob, setArchiveJob, startArchive, cancelArchive };
}

export type UseArchiveApi = ReturnType<typeof useArchive>;
