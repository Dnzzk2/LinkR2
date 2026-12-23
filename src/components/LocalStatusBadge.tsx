import type { MouseEvent } from "react";
import {
  AlertTriangle,
  CloudCheck,
  CloudOff,
  HardDrive,
  Link2Off,
  type LucideIcon,
} from "lucide-react";

import {
  LOCAL_STATUS_DESCRIPTIONS,
  LOCAL_STATUS_LABELS,
  type LocalMaterialStatus,
} from "@/lib/localStatus";
import { cn } from "@/lib/utils";

const STATUS_PRESENTATION: Record<
  LocalMaterialStatus,
  { icon: LucideIcon; className: string }
> = {
  local_only: { icon: HardDrive, className: "text-muted-foreground" },
  uploaded: { icon: CloudCheck, className: "text-emerald-600 dark:text-emerald-400" },
  locally_modified: { icon: AlertTriangle, className: "text-amber-600 dark:text-amber-400" },
  cloud_missing: { icon: CloudOff, className: "text-rose-600 dark:text-rose-400" },
  association_error: { icon: Link2Off, className: "text-orange-600 dark:text-orange-400" },
};

export function LocalStatusBadge({
  status,
  compact = false,
  onClick,
  actionLabel,
  className,
}: {
  status: LocalMaterialStatus;
  compact?: boolean;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  actionLabel?: string;
  className?: string;
}) {
  const presentation = STATUS_PRESENTATION[status];
  const Icon = presentation.icon;
  const label = LOCAL_STATUS_LABELS[status];
  const content = (
    <>
      <Icon className={cn("size-3 shrink-0", presentation.className)} />
      {!compact ? <span className="truncate">{label}</span> : null}
    </>
  );
  const sharedClassName = cn(
    "inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
    "border-border/70 bg-muted/35",
    onClick && "cursor-pointer transition-colors hover:bg-muted/65",
    compact && "size-5 justify-center rounded-full p-0",
    className,
  );
  const labelText = `${label}。${LOCAL_STATUS_DESCRIPTIONS[status]}${actionLabel ? ` ${actionLabel}` : ""}`;

  return onClick ? (
    <button
      type="button"
      aria-label={labelText}
      title={labelText}
      onClick={onClick}
      className={sharedClassName}
    >
      {content}
    </button>
  ) : (
    <span aria-label={labelText} title={labelText} className={sharedClassName}>
      {content}
    </span>
  );
}
