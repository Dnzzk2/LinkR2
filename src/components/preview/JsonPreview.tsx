import { useMemo } from "react";

import { InlineError } from "@/components/ui/error-state";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/lib/i18n";

const MAX_ENTRIES = 300;

function primitive(value: unknown) {
  if (value === null) return <span className="json-null">null</span>;
  if (typeof value === "string") {
    return <span className="json-string">"{value}"</span>;
  }
  if (typeof value === "number") return <span className="json-number">{value}</span>;
  if (typeof value === "boolean") {
    return <span className="json-boolean">{String(value)}</span>;
  }
  return <span>{String(value)}</span>;
}

function Node({
  label,
  value,
  depth,
}: {
  label: string;
  value: unknown;
  depth: number;
}) {
  const { t } = useI18n();
  if (value === null || typeof value !== "object") {
    return (
      <div className="json-row" style={{ paddingLeft: `min(${(depth + 1) * 18}px, 38%)` }}>
        {label ? <span className="json-key">{label}: </span> : null}
        {primitive(value)}
      </div>
    );
  }

  const entries = Array.isArray(value)
    ? value.map((item, index) => [String(index), item] as const)
    : Object.entries(value as Record<string, unknown>);
  const shown = entries.slice(0, MAX_ENTRIES);
  const isArray = Array.isArray(value);

  return (
    <details className="json-node" open={depth < 2}>
      <summary className="json-row" style={{ paddingLeft: `min(${depth * 18}px, 38%)` }}>
        {label ? <span className="json-key">{label}: </span> : null}
        <span className="json-bracket">{isArray ? "[" : "{"}</span>
        <span className="json-count">{entries.length}</span>
        <span className="json-bracket">{isArray ? "]" : "}"}</span>
      </summary>
      <div>
        {shown.map(([key, item]) => (
          <Node key={key} label={isArray ? `[${key}]` : key} value={item} depth={depth + 1} />
        ))}
        {entries.length > shown.length ? (
          <div className="json-row json-more" style={{ paddingLeft: `min(${(depth + 1) * 18}px, 38%)` }}>
            {t("… 还有 {count} 项", { count: entries.length - shown.length })}
          </div>
        ) : null}
      </div>
    </details>
  );
}

export function JsonPreview({ text }: { text: string }) {
  const { t } = useI18n();
  const parsed = useMemo(() => {
    try {
      return { value: JSON.parse(text) as unknown, error: null };
    } catch (cause) {
      return { value: null, error: cause instanceof Error ? cause.message : t("JSON 解析失败") };
    }
  }, [text, t]);

  if (parsed.error) {
    return (
      <div className="flex h-full flex-col space-y-3 p-5">
        <InlineError>{parsed.error}</InlineError>
        <ScrollArea
          axis="y"
          className="min-h-0 flex-1"
          viewportClassName="preview-code-fallback p-4 pr-6 text-xs"
        >
          <pre className="m-0">{text}</pre>
        </ScrollArea>
      </div>
    );
  }

  return (
    <ScrollArea
      axis="y"
      className="h-full"
      viewportClassName="json-preview px-5 py-6 text-[13px] md:px-8"
    >
      <Node label="" value={parsed.value} depth={0} />
    </ScrollArea>
  );
}
