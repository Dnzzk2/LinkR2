export const SYSTEM_UI_FONT =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
export const SYSTEM_MONO_FONT =
  'ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace';

export const UI_FONT_PRESETS = {
  system: { name: "系统默认", family: SYSTEM_UI_FONT },
  geist: { name: "Geist", family: `"LinkR2 Geist", ${SYSTEM_UI_FONT}` },
  inter: { name: "Inter", family: `"LinkR2 Inter", ${SYSTEM_UI_FONT}` },
  serif: {
    name: "宋体 / Georgia",
    family:
      'Georgia, "Songti SC", "STSong", "Noto Serif CJK SC", SimSun, serif',
  },
};

export const MONO_FONT_PRESETS = {
  system: { name: "系统默认", family: SYSTEM_MONO_FONT },
  geist: {
    name: "Geist Mono",
    family: `"LinkR2 Geist Mono", ${SYSTEM_MONO_FONT}`,
  },
  jetbrains: {
    name: "JetBrains Mono",
    family: `"LinkR2 JetBrains Mono", ${SYSTEM_MONO_FONT}`,
  },
};

export const DEFAULT_FONTS = { ui: "system", mono: "system" };

export function isLocalFontId(value) {
  return (
    typeof value === "string" &&
    value.startsWith("local:") &&
    value.slice(6).trim().length > 0 &&
    value.length <= 120 &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

export function normalizeFontId(role, value) {
  const table = role === "mono" ? MONO_FONT_PRESETS : UI_FONT_PRESETS;
  if (typeof value !== "string") return "system";
  const trimmed = value.trim();
  if (isLocalFontId(trimmed)) return `local:${trimmed.slice(6).trim()}`;
  return Object.hasOwn(table, trimmed) ? trimmed : "system";
}

export function normalizeFonts(raw) {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_FONTS };
  return {
    ui: normalizeFontId("ui", raw.ui),
    mono: normalizeFontId("mono", raw.mono),
  };
}

export function resolveFontFamily(role, id) {
  const table = role === "mono" ? MONO_FONT_PRESETS : UI_FONT_PRESETS;
  const fallback = role === "mono" ? SYSTEM_MONO_FONT : SYSTEM_UI_FONT;
  const safeId = normalizeFontId(role, id);
  if (isLocalFontId(safeId)) {
    return `${JSON.stringify(safeId.slice(6))}, ${fallback}`;
  }
  return table[safeId]?.family || fallback;
}

export function fontDisplayName(role, id) {
  const table = role === "mono" ? MONO_FONT_PRESETS : UI_FONT_PRESETS;
  const safeId = normalizeFontId(role, id);
  if (isLocalFontId(safeId)) return safeId.slice(6);
  return table[safeId]?.name || "系统默认";
}

export function hasCustomFont(fonts) {
  const norm = normalizeFonts(fonts);
  return norm.ui !== "system" || norm.mono !== "system";
}

const BALANCED_PRESET_IDS = new Set(["system", "geist", "inter", "jetbrains"]);

export function needsOpticalAlignment(fontId) {
  const id = String(fontId || "system").trim();
  return id.length > 0 && !BALANCED_PRESET_IDS.has(id);
}

const OPTICAL_PROBE_PX = 100;
const OPTICAL_DEADZONE_EM = 0.03;
const OPTICAL_MAX_EM = 0.16;

export function computeOpticalDropEm(
  emAscent,
  emDescent,
  visualAscent,
  visualDescent,
  sampleSizePx = OPTICAL_PROBE_PX,
) {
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
  if (Math.abs(rawEm) < OPTICAL_DEADZONE_EM) return 0;
  return Math.max(
    -OPTICAL_MAX_EM,
    Math.min(OPTICAL_MAX_EM, Number(rawEm.toFixed(4))),
  );
}

export function buildOpticalFontVars(dropEm) {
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

export function measureFontOpticalOffset(resolvedFontFamily) {
  if (
    typeof document === "undefined" ||
    !document.body ||
    !resolvedFontFamily ||
    !String(resolvedFontFamily).trim() ||
    typeof CSS === "undefined" ||
    typeof CSS.supports !== "function" ||
    !CSS.supports("text-box", "trim-both cap alphabetic")
  ) {
    return 0;
  }
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText =
    `position:fixed;left:-9999px;top:0;display:inline-flex;align-items:baseline;` +
    `font-size:${OPTICAL_PROBE_PX}px;line-height:normal;visibility:hidden;pointer-events:none;`;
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
      return 0;
    }
    const emAscent = rc.bottom - rn.top;
    const emDescent = rn.bottom - rc.bottom;
    return computeOpticalDropEm(emAscent, emDescent, rc.height, 0, OPTICAL_PROBE_PX);
  } finally {
    probe.remove();
  }
}
