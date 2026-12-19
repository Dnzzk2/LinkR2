import { cn } from "@/lib/utils";
import { splitMiddle } from "@/lib/middleTruncate";

export function MiddleTruncate({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const parts = splitMiddle(text);

  if (!parts) {
    return (
      <span className={cn("block min-w-0 truncate", className)} >
        {text}
      </span>
    );
  }

  return (
    <span
      className={cn("inline-flex min-w-0 max-w-full items-baseline align-bottom", className)}
      
    >
      <span className="min-w-0 shrink truncate">{parts.head}</span>
      <span className="max-w-[60%] shrink-0 truncate whitespace-pre">{parts.tail}</span>
    </span>
  );
}
