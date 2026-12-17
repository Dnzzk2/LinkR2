import { useEffect, type CSSProperties } from "react";
import {
  CircleCheckIcon,
  CircleXIcon,
  InfoIcon,
  Loader2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

import { useToastTopOffset } from "@/hooks/useToastTopOffset";
import { useI18n } from "@/lib/i18n";

type AppToasterProps = ToasterProps & {
  /** Sidebar state shifts the island with the main-content center. */
  sidebarOpen?: boolean;
  /** Measure the active page toolbar and anchor the lane below it. */
  autoTopOffset?: boolean;
  /** Lane width override for compact host windows. */
  laneWidth?: string;
};

const Toaster = ({
  sidebarOpen = false,
  autoTopOffset = false,
  laneWidth,
  style,
  offset,
  visibleToasts = 1,
  expand = false,
  ...props
}: AppToasterProps) => {
  const { t } = useI18n();
  const measuredTop = useToastTopOffset(autoTopOffset);

  // Sonner pauses on pointer interaction (`expanded`), but keyboard focus only
  // moves its internal focus bookkeeping. Mirror focus within the live region
  // through the same enter/leave path so timers pause for keyboard users too.
  useEffect(() => {
    if (typeof document === "undefined") return;

    const findLane = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return null;
      return (
        target.closest<HTMLElement>("[data-sonner-toaster]") ??
        target.querySelector<HTMLElement>("[data-sonner-toaster]")
      );
    };

    const handleFocusIn = (event: FocusEvent) => {
      const lane = findLane(event.target);
      if (!lane) return;
      const related = event.relatedTarget;
      if (related instanceof Node && lane.contains(related)) return;
      lane.dispatchEvent(
        new MouseEvent("mouseover", {
          bubbles: true,
          cancelable: true,
          // React's enter/leave path needs a concrete outside target. A
          // programmatic focus often reports `null`, which does not trigger
          // the same expansion as a real pointer entering the lane.
          relatedTarget: related instanceof Node ? related : document.body,
        }),
      );
    };

    const handleFocusOut = (event: FocusEvent) => {
      const lane = findLane(event.target);
      if (!lane) return;
      const related = event.relatedTarget;
      if (related instanceof Node && lane.contains(related)) return;
      if (lane.matches(":hover")) return;
      lane.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          cancelable: true,
          relatedTarget: related instanceof Node ? related : document.body,
        }),
      );
    };

    document.addEventListener("focusin", handleFocusIn);
    document.addEventListener("focusout", handleFocusOut);
    return () => {
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("focusout", handleFocusOut);
    };
  }, []);

  const resolvedOffset = autoTopOffset
    ? {
        ...(offset && typeof offset === "object" ? offset : {}),
        top: measuredTop,
      }
    : offset;

  return (
    <Sonner
      theme="light"
      className="toaster group"
      containerAriaLabel={t("通知")}
      icons={{
        success: (
          <CircleCheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
        ),
        info: <InfoIcon className="size-4 text-muted-foreground" />,
        warning: (
          <TriangleAlertIcon className="size-4 text-amber-600 dark:text-amber-400" />
        ),
        error: <CircleXIcon className="size-4 text-destructive" />,
        loading: (
          <Loader2Icon className="size-4 animate-spin text-[var(--brand)] motion-reduce:animate-none" />
        ),
      }}
      toastOptions={{
        duration: 3000,
        classNames: {
          content: "!min-w-0 !flex-1",
          title:
            "!text-[13px] !font-semibold !leading-[18px] !break-words [overflow-wrap:anywhere]",
          description:
            "!mt-[3px] !text-xs !font-normal !leading-[18px] !break-words !text-muted-foreground [overflow-wrap:anywhere]",
          icon: "!m-0 !mt-px",
        },
      }}
      style={
        {
          "--normal-bg": "var(--toast-glass-bg)",
          "--normal-text": "var(--foreground)",
          "--normal-border": "var(--toast-glass-border)",
          "--border-radius": "18px",
          "--width": laneWidth ?? "min(420px, calc(100vw - 32px))",
          "--toast-center-offset": sidebarOpen ? "125px" : "0px",
          ...style,
        } as CSSProperties
      }
      offset={resolvedOffset}
      visibleToasts={visibleToasts}
      expand={expand}
      {...props}
    />
  );
};

export { Toaster };
