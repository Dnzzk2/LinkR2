import { toast } from "sonner";

import { inferToastTone, type ToastTone } from "./toastTone";

export type Notify = (text: string, tone?: ToastTone) => void;

/** Toast helper; the tone defaults to one inferred from the message text. */
export const notify: Notify = (text, tone = inferToastTone(text)) => {
  if (tone === "success") toast.success(text);
  else if (tone === "error") toast.error(text);
  else if (tone === "warning") toast.warning(text);
  else toast.info(text);
};

/** Send a native OS notification when the desktop window is hidden or unfocused. */
export function notifyDesktop(title: string, body: string) {
  if (typeof document === "undefined") return;
  if (!document.hidden && document.hasFocus()) return;
  void fetch("/api/desktop/notify", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title, body }),
  }).catch(() => {
    // Ignore in web-only mode or if notification fails.
  });
}
