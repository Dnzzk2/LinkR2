import {
  Activity,
  ArrowLeft,
  ChevronLeft,
  ArrowUpRight,
  ChevronRight,
  CircleHelp,
  ListChecks,
  FolderOpen,
  Gauge,
  Languages,
  LayoutDashboard,
  Lock,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Search,
  Settings2,
} from "lucide-react";

import { RefreshIcon } from "@/components/RefreshIcon";
import { Brand } from "@/components/Brand";
import { ThemeModeItems } from "@/components/ThemeModeMenu";
import { BucketIcon } from "@/components/Icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HEADER_BAR, HEADER_ICON_PILL, HEADER_PILL_BASE, HEADER_TITLE_PILL } from "@/components/ui/header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/lib/i18n";
import { bucketDisplayName } from "@/lib/paths";
import { COMMAND_KEYS } from "@/lib/platform";
import { useLastInputWasPointer } from "@/hooks/useLastInputWasPointer";
import { cn } from "@/lib/utils";
import type { ThemeMode } from "@/hooks/useTheme";
import type {
  AppView,
  BucketInfo,
  ConnectionHealth,
  ConnectionInfo,
  ConnectionIssue,
} from "@/types";

const HEADER_ACTION_PILL =
  "glass-pill hidden h-8 shrink-0 cursor-pointer items-center rounded-lg px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 md:inline-flex";

type AppHeaderProps = {
  onShowResults?: () => void;
  onBack?: () => void;
  onForward?: () => void;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  view: AppView;
  setView: (view: AppView) => void;
  bucket: string;
  bucketTab?: "files" | "usage";
  onBucketTabChange?: (next: "files" | "usage") => void;
  changeBucket: (bucket: string) => void;
  /** Path segments of the current prefix. */
  segments: string[];
  goToCrumb: (index: number) => void;
  setCommandOpen: (open: boolean) => void;
  connections: ConnectionInfo[];
  connectionHealth?: Record<string, ConnectionHealth>;
  connectionIssues?: Record<string, ConnectionIssue>;
  onOpenOverview?: () => void;
  onOpenUsageHelp?: () => void;
  onFixConnection?: (connection: ConnectionInfo) => void;
  activeConnectionId: string;
  changeConnection: (connection: ConnectionInfo) => Promise<void>;
  buckets: BucketInfo[];
  refresh: (manual?: boolean) => void;
  loading: boolean;
  logout: () => Promise<void>;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  localSpaceName?: string;
  localFullPath?: string;
  localSegments?: string[];
  onLocalCrumb?: (index: number) => void;
  onRevealLocalFolder?: () => void;
  inspectorAvailable?: boolean;
  inspectorOpen?: boolean;
  onToggleInspector?: () => void;
  /** Stretch edge-to-edge on file & local views so header, toolbar, files & footer share one exact grid. */
  fullBleed?: boolean;
};

/** Unified top bar: page title/breadcrumb pills, command trigger, status pill, and mobile controls. */
export function AppHeader({
  onShowResults,
  onBack,
  onForward,
  themeMode,
  setThemeMode,
  view,
  setView,
  bucket,
  bucketTab = "files",
  onBucketTabChange,
  changeBucket,
  segments,
  goToCrumb,
  setCommandOpen,
  connections,
  connectionHealth,
  connectionIssues,
  onOpenOverview,
  onOpenUsageHelp,
  onFixConnection,
  activeConnectionId,
  changeConnection,
  buckets,
  refresh,
  loading,
  logout,
  sidebarOpen,
  onToggleSidebar,
  localSpaceName,
  localFullPath,
  localSegments = [],
  onLocalCrumb,
  onRevealLocalFolder,
  inspectorAvailable = false,
  inspectorOpen = false,
  onToggleInspector,
  fullBleed = false,
}: AppHeaderProps) {
  const { locale, t, toggleLocale } = useI18n();
  const lastInputWasPointer = useLastInputWasPointer();
  const activeConnection =
    connections.find((item) => item.id === activeConnectionId) ?? null;
  const activeBucketLabel = bucketDisplayName(activeConnection, bucket);

  const issueConnections = connections.filter(
    (c) => Boolean(connectionIssues?.[c.id]) || connectionHealth?.[c.id] === "error",
  );
  const issueCount = issueConnections.length;

  const isBucketView = view === "objects" && Boolean(bucket);
  const isLocalView = view === "local" && Boolean(localSpaceName);
  const pageTitleMeta =
    view === "usage"
      ? { label: t("R2 用量"), Icon: Gauge }
      : view === "activity"
        ? { label: t("操作记录"), Icon: Activity }
        : view === "preferences"
          ? { label: t("偏好设置"), Icon: Settings2 }
          : view === "local"
            ? { label: localSpaceName || t("本地空间"), Icon: FolderOpen }
            : { label: t("Overview"), Icon: LayoutDashboard };

  return (
        <header
          data-window-drag
          data-app-header="true"
          data-full-bleed={fullBleed ? "true" : undefined}
          className={HEADER_BAR}
        >
          <div
            className={cn(
              "app-header-inner flex h-full w-full items-center gap-2 px-5 @container/header",
              fullBleed ? "md:px-7" : "mx-auto max-w-6xl md:px-8",
            )}
          >
          <div
            className={cn(
              "hidden shrink-0 transition-[width,opacity,margin] duration-250 ease-[var(--ease-out)] motion-reduce:transition-none md:flex",
              sidebarOpen
                ? "pointer-events-none -mr-2 w-0 overflow-hidden opacity-0"
                : "w-8 opacity-100",
            )}
            aria-hidden={sidebarOpen}
          >
            <button
              type="button"
              tabIndex={sidebarOpen ? -1 : undefined}
              aria-label={t("展开侧边栏")}
              onClick={onToggleSidebar}
              className={HEADER_ICON_PILL}
            >
              <PanelLeft className="size-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-2 md:hidden">
            <Brand iconOnly />
          </div>

          {view === "local" || view === "objects" ? (
            <div
              data-optical-font="system"
              className="glass-pill hidden h-8 shrink-0 items-stretch rounded-lg @[530px]/header:flex"
            >
              {([
                { label: t("后退"), key: "[", Icon: ChevronLeft, action: onBack },
                { label: t("前进"), key: "]", Icon: ChevronRight, action: onForward },
              ] as const).map(({ label, key, Icon, action }) => (
                <Tooltip key={key}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={label}
                      disabled={!action}
                      onClick={action}
                      className="grid h-full w-8 shrink-0 cursor-pointer appearance-none place-items-center rounded-lg p-0 leading-none text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-35"
                    >
                      <Icon aria-hidden="true" className="block size-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="z-[60]">
                    {label} <kbd className="rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10">{COMMAND_KEYS[0]}{key}</kbd>
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>
          ) : null}

          <div className="hidden h-full min-w-0 flex-1 items-center gap-2 md:flex">
            {isLocalView ? (
              <div className="flex min-w-0 max-w-full items-center gap-1.5">
                <nav
                  aria-label={t("当前路径")}
                  className={cn(HEADER_PILL_BASE, "gap-0.5 px-2 font-normal")}
                >
                  <span className="shrink-0 whitespace-nowrap pl-1 pr-0.5 text-muted-foreground">
                    {t("本地空间")}
                  </span>
                  <ChevronRight className="size-3 shrink-0 text-muted-foreground/50" />
                  <button
                    type="button"
                    className={cn(
                      "inline-flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 font-medium transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.08]",
                      localSegments.length > 0
                        ? "text-muted-foreground hover:text-foreground"
                        : "text-foreground",
                    )}
                    onClick={() => onLocalCrumb?.(-1)}
                  >
                    <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{localSpaceName}</span>
                  </button>
                  {localSegments.map((segment, index) => (
                    <span
                      key={localSegments.slice(0, index + 1).join("/")}
                      className="flex min-w-0 items-center gap-0.5"
                    >
                      <ChevronRight className="size-3 shrink-0 text-muted-foreground/50" />
                      <button
                        type="button"
                        className={cn(
                          "inline-flex h-6 min-w-0 max-w-48 cursor-pointer items-center rounded-sm px-1.5 font-medium transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.08]",
                          index === localSegments.length - 1
                            ? "text-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                        onClick={() => onLocalCrumb?.(index)}
                      >
                        <span className="truncate">{segment}</span>
                      </button>
                    </span>
                  ))}
                </nav>
                {onRevealLocalFolder ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={t("在 Finder 中打开当前文件夹")}
                        onClick={onRevealLocalFolder}
                        className={HEADER_ICON_PILL}
                      >
                        <ArrowUpRight className="size-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>
                      <span className="font-mono text-[11px]">{localFullPath || localSpaceName}</span>
                      <span className="ml-1.5 opacity-75">{t("在访达中打开")}</span>
                    </TooltipContent>
                  </Tooltip>
                ) : null}
              </div>
            ) : isBucketView ? (
              <div className="flex min-w-0 max-w-full items-center gap-1.5">
                {bucketTab === "usage" && onBucketTabChange ? (
                  <button
                    type="button"
                    onClick={() => onBucketTabChange("files")}
                    aria-label={t("返回文件")}
                    className={HEADER_ICON_PILL}
                  >
                    <ArrowLeft className="size-3.5" />
                  </button>
                ) : null}
                <nav
                  aria-label={t("当前路径")}
                  className={cn(HEADER_PILL_BASE, "gap-0.5 px-2 font-normal")}
                >
                  {activeConnection ? (
                    <>
                      <span className="max-w-28 truncate pl-1 pr-0.5 text-muted-foreground">
                        {activeConnection.name}
                      </span>
                      <ChevronRight className="size-3 shrink-0 text-muted-foreground/50" />
                    </>
                  ) : null}
                  <button
                    type="button"
                    className={cn(
                      "inline-flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 font-medium transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.08]",
                      bucketTab === "usage" || segments.length > 0
                        ? "text-muted-foreground hover:text-foreground"
                        : "text-foreground",
                    )}
                    
                    onClick={() => {
                      if (bucketTab === "usage") {
                        onBucketTabChange?.("files");
                      } else {
                        goToCrumb(-1);
                      }
                    }}
                  >
                    <BucketIcon size={13.5} className="shrink-0 text-muted-foreground" />
                    <span className="truncate">{activeBucketLabel}</span>
                  </button>
                  {bucketTab === "usage" ? (
                    <span className="flex min-w-0 items-center gap-0.5">
                      <ChevronRight className="size-3 shrink-0 text-muted-foreground/50" />
                      <h1 className="truncate px-1.5 font-medium text-foreground">
                        {t("桶内用量")}
                      </h1>
                    </span>
                  ) : (
                    segments.map((segment, index) => (
                      <span
                        key={segments.slice(0, index + 1).join("/")}
                        className="flex min-w-0 items-center gap-0.5"
                      >
                        <ChevronRight className="size-3 shrink-0 text-muted-foreground/50" />
                        <button
                          type="button"
                          className={cn(
                            "inline-flex h-6 min-w-0 max-w-48 cursor-pointer items-center rounded-sm px-1.5 font-medium transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.08]",
                            index === segments.length - 1
                              ? "text-foreground"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                          onClick={() => goToCrumb(index)}
                        >
                          <span className="truncate">{segment}</span>
                        </button>
                      </span>
                    ))
                  )}
                </nav>
              </div>
            ) : (
              <div className="flex min-w-0 max-w-full items-center gap-1.5">
                <h1 className={HEADER_TITLE_PILL}>
                  <pageTitleMeta.Icon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{pageTitleMeta.label}</span>
                </h1>
                {view === "usage" && onOpenUsageHelp ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={onOpenUsageHelp}
                        aria-label={t("用量说明")}
                        className={HEADER_ICON_PILL}
                      >
                        <CircleHelp className="size-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>{t("用量说明")}</TooltipContent>
                  </Tooltip>
                ) : null}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            aria-label={t("执行命令或跳转")}
            
            className={cn(
              HEADER_ACTION_PILL,
              "gap-2 text-muted-foreground hover:text-foreground",
            )}
          >
            <Search className="size-3.5 shrink-0" />
            <span className="hidden min-w-0 truncate text-left @[700px]/header:inline">{t("快速跳转")}</span>
            <span className="ml-1 hidden shrink-0 items-center gap-1 @[450px]/header:flex">
              {COMMAND_KEYS.map((key) => (
                <kbd
                  key={key}
                  className="rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10"
                >
                  {key}
                </kbd>
              ))}
            </span>
          </button>

          {onShowResults ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" onClick={onShowResults} aria-label={t("操作结果")} className={HEADER_ICON_PILL}>
                  <ListChecks className="size-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="z-[60]">{t("操作结果")}</TooltipContent>
            </Tooltip>
          ) : null}

          {connections.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                if (issueCount > 0 && onFixConnection) {
                  onFixConnection(issueConnections[0]);
                } else if (onOpenOverview) {
                  onOpenOverview();
                }
              }}
              className={cn(
                HEADER_ACTION_PILL,
                "min-w-[5.25rem] justify-center gap-1.5 font-medium text-foreground tabular-nums",
              )}
              
            >
              <span
                aria-hidden
                data-slot="status-dot"
                className={cn(
                  "size-2 rounded-full",
                  issueCount > 0
                    ? "bg-amber-500 shadow-[0_0_0_2.5px_rgba(245,158,11,0.22)]"
                    : "bg-[#22c55e] shadow-[0_0_0_2.5px_rgba(34,197,94,0.22)]",
                )}
              />
              <span>
                {issueCount > 0
                  ? locale === "zh"
                    ? `${issueCount} 异常`
                    : `${issueCount} ${issueCount > 1 ? "issues" : "issue"}`
                  : "All OK"}
              </span>
            </button>
          ) : null}

          {inspectorAvailable && onToggleInspector ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={t("切换详情栏")}
                  aria-pressed={inspectorOpen}
                  onClick={onToggleInspector}
                  className={cn(
                    HEADER_ICON_PILL,
                    "hidden md:inline-flex",
                    inspectorOpen && "text-[var(--brand)] hover:text-[var(--brand)]",
                  )}
                >
                  <PanelRight className="size-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {t(inspectorOpen ? "收起详情栏 (⌘I)" : "展开详情栏 (⌘I)")}
              </TooltipContent>
            </Tooltip>
          ) : null}

          {!isBucketView ? (
            <div className="flex min-w-0 items-center gap-1.5 md:hidden">
              <span className={HEADER_TITLE_PILL}>
                <pageTitleMeta.Icon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{pageTitleMeta.label}</span>
              </span>
              {view === "usage" && onOpenUsageHelp ? (
                <button
                  type="button"
                  onClick={onOpenUsageHelp}
                  aria-label={t("用量说明")}
                  className={HEADER_ICON_PILL}
                >
                  <CircleHelp className="size-3.5" />
                </button>
              ) : null}
            </div>
          ) : bucketTab === "usage" && onBucketTabChange ? (
            <div className="flex min-w-0 items-center gap-1.5 md:hidden">
              <button
                type="button"
                onClick={() => onBucketTabChange("files")}
                aria-label={t("返回文件")}
                className={HEADER_ICON_PILL}
              >
                <ArrowLeft className="size-3.5" />
              </button>
              <span className={HEADER_TITLE_PILL}>
                <span className="truncate">{t("桶内用量")}</span>
              </span>
            </div>
          ) : null}

          <div className="flex-1 md:hidden" />

          {view === "objects" && bucketTab !== "usage" ? (
            <>
              <Select
                value={activeConnectionId}
                onValueChange={(id) => {
                  const connection = connections.find((item) => item.id === id);
                  if (connection) void changeConnection(connection);
                }}
              >
                <SelectTrigger
                  className="min-w-24 max-w-36 md:hidden"
                  aria-label={t("选择连接")}
                >
                  <SelectValue placeholder={t("连接")} />
                </SelectTrigger>
                <SelectContent>
                  {connections.map((connection) => (
                    <SelectItem key={connection.id} value={connection.id}>
                      {connection.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={bucket} onValueChange={changeBucket}>
                <SelectTrigger
                  className="min-w-24 max-w-36 md:hidden"
                  aria-label={t("选择存储桶")}
                >
                  <SelectValue placeholder={t("存储桶")} />
                </SelectTrigger>
                <SelectContent>
                  {buckets.map((item) => (
                    <SelectItem key={item.name} value={item.name}>
                      {bucketDisplayName(activeConnection, item.name)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          ) : null}

          {view === "objects" && bucket && bucketTab === "files" ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="md:hidden"
              onClick={() => refresh(true)}
              aria-label={t("刷新文件")}
              aria-busy={loading}
            >
              <RefreshIcon busy={loading} className="size-4" />
            </Button>
          ) : null}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="md:hidden"
                aria-label={t("菜单")}
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-max min-w-44 whitespace-nowrap"
              onCloseAutoFocus={(event) => {
                // Keep a mouse-picked theme from leaving a focus ring behind.
                if (lastInputWasPointer.current) event.preventDefault();
              }}
            >
              <DropdownMenuItem onSelect={() => setCommandOpen(true)}>
                <Search /> {t("搜索")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setView("objects")}>
                <FolderOpen /> {t("浏览文件")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setView("usage")}>
                <Gauge /> {t("R2 用量")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setView("activity")}>
                <Activity /> {t("操作记录")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setView("preferences")}>
                <Settings2 /> {t("偏好设置")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <ThemeModeItems mode={themeMode} onSelect={setThemeMode} />
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={toggleLocale}>
                <Languages />
                {locale === "zh" ? "EN" : "中文"}
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => void logout()}>
                <Lock /> {t("锁定")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </div>
        </header>
  );
}
