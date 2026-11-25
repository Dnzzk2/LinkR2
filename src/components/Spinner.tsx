import { LoaderCircle } from "lucide-react";

import { cn } from "@/lib/utils";

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "spinner-enter inline-flex size-4 shrink-0 items-center justify-center",
        className,
      )}
      aria-hidden="true"
    >
      <LoaderCircle className="size-full animate-spin motion-reduce:animate-none" />
    </span>
  );
}
