import { ArrowDown, ArrowUp, Check, FolderPlus, GripVertical, ListFilter, Search, Upload, X } from "lucide-react";

import { RefreshIcon } from "@/components/RefreshIcon";
import { PageHeader } from "@/components/PageHeader";
import { SegmentedControl, type SegmentedOption } from "@/components/SegmentedControl";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/lib/i18n";
import { LOCAL_MATERIAL_STATUSES, LOCAL_STATUS_LABELS } from "@/lib/localStatus";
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
  const { t } = useI18n();
  const sortTitle = t("排序：{field}", { field: t(sortLabels[sort.field]) });
  const refreshLabel = cloudFilter === "unverified"
    ? `${t("刷新目录")} · ${t("仅核对当前可见项")}`
    : t("刷新目录");
  const filterLabel = cloudFilter === "all" ? t("全部本地项目") : t(LOCAL_STATUS_LABELS[cloudFilter]);
  const filterTitle = t("按状态筛选") + " · " + filterLabel;
  return (
    <div className={cn("app-stage-rail relative z-20 shrink-0 px-5 pt-4 pb-3 transition-[border-color] duration-150 md:px-7", isScrolled ? "border-b border-border/55" : "border-b border-transparent")}>
      <PageHeader
        left={
          <div className="relative h-8 w-full min-w-0 max-w-[240px]">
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
              placeholder={t("筛选文件或来源…")}
              aria-label={t("筛选当前目录的文件或来源")}
              className="h-8 w-full rounded-lg bg-card/80 py-0 pr-7 pl-8 text-xs leading-none shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:bg-white/[0.04]"
            />
            {query ? (
              <button type="button" onClick={() => onQueryChange("")} aria-label={t("清除筛选")} className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground">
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
                <button
                  type="button"
                  aria-label={filterTitle}
                  className={cn(
                    "btn-toolbar-secondary inline-flex h-8 min-w-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium",
                    cloudFilter !== "all" && "text-[var(--brand)]",
                  )}
                >
                  <ListFilter className="size-3.5" />
                  <span className="hidden max-w-28 truncate @[610px]/toolbar:inline">
                    {cloudFilter === "all" ? t("素材状态") : filterLabel}
                  </span>
                </button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent className="z-[60]">{filterTitle}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-max min-w-52 whitespace-nowrap">
            <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
              {t("按最近核对结果筛选")}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup value={cloudFilter} onValueChange={id => onCloudFilter(id as LocalCloudFilter)}>
              <DropdownMenuRadioItem value="all">{t("全部本地项目")}</DropdownMenuRadioItem>
              {LOCAL_MATERIAL_STATUSES.map(status => (
                <DropdownMenuRadioItem key={status} value={status}>{t(LOCAL_STATUS_LABELS[status])}</DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={sortTitle} className="btn-toolbar-secondary relative inline-flex h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition-colors @[500px]/toolbar:px-2.5">
                  {sort.field === "manual" ? <GripVertical className="size-3.5 text-muted-foreground" /> : sort.dir === "asc" ? <ArrowUp className="size-3.5 text-muted-foreground" /> : <ArrowDown className="size-3.5 text-muted-foreground" />}
                  <span className="hidden @[500px]/toolbar:inline">{t(sortLabels[sort.field])}</span>
                </button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent className="z-[60]">{sortTitle}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-max min-w-52 whitespace-nowrap">
            <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
              {t("排序方式")}
            </DropdownMenuLabel>
            {(["manual", "modified", "name", "size", "type"] as LocalSortField[]).map((field) => (
              <DropdownMenuItem key={field} onSelect={() => onSort(field)} className="justify-between">
                <span className="inline-flex items-center gap-2"><Check className={cn("size-3.5", sort.field === field ? "opacity-100" : "opacity-0")} /><span>{t(sortLabels[field])}</span></span>
                {field === "manual" ? <span className="text-xs text-muted-foreground">{t("拖拽排序")}</span> : sort.field === field ? <span className="text-xs text-muted-foreground">{t(sort.dir === "asc" ? "升序 ↑" : "降序 ↓")}</span> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <SegmentedControl value={viewMode} options={viewOptions.map(option => ({ ...option, label: t(option.label) }))} onChange={onViewMode} ariaLabel={t("切换视图")} />
        <Tooltip><TooltipTrigger asChild><button type="button" aria-label={t("新建文件夹")} onClick={onNewFolder} className="btn-toolbar-secondary inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground"><FolderPlus className="size-4" /></button></TooltipTrigger><TooltipContent>{t("新建文件夹")}</TooltipContent></Tooltip>
        <Tooltip><TooltipTrigger asChild><button type="button" aria-label={refreshLabel} aria-busy={loading} onClick={onRefresh} className="btn-toolbar-secondary inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground"><RefreshIcon busy={loading} /></button></TooltipTrigger><TooltipContent className="z-[60]">{refreshLabel}</TooltipContent></Tooltip>
        <Button type="button" disabled={importing} onClick={onImport} className="btn-toolbar-primary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-50"><Upload className="size-3.5 shrink-0" /><span>{t(importing ? "导入中" : "导入")}</span></Button>
      </PageHeader>
    </div>
  );
}
