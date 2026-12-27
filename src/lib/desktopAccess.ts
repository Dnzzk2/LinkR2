// Take the one-shot value injected by the native shell before React mounts.
// It is never sent to an object store, put in a URL, or saved in web storage.
type NativeWindow = Window & { __LINKR2_DESKTOP_TOKEN__?: string };

function takeInjectedToken(): string | undefined {
  if (typeof window === "undefined") return;
  const shell = window as NativeWindow;
  const value = shell.__LINKR2_DESKTOP_TOKEN__;
  delete shell.__LINKR2_DESKTOP_TOKEN__;
  return value;
}

export const DESKTOP_HEADER = "X-LinkR2-Desktop-Token";
let desktopToken = takeInjectedToken();

export function setStandaloneToken(value: string) {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) return;
  desktopToken = value.trim();
}

export function desktopHeaders(headers?: HeadersInit) {
  const result = new Headers(headers);
  if (desktopToken) result.set(DESKTOP_HEADER, desktopToken);
  return result;
}

export function desktopFetch(path: string, init?: RequestInit) {
  // Only root-relative API requests may carry the process token. Reject
  // redirects so even an upstream redirect cannot forward custom headers.
  if (!path.startsWith("/api/") || path.includes("\\") ||
      !new URL(path, "https://local.invalid").pathname.startsWith("/api/")) {
    throw new TypeError("Expected a local API path.");
  }
  return fetch(path, {
    ...init,
    headers: desktopHeaders(init?.headers),
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
  });
}
