/** Primary modifier label for keyboard hints. */
export const COMMAND_KEYS = /Mac|iPhone|iPad/i.test(
  typeof navigator === "undefined" ? "" : navigator.userAgent,
)
  ? ["⌘", "K"]
  : ["Ctrl", "K"];
