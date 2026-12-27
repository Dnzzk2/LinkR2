import { Cloud, Download, FolderOpen, Info, Link, Trash2 } from "lucide-react";
import { FileListActions } from "@/components/FileListActions";
import { FILE_STATUS_BADGE } from "@/components/LocalStatusBadge";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";
import type { FileEntry, FolderEntry } from "@/types";
import {
  FileContextMenuItems,
  fileMenuParts,
  type BatchSelectionActions,
  type FileActionCallbacks,
} from "./FileContextMenuItems";

export function ObjectStatusBadge({ className }: { className?: string }) {
  const { t } = useI18n();
  return (
    <span className={cn(FILE_STATUS_BADGE, className)}>
      <Cloud className="size-3 shrink-0 text-muted-foreground" />
      <span className="truncate">{t("R2 云端")}</span>
    </span>
  );
}

export function ObjectFolderMenu({
  folder, onOpenFolder, onDeleteFolder, dropdown = false,
}: {
  folder: FolderEntry;
  onOpenFolder: (prefix: string) => void;
  onDeleteFolder: (folder: FolderEntry) => void;
  dropdown?: boolean;
}) {
  const { t } = useI18n();
  const { Content, Item, Separator } = fileMenuParts(dropdown);
  return (
    <Content {...(dropdown && { align: "end" as const })} className="w-max min-w-52 whitespace-nowrap">
      <Item onSelect={() => onOpenFolder(folder.prefix)}>
        <FolderOpen /> {t("打开")}
      </Item>
      <Separator />
      <Item variant="destructive" onSelect={() => onDeleteFolder(folder)}>
        <Trash2 /> {t("删除文件夹")}
      </Item>
    </Content>
  );
}

export function ObjectFileActions({
  file, tabStop, isSelected, selectedCount, actions, batchActions,
}: {
  file: FileEntry;
  tabStop: boolean;
  isSelected: boolean;
  selectedCount: number;
  actions: FileActionCallbacks;
  batchActions: BatchSelectionActions;
}) {
  const { t } = useI18n();
  return (
    <FileListActions
      name={file.name}
      tabStop={tabStop}
      quick={[
        { icon: Info, label: t("查看详情"), run: () => actions.onDetails(file) },
        { icon: Link, label: t("分享链接"), run: () => actions.onCopyLink(file) },
        { icon: Download, label: t("下载"), run: () => actions.onDownload(file) },
      ]}
    >
      <FileContextMenuItems
        dropdown file={file} isSelected={isSelected} selectedCount={selectedCount}
        actions={actions} batchActions={batchActions}
      />
    </FileListActions>
  );
}
