export const RECENT_KEY = "recentUploads";
export const RECENT_LIMIT = 8;

function isEntry(value) {
  return (
    value &&
    typeof value === "object" &&
    typeof value.url === "string" &&
    typeof value.formattedLink === "string"
  );
}

export function normalizeRecent(value, limit = RECENT_LIMIT) {
  if (!Array.isArray(value)) return [];
  return value.filter(isEntry).slice(0, Math.max(1, limit));
}

export function addRecent(value, entry, limit = RECENT_LIMIT) {
  if (!isEntry(entry)) return normalizeRecent(value, limit);
  return [entry, ...normalizeRecent(value, limit)].slice(0, Math.max(1, limit));
}
