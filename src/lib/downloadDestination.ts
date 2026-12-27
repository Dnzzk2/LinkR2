export type DownloadDestination =
  | { kind: "space"; spaceId: string; subpath: string }
  | { kind: "folder"; path: string };

const LAST_DOWNLOAD_DIR_KEY = "linkr2:lastDownloadDir";

export function readLastDownloadDir(): string | undefined {
  try {
    const value = window.localStorage.getItem(LAST_DOWNLOAD_DIR_KEY);
    return value?.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function writeLastDownloadDir(directory: string): void {
  try {
    window.localStorage.setItem(LAST_DOWNLOAD_DIR_KEY, directory);
  } catch {
    // Remembering the last folder is best-effort.
  }
}

/** Strip trailing slashes from a local-space relative subpath. */
export function normalizeSpaceSubpath(subpath: string): string {
  return subpath.replace(/^\/+|\/+$/g, "");
}
