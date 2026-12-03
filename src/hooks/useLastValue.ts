import { useState } from "react";

/**
 * Keeps the previous non-null value so closing dialogs can finish their exit
 * animation without the content flashing empty.
 */
export function useLastValue<T>(value: T | null): T | null {
  const [last, setLast] = useState<T | null>(value);
  if (value !== null && value !== last) {
    setLast(value);
  }
  return value ?? last;
}
