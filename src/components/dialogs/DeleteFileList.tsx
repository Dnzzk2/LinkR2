import { useId, useRef, useState } from "react";
import { Ellipsis, Folder } from "lucide-react";

import { FileTypeIcon } from "@/components/FileTypeIcon";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type DeleteFileItem = {
  name: string;
  /** Parent path including its trailing slash, e.g. `photos/2026/`. */
  directory?: string;
  size?: number;
  isFolder?: boolean;
};

export function DeleteFileList({
  items,
  limit = 6,
  className,
}: {
  items: DeleteFileItem[];
  limit?: number;
  className?: string;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  if (items.length === 0) return null;

  // Size the scrollport from the compact rows only. Wrapping paths and revealing
  // additional files must never move the centered dialog or its delete button.
  const preview = items.slice(0, Math.max(1, limit));
  const rowHeight = preview.some(item => item.directory) ? 3.5 : 2.75;
  const remaining = items.length - preview.length;

  return (
    <div className={cn("overflow-hidden rounded-xl border border-border/70 bg-muted/30", className)}>
      <ul
        id={listId}
        ref={listRef}
        className="max-h-64 divide-y divide-border/55 overflow-x-hidden overflow-y-auto overscroll-contain"
        style={{ height: `${preview.length * rowHeight}rem` }}
      >
        {(expanded ? items : preview).map((item, index) => {
          const path = (item.directory ?? "") + item.name;
          return (
            <li
              key={`${path}\0${index}`}
              aria-label={path}
              className="flex items-center gap-3 px-3 py-2 text-xs leading-4"
              style={{ minHeight: `${rowHeight}rem` }}
            >
              <span className="grid size-5 shrink-0 place-items-center text-muted-foreground" aria-hidden>
                {item.isFolder ? (
                  <Folder className="size-4" strokeWidth={1.8} />
                ) : (
                  <FileTypeIcon name={item.name} size={18} />
                )}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5 select-text">
                {expanded ? (
                  <span className="font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">{path}</span>
                ) : (
                  <>
                    <MiddleTruncate text={item.name} className="w-full font-medium" />
                    {item.directory && (
                      <span className="truncate font-mono text-[11px] text-muted-foreground">{item.directory}</span>
                    )}
                  </>
                )}
              </span>
              {typeof item.size === "number" && Number.isFinite(item.size) && (
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                  {formatBytes(item.size)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        aria-controls={listId}
        aria-expanded={expanded}
        onClick={() => {
          if (listRef.current) listRef.current.scrollTop = 0;
          setExpanded(!expanded);
        }}
        className="flex h-8 w-full cursor-pointer items-center gap-2 border-t border-border/60 px-3 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground"
      >
        <Ellipsis aria-hidden className="size-3.5" />
        {expanded ? t("收起") : remaining ? t("…还有 {count} 个", { count: remaining }) : t("查看完整路径")}
      </button>
    </div>
  );
}
