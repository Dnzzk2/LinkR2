import type { ConnectionQuota, QuotaPolicy } from "@/types";

export const DEFAULT_ACCOUNT_QUOTA: ConnectionQuota = {
  storageGB: 8,
  classA: 800_000,
  classB: 8_000_000,
};

export const DEFAULT_QUOTA_POLICY: QuotaPolicy = {
  blockUploads: true,
  blockCopies: true,
  blockDownloads: false,
  blockLists: false,
  blockOnStorage: true,
  blockOnClassA: true,
  blockOnClassB: true,
  warningPercent: 80,
  hardPercent: 90,
  unknownUsage: "allow",
};
