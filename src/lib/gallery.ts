import type { FileEntry } from "../types";

export function findFileIndex(
  files: readonly FileEntry[],
  target: FileEntry | null,
): number {
  if (!target || files.length === 0) return -1;
  return files.findIndex((item) => item.key === target.key);
}

export function stepGalleryIndex(
  total: number,
  currentIndex: number,
  delta: -1 | 1,
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= total) {
    return delta > 0 ? 0 : total - 1;
  }
  return (currentIndex + delta + total) % total;
}

export function adjacentFiles(
  files: readonly FileEntry[],
  currentIndex: number,
): FileEntry[] {
  if (files.length <= 1 || currentIndex < 0 || currentIndex >= files.length) {
    return [];
  }
  const seen = new Set<string>([files[currentIndex]!.key]);
  const out: FileEntry[] = [];
  for (const offset of [1, -1] as const) {
    const idx = stepGalleryIndex(files.length, currentIndex, offset);
    const item = idx >= 0 ? files[idx] : undefined;
    if (item && !seen.has(item.key)) {
      seen.add(item.key);
      out.push(item);
    }
  }
  return out;
}
