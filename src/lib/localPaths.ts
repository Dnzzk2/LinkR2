/** "a/b" -> "a"; "a" -> ""; "" -> "" — parent of a local relative subpath. */
export function parentLocalSubpath(subpath: string): string {
  const clean = subpath.replace(/^\/+|\/+$/g, "");
  if (!clean) return "";
  const index = clean.lastIndexOf("/");
  return index >= 0 ? clean.slice(0, index) : "";
}
