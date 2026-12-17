import { useEffect, useRef, useState } from "react";

import { ErrorState } from "@/components/ui/error-state";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/lib/i18n";

export function DocxPreview({ buffer }: { buffer: ArrayBuffer }) {
  const { t } = useI18n();
  const bodyRef = useRef<HTMLDivElement>(null);
  const styleRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    bodyRef.current?.replaceChildren();
    styleRef.current?.replaceChildren();
    setLoading(true);
    setError(null);

    import("docx-preview")
      .then(async ({ renderAsync }) => {
        if (cancelled || !bodyRef.current || !styleRef.current) return;
        await renderAsync(buffer, bodyRef.current, styleRef.current, {
          inWrapper: true,
          breakPages: true,
          renderHeaders: true,
          renderFooters: true,
          ignoreLastRenderedPageBreak: true,
        });
        if (cancelled) return;
        for (const anchor of bodyRef.current.querySelectorAll("a")) {
          const href = anchor.getAttribute("href") ?? "";
          if (/^\s*javascript:/i.test(href)) anchor.removeAttribute("href");
          anchor.target = "_blank";
          anchor.rel = "noreferrer noopener";
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : t("Word 解析失败。"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [buffer, t]);

  return (
    <ScrollArea
      axis="both"
      className="relative h-full bg-muted/40"
      viewportClassName="p-4 pr-6"
    >
      <div ref={styleRef} />
      {loading ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="text-sm text-muted-foreground">{t("解析文档…")}</p>
        </div>
      ) : null}
      {error ? (
        <ErrorState compact title={t("无法解析文档")} detail={error} className="h-full" />
      ) : null}
      <div ref={bodyRef} className="preview-docx" />
    </ScrollArea>
  );
}
