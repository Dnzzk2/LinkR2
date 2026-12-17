import type { ConnectionInfo } from "../types";
import { bucketDisplayName } from "./paths";

/** The only supported policy is the user-selected current target. */
export type RawTargetChoice =
  | {
      ok: true;
      connection: ConnectionInfo;
      bucket: string;
    }
  | {
      ok: false;
      code: "no-connection" | "no-bucket";
    };

/** Localized choice returned by the usage hook to the upload hook. */
export type UploadTargetChoice =
  | {
      ok: true;
      connection: ConnectionInfo;
      bucket: string;
      reason: string;
    }
  | { ok: false; reason: string };

export type CurrentUploadLocation = {
  connectionId: string;
  bucket: string;
  prefix: string;
};

export type UploadRoutePlan = {
  target: { connection: ConnectionInfo; bucket: string };
  prefix: string;
  reason: string;
  changed: boolean;
};

export const ROUTING_STORAGE_KEY = "linkr2:routing";
export const ROUTING_MIGRATION_NOTICE_KEY = "linkr2:routing:headroom-migrated";

export type RoutingStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export type UploadQuotaBlockedNotice = {
  title: string;
  fields: Array<{ label: string; value: string }>;
  actionLabel: string;
};

/**
 * The old `linkr2:routing=headroom` preference would automatically move an
 * upload to another account. Migrate it to manual selection and surface the
 * explanation once, while leaving every other local setting untouched.
 */
export function migrateHeadroomRouting(
  storage: RoutingStorage | null | undefined,
): { explain: boolean } {
  if (!storage) return { explain: false };
  try {
    if (storage.getItem(ROUTING_STORAGE_KEY) !== "headroom") {
      return { explain: false };
    }
    storage.setItem(ROUTING_STORAGE_KEY, "manual");
    if (storage.getItem(ROUTING_MIGRATION_NOTICE_KEY) === "1") {
      return { explain: false };
    }
    storage.setItem(ROUTING_MIGRATION_NOTICE_KEY, "1");
    return { explain: true };
  } catch {
    return { explain: false };
  }
}

/**
 * Use exactly the active connection and its bucket/current view bucket.
 * Missing targets report what to choose instead of guessing another account.
 */
export function selectManualTarget(
  active: ConnectionInfo | null | undefined,
  activeBucket: string,
): RawTargetChoice {
  if (!active) return { ok: false, code: "no-connection" };
  const bucket = active.bucket || activeBucket;
  if (!bucket) return { ok: false, code: "no-bucket" };
  return { ok: true, connection: active, bucket };
}

/**
 * Resolve the manual target from a connection list without ever falling
 * through to another account when the active connection is missing.
 */
export function selectManualTargetForConnections(
  connections: ConnectionInfo[],
  activeConnectionId: string,
  activeBucket: string,
): RawTargetChoice {
  const active = connections.find((item) => item.id === activeConnectionId) ?? null;
  return selectManualTarget(active, activeBucket);
}

/**
 * Preserve the relative directory for a manual target change. A different
 * connection or bucket requires the user's confirmation before any write starts.
 */
export function buildUploadRoutePlan(
  target: { connection: ConnectionInfo; bucket: string },
  current: CurrentUploadLocation,
  reason: string,
): UploadRoutePlan {
  return {
    target: { connection: target.connection, bucket: target.bucket },
    prefix: current.prefix,
    reason,
    changed:
      target.connection.id !== current.connectionId || target.bucket !== current.bucket,
  };
}

export function resolveRouteConfirmation<T extends UploadRoutePlan>(
  plan: T,
  confirmed: boolean,
): { proceed: true; plan: T } | { proceed: false } {
  return confirmed ? { proceed: true, plan } : { proceed: false };
}

/**
 * Structured notice for a write-time quota rejection. Its wording is only
 * used before any file has been written; partial batches keep per-item results.
 */
export function buildUploadQuotaBlockedNotice(
  connection: ConnectionInfo | null | undefined,
  connectionId: string,
  bucket: string,
  reason: string,
  noFilesWritten = true,
): UploadQuotaBlockedNotice {
  const account =
    connection?.accountLabel?.trim() ||
    connection?.name?.trim() ||
    connectionId ||
    "—";
  const bucketLabel = connection ? bucketDisplayName(connection, bucket) : bucket;
  return {
    title: noFilesWritten
      ? "当前账号已达到本地上传上限。文件尚未上传。"
      : "当前账号已达到本地上传上限。本次重试未上传文件，请查看现有上传结果。",
    fields: [
      { label: "账号", value: account },
      { label: "目标桶", value: bucketLabel },
      { label: "原因", value: reason || "额度校验未通过。" },
    ],
    actionLabel: "查看账号额度",
  };
}
