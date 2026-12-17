export const UI_FONTS = {
  system: { name: "系统默认", family: "var(--system-ui-font)" },
  geist: { name: "Geist", family: '"LinkR2 Geist", var(--system-ui-font)' },
  inter: { name: "Inter", family: '"LinkR2 Inter", var(--system-ui-font)' },
  serif: {
    name: "宋体 / Georgia",
    family: 'Georgia, "Songti SC", "STSong", "Noto Serif CJK SC", SimSun, serif',
  },
};

export const MONO_FONTS = {
  system: { name: "系统默认", family: "var(--system-mono-font)" },
  geist: { name: "Geist Mono", family: '"LinkR2 Geist Mono", var(--system-mono-font)' },
  jetbrains: { name: "JetBrains Mono", family: '"LinkR2 JetBrains Mono", var(--system-mono-font)' },
};

export type SystemFont = { family: string; label: string; mono: boolean };
export type FontRole = "ui" | "mono";
export type LocalFontId = `local:${string}`;
export type FontPreferences = {
  ui: keyof typeof UI_FONTS | LocalFontId;
  mono: keyof typeof MONO_FONTS | LocalFontId;
};

export const DEFAULT_FONTS: FontPreferences = { ui: "system", mono: "system" };

export function isLocalFont(value: unknown): value is LocalFontId {
  return typeof value === "string" && value.startsWith("local:") &&
    value.slice(6).trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(value);
}

function isPreset<T extends object>(options: T, value: unknown): value is keyof T {
  return typeof value === "string" && Object.hasOwn(options, value);
}

export function fontFamily(role: FontRole, id: string): string {
  const options = role === "ui" ? UI_FONTS : MONO_FONTS;
  if (isLocalFont(id)) {
    // Keep commas, quotes and backslashes inside a single CSS family name.
    return `${JSON.stringify(id.slice(6))}, ${options.system.family}`;
  }
  return isPreset(options, id) ? options[id].family : options.system.family;
}

export function parseFonts(raw: string | null): FontPreferences {
  if (!raw) return DEFAULT_FONTS;
  try {
    const { ui, mono } = JSON.parse(raw);
    return {
      ui: isLocalFont(ui) || isPreset(UI_FONTS, ui)
        ? ui : DEFAULT_FONTS.ui,
      mono: isLocalFont(mono) || isPreset(MONO_FONTS, mono)
        ? mono : DEFAULT_FONTS.mono,
    };
  } catch {
    return DEFAULT_FONTS;
  }
}
