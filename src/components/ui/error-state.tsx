import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AlertCircle, Check, Copy } from "lucide-react";

import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Shared error presentation primitives aligned with LinkR2's frosted-porcelain
 * & Linear smoked-obsidian surface system.
 *
 * Design rules:
 * - Never flood large surfaces with loud red backgrounds. Keep the container
 *   calm and native, focusing a restrained rose-coral accent on a machined
 *   icon medallion and a hairline accent edge.
 * - Lead with calm foreground typography for the human-readable title, and
 *   isolate raw technical/API strings inside a recessed monospace detail well
 *   with one-click copy.
 */

export function ErrorState({
  title,
  description,
  detail,
  actions,
  compact = false,
  className,
  style,
}: {
  title: string;
  description?: string;
  /** Raw technical/API error message displayed in a recessed monospace box. */
  detail?: string | null;
  actions?: ReactNode;
  /** Tighter spacing for shorter chart placeholders or embedded strips. */
  compact?: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = () => {
    if (!detail) return;
    navigator.clipboard
      ?.writeText(detail)
      .then(() => {
        setCopied(true);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => undefined);
  };

  return (
    <div
      role="alert"
      style={style}
      className={cn(
        "relative flex w-full flex-col items-center justify-center text-center",
        compact ? "gap-2.5 px-4 py-6" : "gap-3.5 px-6 py-12",
        className,
      )}
    >
      {/* Subtle ambient radial aura behind the medallion — never floods the card */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_40%,rgba(244,63,94,0.045),transparent_58%)] dark:bg-[radial-gradient(circle_at_50%_40%,rgba(248,113,113,0.065),transparent_58%)]"
      />

      <span
        aria-hidden
        className={cn(
          "relative flex shrink-0 items-center justify-center border border-rose-500/20 bg-gradient-to-b from-rose-500/[0.09] to-rose-500/[0.03] text-rose-600 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_0_0_4px_rgba(244,63,94,0.045)] dark:border-rose-400/20 dark:from-rose-400/[0.14] dark:to-rose-400/[0.04] dark:text-rose-400 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_0_0_4px_rgba(248,113,113,0.06)]",
          compact ? "size-9 rounded-[11px]" : "size-11 rounded-[13px]",
        )}
      >
        <AlertCircle className={compact ? "size-4" : "size-[18px]"} strokeWidth={1.75} />
      </span>

      <div className="relative flex max-w-md flex-col items-center gap-1">
        <p
          className={cn(
            "font-semibold tracking-[-0.01em] text-foreground",
            compact ? "text-[13px]" : "text-sm",
          )}
        >
          {title}
        </p>
        {description ? (
          <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>

      {detail ? (
        <div className="relative flex w-full max-w-md items-start gap-2 rounded-[10px] border border-border/70 bg-muted/40 px-3 py-2 text-left dark:border-white/[0.07] dark:bg-white/[0.028]">
          <p className="min-w-0 flex-1 select-text break-words font-mono text-[11px] leading-relaxed text-muted-foreground">
            {detail}
          </p>
          <button
            type="button"
            onClick={handleCopy}
            title={copied ? t("已复制") : t("复制错误信息")}
            aria-label={copied ? t("已复制") : t("复制错误信息")}
            className="mt-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            {copied ? (
              <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy className="size-3" />
            )}
          </button>
        </div>
      ) : null}

      {actions ? (
        <div className="relative mt-0.5 flex flex-wrap items-center justify-center gap-2">
          {actions}
        </div>
      ) : null}
    </div>
  );
}

export function ErrorBanner({
  title,
  detail,
  action,
  className,
}: {
  title: string;
  detail?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "relative flex flex-wrap items-center justify-between gap-3 overflow-hidden rounded-xl border border-rose-500/[0.18] bg-card/95 px-4 py-3 text-sm shadow-[0_1px_2px_rgba(15,23,42,0.03),inset_2.5px_0_0_rgba(225,29,72,0.55)] dark:border-rose-400/[0.18] dark:bg-[#171519]/95 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),inset_2.5px_0_0_rgba(251,113,133,0.65)]",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span
          aria-hidden
          className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border border-rose-500/18 bg-rose-500/[0.07] text-rose-600 dark:border-rose-400/20 dark:bg-rose-400/[0.10] dark:text-rose-400"
        >
          <AlertCircle className="size-3.5" strokeWidth={1.85} />
        </span>
        <div className="min-w-0 flex-1 space-y-0.5 pt-0.5">
          <p className="text-[13px] font-medium leading-snug text-foreground">{title}</p>
          {detail ? (
            <div className="truncate text-xs leading-relaxed text-muted-foreground select-text">
              {detail}
            </div>
          ) : null}
        </div>
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}

export function InlineError({
  children,
  action,
  flush = false,
  className,
}: {
  children: ReactNode;
  action?: ReactNode;
  /** Flush strip anchored between card sections (e.g. above a settings card footer). */
  flush?: boolean;
  className?: string;
}) {
  return (
    <div
      role="alert"
      aria-live="polite"
      className={cn(
        "flex items-start justify-between gap-2.5 text-xs leading-relaxed",
        flush
          ? "border-t border-rose-500/15 bg-rose-500/[0.035] px-5 py-2.5 dark:border-rose-400/15 dark:bg-rose-400/[0.05]"
          : "rounded-[10px] border border-rose-500/[0.18] bg-rose-500/[0.04] px-3 py-2 dark:border-rose-400/[0.18] dark:bg-rose-400/[0.06]",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <AlertCircle
          aria-hidden
          className="mt-[2px] size-3.5 shrink-0 text-rose-600 dark:text-rose-400"
          strokeWidth={1.85}
        />
        <span className="min-w-0 flex-1 select-text break-words text-rose-900/90 dark:text-rose-200/95">
          {children}
        </span>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
