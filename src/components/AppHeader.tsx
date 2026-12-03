import {
  ChevronRight,
  PanelLeft,
  FolderOpen,
  Gauge,
  Languages,
  Lock,
  MoreHorizontal,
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
import type { AppView, BucketInfo, ConnectionInfo } from "@/types";

type AppHeaderProps = {
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  view: AppView;
  setView: (view: AppView) => void;
  bucket: string;
  changeBucket: (bucket: string) => void;
  /** Path segments of the current prefix. */
  segments: string[];
  goToCrumb: (index: number) => void;
  setCommandOpen: (open: boolean) => void;
  connections: ConnectionInfo[];
  activeConnectionId: string;
  changeConnection: (connection: ConnectionInfo) => Promise<void>;
  buckets: BucketInfo[];
  refresh: (manual?: boolean) => void;
  loading: boolean;
  logout: () => Promise<void>;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
};

/** Breadcrumbs, command trigger, mobile selectors and utility menus. */
export function AppHeader({
  themeMode,
  setThemeMode,
  view,
  setView,
  bucket,
  changeBucket,
  segments,
  goToCrumb,
  setCommandOpen,
  connections,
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

  return (
        <header
          data-window-drag
          className="relative flex h-12 shrink-0 select-none items-center gap-2 border-b border-border/50 bg-background px-4"
        >
          {sidebarOpen ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("展开侧边栏")}
                  onClick={onToggleSidebar}
                  className="hidden shrink-0 text-muted-foreground md:inline-flex"
                >
                  <PanelLeft />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("展开侧边栏")}</TooltipContent>
            </Tooltip>
          )}

          <div className="flex items-center gap-2 md:hidden">
            <Brand iconOnly />
          </div>

          {view === "objects" && bucket ? (
            <nav
              aria-label={t("当前路径")}
              className="hidden min-w-0 flex-1 items-center gap-0.5 overflow-hidden text-sm md:flex"
            >
              <button
                type="button"
                className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 font-medium hover:bg-muted"
                title={activeBucketAlias ? `${activeBucketAlias} (${bucket})` : bucket}
                onClick={() => goToCrumb(-1)}
              >
                <BucketIcon size={15} className="shrink-0 text-muted-foreground" />
                <span className="truncate">{activeBucketLabel}</span>
              </button>
              {segments.map((segment, index) => (
                <span key={segments.slice(0, index + 1).join("/")} className="flex min-w-0 items-center gap-0.5">
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" />
                  <button
                    type="button"
                    className={cn(
                      "min-w-0 max-w-48 truncate rounded-md px-2 py-1",
                      index === segments.length - 1
                        ? "font-medium text-foreground"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                    onClick={() => goToCrumb(index)}
                  >
                    {segment}
                  </button>
                </span>
              ))}
            </nav>
          ) : (
            <div className="hidden flex-1 md:block" />
          )}

          {view === "objects" && bucket ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => refresh(true)}
                  aria-label={t("刷新文件")}
                  aria-busy={loading}
                  className="hidden gap-1.5 md:inline-flex"
                >
                  <RefreshCw className={loading ? "animate-spin" : undefined} />
                  <span>{t("刷新")}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("刷新文件")}</TooltipContent>
            </Tooltip>
          ) : null}

          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            aria-label={t("搜索连接、存储桶或页面")}
            title={t("搜索连接、存储桶或页面")}
            className="hidden h-8 shrink-0 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground md:inline-flex"
          >
            <Search className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate text-left">{t("搜索")}</span>
            <span className="ml-1 flex shrink-0 items-center gap-1">
              {COMMAND_KEYS.map((key) => (
                <kbd
                  key={key}
                  className="rounded border border-border/60 px-1.5 py-0.5 font-mono text-[9px] leading-none text-muted-foreground/80"
                >
                  {key}
                </kbd>
              ))}
            </span>
          </button>

          <div className="flex-1 md:hidden" />

          <Select
            value={activeConnectionId}
            onValueChange={(id) => {
              const connection = connections.find((item) => item.id === id);
              if (connection) void changeConnection(connection);
            }}
          >
            <SelectTrigger
              className="w-24 md:hidden"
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
              className="w-24 md:hidden"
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

          {view === "objects" && bucket ? (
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
              <DropdownMenuItem onSelect={() => setView("preferences")}>
                <Settings2 /> {t("偏好设置")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setView("usage")}>
                <Gauge /> {t("用量与监控")}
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

        </header>
  );
}
