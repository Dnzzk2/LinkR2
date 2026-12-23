import { useState, type ReactNode } from "react";

import {
  Activity,
  Folder,
  FolderOpen,
  FolderPlus,
  Gauge,
  Languages,
  Layers,
  LayoutDashboard,
  Link2,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings2,
  Shield,
  Trash2,
  Unlink,
} from "lucide-react";

import { Brand } from "@/components/Brand";
import { ScrollArea } from "@/components/ui/scroll-area";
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
import { formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { bucketDisplayName } from "@/lib/paths";
import { cn } from "@/lib/utils";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import { LOCAL_DRAG_MIME } from "@/lib/localSort";
import type { ThemeMode } from "@/hooks/useTheme";
import type {
  AppView,
  BucketInfo,
  ConnectionHealth,
  ConnectionInfo,
  ConnectionIssue,
  LocalSpaceSummary,
  Usage,
} from "@/types";

type NavItemProps = {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
};

function SidebarBucketGroup({ children }: { children: ReactNode }) {
  const heightRef = useAnimatedHeight<HTMLDivElement>(240);
  return (
    <div ref={heightRef} className="space-y-0.5">
      {children}
    </div>
  );
}

/**
 * Workspace page entry: a brand-tinted background marks the current page. The
 * hover override keeps that tint from flipping grey (the base ghost button
 * would otherwise paint `bg-accent` on top while the pointer is over it).
 * `font-medium` is shared by both states so selecting another page never shifts
 * label metrics or truncation.
 */
function NavItem({ active, label, onClick, children }: NavItemProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-current={active ? "page" : undefined}
      className={cn(
        "w-full justify-start gap-2.5 rounded-[9px] px-2.5 text-[13px] font-medium",
        active
          ? "bg-card/85 text-foreground shadow-[0_1px_3px_rgba(15,23,42,0.06),inset_0_1px_0_rgba(255,255,255,0.9)] hover:bg-card/90! hover:text-foreground! dark:bg-white/[0.07] dark:shadow-none"
          : "text-muted-foreground hover:text-foreground",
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
  onSelectConnection?: (connection: ConnectionInfo) => Promise<void>;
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
  usages?: Record<string, Usage>;
  warningPercent?: number;
  localSpaces?: LocalSpaceSummary[];
  activeLocalSpaceId?: string;
  onOpenLocalSpace?: (space: LocalSpaceSummary) => void;
  onCreateLocalSpace?: (mode: "create" | "link") => void;
  onRenameLocalSpace?: (space: LocalSpaceSummary) => void;
  onRemoveLocalSpace?: (space: LocalSpaceSummary) => void;
  onRevealLocalSpace?: (space: LocalSpaceSummary) => void;
  onDropLocalToBucket?: (
    spaceId: string,
    relativePaths: string[],
    connection: ConnectionInfo,
    bucketName: string,
  ) => void;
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
  testConnection,
  logout,
  onFix,
  onToggleSidebar,
  onBucketAccess,
  onBucketCors,
  onBucketMaintenance,
  onBucketAlias,
  usages,
  warningPercent = 80,
  localSpaces = [],
  activeLocalSpaceId = "",
  onOpenLocalSpace,
  onCreateLocalSpace,
  onRenameLocalSpace,
  onRemoveLocalSpace,
  onRevealLocalSpace,
  onDropLocalToBucket,
}: AppSidebarProps) {
  const { locale, t, toggleLocale } = useI18n();
  const [dropBucketKey, setDropBucketKey] = useState<string | null>(null);

  // Real free-tier storage summary across unique Cloudflare accounts.
  const guardrail = (() => {
    if (connections.length === 0) return null;
    const seen = new Set<string>();
    let usedBytes = 0;
    let quotaGB = 0;
    let hasUsage = false;
    for (const conn of connections) {
      const key = conn.accountId || conn.accountKey || conn.id;
      if (seen.has(key)) continue;
      seen.add(key);
      quotaGB += Math.max(0, conn.quota?.storageGB ?? 10);
      const u = usages?.[conn.id];
      if (u && Number.isFinite(u.storageBytes)) {
        usedBytes += Math.max(0, u.storageBytes);
        hasUsage = true;
      }
    }
    const quotaBytes = quotaGB * 1024 * 1024 * 1024;
    const pct = quotaBytes > 0 ? Math.min(100, (usedBytes / quotaBytes) * 100) : 0;
    return { usedBytes, quotaGB, pct, hasUsage };
  })();

  return (
      <aside className="app-sidebar glass-sidebar hidden h-full w-60 shrink-0 select-none flex-col overflow-hidden rounded-2xl px-3 pt-0 md:flex">
        {/* Desktop only: traffic lights + collapse button share this 48px row
            (centered at y=34px inside the 10px-inset floating glass sidebar,
            matching AppHeader's h-12 axis). */}
        <div
          data-window-drag
          className="app-sidebar-header -mx-1 hidden h-12 shrink-0 items-center px-1 md:flex"
        >
          {/* Pinned to the sidebar's right edge, level with traffic lights & AppHeader. */}
          <div className="relative flex h-7 w-full items-center">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("收起侧边栏")}
              onClick={onToggleSidebar}
              className="absolute top-1/2 right-0.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <PanelLeftClose />
            </Button>
          </div>
        </div>
        <ScrollArea
          className="-mx-3 min-h-0 flex-1"
          viewportClassName="app-scroll space-y-5 pl-3 pr-4 pb-3"
        >
          <Brand className="px-2.5 pt-1" />

          {connections.length > 0 ? (
            <div className="space-y-1">
              <div className="relative flex h-7 items-center px-2.5">
                <p className="text-[11px] font-medium tracking-wide text-muted-foreground">
                  {t("工作区")}
                </p>
              </div>
              <NavItem
                active={view === "objects" && !bucket}
                label={t("Overview")}
                onClick={openOverview}
              >
                <LayoutDashboard />
              </NavItem>
              <NavItem active={view === "usage"} label={t("R2 用量")} onClick={() => setView("usage")}>
                <Gauge />
              </NavItem>
              <NavItem
                active={view === "activity"}
                label={t("操作记录")}
                onClick={() => setView("activity")}
              >
                <Activity />
              </NavItem>
            </div>
          ) : null}

          {onCreateLocalSpace ? (
            <div className="space-y-0.5">
              <div className="group/local relative flex h-7 items-center justify-between px-2.5">
                <p className="text-[11px] font-medium tracking-wide text-muted-foreground">
                  {t("本地空间")}
                </p>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="size-5 rounded-md text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/local:opacity-100 data-[state=open]:opacity-100"
                      aria-label={t("添加本地灵感文件夹")}
                    >
                      <Plus className="size-3" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="right" align="start" className="min-w-44 whitespace-nowrap">
                    <DropdownMenuItem onSelect={() => onCreateLocalSpace("create")}>
                      <FolderPlus /> {t("新建灵感文件夹")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onCreateLocalSpace("link")}>
                      <Link2 /> {t("关联已有文件夹")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {localSpaces.length === 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 w-full justify-start gap-2.5 rounded-[9px] px-2.5 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => onCreateLocalSpace("create")}
                >
                  <FolderPlus className="size-3.5 shrink-0" />
                  <span className="truncate">{t("新建或关联文件夹")}</span>
                </Button>
              ) : (
                localSpaces.map((space) => {
                  const isActiveSpace =
                    view === "local" && activeLocalSpaceId === space.id;
                  return (
                    <div key={space.id} className="group relative">
                      <Button
                        type="button"
                        variant="ghost"
                        aria-current={isActiveSpace ? "page" : undefined}
                        className={cn(
                          "h-8 w-full justify-start gap-2.5 rounded-[9px] px-2.5 pr-7 text-[13px] font-medium",
                          isActiveSpace
                            ? "bg-card/90 text-foreground shadow-[0_1px_3px_rgba(15,23,42,0.06),inset_0_1px_0_rgba(255,255,255,0.9)] hover:bg-card! hover:text-foreground! dark:bg-white/10 dark:shadow-none"
                            : "text-muted-foreground hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.05]",
                        )}
                        onClick={() => onOpenLocalSpace?.(space)}
                      >
                        <span className="relative flex size-4 shrink-0 items-center justify-center">
                          <Folder className="size-[15px]" />
                          {!space.exists ? (
                            <span
                              className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-amber-500"
                              title="文件夹路径不存在"
                            />
                          ) : null}
                        </span>
                        <span className="truncate">{space.name}</span>
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="absolute top-1/2 right-1 -translate-y-1/2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                            aria-label={t("本地空间操作 {name}", { name: space.name })}
                          >
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent side="right" align="start" className="min-w-44 whitespace-nowrap">
                          <DropdownMenuItem onSelect={() => onRevealLocalSpace?.(space)}>
                            <FolderOpen /> {t("在 Finder 中打开")}
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => onRenameLocalSpace?.(space)}>
                            <Pencil /> {t("修改显示名称")}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => onRemoveLocalSpace?.(space)}
                          >
                            <Unlink /> {t("取消关联（不删文件）")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  );
                })
              )}
            </div>
          ) : null}

          {connections.length === 0 ? (
            <div className="space-y-1">
              <div className="relative flex h-7 items-center px-2.5">
                <p className="text-[11px] font-medium tracking-wide text-muted-foreground">
                  {t("R2 云端")}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full justify-start gap-2.5 rounded-[9px] px-2.5 text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setEditingConnection(null);
                  setConnectionOpen(true);
                }}
              >
                <Plus className="size-4" />
                <span>{t("添加连接")}</span>
              </Button>
            </div>
          ) : (
            connections.map((connection, index) => {
              const health = connectionHealth[connection.id] ?? "unknown";
              const issue = connectionIssues[connection.id];
              const connectionBuckets = bucketsByConnection[connection.id];
              return (
                <div key={connection.id} className="space-y-0.5">
                  <div className="group/conn relative flex h-7 items-center justify-between px-2.5">
                    <button
                      type="button"
                      className="flex min-w-0 items-center gap-1.5 text-left text-[11px] font-medium tracking-wide text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
                      onClick={() => {
                        if (issue) onFix(connection);
                      }}
                      
                    >
                      <span className="truncate">
                        {/^r2\b/i.test(connection.name.trim())
                          ? connection.name
                          : `R2 · ${connection.name}`}
                      </span>
                      <ConnectionStatusDot
                        health={health}
                        issue={issue}
                        className="size-1.5 shrink-0"
                      />
                    </button>

                    <div className="flex items-center gap-0.5">
                      {index === 0 ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="size-5 rounded-md text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/conn:opacity-100"
                          onClick={() => {
                            setEditingConnection(null);
                            setConnectionOpen(true);
                          }}
                          aria-label={t("添加连接")}
                        >
                          <Plus className="size-3" />
                        </Button>
                      ) : null}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="size-5 rounded-md text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/conn:opacity-100 data-[state=open]:opacity-100"
                            aria-label={t("设置连接 {name}", { name: connection.name })}
                          >
                            <MoreHorizontal className="size-3.5" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent side="right" align="start" className="min-w-48 whitespace-nowrap">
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
                          <DropdownMenuItem
                            onSelect={() => {
                              setEditingConnection(null);
                              setConnectionOpen(true);
                            }}
                          >
                            <Plus /> {t("添加连接")}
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
                  </div>

                  <SidebarBucketGroup>
                    {connectionBuckets ? (
                      connectionBuckets.length > 0 ? (
                        connectionBuckets.map((item) => {
                          const displayName = bucketDisplayName(connection, item.name);
                          const isActiveBucket =
                            connection.id === activeConnectionId &&
                            view === "objects" &&
                            item.name === bucket;
                          const bucketDragKey = `${connection.id}::${item.name}`;
                          const isDropTarget = dropBucketKey === bucketDragKey;
                          return (
                            <div
                              key={item.name}
                              className="group relative"
                              onDragOver={(e) => {
                                if (!onDropLocalToBucket) return;
                                if (e.dataTransfer.types.includes(LOCAL_DRAG_MIME)) {
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = "copy";
                                  if (dropBucketKey !== bucketDragKey) {
                                    setDropBucketKey(bucketDragKey);
                                  }
                                }
                              }}
                              onDragLeave={() => {
                                if (dropBucketKey === bucketDragKey) {
                                  setDropBucketKey(null);
                                }
                              }}
                              onDrop={(e) => {
                                if (!onDropLocalToBucket) return;
                                const raw = e.dataTransfer.getData(LOCAL_DRAG_MIME);
                                setDropBucketKey(null);
                                if (!raw) return;
                                e.preventDefault();
                                e.stopPropagation();
                                try {
                                  const parsed = JSON.parse(raw) as {
                                    spaceId?: string;
                                    relativePaths?: string[];
                                  };
                                  if (
                                    parsed.spaceId &&
                                    Array.isArray(parsed.relativePaths) &&
                                    parsed.relativePaths.length > 0
                                  ) {
                                    onDropLocalToBucket(
                                      parsed.spaceId,
                                      parsed.relativePaths,
                                      connection,
                                      item.name,
                                    );
                                  }
                                } catch {
                                  // Ignore malformed drag payload.
                                }
                              }}
                            >
                              <Button
                                type="button"
                                variant="ghost"
                                aria-current={isActiveBucket ? "page" : undefined}
                                
                                className={cn(
                                  "h-8 w-full justify-start gap-2.5 rounded-[9px] px-2.5 pr-7 text-[13px] font-medium",
                                  isDropTarget
                                    ? "bg-[var(--brand-soft)] text-[var(--brand)] ring-2 ring-[var(--brand)]/60"
                                    : isActiveBucket
                                      ? "bg-card/90 text-foreground shadow-[0_1px_3px_rgba(15,23,42,0.06),inset_0_1px_0_rgba(255,255,255,0.9)] hover:bg-card! hover:text-foreground! dark:bg-white/10 dark:shadow-none"
                                      : "text-muted-foreground hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.05]",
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
                                <DropdownMenuContent side="right" align="start" className="min-w-52 whitespace-nowrap">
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
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 w-full justify-start gap-2.5 rounded-[9px] px-2.5 text-xs text-muted-foreground hover:text-foreground"
                          onClick={() => setBucketCreateFor(connection)}
                        >
                          <Plus className="size-3.5" />
                          <span>{t("新建存储桶")}</span>
                        </Button>
                      )
                    ) : loadingBuckets.has(connection.id) || !issue ? (
                      <div className="space-y-0.5" aria-hidden>
                        {[0, 1].map((row) => (
                          <div key={row} className="flex h-8 items-center gap-2.5 px-2.5">
                            <span className="size-4 shrink-0 animate-pulse rounded bg-muted" />
                            <span
                              className="h-2.5 animate-pulse rounded-full bg-muted"
                              style={{ width: row === 0 ? "58%" : "40%" }}
                            />
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </SidebarBucketGroup>
                </div>
              );
            })
          )}
        </ScrollArea>

        {guardrail ? (
          <button
            type="button"
            onClick={() => setView("usage")}
            className="mb-2 w-full rounded-[10px] px-2.5 py-2 text-left transition-colors duration-150 hover:bg-black/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 dark:hover:bg-white/[0.05]"
          >
            <div className="flex items-baseline justify-between gap-2 text-[11px] tabular-nums">
              <span className="font-medium text-muted-foreground">
                {locale === "zh" ? "R2 存储" : "R2 Storage"}
              </span>
              <span className="text-muted-foreground">
                <strong className="font-medium text-foreground">
                  {guardrail.hasUsage ? formatBytes(guardrail.usedBytes) : "—"}
                </strong>
                {" / "}
                {guardrail.quotaGB} GB
              </span>
            </div>
            <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.08]">
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-300",
                  guardrail.pct >= warningPercent
                    ? "bg-amber-500"
                    : "bg-[var(--accent-storage)]",
                )}
                style={{ width: `${guardrail.hasUsage ? Math.max(3, guardrail.pct) : 0}%` }}
              />
            </div>
          </button>
        ) : null}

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
