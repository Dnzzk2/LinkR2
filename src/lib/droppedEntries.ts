import { normalizeDroppedPath } from "./paths";

export type UploadCandidate = { file: File; path: string };

/** Subset of the (non-standard) FileSystemEntry API used for directory drops. */
export type FsEntry = {
  isFile: boolean;
  isDirectory: boolean;
  fullPath: string;
  file?: (success: (file: File) => void, error?: (error: DOMException) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: FsEntry[]) => void,
      error?: (error: DOMException) => void,
    ) => void;
  };
};

async function readDirectory(entry: FsEntry): Promise<FsEntry[]> {
  if (!entry.createReader) return [];
  const reader = entry.createReader();
  const all: FsEntry[] = [];
  while (true) {
    const batch = await new Promise<FsEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return all;
}

/**
 * Flatten a dropped directory tree into upload candidates, preserving paths
 * relative to the drop point. Directories without files are returned separately
 * so empty folders can still be created in the bucket.
 */
export async function collectDroppedEntries(
  entries: FsEntry[],
): Promise<{ candidates: UploadCandidate[]; emptyDirs: string[] }> {
  const candidates: UploadCandidate[] = [];
  const emptyDirs: string[] = [];

  async function walk(entry: FsEntry): Promise<void> {
    if (entry.isFile && entry.file) {
      const file = await new Promise<File>((resolve, reject) => {
        entry.file?.(resolve, reject);
      });
      const path = normalizeDroppedPath(entry.fullPath) || file.name;
      candidates.push({ file, path });
      return;
    }

    if (entry.isDirectory) {
      const path = normalizeDroppedPath(entry.fullPath).replace(/\/+$/, "");
      const children = await readDirectory(entry);
      if (children.length === 0) {
        if (path) emptyDirs.push(`${path}/`);
        return;
      }
      for (const child of children) await walk(child);
    }
  }

  for (const entry of entries) await walk(entry);
  return { candidates, emptyDirs };
}
