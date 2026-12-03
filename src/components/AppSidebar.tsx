import type { ReactNode } from "react";

import {
  Activity,
  FolderPlus,
  Gauge,
  Languages,
  Layers,
  LayoutDashboard,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings2,
  Shield,
  Trash2,
} from "lucide-react";

import { Brand } from "@/components/Brand";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Globe, PanelLeftClose } from "lucide-react";
import { THEME_MODE_LABEL, ThemeModeIcon } from "@/components/ThemeModeMenu";
import { ConnectionStatusDot } from "@/components/ConnectionStatusDot";
import { BucketIcon } from "@/components/Icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { maskAccount } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { bucketAliasOf, bucketDisplayName } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { ThemeMode } from "@/hooks/useTheme";
import type {
  AppView,
  BucketInfo,
  ConnectionHealth,
  ConnectionInfo,
  ConnectionIssue,
} from "@/types";

type NavItemProps = {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
};

/**
 * Workspace page entry: a brand-tinted background marks the current page. The
 * hover override keeps that tint from flipping grey (the base ghost button
 * would otherwise paint `bg-accent` on top while the pointer is over it).
 */
function NavItem({ active, label, onClick, children }: NavItemProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-current={active ? "page" : undefined}
      className={cn(
        "w-full justify-start gap-2",
        active
          ? "bg-[var(--brand-soft)] font-medium text-[var(--brand)] hover:bg-[var(--brand-soft)]! hover:text-[var(--brand)]!"
          : "text-muted-foreground",
      )}
      onClick={onClick}
    >
      {children}
      {label}
    </Button>
  );
}

type AppSidebarProps = {
  themeMode: ThemeMode;
  onCycleTheme: () => void;
  view: AppView;
  setView: (view: AppView) => void;
  bucket: string;
  activeConnectionId: string;
  connections: ConnectionInfo[];
  connectionHealth: Record<string, ConnectionHealth>;
  connectionIssues: Record<string, ConnectionIssue>;
  expandedConnections: Set<string>;
  bucketsByConnection: Record<string, BucketInfo[]>;
  loadingBuckets: Set<string>;
  setConnectionOpen: (open: boolean) => void;
  setEditingConnection: (connection: ConnectionInfo | null) => void;
  setBucketCreateFor: (connection: ConnectionInfo | null) => void;
  setPendingConnectionDelete: (connection: ConnectionInfo | null) => void;
  setBucketDeleteInput: (value: string) => void;
  setPendingBucketDelete: (
    target: { connection: ConnectionInfo; name: string } | null,
  ) => void;
  openOverview: () => void;
  openBucketEntry: (connection: ConnectionInfo, name: string) => Promise<void>;
  toggleConnectionGroup: (connection: ConnectionInfo) => Promise<void>;
  testConnection: (connection: ConnectionInfo) => Promise<void>;
  logout: () => Promise<void>;
  /** Open the repair flow for a connection whose buckets cannot be listed. */
  onFix: (connection: ConnectionInfo) => void;
  onToggleSidebar: () => void;
  onBucketAccess: (connection: ConnectionInfo, bucket: string) => void;
  onBucketCors: (connection: ConnectionInfo, bucket: string) => void;
  onBucketMaintenance: (connection: ConnectionInfo, bucket: string) => void;
  onBucketAlias: (connection: ConnectionInfo, bucket: string) => void;
};

/** Connection/bucket navigation, workspace pages and the utility footer. */
export function AppSidebar({
  themeMode,
  onCycleTheme,
  view,
  setView,
  bucket,
  activeConnectionId,
  connections,
  connectionHealth,
  connectionIssues,
  expandedConnections,
  bucketsByConnection,
  loadingBuckets,
  setConnectionOpen,
  setEditingConnection,
  setBucketCreateFor,
  setPendingConnectionDelete,
  setBucketDeleteInput,
  setPendingBucketDelete,
  openOverview,
  openBucketEntry,
  toggleConnectionGroup,
  testConnection,
  logout,
  onFix,
  onToggleSidebar,
  onBucketAccess,
  onBucketCors,
  onBucketMaintenance,
  onBucketAlias,
}: AppSidebarProps) {
  const { locale, t, toggleLocale } = useI18n();

  return (
      <aside className="app-sidebar hidden h-dvh w-60 shrink-0 select-none flex-col overflow-hidden border-r border-border bg-muted/30 px-3 pt-0 md:flex">
        {/* Desktop only: traffic lights + collapse button share this row; the
            row drags the window. In the browser it stays hidden. */}
        <div
          data-window-drag
          className="app-sidebar-header -mx-1 hidden h-12 shrink-0 items-center px-1 md:flex"
        >
          {/* Pinned to the sidebar's right edge (8px in). */}
          <div className="relative flex h-7 w-full items-center">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("收起侧边栏")}
                  onClick={onToggleSidebar}
                  className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                >
                  <PanelLeftClose />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("收起侧边栏")}</TooltipContent>
            </Tooltip>
          </div>
        </div>
        <div className="app-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-1 pb-3">
          <Brand className="px-2 pt-1" />

          <div className="space-y-1">
            <div className="relative flex h-7 items-center px-2">
              <p className="text-xs text-muted-foreground">{t("工作区")}</p>
            </div>
            <NavItem
              active={view === "objects" && !bucket}
              label={t("Overview")}
              onClick={openOverview}
            >
              <LayoutDashboard />
            </NavItem>
            <NavItem active={view === "usage"} label={t("用量与监控")} onClick={() => setView("usage")}>
              <Gauge />
            </NavItem>
          </div>

          <div className="space-y-1">
            <div className="relative flex h-7 items-center px-2">
              <p className="text-xs text-muted-foreground">{t("连接")}</p>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="absolute top-1/2 right-1 -translate-y-1/2"
                onClick={() => {
                  setEditingConnection(null);
                  setConnectionOpen(true);
                }}
                aria-label={t("添加连接")}
              >
                <Plus />
              </Button>
            </div>
            {connections.map((connection) => {
              const health = connectionHealth[connection.id] ?? "unknown";
              const issue = connectionIssues[connection.id];
              const expanded = expandedConnections.has(connection.id);
              const connectionBuckets = bucketsByConnection[connection.id];
              return (
                <div key={connection.id}>
                  <div className="relative">
                    <Button
                      type="button"
                      variant="ghost"
                      className={cn(
                        "h-auto w-full justify-start gap-2 px-2 py-1.5 pr-8",
                        connection.id === activeConnectionId
                          ? "font-medium text-foreground"
                          : "font-normal text-muted-foreground",
                      )}
                      onClick={() => {
                        if (issue) onFix(connection);
                        else void toggleConnectionGroup(connection);
                      }}
                      aria-expanded={expanded}
                      title={issue ? issue.message : undefined}
                    >
                      <span className="flex size-4 shrink-0 items-center justify-center">
                        <ConnectionStatusDot
                          health={health}
                          issue={issue}
                          className="size-2"
                        />
                      </span>
                      <span className="min-w-0 flex-1 text-left">
                        <span className="block truncate">{connection.name}</span>
                        <span className="block truncate text-[10px] font-normal text-muted-foreground">
                          {connection.accountLabel?.trim() ||
                            maskAccount(connection.accountId ?? connection.accountKey)}
                        </span>
                      </span>
                    </Button>

                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="absolute top-1/2 right-1 -translate-y-1/2 opacity-40 transition-opacity hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                          aria-label={t("设置连接 {name}", { name: connection.name })}
                        >
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent side="right" align="start" className="w-40">
                        <DropdownMenuItem
                          onSelect={() => {
                            setEditingConnection(connection);
                            setConnectionOpen(true);
                          }}
                        >
                          <Pencil /> {t("编辑")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void testConnection(connection)}>
                          <Activity /> {t("测试")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setBucketCreateFor(connection)}>
                          <FolderPlus /> {t("新建存储桶")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => setPendingConnectionDelete(connection)}
                        >
                          <Trash2 /> {t("删除")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  <div
                    data-state={expanded ? "open" : "closed"}
                    aria-hidden={!expanded}
                    inert={!expanded}
                    className={cn(
                      "grid transition-[grid-template-rows,opacity] duration-[var(--duration-sm)] ease-[var(--ease-out)] data-[state=closed]:duration-[var(--duration-xs)] data-[state=closed]:ease-[var(--ease-in)] motion-reduce:transition-none",
                      expanded
                        ? "grid-rows-[1fr] opacity-100"
                        : "grid-rows-[0fr] opacity-0",
                    )}
                  >
                    <div className="min-h-0 overflow-hidden">
                      <div className="mt-0.5 ml-4 space-y-0.5 border-l border-border/70 pl-2">
                        {connectionBuckets ? (
                          connectionBuckets.length > 0 ? (
                            connectionBuckets.map((item) => {
                              const alias = bucketAliasOf(connection, item.name);
                              const displayName = bucketDisplayName(connection, item.name);
                              return (
                              <div key={item.name} className="group relative">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  aria-current={
                                    connection.id === activeConnectionId &&
                                    view === "objects" &&
                                    item.name === bucket
                                      ? "page"
                                      : undefined
                                  }
                                  title={alias ? `${alias} (${item.name})` : item.name}
                                  className={cn(
                                    "h-8 w-full justify-start gap-2 px-2 pr-7",
                                    connection.id === activeConnectionId &&
                                      view === "objects" &&
                                      item.name === bucket
                                      ? "bg-[var(--brand-soft)] font-medium text-[var(--brand)]"
                                      : "font-normal text-muted-foreground",
                                  )}
                                  onClick={() => void openBucketEntry(connection, item.name)}
                                >
                                  <span className="flex size-4 shrink-0 items-center justify-center">
                                    <BucketIcon size={15} />
                                  </span>
                                  <span className="truncate">{displayName}</span>
                                </Button>
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-xs"
                                      className="absolute top-1/2 right-1 -translate-y-1/2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                                      aria-label={t("存储桶操作 {name}", { name: displayName })}
                                    >
                                      <MoreHorizontal />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent side="right" align="start" className="w-44">
                                    <DropdownMenuItem
                                      onSelect={() => onBucketAlias(connection, item.name)}
                                    >
                                      <Pencil /> {t("设置别名")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onSelect={() => onBucketAccess(connection, item.name)}
                                    >
                                      <Globe /> {t("公开访问")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onSelect={() => onBucketCors(connection, item.name)}
                                    >
                                      <Shield /> {t("CORS 策略")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onSelect={() => onBucketMaintenance(connection, item.name)}
                                    >
                                      <Layers /> {t("生命周期与分片")}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                      variant="destructive"
                                      onSelect={() => {
                                        setBucketDeleteInput("");
                                        setPendingBucketDelete({ connection, name: item.name });
                                      }}
                                    >
                                      <Trash2 /> {t("删除存储桶")}
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                              );
                            })
                          ) : (
                            <div className="px-2 py-1.5">
                              <p className="text-xs text-muted-foreground">{t("没有桶")}</p>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                className="-ml-1 mt-1 text-muted-foreground"
                                onClick={() => setBucketCreateFor(connection)}
                              >
                                <Plus /> {t("新建存储桶")}
                              </Button>
                            </div>
                          )
                        ) : expanded ? (
                          loadingBuckets.has(connection.id) ? (
                            <div className="space-y-1.5 py-1 pl-2" aria-hidden>
                              {[0, 1].map((row) => (
                                <div key={row} className="flex items-center gap-2 px-2">
                                  <span className="size-4 shrink-0 animate-pulse rounded bg-muted" />
                                  <span
                                    className="h-2.5 animate-pulse rounded-full bg-muted"
                                    style={{ width: row === 0 ? "60%" : "42%" }}
                                  />
                                </div>
                              ))}
                            </div>
                          ) : connectionIssues[connection.id] ? null : (
                            <p className="px-2 py-1.5 text-xs text-muted-foreground">
                              {t("读取中…")}
                            </p>
                          )
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="-mx-3 flex h-12 shrink-0 items-center border-t border-border/60 px-3">
          <div className="flex w-full items-center justify-between gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-current={view === "preferences" ? "page" : undefined}
                  aria-label={t("偏好设置")}
                  className={cn(
                    "flex-1",
                    view === "preferences"
                      ? "bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand-soft)]! hover:text-[var(--brand)]!"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => setView("preferences")}
                >
                  <Settings2 />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("偏好设置 (⌘,)")}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="flex-1 text-muted-foreground hover:text-foreground"
                  onClick={onCycleTheme}
                  aria-label={t("主题")}
                >
                  <ThemeModeIcon mode={themeMode} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {t("主题：{mode}（点击切换）", { mode: t(THEME_MODE_LABEL[themeMode]) })}
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="flex-1 text-muted-foreground hover:text-foreground"
                  onClick={toggleLocale}
                  aria-label={locale === "zh" ? "EN" : "中文"}
                >
                  <Languages />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{locale === "zh" ? "Switch to English" : "切换为中文"}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="flex-1 text-muted-foreground hover:text-destructive"
                  onClick={() => void logout()}
                  aria-label={t("锁定")}
                >
                  <Lock />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("锁定")}</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </aside>
  );
}
