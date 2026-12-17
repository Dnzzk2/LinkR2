export type SyncedThemeMode = "light" | "dark" | "system";
export type SyncedTheme = "light" | "dark";

export type ThemeSyncDetail = {
  mode: SyncedThemeMode;
  theme: SyncedTheme;
};

/**
 * Validate a cross-window theme event before it updates a window's state.
 * Explicit modes must agree with the resolved theme; `system` carries the
 * current OS-resolved theme separately so a popover never has to guess.
 */
export function parseThemeSyncDetail(value: unknown): ThemeSyncDetail | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { mode?: unknown; theme?: unknown };
  const mode = candidate.mode;
  const theme = candidate.theme;
  if (mode !== "light" && mode !== "dark" && mode !== "system") return null;
  if (theme !== "light" && theme !== "dark") return null;
  if (mode !== "system" && mode !== theme) return null;
  return { mode, theme };
}
