import { useState, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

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

export function MarkdownPreview({ text }: { text: string }) {
  return (
    <div className="markdown-preview max-h-[65vh] overflow-auto px-5 py-4">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          code({ className, children, ...props }) {
            const match = /language-([\w-]+)/.exec(className ?? "");
            const value = String(children).replace(/\n$/, "");
            if (match || value.includes("\n")) {
              return <CodeBlock code={value} language={match?.[1]} />;
            }
            return (
              <code className={className} {...props}>
                {children}
              </code>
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
    </div>
  );
}
