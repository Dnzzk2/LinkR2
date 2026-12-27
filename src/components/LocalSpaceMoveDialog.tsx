import { Check, Folder, FolderOpen } from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type LocalSpaceMoveDialogProps = {
  spaceName: string;
  targetPaths: string[] | null;
  destination: string;
  availableFolders: string[];
  loadingFolders: boolean;
  busy: boolean;
  onClose: () => void;
  onDestinationChange: (destination: string) => void;
  onConfirm: (paths: string[], destination: string) => Promise<void>;
};

export function LocalSpaceMoveDialog({
  spaceName,
  targetPaths,
  destination,
  availableFolders,
  loadingFolders,
  busy,
  onClose,
  onDestinationChange,
  onConfirm,
}: LocalSpaceMoveDialogProps) {
  const { t } = useI18n();
  return (
    <Dialog
      open={targetPaths !== null}
      title={
        targetPaths && targetPaths.length > 1
          ? t("移动 {count} 个本地项目", { count: targetPaths.length })
          : t("移动到本地文件夹")
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          <AsyncButton
            type="button"
            busy={busy}
            disabled={loadingFolders}
            onClick={() => {
              if (!targetPaths) return;
              void onConfirm(targetPaths, destination);
            }}
          >
            {t("移动到此处")}
          </AsyncButton>
        </div>
      }
    >
      <p className="text-xs text-muted-foreground">
        {t("仅在本地空间「{name}」内移动，R2 对象保持不变。", { name: spaceName })}
      </p>
      <ScrollArea className="mt-3 max-h-60 rounded-xl border border-border/70 bg-muted/20 p-1.5">
        {loadingFolders ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">
            {t("读取文件夹列表…")}
          </p>
        ) : (
          <div className="space-y-0.5">
            <button
              type="button"
              disabled={busy}
              aria-pressed={destination === ""}
              onClick={() => onDestinationChange("")}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors",
                destination === ""
                  ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                  : "text-foreground hover:bg-muted/60",
              )}
            >
              <FolderOpen className="size-3.5 shrink-0" />
              <span className="truncate">{t("{name}（根目录）", { name: spaceName })}</span>
              {destination === "" ? <Check className="ml-auto size-3.5" /> : null}
            </button>
            {availableFolders.map((folderPath) => {
              const depth = folderPath.split("/").length - 1;
              const active = destination === folderPath;
              return (
                <button
                  key={folderPath}
                  type="button"
                  disabled={busy}
                  aria-pressed={active}
                  onClick={() => onDestinationChange(folderPath)}
                  style={{ paddingLeft: `${10 + depth * 14}px` }}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-lg py-2 pr-2.5 text-left text-xs font-medium transition-colors",
                    active
                      ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                      : "text-foreground hover:bg-muted/60",
                  )}
                >
                  <Folder className="size-3.5 shrink-0 opacity-80" />
                  <span className="min-w-0 break-all">{folderPath}</span>
                  {active ? <Check className="ml-auto size-3.5" /> : null}
                </button>
              );
            })}
          </div>
        )}
      </ScrollArea>
    </Dialog>
  );
}
