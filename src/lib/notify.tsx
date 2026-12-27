import { desktopFetch } from "./desktopAccess";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleX,
  Info,
  LoaderCircle,
  TriangleAlert,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { useI18n } from "./i18n";
import { inferToastTone, type ToastTone } from "./toastTone";
import { cn } from "./utils";

export type Notify = (text: string, tone?: ToastTone) => void;

/** Per-tone dwell time. Errors stay until dismissed or handled. */
export const TOAST_DURATION: Record<ToastTone, number> = {
  success: 2500,
  info: 3000,
  warning: 5000,
  error: Number.POSITIVE_INFINITY,
  loading: Number.POSITIVE_INFINITY,
};

export type NotifyAction = {
  label: string;
  /** Shown while the action's promise is pending. */
  pendingLabel?: string;
  onClick: () => void | Promise<void>;
  /** Quiet actions are lightweight text entries without a button surface. */
  variant?: "primary" | "quiet";
};

export type StructuredNotifyDetails = {
  code?: string;
  fields?: Array<{ label: string; value: string }>;
  message?: string;
  action?: { label: string; onClick: () => void };
};

export type StructuredNotifyOptions = {
  /** Reusing an id updates the existing toast in place. */
  id?: string | number;
  tone: ToastTone;
  title: ReactNode;
  description?: ReactNode;
  action?: NotifyAction;
  details?: StructuredNotifyDetails;
  duration?: number;
  onDismiss?: () => void;
};

type ToastToneIcon = typeof CircleAlert;

const TONE_ICON: Record<ToastTone, ToastToneIcon> = {
  success: CircleCheck,
  error: CircleX,
  warning: TriangleAlert,
  info: Info,
  loading: LoaderCircle,
};

const TONE_COLOR: Record<ToastTone, string> = {
  success: "text-emerald-600 dark:text-emerald-400",
  error: "text-destructive",
  warning: "text-amber-600 dark:text-amber-400",
  info: "text-muted-foreground",
  loading: "text-[var(--brand)]",
};

function hasStructuredDetails(
  options: Pick<StructuredNotifyOptions, "description" | "details">,
): boolean {
  return Boolean(
    options.description ||
      options.details?.code ||
      options.details?.message ||
      options.details?.action ||
      (options.details?.fields && options.details.fields.length > 0),
  );
}

type StructuredToastProps = StructuredNotifyOptions & {
  toastId: string | number;
  detailsOpen: boolean;
  onToggleDetails: () => void;
};

function StructuredToast({
  toastId,
  tone,
  title,
  description,
  action,
  details,
  detailsOpen,
  onToggleDetails,
}: StructuredToastProps) {
  const { t } = useI18n();
  const [actionPending, setActionPending] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const shellAnimationsRef = useRef<Animation[]>([]);
  const headerToggleRef = useRef<HTMLButtonElement>(null);
  const footerCollapseRef = useRef<HTMLButtonElement>(null);
  const moveFocusRef = useRef<"header" | "footer" | null>(null);
  const detailsId = useId();
  const Icon = TONE_ICON[tone];
  const hasDetails = hasStructuredDetails({ description, details });
  const expanded = detailsOpen && hasDetails;
  const showClose = tone === "error";
  const isQuiet = action?.variant === "quiet";

  function closeToast() {
    // Sonner calls the onDismiss wrapper for programmatic dismissal, which
    // cleans up both the notification state and the caller's own bookkeeping.
    toast.dismiss(toastId);
  }

  async function runAction() {
    if (!action || actionPending) return;
    setActionPending(true);
    try {
      await action.onClick();
    } catch {
      // The caller owns the operation's error reporting. The action remains
      // available so the user can retry after a failed attempt.
    } finally {
      setActionPending(false);
    }
  }

  function toggleDetails() {
    moveFocusRef.current = expanded ? "header" : "footer";
    onToggleDetails();
  }

  // Keep keyboard focus inside the capsule when the header chevron turns into
  // the footer "collapse" control and vice versa.
  useLayoutEffect(() => {
    const target = moveFocusRef.current;
    if (!target) return;
    moveFocusRef.current = null;
    if (target === "header") {
      headerToggleRef.current?.focus({ preventScroll: true });
    } else {
      footerCollapseRef.current?.focus({ preventScroll: true });
    }
  }, [expanded]);

  // The content is laid out at its final width while the shell clips and
  // animates around it. Width leads the height slightly so the capsule opens
  // into a panel instead of simply scaling a rigid rectangle.
  useLayoutEffect(() => {
    const shell = shellRef.current;
    const content = contentRef.current;
    if (!shell || !content || typeof window === "undefined") return;

    // Layout dimensions are immune to Sonner's entry scale on the outer toast.
    // Using getBoundingClientRect here would shave 3% off the first toast and
    // leave a short title permanently truncated.
    const previousWidth = shell.offsetWidth;
    const previousHeight = shell.offsetHeight;
    for (const animation of shellAnimationsRef.current) animation.cancel();
    shellAnimationsRef.current = [];

    const upperBound = Math.max(
      240,
      Math.min(420, window.innerWidth - 32),
    );
    content.style.width = "max-content";
    content.style.maxWidth = `${upperBound}px`;
    content.style.height = "auto";

    const naturalWidth = Math.max(1, Math.ceil(content.offsetWidth) + 1);
    const nextWidth = Math.min(
      upperBound,
      Math.max(expanded ? 300 : 1, naturalWidth),
    );
    // The content follows the animated shell width. That keeps the close and
    // title flush with the island's live edge instead of hiding right-aligned
    // controls behind a clipped final-width layout.
    shell.style.width = `${nextWidth}px`;
    content.style.width = "100%";
    content.style.maxWidth = "none";
    const nextHeight = Math.ceil(content.offsetHeight);

    shell.style.height = `${nextHeight}px`;

    const startWidth = previousWidth;
    const startHeight = previousHeight;
    const widthChanged = Math.abs(startWidth - nextWidth) >= 0.5;
    const heightChanged = Math.abs(startHeight - nextHeight) >= 0.5;
    if (!startWidth || !startHeight || (!widthChanged && !heightChanged)) return;

    const reduceMotion =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (reduceMotion) return;

    const styles = getComputedStyle(shell);
    const easing = expanded
      ? styles.getPropertyValue("--ease-out-strong").trim() ||
        "cubic-bezier(0.22, 1, 0.36, 1)"
      : styles.getPropertyValue("--ease-in-out").trim() ||
        "cubic-bezier(0.4, 0, 0.2, 1)";
    const widthDuration = expanded ? 280 : 210;
    const heightDuration = expanded ? 320 : 230;
    const animations: Animation[] = [];
    if (widthChanged) {
      animations.push(
        shell.animate(
          [{ width: `${startWidth}px` }, { width: `${nextWidth}px` }],
          { duration: widthDuration, easing },
        ),
      );
    }
    if (heightChanged) {
      animations.push(
        shell.animate(
          [{ height: `${startHeight}px` }, { height: `${nextHeight}px` }],
          {
            duration: heightDuration,
            easing,
            // Hold the starting height during the beat before the unfold.
            fill: "backwards",
            // Let the capsule widen a beat before it unfolds downward.
            delay: expanded ? 20 : 0,
          },
        ),
      );
    }
    shellAnimationsRef.current = animations;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(
      () => {
        if (shellAnimationsRef.current === animations) {
          shellAnimationsRef.current = [];
        }
      },
    );
  }, [title, description, action, details, tone, expanded, t]);

  const actionButtonClass = cn(
    "inline-flex cursor-pointer items-center justify-center whitespace-nowrap text-[12px] font-medium transition-colors duration-[var(--duration-xs)] ease-[var(--ease-out)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-55",
    isQuiet
      ? "h-6 rounded-full px-1.5 text-muted-foreground hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08] dark:hover:text-white"
      : expanded
        ? "h-7 rounded-full border border-border/70 bg-white/50 px-2.5 text-foreground/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-white/80 dark:border-white/[0.10] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:shadow-none"
        : "h-6 rounded-full px-1.5 text-foreground/80 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08] dark:hover:text-white",
  );

  function renderAction() {
    if (!action) return null;
    return (
      <button
        type="button"
        disabled={actionPending}
        aria-busy={actionPending || undefined}
        onClick={() => void runAction()}
        className={actionButtonClass}
      >
        <span className="inline-grid items-center justify-items-center">
          <span
            className={cn(
              "col-start-1 row-start-1",
              actionPending && "invisible",
            )}
            aria-hidden={actionPending || undefined}
          >
            {action.label}
          </span>
          {action.pendingLabel ? (
            <span
              className={cn(
                "col-start-1 row-start-1",
                !actionPending && "invisible",
              )}
              aria-hidden={!actionPending || undefined}
            >
              {action.pendingLabel}
            </span>
          ) : null}
        </span>
      </button>
    );
  }

  const iconClass = "size-[15px] shrink-0";
  const headerIconClass = cn(
    iconClass,
    TONE_COLOR[tone],
    tone === "loading" && "animate-spin motion-reduce:animate-none",
  );

  return (
    <div
      ref={shellRef}
      className={cn(
        "linkr2-toast pointer-events-auto relative box-border max-w-full overflow-hidden text-foreground",
        expanded
          ? "rounded-[18px]"
          : "rounded-[20px]",
      )}
      data-tone={tone}
      data-expanded={expanded ? "true" : "false"}
    >
      <div
        ref={contentRef}
        className="box-border flex flex-col px-3.5"
      >
        <div className="flex h-10 min-w-0 items-center gap-2.5">
          <Icon className={headerIconClass} aria-hidden="true" strokeWidth={1.9} />
          <div
            className={cn(
              "min-w-0 flex-auto truncate text-[13px] leading-[18px] font-semibold tracking-[-0.005em] text-foreground",
            )}
            
          >
            {title}
          </div>

          {!expanded && action ? renderAction() : null}

          {!expanded && hasDetails ? (
            <button
              ref={headerToggleRef}
              type="button"
              aria-expanded={false}
              aria-label={t("查看详情")}
              
              onClick={toggleDetails}
              className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground/80 transition-colors duration-[var(--duration-xs)] ease-[var(--ease-out)] hover:bg-black/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              <ChevronDown className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}

          {showClose ? (
            <button
              type="button"
              aria-label={t("关闭通知")}
              
              onClick={closeToast}
              className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground/70 transition-colors duration-[var(--duration-xs)] ease-[var(--ease-out)] hover:bg-black/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {expanded ? (
          <div className="toast-morph-body pt-1 pb-3">
            <div className="min-w-0 space-y-2" id={detailsId}>
              {description ? (
                <div className="min-w-0 text-[12.5px] leading-[18px] text-foreground/78 [overflow-wrap:anywhere]">
                  {description}
                </div>
              ) : null}

              {details ? (
                <div className="min-w-0 space-y-1.5 text-[11.5px] leading-[17px] text-muted-foreground">
                  {details.code ? (
                    <div className="flex min-w-0 gap-2">
                      <span className="shrink-0 text-muted-foreground/75">
                        {t("错误码")}
                      </span>
                      <span className="min-w-0 font-mono text-foreground/75 [overflow-wrap:anywhere]">
                        {details.code}
                      </span>
                    </div>
                  ) : null}
                  {details.fields?.map((field) => (
                    <div
                      key={`${field.label}:${field.value}`}
                      className="flex min-w-0 gap-2"
                    >
                      <span className="shrink-0 text-muted-foreground/75">
                        {field.label}
                      </span>
                      <span className="min-w-0 text-foreground/75 [overflow-wrap:anywhere]">
                        {field.value}
                      </span>
                    </div>
                  ))}
                  {details.message ? (
                    <p className="min-w-0 [overflow-wrap:anywhere]">
                      {details.message}
                    </p>
                  ) : null}
                  {details.action ? (
                    <button
                      type="button"
                      onClick={details.action.onClick}
                      className="cursor-pointer rounded-sm text-left text-[11.5px] font-medium text-foreground/80 underline-offset-4 transition-colors duration-[var(--duration-xs)] ease-[var(--ease-out)] hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      {details.action.label}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="mt-3 flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
              <span>{action ? renderAction() : null}</span>
              <button
                ref={footerCollapseRef}
                type="button"
                aria-expanded={true}
                aria-label={t("收起详情")}
                
                onClick={toggleDetails}
                className="inline-flex h-6 cursor-pointer items-center rounded-full px-1.5 text-[12px] font-medium text-muted-foreground transition-colors duration-[var(--duration-xs)] ease-[var(--ease-out)] hover:bg-black/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 dark:hover:bg-white/[0.08] dark:hover:text-white"
              >
                {t("收起详情")}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

type StructuredNotificationState = {
  options: StructuredNotifyOptions;
  detailsOpen: boolean;
};

const notificationStates = new Map<string, StructuredNotificationState>();
let notificationSequence = 0;

function renderStructuredNotification(id: string) {
  const state = notificationStates.get(id);
  if (!state) return;
  const { options, detailsOpen } = state;
  toast.custom(
    (toastId) => (
      <StructuredToast
        {...options}
        toastId={toastId}
        detailsOpen={detailsOpen}
        onToggleDetails={() => toggleStructuredDetails(id)}
      />
    ),
    {
      id,
      duration: options.duration ?? TOAST_DURATION[options.tone],
      onDismiss: () => {
        notificationStates.delete(id);
        options.onDismiss?.();
      },
    },
  );
}

function toggleStructuredDetails(id: string) {
  const state = notificationStates.get(id);
  if (!state) return;
  notificationStates.set(id, { ...state, detailsOpen: !state.detailsOpen });
  // Re-emitting the custom JSX lets Sonner measure the new content. The id
  // stays stable, so actions, timer updates, and loading-to-success morphs
  // still target the same notification.
  renderStructuredNotification(id);
}

/**
 * Structured Sonner entry point: persistent-updatable, with a collapsed
 * details disclosure. Reusing `id` updates the existing toast in place.
 */
export function notifyStructured(options: StructuredNotifyOptions): string | number {
  const id =
    options.id != null
      ? String(options.id)
      : `notification-${Date.now()}-${notificationSequence++}`;
  const existing = notificationStates.get(id);
  notificationStates.set(id, {
    options,
    detailsOpen: Boolean(existing?.detailsOpen && hasStructuredDetails(options)),
  });
  renderStructuredNotification(id);
  return id;
}

export function dismissNotification(id: string | number): void {
  notificationStates.delete(String(id));
  toast.dismiss(id);
}

export function clearNotifications(): void {
  notificationStates.clear();
  toast.dismiss();
}

/** Global helper: the tone defaults to one inferred from the message text. */
export const notify: Notify = (text, tone = inferToastTone(text)) => {
  notifyStructured({
    id: `notify:${tone}:${text}`,
    tone,
    title: text,
  });
};

/** Send a native OS notification when the desktop window is hidden or unfocused. */
export function notifyDesktop(title: string, body: string) {
  if (typeof document === "undefined") return;
  if (!document.hidden && document.hasFocus()) return;
  void desktopFetch("/api/desktop/notify", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title, body }),
  }).catch(() => {
    // Ignore in web-only mode or if notification fails.
  });
}
