import { MONO_FONTS, UI_FONTS, type FontRole, type SystemFont } from "./fonts";

export const fontSample = { ui: "Aa云", mono: "Il01" };
export type FontPreviews = ReadonlyMap<string, string>;

const previews = new WeakMap<SystemFont[], Partial<Record<FontRole, Promise<FontPreviews>>>>();

async function renderPreviews(fonts: SystemFont[], role: FontRole): Promise<FontPreviews> {
  const result = new Map<string, string>();
  const sample = fontSample[role];
  const families = role === "mono" ? fonts.filter((font) => font.mono) : fonts;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return result;
  // Each 48 × 24 sample is a transparent 2x mask, tinted by currentColor.
  canvas.width = 96;
  canvas.height = 48;
  ctx.scale(2, 2);

  const builtins = role === "ui" ? UI_FONTS : MONO_FONTS;
  const fallback = getComputedStyle(document.documentElement)
    .getPropertyValue(`--system-${role}-font`).trim() || "sans-serif";
  const ready = Promise.allSettled(Object.values(builtins).map(({ family }) =>
    document.fonts.load(`16px ${family.replace(builtins.system.family, fallback)}`, sample),
  ));

  let i = 0;
  while (i < families.length) {
    // Yield between groups so the loading indicator, search and Escape stay live.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const start = performance.now();
    const decoding: Promise<void>[] = [];
    do {
      const { family } = families[i++];
      ctx.clearRect(0, 0, 48, 24);
      ctx.font = `16px ${JSON.stringify(family)}, ${fallback}`;
      ctx.fillText(sample, 0, 18, 47);
      const image = new Image();
      image.src = canvas.toDataURL();
      decoding.push(image.decode().then(() => {
        result.set(`local:${family}`, `url("${image.src}")`);
      }));
    } while (i < families.length && performance.now() - start < 8);
    await Promise.allSettled(decoding);
  }
  await ready;
  return result;
}

/** Share in-flight work across reopenings. Missing masks use the live font. */
export function prepareFontPreviews(fonts: SystemFont[], role: FontRole) {
  let entry = previews.get(fonts);
  if (!entry) {
    entry = {};
    previews.set(fonts, entry);
  }
  return entry[role] ??= renderPreviews(fonts, role).catch(() => new Map<string, string>());
}
