import { cn } from "@/lib/utils";

/**
 * Splits a path or filename into a flexible leading segment (which truncates
 * cleanly with `…`) and a fixed trailing segment (filename + extension),
 * producing responsive pure-CSS middle ellipsis with zero layout shift.
 */
function splitMiddle(text: string): { head: string; tail: string } | null {
  if (text.length <= 20) return null;

  const trimmed = text.endsWith("/") ? text.slice(0, -1) : text;
  const trailingSlash = text.endsWith("/") ? "/" : "";
  const slashIdx = trimmed.lastIndexOf("/");

  if (slashIdx > 0) {
    const filePart = trimmed.slice(slashIdx + 1) + trailingSlash;
    if (filePart.length <= 24) {
      return {
        head: trimmed.slice(0, slashIdx),
        tail: `/${filePart}`,
      };
    }
  }

  // Long filename without directories, or directory + very long filename:
  // preserve the last 14 characters (enough for distinguishing suffix + extension).
  const keepTail = 14;
  if (text.length <= keepTail + 6) return null;
  return {
    head: text.slice(0, -keepTail),
    tail: text.slice(-keepTail),
  };
}

export function MiddleTruncate({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const parts = splitMiddle(text);

  if (!parts) {
    return (
      <span className={cn("block min-w-0 truncate", className)} title={text}>
        {text}
      </span>
    );
  }

  return (
    <span
      className={cn("inline-flex min-w-0 max-w-full items-baseline align-bottom", className)}
      title={text}
    >
      <span className="min-w-0 shrink truncate">{parts.head}</span>
      <span className="max-w-[60%] shrink-0 truncate whitespace-pre">{parts.tail}</span>
    </span>
  );
}
