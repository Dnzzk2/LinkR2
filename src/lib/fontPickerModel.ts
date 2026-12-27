import { DEFAULT_FONTS, MONO_FONTS, UI_FONTS, type FontRole, type SystemFont } from "./fonts";

export type FontPickerOption = {
  id: string;
  name: string;
  alias: string;
  /** Lowercase text used by the synchronous filter. */
  searchText: string;
};

const macOS = /Macintosh|Mac OS X/.test(globalThis.navigator?.userAgent ?? "");

// Keep the persisted identifiers compatible with the desktop vault and extension.
// Only the macOS UI picker presents these equivalent choices as one option.
export function pickerFontId(role: FontRole, id: string, mac = macOS): string {
  return mac && role === "ui" && (id === "system" || id === "local:SF Pro")
    ? DEFAULT_FONTS.ui : id;
}

export function builtinFontOptions(
  role: FontRole,
  t: (key: string) => string,
  mac = macOS,
): FontPickerOption[] {
  const presets = role === "ui" ? UI_FONTS : MONO_FONTS;
  return Object.entries(presets)
    .filter(([id]) => pickerFontId(role, id, mac) === id)
    .map(([id, preset]) => {
      const merged = mac && role === "ui" && id === DEFAULT_FONTS.ui;
      const name = merged ? t("系统默认") : t(preset.name);
      const alias = merged ? preset.name : "";
      const searchText = merged
        ? `${name} 系统默认 system default ${alias} sfpro`.toLowerCase()
        : name.toLowerCase();
      return { id, name, alias, searchText };
    });
}

export type PreparedSystemFonts = {
  options: FontPickerOption[];
  indexById: ReadonlyMap<string, number>;
};

const collatorCache = new Map<string, Intl.Collator>();
const systemCache = new WeakMap<SystemFont[], Map<string, PreparedSystemFonts>>();

export function fontCollator(locale: string): Intl.Collator {
  let collator = collatorCache.get(locale);
  if (!collator) {
    collator = new Intl.Collator(locale);
    collatorCache.set(locale, collator);
  }
  return collator;
}

function optionFromSystemFont(font: SystemFont): FontPickerOption {
  const alias = font.label === font.family ? "" : font.family;
  return {
    id: `local:${font.family}`,
    name: font.label,
    alias,
    searchText: `${font.label} ${alias}`.trim().toLowerCase(),
  };
}

/**
 * Filter by role, copy + sort once per (raw array, role, locale), and keep the
 * shared source array untouched. The memo is intentionally keyed by array
 * identity: a retry returns a fresh array and therefore re-prepares the list.
 */
export function prepareSystemFontOptions(
  source: SystemFont[],
  role: FontRole,
  locale: string,
  mac = macOS,
): PreparedSystemFonts {
  let byLocale = systemCache.get(source);
  if (!byLocale) {
    byLocale = new Map();
    systemCache.set(source, byLocale);
  }
  const key = `${role}\u0000${locale}\u0000${mac}`;
  const existing = byLocale.get(key);
  if (existing) return existing;

  const collator = fontCollator(locale);
  const options = source
    .filter((font) => role === "ui" || font.mono)
    .filter(({ family }) => pickerFontId(role, `local:${family}`, mac) === `local:${family}`)
    .sort((left, right) => collator.compare(left.label, right.label))
    .map(optionFromSystemFont);
  const indexById = new Map(options.map((option, index) => [option.id, index]));
  const prepared = { options, indexById };
  byLocale.set(key, prepared);
  return prepared;
}

/** Empty query reuses the original option array; no sorting happens here. */
export function filterFontOptions<T extends { searchText: string }>(
  options: T[],
  query: string,
): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return options;
  return options.filter((option) => option.searchText.includes(term));
}

/** Global row index across built-in rows followed by system rows. */
export function fontIndexById(
  builtin: readonly { id: string }[],
  system: readonly { id: string }[],
): ReadonlyMap<string, number> {
  const index = new Map<string, number>();
  builtin.forEach((option, position) => index.set(option.id, position));
  system.forEach((option, position) =>
    index.set(option.id, builtin.length + position),
  );
  return index;
}

/** Move through the complete result set (headers never consume an index). */
export function nextActiveIndex(current: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  const normalized = Math.min(Math.max(0, current), count - 1);
  return (normalized + delta + count) % count;
}

/** aria-activedescendant must only reference an option that is mounted. */
export function fontIndexIsMounted({
  index,
  total,
  builtinCount,
  windowStart,
  windowEnd,
}: {
  index: number;
  total: number;
  builtinCount: number;
  windowStart: number;
  windowEnd: number;
}): boolean {
  if (index < 0 || index >= total) return false;
  if (index < builtinCount) return true;
  const local = index - builtinCount;
  return local >= windowStart && local < windowEnd;
}

/**
 * Only scroll when the target row is outside the viewport. Fields are in the
 * scroll container's content coordinates. Returns null when it is visible.
 */
export function scrollTopToReveal({
  itemTop,
  rowHeight,
  scrollTop,
  viewportHeight,
}: {
  itemTop: number;
  rowHeight: number;
  scrollTop: number;
  viewportHeight: number;
}): number | null {
  const bottom = itemTop + rowHeight;
  if (itemTop < scrollTop) return Math.max(0, itemTop);
  if (bottom > scrollTop + viewportHeight) {
    return Math.max(0, bottom - viewportHeight);
  }
  return null;
}
