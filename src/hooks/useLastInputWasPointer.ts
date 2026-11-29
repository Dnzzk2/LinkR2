import { useEffect, useRef } from "react";

/**
 * Radix returns focus to a menu's trigger when it closes. For pointer users
 * that paints a focus ring on the trigger (browsers differ on whether the
 * programmatic focus counts as `:focus-visible`), which reads as a stray grey
 * edge on the button after picking an item.
 *
 * This tracks the last input modality so menus can skip the focus restore after
 * a click while keeping it for keyboard users.
 */
export function useLastInputWasPointer() {
  const pointer = useRef(false);

  useEffect(() => {
    const markPointer = () => {
      pointer.current = true;
    };
    const markKeyboard = (event: KeyboardEvent) => {
      // Dismissing a pointer-opened menu with Escape should not paint a stray
      // focus ring back onto the trigger button.
      if (event.key === "Escape") return;
      pointer.current = false;
    };

    document.addEventListener("pointerdown", markPointer, true);
    document.addEventListener("keydown", markKeyboard, true);
    return () => {
      document.removeEventListener("pointerdown", markPointer, true);
      document.removeEventListener("keydown", markKeyboard, true);
    };
  }, []);

  return pointer;
}
