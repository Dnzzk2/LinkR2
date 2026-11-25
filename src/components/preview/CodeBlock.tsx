import { useEffect, useState } from "react";
import type { Highlighter } from "shiki";

const LANGUAGES = [
  "javascript",
  "typescript",
  "tsx",
  "jsx",
  "json",
  "bash",
  "python",
  "css",
  "html",
  "markdown",
  "sql",
  "yaml",
  "xml",
  "go",
  "rust",
  "java",
  "c",
  "cpp",
  "csharp",
  "php",
  "ruby",
  "swift",
  "kotlin",
  "toml",
  "ini",
  "graphql",
  "vue",
  "svelte",
] as const;

const ALIASES: Record<string, string> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "tsx",
  jsx: "jsx",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  py: "python",
  yml: "yaml",
  md: "markdown",
  rb: "ruby",
  rs: "rust",
  kt: "kotlin",
  kts: "kotlin",
  cs: "csharp",
  h: "c",
  hpp: "cpp",
  htm: "html",
  gql: "graphql",
  dockerfile: "bash",
  makefile: "bash",
};

let highlighterPromise: Promise<Highlighter> | null = null;

function languageOf(raw: string | undefined): string {
  const normalized = (raw ?? "").trim().toLowerCase();
  const language = ALIASES[normalized] ?? normalized;
  return (LANGUAGES as readonly string[]).includes(language) ? language : "text";
}

async function highlighter(): Promise<Highlighter> {
  highlighterPromise ??= import("shiki").then(({ createHighlighter }) =>
    createHighlighter({
      themes: ["github-light", "github-dark"],
      langs: [...LANGUAGES],
    }),
  );
  return highlighterPromise;
}

export function CodeBlock({
  code,
  language,
}: {
  code: string;
  language?: string;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [dark, setDark] = useState(
    () => document.documentElement.classList.contains("dark"),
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
    setHtml(null);
    highlighter()
      .then((instance) => {
        const output = instance.codeToHtml(code, {
          lang: languageOf(language),
          theme: dark ? "github-dark" : "github-light",
        });
        if (!cancelled) setHtml(output);
      })
      .catch(() => {
        if (!cancelled) setHtml(null);
      });
    return () => {
      cancelled = true;
    };
  }, [code, language, dark]);

  if (!html) {
    return (
      <pre className="preview-code-fallback max-h-[65vh] overflow-auto p-4 text-xs leading-relaxed">
        {code}
      </pre>
    );
  }

  return (
    <div
      className="preview-code max-h-[65vh] overflow-auto"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
