import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Folder, FolderOpen } from "lucide-react";

import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { api } from "@/lib/api";
import {
  normalizeSpaceSubpath,
  readLastDownloadDir,
  writeLastDownloadDir,
  type DownloadDestination,
} from "@/lib/downloadDestination";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { LocalSpaceSummary } from "@/types";

type DownloadDestinationDialogProps = {
  open: boolean;
  count: number;
  spaces: LocalSpaceSummary[];
  initialSpaceId?: string;
  initialSubpath?: string;
  onClose: () => void;
  onConfirm: (destination: DownloadDestination) => void;
};

/**
 * Pick where cloud downloads land: an existing local material folder (local
 * space + subfolder) or another folder chosen through the native picker.
 */
export function DownloadDestinationDialog({
  open,
  count,
  spaces,
  initialSpaceId,
  initialSubpath,
  onClose,
  onConfirm,
}: DownloadDestinationDialogProps) {
  const { t } = useI18n();
  const [spaceId, setSpaceId] = useState("");
  const [subpath, setSubpath] = useState("");
  const [folders, setFolders] = useState<string[]>([]);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [customPath, setCustomPath] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folderRequestRef = useRef(0);

  const loadFolders = useCallback(async (nextSpaceId: string) => {
    const request = ++folderRequestRef.current;
    if (!nextSpaceId) {
      setFolders([]);
      setLoadingFolders(false);
      return;
    }
    setLoadingFolders(true);
    setError(null);
    try {
      const result = await api.listLocalFolders(nextSpaceId);
      if (request !== folderRequestRef.current) return;
      setFolders(result.folders);
    } catch (cause) {
      if (request !== folderRequestRef.current) return;
      setFolders([]);
      setError(messageOf(cause));
    } finally {
      if (request === folderRequestRef.current) setLoadingFolders(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setCustomPath(null);
    setPicking(false);
    setFolders([]);
    const available = spaces.filter((space) => space.exists);
    const preferred =
      available.find((space) => space.id === initialSpaceId) ?? available[0];
    const nextSpaceId = preferred?.id ?? "";
    const nextSubpath =
      preferred && preferred.id === initialSpaceId
        ? normalizeSpaceSubpath(initialSubpath ?? "")
        : "";
    setSpaceId(nextSpaceId);
    setSubpath(nextSubpath);
    void loadFolders(nextSpaceId);
  }, [open, initialSpaceId, initialSubpath, spaces, loadFolders]);

  function selectSpace(id: string) {
    setCustomPath(null);
    setSpaceId(id);
    setSubpath("");
    setError(null);
    void loadFolders(id);
  }

  function selectFolder(path: string) {
    setCustomPath(null);
    setSubpath(normalizeSpaceSubpath(path));
  }

  async function pickOtherFolder() {
    if (picking) return;
    setPicking(true);
    setError(null);
    try {
      const result = await api.pickLocalDirectory({
        title: t("选择下载保存的文件夹"),
        defaultDir: readLastDownloadDir(),
      });
      if (result.path) {
        writeLastDownloadDir(result.path);
        setCustomPath(result.path);
      }
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPicking(false);
    }
  }

  const availableSpaces = spaces.filter((space) => space.exists);
  const selectedSpace = availableSpaces.find((space) => space.id === spaceId);
  const canConfirm = customPath !== null || selectedSpace !== undefined;

  function confirm() {
    if (customPath) {
      onConfirm({ kind: "folder", path: customPath });
      return;
    }
    if (selectedSpace) {
      onConfirm({ kind: "space", spaceId: selectedSpace.id, subpath });
    }
  }

  return (
    <Dialog
      open={open}
      title={
        count > 1 ? t("下载 {count} 个文件", { count }) : t("下载到文件夹")
      }
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button type="button" disabled={!canConfirm} onClick={confirm}>
            {t("下载到此处")}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("选择已有的本地素材目录，或保存到其他文件夹。")}
        </p>

        <div className="space-y-2">
          <p className="text-xs font-medium text-foreground">{t("本地素材目录")}</p>
          {availableSpaces.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
              {t("还没有本地素材目录，请先在侧边栏新建或关联文件夹。")}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5">
                {availableSpaces.map((space) => {
                  const active = customPath === null && space.id === spaceId;
                  return (
                    <button
                      key={space.id}
                      type="button"
                      aria-label={space.name + " · " + space.rootPath}
                      aria-pressed={active}
                      onClick={() => selectSpace(space.id)}
                      className={cn(
                        "inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                        active
                          ? "border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Folder className="size-3.5 shrink-0" />
                      <span className="truncate">{space.name}</span>
                    </button>
                  );
                })}
              </div>
              {selectedSpace && !customPath ? (
                <p className="break-all text-[11px] text-muted-foreground">{selectedSpace.rootPath}</p>
              ) : null}
              <ScrollArea className="max-h-56 rounded-xl border border-border/70 bg-muted/20 p-1.5">
                {loadingFolders ? (
                  <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                    {t("读取文件夹列表…")}
                  </p>
                ) : (
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => selectFolder("")}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors",
                        customPath === null && subpath === ""
                          ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                          : "text-foreground hover:bg-muted/60",
                      )}
                    >
                      <FolderOpen className="size-3.5 shrink-0" />
                      <span className="truncate">
                        {selectedSpace?.name ?? ""}
                        {t("（根目录）")}
                      </span>
                      {customPath === null && subpath === "" ? (
                        <Check className="ml-auto size-3.5" />
                      ) : null}
                    </button>
                    {folders.map((folderPath) => {
                      const normalized = normalizeSpaceSubpath(folderPath);
                      const depth = normalized.split("/").length - 1;
                      const active = customPath === null && subpath === normalized;
                      return (
                        <button
                          key={folderPath}
                          type="button"
                          onClick={() => selectFolder(folderPath)}
                          style={{ paddingLeft: `${10 + depth * 14}px` }}
                          className={cn(
                            "flex w-full cursor-pointer items-center gap-2 rounded-lg py-2 pr-2.5 text-left text-xs font-medium transition-colors",
                            active
                              ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                              : "text-foreground hover:bg-muted/60",
                          )}
                        >
                          <Folder className="size-3.5 shrink-0 opacity-80" />
                          <span className="truncate">{normalized}</span>
                          {active ? <Check className="ml-auto size-3.5" /> : null}
                        </button>
                      );
                    })}
                  </div>
                )}
              </ScrollArea>
            </>
          )}
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium text-foreground">{t("其他文件夹")}</p>
          <button
            type="button"
            disabled={picking}
            onClick={() => void pickOtherFolder()}
            className={cn(
              "flex w-full cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors disabled:cursor-default disabled:opacity-60",
              customPath
                ? "border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            <FolderOpen className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {picking
                ? t("选择中…")
                : customPath ?? t("选择其他文件夹…")}
            </span>
            {customPath ? <Check className="size-3.5 shrink-0" /> : null}
          </button>
        </div>

        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
