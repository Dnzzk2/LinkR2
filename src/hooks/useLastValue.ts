import { useRef } from "react";

/**
 * Keeps the previous non-null value so closing dialogs can finish their exit
 * animation without the content flashing empty.
 */
export function useLastValue<T>(value: T | null): T | null {
  const ref = useRef<T | null>(null);
  if (value !== null) ref.current = value;
  return value ?? ref.current;
}
