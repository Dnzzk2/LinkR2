import { desktopFetch } from "./desktopAccess";
/** Primary modifier label for keyboard hints. */
export const COMMAND_KEYS = /Mac|iPhone|iPad/i.test(
  typeof navigator === "undefined" ? "" : navigator.userAgent,
)
  ? ["⌘", "K"]
  : ["Ctrl", "K"];

/** Direct Cloudflare Dashboard link to create an R2 S3 Access Key / Secret. */
export const CF_R2_S3_TOKEN_URL =
  "https://dash.cloudflare.com/?to=/:account/r2/api-tokens";

/**
 * Prefilled Cloudflare User API Token template URL.
 * Pre-selects all permissions LinkR2 needs for Single-Token mode:
 * - Account Analytics: Read (official usage metrics & historical trends)
 * - Billing: Read (subscription dates and billing cycle only)
 * - Workers R2 Storage: Edit (S3 key derivation, r2.dev, custom domains, lifecycle, CORS)
 * - Zone: Read & DNS: Edit (optional custom domain binding)
 */
export const CF_API_TOKEN_TEMPLATE_URL = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(
  JSON.stringify([
    { key: "account_analytics", type: "read" },
    { key: "billing", type: "read" },
    { key: "workers_r2", type: "edit" },
    { key: "zone", type: "read" },
    { key: "zone_dns", type: "edit" },
  ]),
)}&accountId=*&zoneId=all&name=LinkR2`;

/** Scope the existing user-token template to the selected Cloudflare account when known. */
export function cfApiTokenTemplateUrl(accountOrEndpoint?: string): string {
  const account = accountOrEndpoint?.trim().match(
    /^(?:https:\/\/)?([a-f0-9]{32})(?:(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com\/?)?$/i,
  )?.[1];
  return account ? CF_API_TOKEN_TEMPLATE_URL.replace("accountId=*", `accountId=${account}`) : CF_API_TOKEN_TEMPLATE_URL;
}

/** The project repository, linked from the sidebar. */
export const GITHUB_REPO_URL = "https://github.com/Dnzzk2/LinkR2";

/**
 * Open an external http/https URL in the user's system browser.
 * In Tauri desktop mode, delegates to `/api/desktop/open-external` because
 * WKWebView can suppress `window.open(..., "_blank")`; falls back in web mode.
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (typeof document !== "undefined" && document.documentElement.hasAttribute("data-tauri")) {
    try {
      const response = await desktopFetch("/api/desktop/open-external", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      if (response.ok) return;
    } catch {
      // Fall through to window.open
    }
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
