import type { ReactNode, RefObject } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog as DialogPrimitive,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type DialogProps = {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Optional controls beside the title. Keep the close button in the same row. */
  headerActions?: ReactNode;
  footer?: ReactNode;
  className?: string;
  initialFocus?: boolean;
  /** Preferred initial focus target, e.g. the safe Cancel action in destructive dialogs. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Render the caller-provided full-bleed content without dialog chrome. */
  bare?: boolean;
};

export function Dialog({
  open,
  title,
  onClose,
  children,
  headerActions,
  footer,
  className,
  initialFocus = true,
  initialFocusRef,
  bare = false,
}: DialogProps) {
  const { t } = useI18n();
  return (
    <DialogPrimitive
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        tabIndex={-1}
        showCloseButton={!bare && !headerActions}
        overlayClassName={bare ? "bg-transparent backdrop-blur-none" : undefined}
        onOpenAutoFocus={(event) => {
          if (initialFocusRef?.current) {
            event.preventDefault();
            initialFocusRef.current.focus();
            return;
          }
          if (initialFocus) return;
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        className={cn(
          bare
            ? "top-0 right-0 bottom-0 left-0 h-auto w-auto max-h-none max-w-none translate-x-0 translate-y-0 gap-0 overflow-visible rounded-none border-0 bg-transparent p-0 shadow-none backdrop-blur-none data-[state=closed]:duration-[160ms] data-[state=closed]:zoom-out-[0.988] data-[state=open]:duration-[240ms] data-[state=open]:slide-in-from-bottom-0 data-[state=open]:zoom-in-[0.985] motion-reduce:data-[state=closed]:zoom-out-100 motion-reduce:data-[state=open]:zoom-in-100 dark:border-0 dark:bg-transparent dark:shadow-none sm:max-w-none md:top-2.5 md:right-2.5 md:bottom-2.5 md:left-2.5 md:rounded-2xl"
            : "max-h-[calc(100dvh-2rem)] overflow-hidden shadow-lg sm:max-w-lg",
          className,
        )}
      >
        {bare ? (
          <>
            <DialogTitle className="sr-only">{title}</DialogTitle>
            {children}
          </>
        ) : (
          <>
            <DialogHeader className={cn("shrink-0", headerActions && "flex-row items-center text-left")}>
              <DialogTitle className={headerActions ? "shrink-0 text-base leading-5" : undefined}>{title}</DialogTitle>
              {headerActions ? (
                <>
                  {headerActions}
                  <DialogClose asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("关闭")}
                      className="-mr-2 rounded-lg text-muted-foreground hover:text-foreground"
                    >
                      <X aria-hidden className="size-4" />
                    </Button>
                  </DialogClose>
                </>
              ) : null}
            </DialogHeader>

            <ScrollArea
              className="-mx-6 min-h-0 flex-1"
              viewportClassName="app-scroll overscroll-contain px-6 py-1.5"
            >
              {children}
            </ScrollArea>

            {footer ? <DialogFooter className="shrink-0">{footer}</DialogFooter> : null}
          </>
        )}
      </DialogContent>
    </DialogPrimitive>
  );
}
