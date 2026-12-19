import { cn } from "@/lib/utils";

/**
 * Splits a path or filename into a flexible leading segment (which truncates
 * cleanly with `…`) and a fixed trailing segment (filename + extension),
 * producing responsive pure-CSS middle ellipsis with zero layout shift.
 */
const COMPOUND_EXTENSIONS = [
  "tar.gz",
  "tar.bz2",
  "tar.xz",
  "tar.zst",
  "d.ts",
  "d.mts",
  "d.cts",
];

/** Split a filename so its extension can stay fixed while the stem truncates. */
function splitFileSuffix(name: string): { stem: string; suffix: string } | null {
  const lower = name.toLowerCase();
  const compound = COMPOUND_EXTENSIONS.find((ext) => lower.endsWith(`.${ext}`));
  if (compound) {
    return { stem: name.slice(0, -(compound.length + 1)), suffix: name.slice(-(compound.length + 1)) };
  }
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  return { stem: name.slice(0, dot), suffix: name.slice(dot) };
}

function splitMiddle(text: string): { head: string; tail: string } | null {
  const trimmed = text.endsWith("/") ? text.slice(0, -1) : text;
  const trailingSlash = text.endsWith("/") ? "/" : "";
  const slashIdx = trimmed.lastIndexOf("/");
  const prefix = slashIdx > 0 ? trimmed.slice(0, slashIdx) + "/" : "";
  const filePart = (slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed) + trailingSlash;
  const fileParts = splitFileSuffix(filePart);

  if (fileParts) {
    return {
      head: prefix + fileParts.stem,
      tail: fileParts.suffix,
    };
  }

  if (text.length <= 20) return null;

  if (slashIdx > 0) {
    if (filePart.length <= 24) {
      return {
        head: trimmed.slice(0, slashIdx),
        tail: `/${filePart}`,
      };
    }
  }

  // Long name without a conventional extension: keep the distinguishing tail.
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
      <span className={cn("block min-w-0 truncate", className)} >
        {text}
      </span>
    );
  }

  return (
    <span
      className={cn("inline-flex min-w-0 max-w-full items-baseline align-bottom", className)}
      
    >
      <span className="min-w-0 shrink truncate">{parts.head}</span>
      <span className="max-w-[60%] shrink-0 truncate whitespace-pre">{parts.tail}</span>
    </span>
  );
}
