import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

import {
  ScrollArea,
  StickyHorizontalScroll,
  type ScrollLandmark,
} from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { CodeBlock } from "./CodeBlock";

function MarkdownImage({ alt, className, onLoad, ...props }: ComponentPropsWithoutRef<"img">) {
  const [loaded, setLoaded] = useState(false);
  return (
    <img
      {...props}
      alt={alt ?? ""}
      loading="lazy"
      onLoad={(event) => {
        setLoaded(true);
        onLoad?.(event);
      }}
      className={cn(
        "rounded-md bg-muted/35 transition-opacity duration-200",
        !loaded && "aspect-video w-full object-contain opacity-60",
        loaded && "opacity-100",
        className,
      )}
    />
  );
}

function headingPreview(heading: HTMLElement): string | undefined {
  let next = heading.nextElementSibling;
  while (next) {
    if (/^H[1-6]$/.test(next.tagName)) return undefined;
    const text = next.textContent?.replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 140);
    next = next.nextElementSibling;
  }
  return undefined;
}

export function MarkdownPreview({ text }: { text: string }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [landmarks, setLandmarks] = useState<ScrollLandmark[]>([]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const headings = Array.from(
      viewport.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"),
    );
    if (headings.length < 2) {
      setLandmarks([]);
      return;
    }
    const items: ScrollLandmark[] = headings.map((heading, index) => ({
      id: `md-heading-${index}`,
      getElement: () => heading,
      title: heading.textContent?.trim() || heading.tagName,
      preview: headingPreview(heading),
      tag: heading.tagName,
    }));
    setLandmarks(items);
  }, [text]);

  return (
    <ScrollArea
      axis="y"
      className="h-full"
      viewportRef={viewportRef}
      viewportClassName="markdown-preview px-5 py-4 pr-8"
      landmarks={landmarks}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          code({ className, children, ...props }) {
            const match = /language-([\w-]+)/.exec(className ?? "");
            const value = String(children).replace(/\n$/, "");
            if (match || value.includes("\n")) {
              return <CodeBlock code={value} language={match?.[1]} embedded />;
            }
            return (
              <code className={className} {...props}>
                {children}
              </code>
            );
          },
          table({ children, ...props }) {
            return (
              <StickyHorizontalScroll className="my-3 w-full">
                <table {...props}>{children}</table>
              </StickyHorizontalScroll>
            );
          },
          a({ children, ...props }) {
            return (
              <a {...props} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            );
          },
          img(props) {
            return <MarkdownImage {...props} />;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </ScrollArea>
  );
}
