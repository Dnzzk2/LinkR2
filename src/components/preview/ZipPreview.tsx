import { useEffect, useState } from "react";

import { ErrorState } from "@/components/ui/error-state";
import { ScrollArea } from "@/components/ui/scroll-area";
import { formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";

type Entry = { name: string; size: number };

export function ZipPreview({ buffer }: { buffer: ArrayBuffer }) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    import("fflate")
      .then(({ unzipSync }) => {
        let count = 0;
        let skipped = false;
        const files = unzipSync(new Uint8Array(buffer), {
          filter: (file) => {
            if (file.name.endsWith("/")) return false;
            if (count >= 500 || file.originalSize > 5 * 1024 * 1024) {
              skipped = true;
              return false;
            }
            count += 1;
            return true;
          },
        });
        const list = Object.entries(files)
          .map(([name, data]) => ({ name, size: data.length }))
          .sort((left, right) => left.name.localeCompare(right.name));
        if (!cancelled) {
          setEntries(list);
          setTruncated(skipped);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : t("ZIP 解析失败。"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [buffer, t]);

  if (loading) return <p className="p-6 text-sm text-muted-foreground">{t("解析压缩包…")}</p>;
  if (error) {
    return (
      <ErrorState compact title={t("无法解析压缩包")} detail={error} className="min-h-[40vh]" />
    );
  }

  return (
    <ScrollArea axis="both" className="h-full" viewportClassName="pr-1">
      <div className="divide-y divide-border">
        {entries.map((entry) => (
          <div
            key={entry.name}
            className="flex items-center justify-between gap-4 px-4 py-2 text-xs"
          >
            <span className="min-w-0 truncate">{entry.name}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {formatBytes(entry.size)}
            </span>
          </div>
        ))}
      </div>
      {entries.length === 0 ? (
        <p className="p-6 text-sm text-muted-foreground">{t("压缩包是空的。")}</p>
      ) : null}
      {truncated ? (
        <p className="px-4 py-2 text-xs text-muted-foreground">
          {t("仅列出部分条目，单文件超过 5 MB 的不展开。")}
        </p>
      ) : null}
    </ScrollArea>
  );
}
