import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const VAULT_PATH =
  process.env.VAULT_PATH?.trim() || join(process.cwd(), ".data", "vault.json");
const ACTIVITY_PATH =
  process.env.ACTIVITY_PATH?.trim() ||
  join(dirname(VAULT_PATH), "activity.jsonl");

export type ActivityType =
  | "upload"
  | "download"
  | "delete"
  | "rename"
  | "copy"
  | "move"
  | "mkdir"
  | "archive";

export type ActivityStatus = "success" | "failed";

export type ActivityEvent = {
  id: string;
  at: string;
  type: ActivityType;
  status: ActivityStatus;
  connectionId: string;
  bucket: string;
  key?: string;
  size?: number;
  count?: number;
  error?: string;
};

const TYPES = new Set<ActivityType>([
  "upload",
  "download",
  "delete",
  "rename",
  "copy",
  "move",
  "mkdir",
  "archive",
]);

function ensureFile(): void {
  const directory = dirname(ACTIVITY_PATH);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!existsSync(ACTIVITY_PATH)) {
    appendFileSync(ACTIVITY_PATH, "", { mode: 0o600 });
  }
  chmodSync(ACTIVITY_PATH, 0o600);
}

export function recordActivity(input: {
  type: string;
  status?: string;
  connectionId?: string;
  bucket?: string;
  key?: string;
  size?: number;
  count?: number;
  error?: string;
}): ActivityEvent | null {
  if (!TYPES.has(input.type as ActivityType)) return null;
  if (!input.connectionId || !input.bucket) return null;
  const event: ActivityEvent = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    type: input.type as ActivityType,
    status: input.status === "failed" ? "failed" : "success",
    connectionId: input.connectionId,
    bucket: input.bucket,
    ...(input.key ? { key: input.key.slice(0, 1024) } : {}),
    ...(typeof input.size === "number" && input.size >= 0
      ? { size: Math.floor(input.size) }
      : {}),
    ...(typeof input.count === "number" && input.count >= 0
      ? { count: Math.floor(input.count) }
      : {}),
    ...(input.error ? { error: String(input.error).slice(0, 500) } : {}),
  };
  ensureFile();
  appendFileSync(ACTIVITY_PATH, `${JSON.stringify(event)}\n`, { mode: 0o600 });
  return event;
}

export function readActivities(options: {
  limit?: number;
  connectionId?: string;
  bucket?: string;
  type?: string;
}): ActivityEvent[] {
  if (!existsSync(ACTIVITY_PATH)) return [];
  const limit = Math.min(200, Math.max(1, options.limit ?? 20));
  const events: ActivityEvent[] = [];
  for (const line of readFileSync(ACTIVITY_PATH, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as ActivityEvent;
      if (!event?.id || !event.at || !TYPES.has(event.type)) continue;
      if (options.connectionId && event.connectionId !== options.connectionId) continue;
      if (options.bucket && event.bucket !== options.bucket) continue;
      if (options.type && event.type !== options.type) continue;
      events.push(event);
    } catch {
      // Ignore a partial line from an interrupted write.
    }
  }
  return events.slice(-limit).reverse();
}
