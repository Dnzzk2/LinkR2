import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Toaster as Sonner, type ToasterProps } from "sonner"

import { cn } from "@/lib/utils"

const iconTile = "flex size-6 shrink-0 items-center justify-center rounded-md"

const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <Sonner
      theme="light"
      className="toaster group"
      icons={{
        success: (
          <span
            className={cn(
              iconTile,
              "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
            )}
          >
            <CircleCheckIcon className="size-3.5" />
          </span>
        ),
        info: (
          <span className={cn(iconTile, "bg-muted text-muted-foreground")}>
            <InfoIcon className="size-3.5" />
          </span>
        ),
        warning: (
          <span
            className={cn(
              iconTile,
              "bg-amber-500/10 text-amber-600 dark:text-amber-400",
            )}
          >
            <TriangleAlertIcon className="size-3.5" />
          </span>
        ),
        error: (
          <span className={cn(iconTile, "bg-destructive/10 text-destructive")}>
            <OctagonXIcon className="size-3.5" />
          </span>
        ),
        loading: (
          <span className={cn(iconTile, "bg-muted text-muted-foreground")}>
            <Loader2Icon className="size-3.5 animate-spin" />
          </span>
        ),
      }}
      toastOptions={{
        duration: 3200,
        classNames: {
          toast:
            "toast-surface !items-start !gap-3.5 !rounded-xl !border !border-border/70 !bg-popover !px-3.5 !py-3 !text-popover-foreground !shadow-lg",
          title:
            "!text-[13px] !font-normal !leading-snug !break-words [overflow-wrap:anywhere]",
          description:
            "!text-xs !leading-relaxed !break-words !text-muted-foreground [overflow-wrap:anywhere]",
          icon: "!m-0 !mt-px",
          actionButton:
            "!rounded-md !bg-secondary !px-2 !py-1 !text-[11px] !text-secondary-foreground",
          cancelButton:
            "!rounded-md !bg-transparent !px-2 !py-1 !text-[11px] !text-muted-foreground",
        },
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
          "--width": "min(23rem, calc(100vw - 2rem))",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
