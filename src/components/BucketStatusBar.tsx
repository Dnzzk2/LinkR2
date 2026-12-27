import { BucketUsageStrip } from "@/components/BucketUsageStrip";
import type { ConnectionQuota } from "@/types";

type BucketStatusBarProps = {
  connectionId: string;
  bucket: string;
  quota: ConnectionQuota;
  refreshRevision: number;
  onOpenUsage: () => void;
};

/** Footer shown while an R2 bucket is open. */
export function BucketStatusBar({
  connectionId,
  bucket,
  quota,
  refreshRevision,
  onOpenUsage,
}: BucketStatusBarProps) {
  return (
    <footer className="h-12 shrink-0 border-t border-border/60 bg-transparent select-none">
      <div className="app-stage-rail flex h-full w-full items-center px-5 md:px-7">
        <BucketUsageStrip
          connectionId={connectionId}
          bucket={bucket}
          quota={quota}
          mode="footer"
          refreshRevision={refreshRevision}
          onOpenUsage={onOpenUsage}
        />
      </div>
    </footer>
  );
}
