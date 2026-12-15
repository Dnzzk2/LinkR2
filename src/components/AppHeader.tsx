import {
  Activity,
  ArrowLeft,
  ChevronRight,
  CircleHelp,
  FolderOpen,
  Gauge,
  Languages,
  LayoutDashboard,
  Lock,
  MoreHorizontal,
  PanelLeft,
  RefreshCw,
  Search,
  Settings2,
} from "lucide-react";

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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/lib/i18n";
import { bucketAliasOf, bucketDisplayName } from "@/lib/paths";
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

const HEADER_PILL_BASE =
  "glass-pill inline-flex h-8 min-w-0 max-w-full items-center rounded-lg text-xs font-medium text-foreground";
const HEADER_ICON_PILL =
  "glass-pill inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60";
const HEADER_ACTION_PILL =
  "glass-pill hidden h-8 shrink-0 cursor-pointer items-center rounded-lg px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 md:inline-flex";

type AppHeaderProps = {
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
};

/** Unified top bar: page title/breadcrumb pills, command trigger, status pill, and mobile controls. */
export function AppHeader({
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
}: AppHeaderProps) {
  const { locale, t, toggleLocale } = useI18n();
  const lastInputWasPointer = useLastInputWasPointer();
  const activeConnection =
    connections.find((item) => item.id === activeConnectionId) ?? null;
  const activeBucketAlias = bucketAliasOf(activeConnection, bucket);
  const activeBucketLabel = bucketDisplayName(activeConnection, bucket);

  const issueConnections = connections.filter(
    (c) => Boolean(connectionIssues?.[c.id]) || connectionHealth?.[c.id] === "error",
  );
  const issueCount = issueConnections.length;

  const isBucketView = view === "objects" && Boolean(bucket);
  const pageTitleMeta =
    view === "usage"
      ? { label: t("用量与监控"), Icon: Gauge }
      : view === "activity"
        ? { label: t("操作记录"), Icon: Activity }
        : view === "preferences"
          ? { label: t("偏好设置"), Icon: Settings2 }
          : { label: t("Overview"), Icon: LayoutDashboard };

  return (
        <header
          data-window-drag
          className="relative h-12 shrink-0 select-none border-b border-border/60 bg-transparent"
        >
          <div className="app-header-inner mx-auto flex h-full w-full max-w-6xl items-center gap-2 px-5 md:px-8">
          <div
            className={cn(
              "hidden shrink-0 transition-[width,opacity,margin] duration-250 ease-[var(--ease-out)] motion-reduce:transition-none md:flex",
              sidebarOpen
                ? "pointer-events-none -mr-2 w-0 overflow-hidden opacity-0"
                : "w-8 opacity-100",
            )}
            aria-hidden={sidebarOpen}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  tabIndex={sidebarOpen ? -1 : undefined}
                  aria-label={t("展开侧边栏")}
                  onClick={onToggleSidebar}
                  className={HEADER_ICON_PILL}
                >
                  <PanelLeft className="size-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t("展开侧边栏")}</TooltipContent>
            </Tooltip>
          </div>

          <div className="flex items-center gap-2 md:hidden">
            <Brand iconOnly />
          </div>

          <div className="hidden h-full min-w-0 flex-1 items-center gap-2 md:flex">
            {isBucketView ? (
              <div className="flex min-w-0 max-w-full items-center gap-1.5">
                {bucketTab === "usage" && onBucketTabChange ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => onBucketTabChange("files")}
                        aria-label={t("返回文件")}
                        className={HEADER_ICON_PILL}
                      >
                        <ArrowLeft className="size-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>{t("返回文件")}</TooltipContent>
                  </Tooltip>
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
                    title={activeBucketAlias ? `${activeBucketAlias} (${bucket})` : bucket}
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
                <h1 className={cn(HEADER_PILL_BASE, "gap-1.5 px-3")}>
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
            aria-label={t("搜索连接、存储桶或页面")}
            title={t("搜索连接、存储桶或页面")}
            className={cn(
              HEADER_ACTION_PILL,
              "gap-2 text-muted-foreground hover:text-foreground",
            )}
          >
            <Search className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate text-left">{t("搜索")}</span>
            <span className="ml-1 flex shrink-0 items-center gap-1">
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
              title={
                issueCount > 0
                  ? t("{count} 个连接需要处理", { count: issueCount })
                  : t("所有连接状态正常")
              }
            >
              <span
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

          {!isBucketView ? (
            <div className="flex min-w-0 items-center gap-1.5 md:hidden">
              <span className={cn(HEADER_PILL_BASE, "gap-1.5 px-3")}>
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
              <span className={cn(HEADER_PILL_BASE, "gap-1.5 px-3")}>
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
              <RefreshCw className={loading ? "animate-spin" : undefined} />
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
              className="w-44"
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
                <Gauge /> {t("用量与监控")}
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
