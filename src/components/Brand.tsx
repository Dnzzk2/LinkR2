import { cn } from "@/lib/utils";

type BrandProps = {
  className?: string;
  iconOnly?: boolean;
};

export function Brand({ className, iconOnly = false }: BrandProps) {
  return (
    <div data-optical-font="system" className={cn("flex items-center gap-2", className)}>
      <img
        src="/linkr2-icon.svg"
        alt=""
        width={36}
        height={36}
        className="size-9 shrink-0"
        draggable={false}
      />
      {iconOnly ? null : (
        <span className="font-brand inline-flex items-baseline text-[18px] leading-none font-semibold tracking-[-0.035em] text-foreground select-none">
          Link
          <em className="ml-[0.02em] not-italic font-bold tracking-[-0.025em] text-[#257CF5] dark:text-[#60A5FA]">
            R2
          </em>
        </span>
      )}
    </div>
  );
}
