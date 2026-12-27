import { useCallback, useMemo, useState } from "react";

import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { notify } from "@/lib/notify";

type LocalSpaceMoveOptions = {
  spaceId: string;
  subpath: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  reload: (silent?: boolean) => Promise<void>;
  setSelected: (selected: Set<string>) => void;
};

/**
 * Move flow for local entries, including loading the space-wide folder list
 * that backs the destination picker.
 */
export function useLocalSpaceMove({
  spaceId,
  subpath,
  busy,
  setBusy,
  reload,
  setSelected,
}: LocalSpaceMoveOptions) {
  const { t } = useI18n();
  const [moveTargetPaths, setMoveTargetPaths] = useState<string[] | null>(null);
  const [moveDestination, setMoveDestination] = useState("");
  const [allSpaceFolders, setAllSpaceFolders] = useState<string[]>([]);
  const [loadingFolders, setLoadingFolders] = useState(false);

  const openMoveDialog = (paths: string[]) => {
    if (paths.length === 0) return;
    setMoveTargetPaths(paths);
    setMoveDestination(subpath);
    setLoadingFolders(true);
    void api
      .listLocalFolders(spaceId)
      .then((res) => setAllSpaceFolders(res.folders))
      .catch(() => setAllSpaceFolders([]))
      .finally(() => setLoadingFolders(false));
  };

  const moveEntriesTo = useCallback(
    async (paths: string[], targetSubpath: string) => {
      if (paths.length === 0 || busy) return;
      setBusy(true);
      try {
        const res = await api.moveLocalEntries(spaceId, paths, targetSubpath);
        if (res.moved.length > 0) {
          const targetName = targetSubpath
            ? targetSubpath.split("/").pop() || targetSubpath
            : t("根目录");
          notify(t(res.moved.length === 1 ? "已移动 1 项到「{name}」" : "已移动 {count} 项到「{name}」",
            { count: res.moved.length, name: targetName }), "success");
          setSelected(new Set());
          void reload(true);
        }
        if (res.errors.length > 0) {
          notify(messageOf(res.errors[0]!.message), "error");
        }
      } catch (cause) {
        notify(messageOf(cause), "error");
      } finally {
        setBusy(false);
      }
    },
    [busy, reload, setBusy, setSelected, spaceId, t],
  );

  const availableMoveFolders = useMemo(() => {
    const moving = moveTargetPaths ?? [];
    return allSpaceFolders.filter((folderPath) => {
      for (const path of moving) {
        if (folderPath === path || folderPath.startsWith(`${path}/`)) return false;
      }
      return true;
    });
  }, [allSpaceFolders, moveTargetPaths]);

  return {
    moveTargetPaths,
    setMoveTargetPaths,
    moveDestination,
    setMoveDestination,
    loadingFolders,
    availableMoveFolders,
    openMoveDialog,
    moveEntriesTo,
  };
}
