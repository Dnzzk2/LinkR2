import type { LocalReceiptMatch } from "../types";

export const DEFAULT_TRASH_LOCAL = false;

/** A single original may be linked to several selected remote keys. */
export function confirmedLocalDeletes(matches: LocalReceiptMatch[], deletedKeys: string[]) {
  const deleted = new Set(deletedKeys);
  const groups = new Map<string, Map<string, string>>();
  for (const match of matches) {
    if (!match.fingerprint || !match.keys?.length || !match.keys.every((key) => deleted.has(key))) {
      continue;
    }
    const group = groups.get(match.spaceId) ?? new Map<string, string>();
    group.set(match.relativePath, match.fingerprint);
    groups.set(match.spaceId, group);
  }
  return groups;
}
