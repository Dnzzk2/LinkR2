import type { QuotaPolicy } from "@/types";

export const DEFAULT_QUOTA_POLICY: QuotaPolicy = {
  blockUploads: true,
  blockCopies: true,
  blockDownloads: false,
  blockLists: false,
  blockOnStorage: true,
  blockOnClassA: true,
  blockOnClassB: true,
  warningPercent: 80,
  hardPercent: 100,
  unknownUsage: "allow",
};
