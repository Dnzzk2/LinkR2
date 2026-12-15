import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-[10px] text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-[var(--duration-xs)] ease-[var(--ease-out)] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-gradient-to-b from-[#252830] to-[#14161b] text-white shadow-[0_2px_7px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.18)] hover:from-[#2f333d] hover:to-[#1b1e25] dark:from-[#f4f6fa] dark:to-[#e2e6ee] dark:text-[#111318] dark:shadow-[0_2px_8px_rgba(0,0,0,0.3),inset_0_1px_0_#ffffff] dark:hover:from-[#ffffff] dark:hover:to-[#eaedf4] active:scale-[0.985] motion-reduce:active:scale-100",
        destructive:
          "bg-destructive text-white shadow-[0_2px_6px_rgba(220,38,38,0.22)] hover:bg-destructive/90 active:scale-[0.985] motion-reduce:active:scale-100 focus-visible:ring-destructive/30 dark:bg-destructive/85 dark:focus-visible:ring-destructive/40",
        outline:
          "glass-pill text-foreground hover:bg-white dark:hover:bg-[#232732] active:scale-[0.985] motion-reduce:active:scale-100",
        secondary:
          "border border-black/[0.06] bg-gradient-to-b from-[#f7f8fa] to-[#eef0f4] text-foreground shadow-[inset_0_1px_0_#ffffff] hover:from-[#f0f2f6] hover:to-[#e7eaf0] dark:border-white/[0.08] dark:from-[#22252e] dark:to-[#1a1d25] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] dark:hover:from-[#282c36] dark:hover:to-[#20242e] active:scale-[0.985] motion-reduce:active:scale-100",
        ghost:
          "hover:bg-accent hover:text-accent-foreground active:scale-[0.985] motion-reduce:active:scale-100",
        link: "text-[var(--brand)] underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3",
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-9",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
