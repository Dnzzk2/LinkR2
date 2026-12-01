import { useEffect, useRef, useState, type ComponentProps } from "react";

import { Input } from "@/components/ui/input";

type NumericInputProps = Omit<
  ComponentProps<typeof Input>,
  "type" | "value" | "onChange"
> & {
  value: number;
  onValueChange: (next: number) => void;
  min?: number;
  max?: number;
  fallback?: number;
};

function clampNumber(value: number, min?: number, max?: number): number {
  let next = value;
  if (typeof min === "number") next = Math.max(min, next);
  if (typeof max === "number") next = Math.min(max, next);
  return next;
}

/**
 * Controlled integer/numeric input that lets users clear the field or type
 * multi-digit numbers freely without snapping back mid-keystroke; clamping and
 * fallback happen on blur.
 */
export function NumericInput({
  value,
  onValueChange,
  min,
  max,
  fallback,
  onFocus,
  onBlur,
  ...props
}: NumericInputProps) {
  const [text, setText] = useState(() => String(value));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) {
      setText(String(value));
    }
  }, [value]);

  return (
    <Input
      {...props}
      type="text"
      inputMode="numeric"
      value={text}
      onFocus={(event) => {
        focused.current = true;
        onFocus?.(event);
      }}
      onChange={(event) => {
        const raw = event.target.value;
        if (!/^\d*$/.test(raw)) return;
        setText(raw);
        if (raw === "") return;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) return;
        const inMin = typeof min !== "number" || parsed >= min;
        const inMax = typeof max !== "number" || parsed <= max;
        if (inMin && inMax) {
          onValueChange(parsed);
        }
      }}
      onBlur={(event) => {
        focused.current = false;
        const trimmed = text.trim();
        const parsed = trimmed === "" ? Number.NaN : Number(trimmed);
        const committed = clampNumber(
          Number.isFinite(parsed) ? parsed : (fallback ?? value),
          min,
          max,
        );
        setText(String(committed));
        if (committed !== value) {
          onValueChange(committed);
        }
        onBlur?.(event);
      }}
    />
  );
}
