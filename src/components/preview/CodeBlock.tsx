import { useEffect, useState } from "react";

import { ScrollArea } from "@/components/ui/scroll-area";
import { highlightCode } from "@/lib/shiki";

const CODE_LINES: Array<{ indent: number; width: string }> = [
  { indent: 0, width: "36%" },
  { indent: 0, width: "52%" },
  { indent: 1, width: "68%" },
  { indent: 2, width: "58%" },
  { indent: 2, width: "74%" },
  { indent: 1, width: "44%" },
  { indent: 0, width: "16%" },
  { indent: 0, width: "48%" },
  { indent: 1, width: "62%" },
  { indent: 2, width: "40%" },
  { indent: 1, width: "56%" },
  { indent: 0, width: "22%" },
];

export function CodeSkeleton({ lines = 12 }: { lines?: number }) {
  const count = Math.max(1, Math.min(28, lines));
  return (
    <div className="space-y-1.5 p-4 font-mono" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => {
        const line = CODE_LINES[index % CODE_LINES.length];
        return (
          <div key={index} className="flex h-[18px] items-center gap-4">
            <div className="h-3 w-5 shrink-0 animate-pulse rounded bg-muted-foreground/10" />
            <div
              className="h-3.5 animate-pulse rounded bg-muted-foreground/15"
              style={{
                width: line.width,
                marginLeft: `${line.indent * 1.25}rem`,
                animationDelay: `${(index % 12) * 35}ms`,
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

export function CodeBlock({
  code,
  language,
  embedded = false,
}: {
  code: string;
  language?: string;
  embedded?: boolean;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [dark, setDark] = useState(() =>
    document.documentElement.classList.contains("dark"),
  );

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setDark(document.documentElement.classList.contains("dark"));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void highlightCode(code, language, dark)
      .then((output) => {
        if (!cancelled) setHtml(output);
      })
      .catch(() => {
        if (!cancelled) {
          setHtml(null);
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code, language, dark]);

  if (!html && !failed) {
    return <CodeSkeleton lines={code.split("\n").length} />;
  }

  if (!html) {
    return (
      <ScrollArea
        axis={embedded ? "x" : "both"}
        className={embedded ? "w-full" : "h-full"}
        viewportClassName="preview-code-fallback p-4 pr-6 text-xs leading-relaxed animate-in fade-in-0 duration-200"
      >
        <pre className="m-0">{code}</pre>
      </ScrollArea>
    );
  }

  return (
    <ScrollArea
      axis={embedded ? "x" : "both"}
      className={embedded ? "w-full" : "h-full"}
      viewportClassName="preview-code animate-in fade-in-0 duration-200"
    >
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </ScrollArea>
  );
}
