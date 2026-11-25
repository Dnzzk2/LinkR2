/**
 * Object-key helpers shared by the upload queue, the file list and drag-and-drop.
 * Every function works on "/"-separated S3 keys, where "dir/" keeps the trailing
 * slash and files never end with one.
 */

export function normalizeDroppedPath(path: string): string {
  return path.replace(/^\/+/, "").replace(/\/+/g, "/");
}

/** "a/b/c.txt" -> "a/b/"; "a.txt" -> "" */
export function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash + 1) : "";
}

/** "a/b/c.txt" -> "c.txt" */
export function baseOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(slash + 1) : path;
}

/** "a/b/c.txt" -> ["a/b/", "a/"] */
export function folderAncestors(path: string): string[] {
  const result: string[] = [];
  let current = parentOf(path);
  while (current) {
    result.push(current);
    const trimmed = current.replace(/\/+$/, "");
    const next = parentOf(trimmed);
    if (!next || next === current) break;
    current = next;
  }
  return result;
}
