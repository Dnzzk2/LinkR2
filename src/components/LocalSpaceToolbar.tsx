import { ArrowDown, ArrowUp, Check, FolderPlus, GripVertical, RefreshCw, Search, Upload, X } from "lucide-react";

import { PageHeader } from "@/components/PageHeader";
import { SegmentedControl, type SegmentedOption } from "@/components/SegmentedControl";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { LocalCloudFilter, LocalSortField, LocalSortState, LocalViewMode } from "@/lib/localSort";

type ToolbarProps = {
  query: string;
  onQueryChange: (query: string) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  isScrolled: boolean;
  sort: LocalSortState;
  onSort: (field: LocalSortField) => void;
  cloudFilter: LocalCloudFilter;
  onCloudFilter: (filter: LocalCloudFilter) => void;
  viewMode: LocalViewMode;
  viewOptions: readonly SegmentedOption<LocalViewMode>[];
  onViewMode: (mode: LocalViewMode) => void;
  onNewFolder: () => void;
  loading: boolean;
  onRefresh: () => void;
  importing: boolean;
  onImport: () => void;
  sortLabels: Record<LocalSortField, string>;
};

export function LocalSpaceToolbar({
  query,
  onQueryChange,
  searchInputRef,
  isScrolled,
  sort,
  onSort,
  cloudFilter,
  onCloudFilter,
  viewMode,
  viewOptions,
  onViewMode,
  onNewFolder,
  loading,
  onRefresh,
  importing,
  onImport,
  sortLabels,
}: ToolbarProps) {
  return (
    <div className={cn("app-stage-rail relative z-20 shrink-0 px-5 pt-4 pb-3 transition-[border-color] duration-150 md:px-7", isScrolled ? "border-b border-border/55" : "border-b border-transparent")}>
      <PageHeader
        left={
          <div className="relative h-8 w-full min-w-[116px] max-w-[240px]">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  onQueryChange("");
                  searchInputRef.current?.blur();
                }
              }}
              placeholder="筛选文件或来源…"
              aria-label="筛选本地文件"
              className="h-8 w-full rounded-lg bg-card/80 py-0 pr-7 pl-8 text-xs leading-none shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:bg-white/[0.04]"
            />
            {query ? (
              <button type="button" onClick={() => onQueryChange("")} aria-label="清除筛选" className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground">
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>
        }
      >
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={`排序：${sortLabels[sort.field]}`} className="btn-toolbar-secondary relative inline-flex h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition-colors @[500px]/toolbar:px-2.5">
                  {sort.field === "manual" ? <GripVertical className="size-3.5 text-muted-foreground" /> : sort.dir === "asc" ? <ArrowUp className="size-3.5 text-muted-foreground" /> : <ArrowDown className="size-3.5 text-muted-foreground" />}
                  <span className="hidden @[500px]/toolbar:inline">{sortLabels[sort.field]}</span>
                  {cloudFilter !== "all" ? <span aria-hidden className="size-1.5 rounded-full bg-[var(--brand)]" /> : null}
                </button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>排序：{sortLabels[sort.field]}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">排序方式（拖拽卡片可手动排位）</DropdownMenuLabel>
            {(["manual", "modified", "name", "size", "type"] as LocalSortField[]).map((field) => (
              <DropdownMenuItem key={field} onSelect={() => onSort(field)} className="justify-between">
                <span className="inline-flex items-center gap-2"><Check className={cn("size-3.5", sort.field === field ? "opacity-100" : "opacity-0")} /><span>{sortLabels[field]}</span></span>
                {field === "manual" ? <span className="text-[11px] text-muted-foreground">拖拽排序</span> : sort.field === field ? <span className="text-[11px] text-muted-foreground">{sort.dir === "asc" ? "升序 ↑" : "降序 ↓"}</span> : null}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">显示范围</DropdownMenuLabel>
            {([
              ["all", "全部本地项目"],
              ["local_only", "仅本地"],
              ["uploaded", "已上传"],
              ["locally_modified", "本地已修改"],
              ["cloud_missing", "云端失效"],
              ["association_error", "关联异常"],
            ] as const).map(([id, label]) => (
              <DropdownMenuItem key={id} onSelect={() => onCloudFilter(id)}><Check className={cn("size-3.5", cloudFilter === id ? "opacity-100" : "opacity-0")} /><span>{label}</span></DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <SegmentedControl value={viewMode} options={viewOptions} onChange={onViewMode} ariaLabel="切换视图" />
        <Tooltip><TooltipTrigger asChild><button type="button" aria-label="新建文件夹" onClick={onNewFolder} className="btn-toolbar-secondary inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground"><FolderPlus className="size-4" /></button></TooltipTrigger><TooltipContent>新建文件夹</TooltipContent></Tooltip>
        <Tooltip><TooltipTrigger asChild><button type="button" aria-label="刷新目录" aria-busy={loading} onClick={onRefresh} className="btn-toolbar-secondary inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground"><RefreshCw className={cn("size-3.5", loading && "animate-spin")} /></button></TooltipTrigger><TooltipContent>刷新</TooltipContent></Tooltip>
        <Button type="button" disabled={importing} onClick={onImport} className="btn-toolbar-primary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-50"><Upload className="size-3.5 shrink-0" /><span>{importing ? "导入中" : "导入"}</span></Button>
      </PageHeader>
    </div>
  );
}
