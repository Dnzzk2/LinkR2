const PROBE_SIZE_PX = 100;
const CANVAS_SAMPLE_SIZE_PX = 48;
const DEADZONE_EM = 0.03;
const MAX_OFFSET_EM = 0.16;

/**
 * Computes the optical vertical offset (in `em`) between a font's CSS line-box
 * center (`(emAscent - emDescent) / 2`) and the visual cap/ink center
 * (`(visualAscent - visualDescent) / 2`).
 *
 * Positive values mean the visible glyphs sit LOWER than the CSS flex center
 * (e.g. Zhuque Fangsong has `emAscent=115, emDescent=25, capHeight=63.7` -> `+0.1316em`).
 * Negative values mean glyphs sit HIGHER (e.g. KingHwaOldSong -> `-0.0525em`).
 */
export function computeOpticalDropEm(
  emAscent: number,
  emDescent: number,
  visualAscent: number,
  visualDescent: number,
  sampleSizePx = PROBE_SIZE_PX,
): number {
  if (
    !Number.isFinite(emAscent) ||
    !Number.isFinite(emDescent) ||
    !Number.isFinite(visualAscent) ||
    !Number.isFinite(visualDescent) ||
    sampleSizePx <= 0
  ) {
    return 0;
  }
  const emCenter = (emAscent - emDescent) / 2;
  const visualCenter = (visualAscent - visualDescent) / 2;
  const rawEm = (emCenter - visualCenter) / sampleSizePx;
  if (Math.abs(rawEm) < DEADZONE_EM) return 0;
  return Math.max(-MAX_OFFSET_EM, Math.min(MAX_OFFSET_EM, Number(rawEm.toFixed(4))));
}

/**
 * Measures the active UI font directly in the DOM using baseline-aligned
 * `text-box: trim-both cap alphabetic` vs untrimmed line-box probes.
 *
 * Unlike `<canvas>` `ctx.font` (where Apple WKWebView sandboxes user-installed
 * `~/Library/Fonts` fonts for anti-fingerprinting and silently falls back to
 * PingFang SC), real DOM layout always uses the true CoreText metrics of every
 * installed font — while keeping `text-box` off live `.truncate` UI labels so
 * descenders (`g/y/p/q`) and CJK bottom strokes are never clipped.
 */
function measureDomTextBoxOpticalOffset(resolvedFontFamily: string): number | null {
  if (
    typeof document === "undefined" ||
    !document.body ||
    typeof CSS === "undefined" ||
    typeof CSS.supports !== "function" ||
    !CSS.supports("text-box", "trim-both cap alphabetic")
  ) {
    return null;
  }
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText =
    `position:fixed;left:-9999px;top:0;display:inline-flex;align-items:baseline;` +
    `font-size:${PROBE_SIZE_PX}px;line-height:normal;visibility:hidden;pointer-events:none;`;
  probe.style.fontFamily = resolvedFontFamily;

  const normalSpan = document.createElement("span");
  normalSpan.textContent = "H概";
  const capSpan = document.createElement("span");
  capSpan.textContent = "H概";
  capSpan.style.setProperty("text-box", "trim-both cap alphabetic");

  probe.append(normalSpan, capSpan);
  document.body.append(probe);
  try {
    const rn = normalSpan.getBoundingClientRect();
    const rc = capSpan.getBoundingClientRect();
    if (rn.height <= 0 || rc.height <= 0 || rc.height >= rn.height) {
      return null;
    }
    const emAscent = rc.bottom - rn.top;
    const emDescent = rn.bottom - rc.bottom;
    const capHeight = rc.height;
    return computeOpticalDropEm(emAscent, emDescent, capHeight, 0, PROBE_SIZE_PX);
  } finally {
    probe.remove();
  }
}

function measureCanvasOpticalOffset(resolvedFontFamily: string): number {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 160;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return 0;

    ctx.font = `${CANVAS_SAMPLE_SIZE_PX}px ${resolvedFontFamily}`;
    ctx.textBaseline = "alphabetic";
    const sample = "概览操作R2af";
    const metrics = ctx.measureText(sample);
    const emAscent = metrics.fontBoundingBoxAscent;
    const emDescent = metrics.fontBoundingBoxDescent;
    if (!Number.isFinite(emAscent) || !Number.isFinite(emDescent)) return 0;

    const baseY = 104;
    ctx.fillStyle = "#000000";
    ctx.fillText(sample, 12, baseY);

    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let minY = canvas.height;
    let maxY = -1;
    for (let y = 0; y < canvas.height; y += 1) {
      const rowOffset = y * canvas.width * 4;
      for (let x = 0; x < canvas.width; x += 1) {
        if (data[rowOffset + x * 4 + 3] > 32) {
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxY <= minY) return 0;

    const inkAscent = baseY - minY;
    const inkDescent = maxY - baseY;
    return computeOpticalDropEm(
      emAscent,
      emDescent,
      inkAscent,
      inkDescent,
      CANVAS_SAMPLE_SIZE_PX,
    );
  } catch {
    return 0;
  }
}

const BALANCED_PRESET_IDS = new Set(["system", "geist", "inter", "jetbrains"]);

/**
 * Built-in balanced sans/mono presets require zero optical shift; skipping DOM
 * measurement for them also avoids macOS Chromium's PingFang SC `sCapHeight`
 * quirk on `-apple-system`.
 */
export function needsOpticalAlignment(fontId: string): boolean {
  const id = String(fontId || "system").trim();
  return id.length > 0 && !BALANCED_PRESET_IDS.has(id);
}

export type OpticalFontVars = {
  adjusted: boolean;
  iconY: string;
  pillPadT: string;
  pillPadB: string;
  pillShiftY: string;
};

/**
 * Converts a measured optical drop (in `em`) into the CSS custom property
 * values used across buttons, pills, badges, inputs, and inline symbols.
 */
export function buildOpticalFontVars(dropEm: number): OpticalFontVars {
  const safe = Number.isFinite(dropEm) ? dropEm : 0;
  if (safe === 0) {
    return {
      adjusted: false,
      iconY: "0em",
      pillPadT: "0em",
      pillPadB: "0em",
      pillShiftY: "0em",
    };
  }
  return {
    adjusted: true,
    iconY: `${safe}em`,
    pillPadT: safe < 0 ? `${(-safe * 1.8).toFixed(4)}em` : "0em",
    pillPadB: safe > 0 ? `${(safe * 1.8).toFixed(4)}em` : "0em",
    pillShiftY: `${(safe * 0.9).toFixed(4)}em`,
  };
}

/**
 * Measures the active UI font's vertical optical drop (in `em`), preferring a
 * pure DOM `text-box` probe (accurate in macOS WKWebView for user-installed
 * local fonts) with a Canvas pixel-scan fallback for older engines.
 */
export function measureFontOpticalOffset(resolvedFontFamily: string): number {
  if (typeof document === "undefined" || !resolvedFontFamily.trim()) return 0;
  const domMeasured = measureDomTextBoxOpticalOffset(resolvedFontFamily);
  if (domMeasured !== null) return domMeasured;
  return measureCanvasOpticalOffset(resolvedFontFamily);
}
