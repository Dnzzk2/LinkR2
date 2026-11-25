import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Cloud,
  Gauge,
  LayoutDashboard,
  Search,
  Settings2,
} from "lucide-react";

import {
  Dialog as DialogPrimitive,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n";
import { maskAccount } from "@/lib/format";
import type { ConnectionInfo } from "@/types";
import { BucketIcon } from "./Icons";

export type PalettePage = "overview" | "usage" | "preferences";

type Item = {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  run: () => void;
};

export function CommandPalette({
  open,
  onClose,
  connections,
  buckets,
  activeConnection,
  onNavigate,
  onSelectConnection,
  onSelectBucket,
}: {
  open: boolean;
  onClose: () => void;
  connections: ConnectionInfo[];
  buckets: Array<{ name: string; connectionId: string; connectionName: string }>;
  activeConnection: ConnectionInfo | null;
  onNavigate: (page: PalettePage) => void;
  onSelectConnection: (connection: ConnectionInfo) => void;
  onSelectBucket: (connectionId: string, bucket: string) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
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
        label: t("用量与监控"),
        icon: <Gauge className="size-3.5" />,
        run: () => {
          onNavigate("usage");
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
      label: bucket.name,
      hint: bucket.connectionName,
      icon: <BucketIcon className="size-3.5" />,
      run: () => {
        onSelectBucket(bucket.connectionId, bucket.name);
        onClose();
      },
    }));

    return [...pages, ...connectionItems, ...bucketItems];
  }, [
    t,
    connections,
    buckets,
    activeConnection,
    onNavigate,
    onClose,
    onSelectConnection,
    onSelectBucket,
  ]);

  const normalized = query.trim().toLowerCase();
  const visible = normalized
    ? items.filter(
        (item) =>
          item.label.toLowerCase().includes(normalized) ||
          (item.hint ?? "").toLowerCase().includes(normalized),
      )
    : items;

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    node?.scrollIntoView({ block: "nearest" });
  }, [active]);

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
        className="gap-0 overflow-hidden p-0 shadow-lg sm:max-w-lg"
        aria-describedby={undefined}
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{t("搜索")}</DialogTitle>

        <div className="flex items-center gap-2.5 border-b border-border px-3.5">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((index) => (visible.length === 0 ? 0 : (index + 1) % visible.length));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((index) =>
                  visible.length === 0 ? 0 : (index - 1 + visible.length) % visible.length,
                );
              } else if (event.key === "Enter") {
                event.preventDefault();
                commit(active);
              }
            }}
            placeholder={t("搜索连接、存储桶或页面")}
            aria-label={t("搜索")}
            className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>

        <div ref={listRef} className="app-scroll max-h-80 overflow-y-auto p-1.5">
          {visible.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-muted-foreground">
              {t("没有匹配结果")}
            </p>
          ) : (
            visible.map((item, index) => {
              const previous = visible[index - 1];
              const showGroup = !previous || previous.group !== item.group;
              return (
                <div key={item.id}>
                  {showGroup ? (
                    <p className="px-2 pt-2 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                      {item.group}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    data-active={index === active}
                    onPointerEnter={() => setActive(index)}
                    onClick={() => commit(index)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm transition-colors ${
                      index === active ? "bg-[var(--brand-soft)] text-[var(--brand)]" : "hover:bg-muted/60"
                    }`}
                  >
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--brand-soft)] text-[var(--brand)]">
                      {item.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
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
        </div>

        <div className="flex items-center justify-between border-t border-border px-3.5 py-2 text-[10px] text-muted-foreground">
          <span>{t("↑↓ 选择 · ↵ 打开 · Esc 关闭")}</span>
          <span>{visible.length}</span>
        </div>
      </DialogContent>
    </DialogPrimitive>
  );
}
