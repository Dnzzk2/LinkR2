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

/**
 * Short labels are never split: the trailing segment is capped at 60% of the
 * rendered width, so splitting something like `ds.png` would let that cap
 * clip `.png` into an ellipsis even though the whole name fits.
 */
const MIN_SPLIT_LENGTH = 20;
const MAX_TAIL_RATIO = 0.6;

/** Split a filename so its extension can stay fixed while the stem truncates. */
function splitFileSuffix(name: string): { stem: string; suffix: string } | null {
  const lower = name.toLowerCase();
  const compound = COMPOUND_EXTENSIONS.find((ext) => lower.endsWith(`.${ext}`));
  if (compound) {
    return {
      stem: name.slice(0, -(compound.length + 1)),
      suffix: name.slice(-(compound.length + 1)),
    };
  }
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  return { stem: name.slice(0, dot), suffix: name.slice(dot) };
}

export function splitMiddle(text: string): { head: string; tail: string } | null {
  if (text.length <= MIN_SPLIT_LENGTH) return null;

  const trimmed = text.endsWith("/") ? text.slice(0, -1) : text;
  const trailingSlash = text.endsWith("/") ? "/" : "";
  const slashIdx = trimmed.lastIndexOf("/");
  const prefix = slashIdx > 0 ? trimmed.slice(0, slashIdx) + "/" : "";
  const filePart = (slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed) + trailingSlash;
  const fileParts = splitFileSuffix(filePart);

  if (fileParts && fileParts.suffix.length <= text.length * MAX_TAIL_RATIO) {
    return {
      head: prefix + fileParts.stem,
      tail: fileParts.suffix,
    };
  }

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
