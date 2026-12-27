import {
  Copy,
  Download,
  FolderOpen,
  Info,
  Link2,
  MoreHorizontal,
  Pencil,
  Square,
  Trash2,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InlineError } from "@/components/ui/error-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatBytes, formatDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { FileEntry } from "@/types";
import { FileTypeIcon } from "./FileTypeIcon";
import { MiddleTruncate } from "./MiddleTruncate";

export type GlobalSearchState = {
  query: string;
  results: FileEntry[];
  scanned: number;
  pages: number;
  running: boolean;
  complete: boolean;
  mode: "prefix" | "bucket";
  limited?: boolean;
  error?: string;
};

const ZH_NUMBER_FORMAT = new Intl.NumberFormat("zh-CN");

function number(value: number): string {
  return ZH_NUMBER_FORMAT.format(value);
}

export function GlobalSearchResults({
  state,
  onStop,
  onExit,
  onPreview,
  onDownload,
  onDetails,
  onOpenFolder,
  onCopyLink,
  onMove,
  onCopy,
  onDelete,
  selected,
  onToggle,
  onToggleAll,
  onDownloadSelected,
  onDeleteSelected,
  onClearSelection,
}: {
  state: GlobalSearchState;
  onStop: () => void;
  onExit: () => void;
  onPreview: (file: FileEntry, list?: FileEntry[]) => void;
  onDownload: (file: FileEntry) => void;
  onDetails: (file: FileEntry) => void;
  onOpenFolder: (prefix: string) => void;
  onCopyLink: (file: FileEntry) => void;
  onMove: (file: FileEntry) => void;
  onCopy: (file: FileEntry) => void;
  onDelete: (file: FileEntry) => void;
  selected: Set<string>;
  onToggle: (key: string, selected: boolean) => void;
  onToggleAll: (selected: boolean) => void;
  onDownloadSelected: () => void;
  onDeleteSelected: () => void;
  onClearSelection: () => void;
}) {
  const { t } = useI18n();
  const status = state.error
    ? t("扫描失败")
    : state.running
      ? t("扫描中…")
      : state.complete
        ? t("扫描完成")
        : t("已停止");

  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">
            {t(state.mode === "prefix" ? "前缀搜索" : "全局搜索")} · {state.query}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
            {status} · {t("已扫描 {count} 个对象", { count: number(state.scanned) })} ·{" "}
            {t("{count} 次 List", { count: number(state.pages) })} ·{" "}
            {t("{count} 个匹配", { count: number(state.results.length) })}
            {state.limited ? ` · ${t("已达上限")}` : ""}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {state.running ? (
            <Button type="button" variant="outline" size="sm" onClick={onStop}>
              <Square /> {t("停止")}
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="sm" onClick={onExit}>
            <X /> {t("关闭")}
          </Button>
        </div>
      </div>

      <div
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-[var(--duration-sm)] ease-[var(--ease-out-strong)] motion-reduce:transition-none",
          state.error ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden">
          {state.error ? (
            <InlineError className="mx-4 my-3">{state.error}</InlineError>
          ) : null}
        </div>
      </div>

      <div
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-[var(--duration-sm)] ease-[var(--ease-out-strong)] motion-reduce:transition-none",
          state.results.length > 0 ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden">
          {state.results.length > 0 ? (
            <div className="flex min-h-12 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
              <Checkbox
                checked={
                  selected.size === 0
                    ? false
                    : selected.size === state.results.length
                      ? true
                      : "indeterminate"
                }
                onCheckedChange={(value) => onToggleAll(value === true)}
                aria-label={t("全选当前列出的文件")}
              />
              <span className="min-w-[8ch] text-xs text-muted-foreground tabular-nums">
                {selected.size > 0
                  ? t("已选 {count} 项", { count: number(selected.size) })
                  : t("全选")}
              </span>
              {selected.size > 0 ? (
                <div className="ml-auto flex items-center gap-1.5">
                  <Button type="button" variant="outline" size="sm" onClick={onDownloadSelected}>
                    <Download /> {t("下载")}
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={onDeleteSelected}>
                    <Trash2 /> {t("删除")}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={onClearSelection}>
                    {t("清空选择")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {state.results.length > 0 ? (
        <ScrollArea
          className="data-refresh-in max-h-[60vh]"
          viewportClassName="app-scroll divide-y divide-border"
        >
          {state.results.map((file) => {
            const slash = file.key.lastIndexOf("/");
            const name = slash >= 0 ? file.key.slice(slash + 1) : file.key;
            const parent = slash >= 0 ? file.key.slice(0, slash + 1) : "";

            return (
              <div
                key={file.key}
                className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
              >
                <Checkbox
                  checked={selected.has(file.key)}
                  onCheckedChange={(value) => onToggle(file.key, value === true)}
                  aria-label={t("选择 {name}", { name })}
                />
                <FileTypeIcon name={file.key} size={16} className="shrink-0" />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    className="block max-w-full text-left text-sm hover:underline"
                    onClick={() => onPreview(file, state.results)}
                  >
                    <MiddleTruncate text={name} />
                  </button>
                  <button
                    type="button"
                    className="inline-flex max-w-full items-center gap-1 text-left text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => onOpenFolder(parent)}
                  >
                    <FolderOpen className="size-3 shrink-0" />
                    <span className="truncate">{parent || "/"}</span>
                  </button>
                </div>
                <span className="hidden shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:block">
                  {formatBytes(file.size)}
                </span>
                <span className="hidden shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:block">
                  {formatDate(file.lastModified)}
                </span>
                <div className="flex shrink-0 gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("详情 {name}", { name })}
                    onClick={() => onDetails(file)}
                  >
                    <Info />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("下载 {name}", { name })}
                    onClick={() => onDownload(file)}
                  >
                    <Download />
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("更多操作")}
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-max min-w-44 whitespace-nowrap">
                      <DropdownMenuItem onSelect={() => onCopyLink(file)}>
                        <Link2 /> {t("复制链接")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onMove(file)}>
                        <Pencil /> {t("重命名 / 移动")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onCopy(file)}>
                        <Copy /> {t("复制到")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => onDelete(file)}>
                        <Trash2 /> {t("删除")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            );
          })}
        </ScrollArea>
      ) : (
        <div className="data-empty-in px-4 py-8 text-center text-sm text-muted-foreground">
          {state.running
            ? t("扫描中，匹配的文件会出现在这里…")
            : state.error
              ? t("可以关闭后重试。")
              : t("没有匹配的文件。")}
        </div>
      )}
    </div>
  );
}
