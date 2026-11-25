import { cn } from "@/lib/utils";

type BrandProps = {
  className?: string;
  iconOnly?: boolean;
};

export function Brand({ className, iconOnly = false }: BrandProps) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <img
        src="/linkora-icon.svg"
        alt=""
        className="size-9 shrink-0 rounded-md"
        draggable={false}
      />
      {iconOnly ? null : (
        <span className="text-lg font-semibold tracking-tight">LinkR2</span>
      )}
    </div>
  );
}
