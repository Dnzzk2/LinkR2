import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

import { CodeBlock } from "./CodeBlock";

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
          img({ alt, ...props }) {
            return <img {...props} alt={alt ?? ""} loading="lazy" />;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
