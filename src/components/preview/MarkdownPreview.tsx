import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

import { ScrollArea, type ScrollLandmark } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { ImageSizing, labelTables } from "./RichEditor";
import { sizedImages } from "@/lib/richDocument";
import { CodeBlock } from "./CodeBlock";

function MarkdownImage({ alt, className, onLoad, ...props }: ComponentPropsWithoutRef<"img">) {
  const [loaded, setLoaded] = useState(false);
  return (
    <img
      {...props}
      alt={alt ?? ""}
      loading="lazy"
      onError={() => setLoaded(true)}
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
    labelTables(viewport);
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
    <ImageSizing>
      <ScrollArea
        axis="y"
        className="h-full"
        viewportRef={viewportRef}
        landmarks={landmarks}
      >
        <article className="markdown-preview">
          <ReactMarkdown
            remarkPlugins={[remarkGfm, sizedImages]}
            rehypePlugins={[rehypeSanitize]}
            components={{
              pre({ node }) {
                const child = node?.children[0];
                if (!child || child.type !== "element") return null;
                const language = /language-([\w-]+)/.exec(String(child.properties.className ?? ""))?.[1];
                const body = child.children[0];
                return <CodeBlock code={body?.type === "text" ? body.value.replace(/\n$/, "") : ""} language={language} embedded />;
              },
              a({ children, href }) {
                return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
              },
              img({ alt, src, width }) {
                return <MarkdownImage alt={alt} src={src} width={width} referrerPolicy="no-referrer" />;
              },
            }}
          >
            {text}
          </ReactMarkdown>
        </article>
      </ScrollArea>
    </ImageSizing>
  );
}
