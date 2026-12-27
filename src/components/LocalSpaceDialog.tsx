import { useEffect, useState } from "react";
import { FolderOpen, FolderPlus, Link2 } from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { LocalSpaceSummary } from "@/types";

export type LocalSpaceDialogMode = "create" | "link";

type LocalSpaceDialogProps = {
  open: boolean;
  initialMode: LocalSpaceDialogMode;
  defaultRoot: string;
  onClose: () => void;
  onSaved: (space: LocalSpaceSummary) => void;
};

export function LocalSpaceDialog({
  open,
  initialMode,
  defaultRoot,
  onClose,
  onSaved,
}: LocalSpaceDialogProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<LocalSpaceDialogMode>(initialMode);
  const [name, setName] = useState("");
  const [parentPath, setParentPath] = useState(defaultRoot);
  const [linkPath, setLinkPath] = useState("");
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setName("");
    setParentPath(defaultRoot);
    setLinkPath("");
    setError(null);
  }, [open, initialMode, defaultRoot]);

  const handlePickDirectory = async () => {
    setPicking(true);
    setError(null);
    try {
      const res = await api.pickLocalDirectory({
        title: t(mode === "link" ? "选择要关联的本地文件夹" : "选择存放灵感文件夹的目录"),
        defaultDir: mode === "link" ? linkPath || undefined : parentPath || undefined,
      });
      if (res.path) {
        if (mode === "link") {
          setLinkPath(res.path);
          if (!name.trim()) {
            const inferred = res.path.replace(/\/+$/, "").split("/").pop() || "";
            setName(inferred);
          }
        } else {
          setParentPath(res.path);
        }
      }
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPicking(false);
    }
  };

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (busy || picking) return;
    if (mode === "create" && !name.trim()) {
      setError("请输入灵感文件夹名称。");
      return;
    }
    if (mode === "link" && !linkPath.trim()) {
      setError("请先选择一个本地文件夹。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.createLocalSpace(
        mode === "create"
          ? { mode: "create", name: name.trim(), parentPath: parentPath || undefined }
          : { mode: "link", path: linkPath, name: name.trim() || undefined },
      );
      onSaved(res.space);
      onClose();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={t(mode === "create" ? "新建灵感文件夹" : "关联本地文件夹")}
      onClose={() => {
        if (!busy && !picking) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy || picking}>
            {t("取消")}
          </Button>
          <AsyncButton
            type="button"
            busy={busy}
            disabled={picking}
            onClick={() => void handleSubmit()}
          >
            {t(mode === "create" ? "创建并打开" : "关联并打开")}
          </AsyncButton>
        </div>
      }
    >
      <form onSubmit={(e) => void handleSubmit(e)}>
        <fieldset disabled={busy || picking} className="min-w-0 space-y-4">
          <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-muted/70 p-1">
            <button
              type="button"
              aria-pressed={mode === "create"}
              onClick={() => {
                setMode("create");
                setError(null);
              }}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors",
                mode === "create"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <FolderPlus className="size-3.5" />
              {t("新建灵感文件夹")}
            </button>
            <button
              type="button"
              aria-pressed={mode === "link"}
              onClick={() => {
                setMode("link");
                setError(null);
              }}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors",
                mode === "link"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Link2 className="size-3.5" />
              {t("关联已有文件夹")}
            </button>
          </div>

          {mode === "create" ? (
            <>
              <div className="space-y-1.5">
                <label htmlFor="space-name" className="text-xs font-medium text-foreground">{t("文件夹名称")}</label>
                <Input
                  id="space-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("例如：UI 灵感、配色参考、动效")}
                  autoFocus
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="space-parent" className="text-xs font-medium text-foreground">{t("保存位置")}</label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-6 gap-1 px-2 text-[11px]"
                    disabled={picking}
                    onClick={() => void handlePickDirectory()}
                  >
                    <FolderOpen className="size-3" />
                    {t("更改位置…")}
                  </Button>
                </div>
                <Input
                  id="space-parent"
                  value={parentPath}
                  onChange={(e) => setParentPath(e.target.value)}
                  className="font-mono text-xs"
                  placeholder={defaultRoot}
                />
                <p className="text-[11px] text-muted-foreground">
                  {t("将在这里新建一个本地文件夹，可在 Finder 中打开。文件不会自动上传。")}
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="space-path" className="text-xs font-medium text-foreground">{t("本地目录路径")}</label>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="h-7 gap-1.5 px-2.5 text-xs"
                    disabled={picking}
                    onClick={() => void handlePickDirectory()}
                  >
                    <FolderOpen className="size-3.5" />
                    {t(picking ? "选择中…" : "选择文件夹…")}
                  </Button>
                </div>
                <Input
                  id="space-path"
                  value={linkPath}
                  onChange={(e) => setLinkPath(e.target.value)}
                  className="font-mono text-xs"
                  placeholder="/Users/.../Pictures/Inspiration"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="space-label" className="text-xs font-medium text-foreground">{t("显示名称（可选）")}</label>
                <Input
                  id="space-label"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("默认使用文件夹原名")}
                />
                <p className="text-[11px] text-muted-foreground">
                  {t("关联后，移动、重命名和删除会直接作用于磁盘文件。关联不会自动上传，取消关联会保留文件。")}
                </p>
              </div>
            </>
          )}

          {error ? <p role="alert" className="text-xs text-destructive">{t(error)}</p> : null}
        </fieldset>
      </form>
    </Dialog>
  );
}
