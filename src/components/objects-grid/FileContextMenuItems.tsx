import {
  Copy,
  Download,
  Eye,
  FileText,
  Info,
  Link2,
  Pencil,
  Trash2,
} from "lucide-react";

import {
  ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut,
} from "@/components/ui/context-menu";
import {
  DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { useI18n } from "@/lib/i18n";
import type { FileEntry } from "@/types";

// Both entry points expose the same commands, including multi-selection actions.
export function fileMenuParts(dropdown: boolean) {
  return dropdown
    ? { Content: DropdownMenuContent, Item: DropdownMenuItem, Separator: DropdownMenuSeparator, Shortcut: DropdownMenuShortcut }
    : { Content: ContextMenuContent, Item: ContextMenuItem, Separator: ContextMenuSeparator, Shortcut: ContextMenuShortcut };
}

export type FileActionCallbacks = {
  onDetails: (file: FileEntry) => void;
  onPreview: (file: FileEntry, list?: FileEntry[]) => void;
  onMove: (file: FileEntry) => void;
  onCopy: (file: FileEntry) => void;
  onDownload: (file: FileEntry) => void;
  onCopyLink: (file: FileEntry) => void;
  onCopyMarkdown: (file: FileEntry) => void;
  onDelete: (file: FileEntry) => void;
};

export type BatchSelectionActions = {
  onDownloadSelected?: () => void;
  onShareSelected?: () => void;
  onMoveSelected?: () => void;
  onCopySelected?: () => void;
  onDeleteSelected?: () => void;
};

export function FileContextMenuItems({
  file,
  isSelected,
  selectedCount,
  actions,
  batchActions,
  dropdown = false,
}: {
  file: FileEntry;
  isSelected: boolean;
  selectedCount: number;
  actions: FileActionCallbacks;
  batchActions: BatchSelectionActions;
  dropdown?: boolean;
}) {
  const { Content, Item, Separator, Shortcut } = fileMenuParts(dropdown);
  const { t } = useI18n();
  if (isSelected && selectedCount > 1) {
    return (
      <Content {...(dropdown && { align: "end" as const })} className="w-max min-w-56 whitespace-nowrap">
        <Item onSelect={() => batchActions.onDownloadSelected?.()}>
          <Download /> {t("下载 {count} 个文件", { count: selectedCount })}
          <Shortcut>⌘⇧E</Shortcut>
        </Item>
        <Item onSelect={() => batchActions.onShareSelected?.()}>
          <Link2 /> {t("分享 {count} 个文件", { count: selectedCount })}
        </Item>
        <Item onSelect={() => batchActions.onMoveSelected?.()}>
          <Pencil /> {t("移动到")}
        </Item>
        <Item onSelect={() => batchActions.onCopySelected?.()}>
          <Copy /> {t("复制到")}
        </Item>
        <Separator />
        <Item
          variant="destructive"
          onSelect={() => batchActions.onDeleteSelected?.()}
        >
          <Trash2 /> {t("删除 {count} 个文件", { count: selectedCount })}
          <Shortcut>⌫</Shortcut>
        </Item>
      </Content>
    );
  }
  return (
    <Content {...(dropdown && { align: "end" as const })} className="w-max min-w-56 whitespace-nowrap">
      <Item onSelect={() => actions.onDetails(file)}>
        <Info /> {t("详情")}
      </Item>
      <Item onSelect={() => actions.onPreview(file)}>
        <Eye /> {t("预览")}
        <Shortcut>Space</Shortcut>
      </Item>
      <Item onSelect={() => actions.onMove(file)}>
        <Pencil /> {t("重命名 / 移动")}
      </Item>
      <Item onSelect={() => actions.onCopy(file)}>
        <Copy /> {t("复制到")}
      </Item>
      <Item onSelect={() => actions.onCopyLink(file)}>
        <Link2 /> {t("分享链接")}
      </Item>
      <Item onSelect={() => actions.onCopyMarkdown(file)}>
        <FileText /> {t("复制 Markdown")}
      </Item>
      <Item onSelect={() => actions.onDownload(file)}>
        <Download /> {t("下载")}
        <Shortcut>⌘⇧E</Shortcut>
      </Item>
      <Separator />
      <Item variant="destructive" onSelect={() => actions.onDelete(file)}>
        <Trash2 /> {t("删除")}
        <Shortcut>⌫</Shortcut>
      </Item>
    </Content>
  );
}
