import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  Cloud,
  Plus,
  FolderOpen,
  FolderPlus,
  History,
  Lock,
  ListFilter,
  Gauge,
  LayoutDashboard,
  Search,
  Settings2,
  Upload,
} from "lucide-react";

import {
  Dialog as DialogPrimitive,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/lib/i18n";
import { maskAccount } from "@/lib/format";
import { cn } from "@/lib/utils";
import { compactLocalPath, type LocalCloudFilter } from "@/lib/localSort";
import { LOCAL_MATERIAL_STATUSES, LOCAL_STATUS_LABELS } from "@/lib/localStatus";
import type { ConnectionInfo, LocalSpaceSummary } from "@/types";
import type { Place } from "@/lib/location";
import { BucketIcon } from "./Icons";

export type PalettePage = "overview" | "usage" | "activity" | "preferences";

type Item = {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  run: () => void;
};

export function CommandPalette({
  recent,
  onOpenPlace,
  onLock,
  onAddConnection,
  onAddSpace,
  open,
  onClose,
  connections,
  buckets,
  activeConnection,
  onNavigate,
  localSpaces,
  onSelectLocal,
  onLocalFilter,
  onSelectConnection,
  onSelectBucket,
  onQuickUpload,
}: {
  recent: Place[];
  onOpenPlace: (place: Place) => void;
  onLock: () => void;
  onAddConnection: () => void;
  onAddSpace: () => void;
  open: boolean;
  onClose: () => void;
  connections: ConnectionInfo[];
  buckets: Array<{ name: string; alias?: string; connectionId: string; connectionName: string }>;
  activeConnection: ConnectionInfo | null;
  onNavigate: (page: PalettePage) => void;
  localSpaces: LocalSpaceSummary[];
  onSelectLocal: (space: LocalSpaceSummary) => void;
  onLocalFilter?: (filter: LocalCloudFilter) => void;
  onSelectConnection: (connection: ConnectionInfo) => void;
  onSelectBucket: (connectionId: string, bucket: string) => void;
  onQuickUpload?: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActive(0);
      return;
    }
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const pages: Item[] = [
      {
        id: "page-overview",
        group: t("页面"),
        label: t("Overview"),
        hint: t("最近 30 天"),
        icon: <LayoutDashboard className="size-3.5" />,
        run: () => {
          onNavigate("overview");
          onClose();
        },
      },
      {
        id: "page-usage",
        group: t("页面"),
        label: t("R2 用量"),
        icon: <Gauge className="size-3.5" />,
        run: () => {
          onNavigate("usage");
          onClose();
        },
      },
      {
        id: "page-activity",
        group: t("页面"),
        label: t("操作记录"),
        icon: <Activity className="size-3.5" />,
        run: () => {
          onNavigate("activity");
          onClose();
        },
      },
      {
        id: "page-preferences",
        group: t("页面"),
        label: t("偏好设置"),
        icon: <Settings2 className="size-3.5" />,
        run: () => {
          onNavigate("preferences");
          onClose();
        },
      },
    ];

    const connectionItems: Item[] = connections.map((connection) => ({
      id: `connection-${connection.id}`,
      group: t("连接"),
      label: connection.name,
      hint: `${connection.id === activeConnection?.id ? `${t("当前")} · ` : ""}${connection.accountLabel?.trim() || maskAccount(connection.accountKey)}`,
      icon: <Cloud className="size-3.5" />,
      run: () => {
        onSelectConnection(connection);
        onClose();
      },
    }));

    const bucketItems: Item[] = buckets.map((bucket) => ({
      id: `bucket-${bucket.connectionId}:${bucket.name}`,
      group: t("存储桶"),
      label: bucket.alias || bucket.name,
      hint: bucket.alias ? `${bucket.name} · ${bucket.connectionName}` : bucket.connectionName,
      icon: <BucketIcon className="size-3.5" />,
      run: () => {
        onSelectBucket(bucket.connectionId, bucket.name);
        onClose();
      },
    }));

    const actions: Item[] = onQuickUpload
      ? [
          {
            id: "action-quick-upload",
            group: t("快捷操作"),
            label: t("上传剪贴板（快捷图床）"),
            hint: "Cmd+Shift+U",
            icon: <Upload className="size-3.5" />,
            run: () => {
              onClose();
              onQuickUpload();
            },
          },
        ]
      : [];

    actions.push(...[
      { id: "space", label: t("新建或关联文件夹"), Icon: FolderPlus, run: onAddSpace },
      { id: "connection", label: t("添加连接"), Icon: Plus, run: onAddConnection },
      { id: "lock", label: t("锁定"), Icon: Lock, run: onLock },
    ].map(({ id, label, Icon, run }) => ({
      id: "action-" + id, label, group: t("快捷操作"),
      icon: <Icon className="size-3.5" />,
      run: () => { onClose(); run(); },
    })));
    const places = recent.map((place, index) => ({
      id: "recent-" + index,
      group: t("最近位置"),
      label: place.view === "local" ? place.subpath : place.prefix,
      hint: place.view === "local"
        ? localSpaces.find(space => space.id === place.spaceId)?.name
        : [connections.find(item => item.id === place.connectionId)?.name, place.bucket].join(" · "),
      icon: <History className="size-3.5" />,
      run: () => { onClose(); onOpenPlace(place); },
    }));
    const spaces = localSpaces.map((space) => ({
      id: `local-${space.id}`,
      group: t("本地空间"),
      label: space.name,
      hint: compactLocalPath(space.rootPath),
      icon: <FolderOpen className="size-3.5" />,
      run: () => {
        onSelectLocal(space);
        onClose();
      },
    }));
    const filters = onLocalFilter
      ? (["all", ...LOCAL_MATERIAL_STATUSES] as const).map((status) => ({
          id: `filter-${status}`,
          group: t("筛选本地文件"),
          label: t(status === "all" ? "全部本地项目" : LOCAL_STATUS_LABELS[status]),
          icon: <ListFilter className="size-3.5" />,
          run: () => {
            onLocalFilter(status);
            onClose();
          },
        }))
      : [];
    return [...places, ...pages, ...spaces, ...filters, ...actions, ...connectionItems, ...bucketItems];
  }, [
    recent, onOpenPlace, onLock, onAddSpace, onAddConnection,
    t,
    connections,
    buckets,
    activeConnection,
    onNavigate,
    onClose,
    localSpaces,
    onSelectLocal,
    onLocalFilter,
    onSelectConnection,
    onSelectBucket,
    onQuickUpload,
  ]);

  const normalized = query.trim().toLowerCase();
  const visible = normalized
    ? items.filter(
        (item) =>
          item.group.toLowerCase().includes(normalized) ||
          item.label.toLowerCase().includes(normalized) ||
          (item.hint ?? "").toLowerCase().includes(normalized),
      )
    : items;

  const activeIndex = Math.max(0, Math.min(active, visible.length - 1));
  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    node?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [activeIndex, normalized, open]);

  function commit(index: number) {
    visible[index]?.run();
  }

  return (
    <DialogPrimitive
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        className="top-[14vh] translate-y-0 gap-0 overflow-hidden p-0 shadow-lg sm:max-w-lg"
        aria-describedby={undefined}
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{t("执行命令或跳转")}</DialogTitle>

        <div className="flex items-center gap-2.5 border-b border-border/70 px-3.5">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={visible.length ? `${listId}-${activeIndex}` : undefined}
            autoComplete="off"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive(visible.length ? (activeIndex + 1) % visible.length : 0);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive(visible.length ? (activeIndex - 1 + visible.length) % visible.length : 0);
              } else if (event.key === "Enter") {
                event.preventDefault();
                commit(activeIndex);
              }
            }}
            placeholder={t("执行命令或跳转")}
            aria-label={t("执行命令或跳转")}
            className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <kbd className="shrink-0 rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10">
            Esc
          </kbd>
        </div>

        <ScrollArea
          variant="menu"
          className="h-80"
          viewportRef={listRef}
          viewportProps={{ id: listId, role: "listbox", "aria-label": t("执行命令或跳转"), tabIndex: -1 }}
          viewportClassName="app-scroll p-1.5"
          resolveDragGroup={(viewportY, viewport) => {
            const vpRect = viewport.getBoundingClientRect();
            const targetClientY = vpRect.top + viewportY;
            const headers = viewport.querySelectorAll<HTMLElement>("[data-palette-group]");
            let current: string | null = headers[0]?.dataset.paletteGroup ?? null;
            for (const header of headers) {
              if (header.getBoundingClientRect().top <= targetClientY) {
                current = header.dataset.paletteGroup ?? current;
              } else {
                break;
              }
            }
            return current;
          }}
        >
          {visible.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-muted-foreground">
              {t("没有匹配结果")}
            </p>
          ) : (
            visible.map((item, index) => {
              const previous = visible[index - 1];
              const showGroup = !previous || previous.group !== item.group;
              const isSelected = index === activeIndex;
              return (
                <div key={item.id} role="presentation">
                  {showGroup ? (
                    <p
                      aria-hidden="true"
                      data-palette-group={item.group}
                      className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-muted-foreground"
                    >
                      {item.group}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    role="option"
                    id={`${listId}-${index}`}
                    aria-selected={isSelected}
                    aria-label={`${item.group} · ${item.label}${item.hint ? ` · ${item.hint}` : ""}`}
                    tabIndex={-1}
                    data-active={isSelected}
                    data-optical-row="tile"
                    onPointerMove={() => setActive(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => commit(index)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors duration-100",
                      isSelected
                        ? "bg-muted/75 text-foreground"
                        : "text-foreground/85 hover:bg-muted/40",
                    )}
                  >
                    <span
                      data-optical-tile="true"
                      className={cn(
                        "flex size-6 shrink-0 items-center justify-center rounded-md transition-colors duration-100",
                        isSelected
                          ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                          : "bg-muted/60 text-muted-foreground",
                      )}
                    >
                      {item.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {item.label}
                    </span>
                    {item.hint ? (
                      <span className="max-w-[45%] shrink-0 truncate text-[11px] text-muted-foreground">
                        {item.hint}
                      </span>
                    ) : null}
                  </button>
                </div>
              );
            })
          )}
        </ScrollArea>

        <div className="flex items-center justify-between border-t border-border/70 px-3.5 py-2 text-[10px] text-muted-foreground">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="shrink-0 rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10">
                ↑↓
              </kbd>
              <span>{t("选择")}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="shrink-0 rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10">
                ↵
              </kbd>
              <span>{t("打开")}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="shrink-0 rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10">
                Esc
              </kbd>
              <span>{t("关闭")}</span>
            </span>
          </div>
          <span className="tabular-nums">{visible.length}</span>
        </div>
      </DialogContent>
    </DialogPrimitive>
  );
}
