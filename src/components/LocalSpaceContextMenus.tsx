import { useI18n } from "@/lib/i18n";
import {
  CloudUpload,
  CopyPlus,
  ExternalLink,
  Eye,
  FolderInput,
  FolderOpen,
  Info,
  Link as LinkIcon,
  Pencil,
  Trash2,
} from "lucide-react";

import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
} from "@/components/ui/context-menu";
import { useLocalSpaceWorkspace } from "@/components/LocalSpaceWorkspaceContext";
import type { LocalFileEntry, LocalFolderEntry } from "@/types";

export function LocalFileContextMenu({
  file,
  index,
}: {
  file: LocalFileEntry;
  index: number;
}) {
  const { t } = useI18n();
  const { content, view, selection, actions } = useLocalSpaceWorkspace();
  const { selected, selectedFiles, allSelectedUploaded } = selection;
  const isMulti = selected.has(file.relativePath) && selected.size > 1;

  if (isMulti) {
    return (
      <ContextMenuContent className="w-max min-w-56 whitespace-nowrap">
        <ContextMenuItem
          onSelect={() => void actions.handleCopyCloudLink(Array.from(selected))}
        >
          <LinkIcon />{" "}
          {allSelectedUploaded
            ? t("复制 {count} 条云端链接", { count: selected.size })
            : t("获取 {count} 项云端链接…", { count: selected.size })}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => actions.openPromoteDialog(Array.from(selected), "upload")}
        >
          <CloudUpload /> {t("上传 {count} 项到 R2 桶…", { count: selected.size })}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => actions.openMoveDialog(Array.from(selected))}>
          <FolderInput /> {t("移动到文件夹…")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          onSelect={() => actions.requestDeleteFiles(selectedFiles)}
        >
          <Trash2 /> {t("将 {count} 项移到废纸篓", { count: selected.size })}
          <ContextMenuShortcut>⌫</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    );
  }

  return (
    <ContextMenuContent className="w-max min-w-56 whitespace-nowrap">
      <ContextMenuItem onSelect={() => view.setPreviewIndex(index)}>
        <Eye /> {t("预览")}
        <ContextMenuShortcut>Space</ContextMenuShortcut>
      </ContextMenuItem>
      {actions.openInspector ? (
        <ContextMenuItem
          onSelect={() => {
            actions.inspectFile(file);
          }}
        >
          <Info /> {t("查看详情")}
          <ContextMenuShortcut>⌘I</ContextMenuShortcut>
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem
        onSelect={() => void actions.handleCopyCloudLink([file.relativePath])}
      >
        <LinkIcon /> {t(file.uploads.length > 0 ? "复制云端链接" : "上传并获取云端链接…")}
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => actions.openPromoteDialog([file.relativePath], "upload")}
      >
        <CloudUpload /> {t("上传 / 归档到 R2 桶…")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => actions.openMoveDialog([file.relativePath])}>
        <FolderInput /> {t("移动到文件夹…")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => void actions.duplicateEntry(file.relativePath)}>
        <CopyPlus /> {t("创建本地副本")}
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => actions.openRename(file.relativePath, file.name)}
      >
        <Pencil /> {t("重命名")}
        <ContextMenuShortcut>F2</ContextMenuShortcut>
      </ContextMenuItem>
      {file.sourcePageUrl ? (
        <ContextMenuItem
          onSelect={() => void actions.openExternalUrl(file.sourcePageUrl!)}
        >
          <ExternalLink /> {t("打开来源网页")}
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem
        onSelect={() => void actions.revealLocalEntry(content.space.id, file.relativePath)}
      >
        <FolderOpen /> {t("在 Finder 中显示")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        variant="destructive"
        onSelect={() => actions.requestDeleteFiles([file])}
      >
        <Trash2 /> {t("移到废纸篓")}
        <ContextMenuShortcut>⌫</ContextMenuShortcut>
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

export function LocalFolderContextMenu({ folder }: { folder: LocalFolderEntry }) {
  const { t } = useI18n();
  const { content, actions } = useLocalSpaceWorkspace();

  return (
    <ContextMenuContent className="w-max min-w-52 whitespace-nowrap">
      <ContextMenuItem onSelect={() => actions.onSubpathChange(folder.relativePath)}>
        <FolderOpen /> {t("打开")}
        <ContextMenuShortcut>↵</ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => actions.openMoveDialog([folder.relativePath])}>
        <FolderInput /> {t("移动到文件夹…")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => void actions.duplicateEntry(folder.relativePath)}>
        <CopyPlus /> {t("创建副本")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => actions.openRename(folder.relativePath, folder.name)}>
        <Pencil /> {t("重命名")}
        <ContextMenuShortcut>F2</ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => void actions.revealLocalEntry(content.space.id, folder.relativePath)}
      >
        <ExternalLink /> {t("在 Finder 中打开")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        variant="destructive"
        onSelect={() => actions.requestDeleteFolder(folder)}
      >
        <Trash2 /> {t("移到废纸篓")}
        <ContextMenuShortcut>⌫</ContextMenuShortcut>
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
