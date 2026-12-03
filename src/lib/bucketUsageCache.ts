import type { Usage } from "@/types";

export const BUCKET_USAGE_CACHE = new Map<string, { usage: Usage; fetchedAt: number }>();

export function clearBucketUsageCache(): void {
  BUCKET_USAGE_CACHE.clear();
}
