import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { ScrollOverlay } from "@/components/ui/scroll-area";
import { highlightCode } from "@/lib/shiki";

type CodeEditorProps = {
  value: string;
  disabled?: boolean;
  language?: string;
  ariaLabel: string;
  onChange: (value: string) => void;
  onSave: () => void;
};

/**
 * Lightweight syntax-highlighted code editor: a transparent monospace textarea
 * (with visible caret and native selection) layered cleanly over a scroll-synced
 * Shiki-highlighted backdrop.
 */
export function CodeEditor({
  value,
  disabled,
  language,
  ariaLabel,
  onChange,
  onSave,
}: CodeEditorProps) {
  const [highlight, setHighlight] = useState<{ value: string; html: string } | null>(null);
  const html = highlight?.value === value ? highlight.html : null;
  const [dark, setDark] = useState(() =>
    document.documentElement.classList.contains("dark"),
  );
  const backdropRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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
    // Append a trailing newline so an empty last line matches textarea height.
    const source = value.endsWith("\n") ? `${value} ` : value;
    const timer = window.setTimeout(() => {
      void highlightCode(source, language, dark)
        .then((output) => {
          if (!cancelled) setHighlight({ value, html: output });
        })
        .catch(() => {
          if (!cancelled) setHighlight(null);
        });
    }, 30);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [value, language, dark]);

  useLayoutEffect(syncScroll, [html]);

  function syncScroll() {
    const ta = textareaRef.current;
    const bg = backdropRef.current;
    if (!ta || !bg) return;
    bg.scrollTop = ta.scrollTop;
    bg.scrollLeft = ta.scrollLeft;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      onSave();
      return;
    }
    if (!disabled && event.key === "Tab") {
      event.preventDefault();
      const el = event.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      onChange(next);
      window.requestAnimationFrame(() => {
        el.selectionStart = start + 2;
        el.selectionEnd = start + 2;
      });
    }
  }

  return (
    <div className="sb-root relative h-full w-full overflow-hidden bg-background">
      <div
        ref={backdropRef}
        aria-hidden="true"
        hidden={!html}
        className="pointer-events-none absolute inset-0 overflow-hidden [&_pre]:m-0! [&_pre]:min-h-full! [&_pre]:w-max! [&_pre]:min-w-full! [&_pre]:bg-transparent! [&_pre]:px-5! [&_pre]:py-6! md:[&_pre]:px-8! [&_pre]:font-mono! [&_pre]:text-[13px]! [&_pre]:leading-[1.75]! [&_pre]:whitespace-pre! [&_code]:font-mono! [&_code]:slashed-zero [&_code]:text-[13px]! [&_code]:leading-[1.75]!"
        style={{ tabSize: 2 }}
      >
        {html && <div dangerouslySetInnerHTML={{ __html: html }} />}
      </div>

      <textarea
        ref={textareaRef}
        value={value}
        readOnly={disabled}
        onChange={(event) => onChange(event.target.value)}
        onScroll={syncScroll}
        onKeyDown={handleKeyDown}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        aria-label={ariaLabel}
        style={{ tabSize: 2 }}
        className={
          "sb-viewport relative z-10 h-full w-full resize-none overflow-auto bg-transparent px-5 py-6 md:px-8 font-mono slashed-zero text-[13px] leading-[1.75] whitespace-pre outline-none " +
          (html ? "text-transparent caret-foreground selection:bg-primary/25" : "text-foreground caret-foreground")
        }
      />
      <ScrollOverlay viewportRef={textareaRef} axis="both" />
    </div>
  );
}
