import type { Dispatch, SetStateAction } from "react";
import { useCallback, useRef, useState } from "react";

import { api } from "@/lib/api";
import { localDeletePlan } from "@/lib/localDelete";
import { localDeleteResult, unknownResult, type ReportResult } from "@/lib/operationResults";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { notifyStructured } from "@/lib/notify";
import type { LocalFileEntry, LocalFolderEntry, UploadReceipt } from "@/types";

export type LocalSpaceDeleteTarget = {
  plan: ReturnType<typeof localDeletePlan>;
  names: string[];
  sizes?: number[];
  receipts: UploadReceipt[];
  isFolder?: boolean;
};

type LocalSpaceDeleteOptions = {
  report: ReportResult;
  spaceName: string;
  spaceId: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  reload: (silent?: boolean) => Promise<void>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  setPreviewIndex: (index: number | null) => void;
};

export function useLocalSpaceDelete({
  report,
  spaceName,
  spaceId,
  busy,
  setBusy,
  reload,
  setSelected,
  setPreviewIndex,
}: LocalSpaceDeleteOptions) {
  const [deleteTarget, setDeleteTarget] = useState<LocalSpaceDeleteTarget | null>(null);
  const submitting = useRef(false);
  const { t } = useI18n();

  const requestDeleteFiles = useCallback((files: LocalFileEntry[]) => {
    if (!files.length || submitting.current) return;
    setDeleteTarget({
      plan: localDeletePlan(spaceId, files),
      names: files.map(f => f.name),
      sizes: files.map(f => f.size),
      receipts: files.flatMap(f => f.uploads),
    });
  }, [spaceId]);

  function requestDeleteFolder(folder: LocalFolderEntry) {
    if (submitting.current) return;
    setDeleteTarget({
      plan: localDeletePlan(spaceId, [folder]), names: [folder.name], receipts: [], isFolder: true,
    });
  }

  async function confirmDelete() {
    if (!deleteTarget || deleteTarget.plan.spaceId !== spaceId || busy || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    const paths = deleteTarget.plan.items.map(item => item.path);
    try {
      const result = await api.deleteLocalEntries(spaceId, deleteTarget.plan.items);
      const failures = result.localErrors;
      const action = report(localDeleteResult(spaceName, paths, result.items));
      if (action) notifyStructured({
        action,
        title: t("已移入废纸篓 {count} 项，保留 {kept} 项", {
          count: result.trashed.length, kept: failures.length,
        }),
        tone: failures.length ? "warning" : "success",
      });
      setSelected(new Set(failures.map(f => f.path)));
      setPreviewIndex(null);
    } catch (cause) {
      const message = messageOf(cause);
      const action = report(unknownResult("trash", spaceName, paths, message));
      if (action) notifyStructured({ title: message, tone: "error", action });
    } finally {
      setDeleteTarget(null);
      void reload(true);
      submitting.current = false;
      setBusy(false);
    }
  }

  return {deleteTarget, setDeleteTarget, requestDeleteFiles, requestDeleteFolder, confirmDelete};
}
