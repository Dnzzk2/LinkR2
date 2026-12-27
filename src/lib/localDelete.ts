import type { LocalFileEntry, LocalFolderEntry } from "../types";

export const DEFAULT_TRASH_LOCAL = false;

/** Freeze the displayed local versions. Cloud receipts never grant delete intent. */
export function localDeletePlan(
  spaceId: string,
  entries: readonly (LocalFileEntry | LocalFolderEntry)[],
) {
  return {
    spaceId,
    items: entries.map(entry => ({
      path: entry.relativePath,
      version: entry.version ?? "",
      ...("fingerprint" in entry && entry.fingerprint ? { fingerprint: entry.fingerprint } : {}),
      intent: "local" as const,
    })),
  };
}
