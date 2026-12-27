import type { DragEventHandler, ReactNode, Ref } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";

import { FileTypeIcon } from "@/components/FileTypeIcon";
import { FolderIcon } from "@/components/Icons";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatBytes, formatDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { localFileTypeLabel, type LocalSortState } from "@/lib/localSort";
import { cn } from "@/lib/utils";

export const FOLDER_LIST_ROW =
  "group/row select-none border-b border-border/45 transition-colors last:border-0 hover:bg-muted/35";
export const FILE_LIST_ROW =
  FOLDER_LIST_ROW + " data-[state=selected]:bg-[var(--brand-soft)]/55";
export const FOLDER_DROP_TARGET =
  "bg-[var(--brand-soft)]/75 ring-1 ring-inset ring-[var(--brand)]/50";

type Column = Exclude<LocalSortState["field"], "manual">;

/** Local and R2 own their data, selection and navigation. Both use the local table layout. */
export function FileListTable({
  label, rowCount, bodyRef, sort, onSort, checked, onToggleAll, disabled, children,
}: {
  label: string;
  rowCount: number;
  bodyRef?: Ref<HTMLTableSectionElement>;
  sort: LocalSortState;
  onSort: (field: Column) => void;
  checked: boolean | "indeterminate";
  onToggleAll: (next: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const Arrow = sort.dir === "asc" ? ArrowUp : ArrowDown;
  function column(field: Column, title: string, className: string) {
    const active = sort.field === field;
    const numeric = field === "size" || field === "modified";
    const arrow = active ? <Arrow className="size-3 shrink-0" /> : null;
    return (
      <TableHead
        className={className}
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
      >
        <button
          type="button"
          onClick={() => onSort(field)}
          className={cn(
            "inline-flex h-7 cursor-pointer items-center gap-1 align-middle transition-colors hover:text-foreground",
            active && "text-foreground",
          )}
        >
          {numeric && arrow}
          {title}
          {!numeric && arrow}
        </button>
      </TableHead>
    );
  }

  return (
    <div className="@container/files overflow-clip rounded-xl border border-border/80 bg-card">
      <Table className="min-w-[360px] table-fixed" role="grid" aria-multiselectable="true" aria-label={label} aria-rowcount={rowCount}>
        <TableHeader>
          <TableRow className="border-b border-border/60 bg-muted/25 hover:bg-muted/25">
            <TableHead className="w-11 pl-3.5 text-xs font-normal text-muted-foreground">
              <Checkbox
                className="block translate-y-0!"
                checked={checked}
                disabled={disabled}
                onCheckedChange={(value) => onToggleAll(value === true)}
                aria-label={t("全选当前文件")}
              />
            </TableHead>
            {column("name", t("名称"), "text-xs font-normal text-muted-foreground")}
            {column("type", t("类型"), "hidden w-28 text-xs font-normal text-muted-foreground @[760px]/files:table-cell")}
            <TableHead className="hidden w-32 text-xs font-normal text-muted-foreground @[640px]/files:table-cell">
              {t("素材状态")}
            </TableHead>
            {column("size", t("大小"), "w-24 text-right text-xs font-normal text-muted-foreground")}
            {column("modified", t("修改时间"), "hidden w-32 text-right text-xs font-normal text-muted-foreground @[508px]/files:table-cell")}
            <TableHead className="w-24 pr-3" />
          </TableRow>
        </TableHeader>
        <TableBody ref={bodyRef} style={{ overflowAnchor: "none" }}>
          {children}
        </TableBody>
      </Table>
    </div>
  );
}

export function ParentFolderRow({
  onOpen, isDropTarget, onDragOver, onDragLeave, onDrop,
}: {
  onOpen: () => void;
  isDropTarget?: boolean;
  onDragOver?: DragEventHandler<HTMLTableRowElement>;
  onDragLeave?: DragEventHandler<HTMLTableRowElement>;
  onDrop?: DragEventHandler<HTMLTableRowElement>;
}) {
  const { t } = useI18n();
  return (
    <TableRow
      onClick={onOpen}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        "cursor-pointer border-b border-border/45 text-muted-foreground transition-colors hover:bg-muted/35 hover:text-foreground",
        isDropTarget && FOLDER_DROP_TARGET,
      )}
    >
      <TableCell className="pl-3.5" />
      <TableCell colSpan={6}>
        <div className="flex items-center gap-2.5 text-xs font-normal">
          <FolderIcon size={15} className="shrink-0 opacity-75" />
          <button type="button" onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}>.. {t("返回上一级")}</button>
        </div>
      </TableCell>
    </TableRow>
  );
}

export function FolderListCells({ name, editor, children }: {
  name: string;
  editor?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <>
      <TableCell className="pl-3.5" />
      <TableCell>
        {editor ?? (
          <div className="flex w-full min-w-0 items-center gap-2.5">
            <FolderIcon size={16} className="shrink-0 text-[var(--brand)]" />
            <span className="truncate text-[13px] leading-5 font-medium">{name}</span>
          </div>
        )}
      </TableCell>
      <TableCell className="hidden truncate text-xs text-muted-foreground @[760px]/files:table-cell">
        {t("文件夹")}
      </TableCell>
      <TableCell className="hidden text-xs text-muted-foreground/60 @[640px]/files:table-cell">—</TableCell>
      <TableCell className="text-right font-mono text-xs text-muted-foreground">—</TableCell>
      <TableCell className="hidden text-right font-mono text-xs text-muted-foreground @[508px]/files:table-cell">—</TableCell>
      <TableCell className="pr-3" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
        <div className="flex items-center justify-end gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100">
          {children}
        </div>
      </TableCell>
    </>
  );
}

type ListFile = { name: string; size?: number; lastModified?: string; contentType?: string };

export function FileListCells({
  file, tabStop, selected, onToggle, disabled, focused, editor, renderStatus, children,
}: {
  file: ListFile;
  tabStop?: boolean;
  selected?: boolean;
  onToggle?: (next: boolean) => void;
  disabled?: boolean;
  focused?: boolean;
  editor?: ReactNode;
  renderStatus: (className?: string) => ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <>
      <TableCell
        className="pl-3.5"
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {onToggle ? (
          <Checkbox
            className="block translate-y-0!"
            tabIndex={tabStop ? 0 : -1}
            checked={selected}
            disabled={disabled}
            onCheckedChange={(value) => onToggle(value === true)}
            aria-label={t("选择 {name}", { name: file.name })}
          />
        ) : null}
      </TableCell>
      <TableCell className="py-1">
        {editor ?? (
          <div className="flex min-w-0 flex-col items-start">
            <div className="flex w-full min-w-0 items-center gap-2.5">
              <FileTypeIcon name={file.name} size={16} />
              <MiddleTruncate text={file.name} className="text-[13px] leading-5 font-medium" />
            </div>
            {renderStatus("@[640px]/files:hidden")}
          </div>
        )}
      </TableCell>
      <TableCell className="hidden truncate text-xs text-muted-foreground @[760px]/files:table-cell">
        {localFileTypeLabel({ name: file.name, contentType: file.contentType ?? "" }, t)}
      </TableCell>
      <TableCell className="hidden @[640px]/files:table-cell">{renderStatus()}</TableCell>
      <TableCell className="text-right font-mono text-xs text-muted-foreground tabular-nums">
        {typeof file.size === "number" ? formatBytes(file.size) : "—"}
      </TableCell>
      <TableCell className="hidden text-right font-mono text-xs text-muted-foreground tabular-nums @[508px]/files:table-cell">
        {file.lastModified ? formatDate(file.lastModified) : "—"}
      </TableCell>
      <TableCell
        className="pr-3"
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <div
          className={cn(
            "flex items-center justify-end gap-0.5 transition-opacity duration-150",
            focused
              ? "opacity-100"
              : "opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100",
          )}
        >
          {children}
        </div>
      </TableCell>
    </>
  );
}
