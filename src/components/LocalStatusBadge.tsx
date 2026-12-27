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
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  LOCAL_STATUS_DESCRIPTIONS,
  LOCAL_STATUS_LABELS,
  type LocalMaterialStatus,
} from "@/lib/localStatus";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export const FILE_STATUS_BADGE =
  "inline-flex h-[22px] max-w-full items-center gap-1 rounded-md border px-1.5 align-middle text-xs leading-4 font-normal border-border/70 bg-muted/35";

const STATUS_PRESENTATION: Record<
  LocalMaterialStatus,
  { icon: LucideIcon; className: string }
> = {
  local_only: { icon: HardDrive, className: "text-muted-foreground" },
  uploaded: { icon: CloudCheck, className: "text-emerald-600 dark:text-emerald-400" },
  locally_modified: { icon: AlertTriangle, className: "text-amber-600 dark:text-amber-400" },
  cloud_changed: { icon: AlertTriangle, className: "text-amber-600 dark:text-amber-400" },
  unverified: { icon: CloudOff, className: "text-muted-foreground" },
  cloud_missing: { icon: CloudOff, className: "text-rose-600 dark:text-rose-400" },
  association_error: { icon: Link2Off, className: "text-orange-600 dark:text-orange-400" },
};

export function LocalStatusBadge({
  status,
  compact = false,
  tabIndex,
  onClick,
  actionLabel,
  className,
}: {
  status: LocalMaterialStatus;
  compact?: boolean;
  tabIndex?: number;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  actionLabel?: string;
  className?: string;
}) {
  const presentation = STATUS_PRESENTATION[status];
  const Icon = presentation.icon;
  const { t, locale } = useI18n();
  const label = t(LOCAL_STATUS_LABELS[status]);
  const content = (
    <>
      <Icon className={cn("size-3 shrink-0", presentation.className)} />
      {!compact ? <span className="truncate">{label}</span> : null}
    </>
  );
  const sharedClassName = cn(
    FILE_STATUS_BADGE,
    onClick && "cursor-pointer transition-colors hover:bg-muted/65",
    compact && "size-5 justify-center rounded-full p-0",
    className,
  );
  const labelText = `${label}${locale === "zh" ? "。" : ". "}${t(LOCAL_STATUS_DESCRIPTIONS[status])}${actionLabel ? ` ${actionLabel}` : ""}`;

  const trigger = onClick ? (
    <button
      type="button"
      tabIndex={tabIndex}
      aria-label={labelText}
      onClick={onClick}
      className={sharedClassName}
    >
      {content}
    </button>
  ) : (
    <span aria-label={labelText} className={sharedClassName}>
      {content}
    </span>
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent className="z-[60]">{labelText}</TooltipContent>
    </Tooltip>
  );
}
