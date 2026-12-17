import type { ReactNode } from "react";

import {
  Dialog as DialogPrimitive,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";

type DialogProps = {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  initialFocus?: boolean;
};

export function Dialog({
  open,
  title,
  onClose,
  children,
  footer,
  className,
  initialFocus = true,
}: DialogProps) {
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
        onOpenAutoFocus={(event) => {
          if (initialFocus) return;
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        className={cn("max-h-[calc(100dvh-2rem)] overflow-hidden shadow-lg sm:max-w-lg", className)}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>

        <ScrollArea
          className="-mx-6 min-h-0 flex-1"
          viewportClassName="app-scroll overscroll-contain px-6 py-1.5"
        >
          {children}
        </ScrollArea>

        {footer ? <DialogFooter className="shrink-0">{footer}</DialogFooter> : null}
      </DialogContent>
    </DialogPrimitive>
  );
}
