#!/usr/bin/env node
/**
 * Generate LinkR2's illustrated macOS DMG background (@1x, @2x, and multi-res Retina TIFF)
 * plus an optional realistic Finder window preview.
 *
 * Uses LinkR2's own clouds.jpg, ButterflyEffect ASCII cloud renderer, Instrument Serif & IBM Plex Sans fonts,
 * and headless Chrome for pixel-exact rendering with zero extra npm dependencies.
 *
 * Usage:
 *   node scripts/generate-dmg-bg.mjs
 *   node scripts/generate-dmg-bg.mjs --preview /path/to/preview.png
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

export const DMG_LAYOUT = {
  width: 620,
  height: 360,
  iconSize: 112,
  appPos: { x: 186, y: 204 },
  applicationsPos: { x: 434, y: 204 },
};

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Arc.app/Contents/MacOS/Arc",
].filter(Boolean);

function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    "No Chromium-based browser found. Set CHROME_PATH or install Google Chrome.",
  );
}

function toDataUri(filePath, mime) {
  const buf = fs.readFileSync(filePath);
  return `data:${mime};base64,${buf.toString("base64")}`;
}

function getApplicationsIconDataUri(tmpDir) {
  const icnsPath =
    "/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/ApplicationsFolderIcon.icns";
  if (!fs.existsSync(icnsPath)) return null;
  const outPng = path.join(tmpDir, "applications-icon.png");
  execFileSync("sips", ["-s", "format", "png", "-Z", "256", icnsPath, "--out", outPng], {
    stdio: "ignore",
  });
  return toDataUri(outPng, "image/png");
}

function buildHtml({ preview, appIconUri, applicationsIconUri }) {
  const serifReg = toDataUri(
    path.join(ROOT, "public/fonts/InstrumentSerif-Regular.woff2"),
    "font/woff2",
  );
  const serifItalic = toDataUri(
    path.join(ROOT, "public/fonts/InstrumentSerif-Italic.woff2"),
    "font/woff2",
  );
  const plexSans = toDataUri(
    path.join(ROOT, "public/fonts/ibm-plex-sans-latin-wght-normal.woff2"),
    "font/woff2",
  );
  const cloudsUri = toDataUri(
    path.join(ROOT, "public/media/clouds.jpg"),
    "image/jpeg",
  );

  const { width, height, iconSize, appPos, applicationsPos } = DMG_LAYOUT;

  const previewOverlay = preview
    ? `
      <div class="finder-icons" aria-hidden="true">
        <div class="finder-item" style="left:${appPos.x}px; top:${appPos.y}px;">
          <img class="finder-icon-img" src="${appIconUri}" width="${iconSize}" height="${iconSize}" />
          <div class="finder-label">LinkR2.app</div>
        </div>
        <div class="finder-item" style="left:${applicationsPos.x}px; top:${applicationsPos.y}px;">
          ${
            applicationsIconUri
              ? `<img class="finder-icon-img finder-folder-img" src="${applicationsIconUri}" width="${iconSize}" height="${iconSize}" />`
              : ""
          }
          <div class="finder-label">Applications</div>
        </div>
      </div>
    `
    : "";

  const canvasMarkup = `
    <div class="dmg-canvas" id="dmg-canvas">
      <!-- Quiet sky-paper base -->
      <div class="base-wash"></div>

      <!-- Airy LinkR2 ASCII cloud horizon (using clouds.jpg + ButterflyEffect character ramp) -->
      <canvas id="ascii-clouds" width="${width * 2}" height="${height * 2}"></canvas>

      <!-- Gentle mist gradient keeping the stage serene and legible -->
      <div class="cloud-veil"></div>

      <!-- Single clean curved ink arrow connecting the two icons -->
      <svg class="art-layer" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M 270 198 Q 310 174 349 197"
          stroke="#257CF5"
          stroke-opacity="0.72"
          stroke-width="1.85"
          stroke-linecap="round"
        />
        <path
          d="M 341.5 198.2 L 350.5 197.8 L 346.6 189.4"
          stroke="#257CF5"
          stroke-opacity="0.72"
          stroke-width="1.85"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>

      <!-- One poised editorial headline -->
      <header class="hero-copy">
        <h1 class="headline">
          Drag Link<span class="brand-r2">R2</span> <em class="headline-em">to Applications</em>
        </h1>
      </header>


      ${previewOverlay}
    </div>
  `;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  @font-face {
    font-family: "Instrument Serif";
    src: url("${serifReg}") format("woff2");
    font-weight: 400;
    font-style: normal;
  }
  @font-face {
    font-family: "Instrument Serif";
    src: url("${serifItalic}") format("woff2");
    font-weight: 400;
    font-style: italic;
  }
  @font-face {
    font-family: "IBM Plex Sans";
    src: url("${plexSans}") format("woff2");
    font-weight: 100 700;
    font-style: normal;
  }

  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }

  html, body {
    width: ${preview ? width + 96 : width}px;
    height: ${preview ? height + 124 : height}px;
    overflow: hidden;
    -webkit-font-smoothing: antialiased;
    text-rendering: geometricPrecision;
    font-family: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
  }

  ${
    preview
      ? `
  body {
    display: flex;
    align-items: center;
    justify-content: center;
    background:
      radial-gradient(circle at 22% 18%, #26334a 0%, transparent 52%),
      radial-gradient(circle at 80% 82%, #1b2840 0%, transparent 55%),
      linear-gradient(145deg, #111722 0%, #172030 50%, #0e1420 100%);
  }
  .finder-window {
    width: ${width}px;
    border-radius: 14px;
    overflow: hidden;
    box-shadow:
      0 32px 72px rgba(0, 0, 0, 0.52),
      0 8px 22px rgba(0, 0, 0, 0.30),
      0 0 0 1px rgba(255, 255, 255, 0.16);
    background: #F7F9FC;
  }
  .finder-titlebar {
    height: 30px;
    background: linear-gradient(180deg, #F5F7FA 0%, #E9EEF5 100%);
    border-bottom: 1px solid rgba(15, 23, 42, 0.08);
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
    user-select: none;
  }
  .traffic-lights {
    position: absolute;
    left: 12px;
    display: flex;
    gap: 8px;
  }
  .tl {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.14);
  }
  .tl-r { background: #FF5F57; }
  .tl-y { background: #FEBC2E; }
  .tl-g { background: #28C840; }
  .finder-title {
    font-size: 12.5px;
    font-weight: 600;
    color: #334155;
    letter-spacing: -0.01em;
  }
  `
      : `
  body {
    background: #F7F9FC;
  }
  `
  }

  .dmg-canvas {
    position: relative;
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: #F7F9FC;
  }

  .base-wash {
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, #EDF4FE 0%, #F7FAFE 45%, #F8FAFD 100%);
  }

  #ascii-clouds {
    position: absolute;
    inset: 0;
    width: ${width}px;
    height: ${height}px;
  }

  .cloud-veil {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(ellipse 68% 54% at 50% 60%, rgba(248, 250, 253, 0.94) 0%, rgba(248, 250, 253, 0.82) 55%, rgba(248, 250, 253, 0) 100%),
      linear-gradient(180deg, rgba(247, 250, 254, 0.06) 0%, rgba(247, 250, 254, 0.48) 38%, rgba(248, 250, 253, 0.94) 72%, rgba(248, 250, 253, 1) 100%);
  }

  .art-layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .hero-copy {
    position: absolute;
    top: 42px;
    left: 0;
    right: 0;
    text-align: center;
  }

  .headline {
    font-family: "Instrument Serif", Georgia, serif;
    font-size: 36px;
    font-weight: 400;
    line-height: 1.06;
    letter-spacing: -0.015em;
    color: #16233E;
  }

  .brand-r2 {
    color: #257CF5;
  }

  .headline-em {
    font-style: italic;
    color: #3C557D;
  }

  .gatekeeper-note {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 26px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }

  .gk-rule {
    width: 28px;
    height: 1px;
    background: rgba(37, 124, 245, 0.28);
  }

  .gk-line {
    font-size: 10.5px;
    line-height: 1;
    color: #8394AE;
    letter-spacing: 0.005em;
  }

  .gk-line em {
    font-family: "Instrument Serif", Georgia, serif;
    font-style: italic;
    font-size: 13.5px;
    color: #4A6188;
    letter-spacing: 0;
  }

  .gk-line i {
    font-style: normal;
    margin: 0 6px;
    color: #B7C4D6;
  }

  /* Finder preview simulation overlay */
  .finder-icons {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .finder-item {
    position: absolute;
    transform: translate(-50%, -50%);
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .finder-icon-img {
    display: block;
    filter: drop-shadow(0 6px 14px rgba(15, 23, 42, 0.14));
  }
  .finder-folder-img {
    transform: scale(1.03);
  }
  .finder-label {
    position: absolute;
    top: ${Math.round(iconSize / 2) + 64}px;
    white-space: nowrap;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
    font-size: 12px;
    font-weight: 500;
    color: #1E293B;
    letter-spacing: -0.01em;
  }
</style>
</head>
<body>
  ${
    preview
      ? `<div class="finder-window">
           <div class="finder-titlebar">
             <div class="traffic-lights">
               <span class="tl tl-r"></span>
               <span class="tl tl-y"></span>
               <span class="tl tl-g"></span>
             </div>
             <div class="finder-title">LinkR2</div>
           </div>
           ${canvasMarkup}
         </div>`
      : canvasMarkup
  }

<script>
(() => {
  const ASCII_CHARS = "  .,:;-=+xX08S#&@";
  const BLUE_PALETTE = ["#2A63C8", "#5092F5", "#A4C9FA", "#EAF3FF"];
  const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));

  function hexToRgb(hex) {
    const v = hex.replace("#", "");
    return [
      parseInt(v.slice(0, 2), 16),
      parseInt(v.slice(2, 4), 16),
      parseInt(v.slice(4, 6), 16),
    ];
  }

  function sampleBlue(t) {
    const stops = BLUE_PALETTE.map(hexToRgb);
    const pos = [0, 0.38, 0.72, 1];
    let seg = 0;
    while (seg < pos.length - 2 && t > pos[seg + 1]) seg++;
    const local = (t - pos[seg]) / Math.max(1e-6, pos[seg + 1] - pos[seg]);
    const r = Math.round(stops[seg][0] + (stops[seg + 1][0] - stops[seg][0]) * local);
    const g = Math.round(stops[seg][1] + (stops[seg + 1][1] - stops[seg][1]) * local);
    const b = Math.round(stops[seg][2] + (stops[seg + 1][2] - stops[seg][2]) * local);
    return \`rgb(\${r}, \${g}, \${b})\`;
  }

  function percentiles(data) {
    const pixels = data.length / 4;
    const step = Math.max(1, Math.floor(pixels / 12000));
    const vals = [];
    for (let i = 0; i < pixels; i += step) {
      const o = i * 4;
      vals.push((0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2]) / 255);
    }
    vals.sort((a, b) => a - b);
    return [vals[Math.floor(vals.length * 0.08)] ?? 0, vals[Math.floor(vals.length * 0.92)] ?? 1];
  }

  const canvas = document.getElementById("ascii-clouds");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;

  const img = new Image();
  img.onload = () => {
    const sample = document.createElement("canvas");
    sample.width = 480;
    sample.height = Math.round((480 * H) / W);
    const sctx = sample.getContext("2d", { willReadFrequently: true });

    const cover = Math.max(sample.width / img.width, sample.height / img.height);
    const dw = img.width * cover;
    const dh = img.height * cover;
    sctx.drawImage(img, (sample.width - dw) / 2, (sample.height - dh) * 0.15, dw, dh);
    const imgData = sctx.getImageData(0, 0, sample.width, sample.height);
    const [low, high] = percentiles(imgData.data);

    // Whisper-soft cloud photo wash in the upper sky
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.filter = "saturate(1.06) brightness(1.15)";
    ctx.drawImage(sample, 0, 0, W, H);
    ctx.restore();

    // Airy LinkR2 ASCII clouds sweeping softly across the upper horizon
    const fontSize = 18;
    ctx.font = \`400 \${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace\`;
    const widest = ctx.measureText("@").width;
    const stepX = Math.max(14, widest * 1.18);
    const lineHeight = Math.max(19, fontSize * 1.18);

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let y = lineHeight / 2; y < H; y += lineHeight) {
      const ny = y / H;
      if (ny > 0.62) break;
      for (let x = stepX / 2; x < W; x += stepX) {
        const nx = x / W;

        // Gentle atmospheric falloff: present along top sky & upper corners, fading smoothly into open paper
        const topFade = clamp(1.0 - ny * 1.75, 0, 1);
        const cornerLift = clamp((Math.abs(nx - 0.5) * 2 - 0.35) * 1.2, 0, 1) * clamp(1.0 - ny * 1.45, 0, 1);
        const presence = Math.max(topFade * 0.8, cornerLift * 0.45);
        if (presence <= 0.04) continue;

        // Soft halo behind headline so letters stay crisp
        const dx = (nx - 0.5) / 0.36;
        const dy = (ny - 0.15) / 0.12;
        const titleClear = clamp((dx * dx + dy * dy - 0.35) / 0.9, 0.22, 1);

        const sx = Math.min(sample.width - 1, Math.floor((x / W) * sample.width));
        const sy = Math.min(sample.height - 1, Math.floor((y / H) * sample.height));
        const off = (sy * sample.width + sx) * 4;
        const r = imgData.data[off];
        const g = imgData.data[off + 1];
        const b = imgData.data[off + 2];
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

        const raw = 1 - lum;
        const normalized = (high - lum) / Math.max(0.025, high - low);
        const t = raw * 0.22 + clamp(normalized) * 0.78;
        const level = clamp((t - 0.20) / 0.75);
        const tone = level * level * (3 - 2 * level);
        if (tone <= 0.05) continue;

        const ch = ASCII_CHARS[Math.min(ASCII_CHARS.length - 1, Math.round(tone * 16))];
        if (ch === " ") continue;

        const alpha = clamp((0.06 + 0.3 * tone) * presence * titleClear, 0.02, 0.3);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = sampleBlue(clamp(0.18 + (1 - tone) * 0.55));
        ctx.fillText(ch, x, y);
      }
    }
    ctx.globalAlpha = 1;
    window.__DMG_READY__ = true;
  };
  img.src = "${cloudsUri}";
})();
</script>
</body>
</html>`;
}

function renderWithChrome(chromePath, htmlPath, outPng, width, height, scale) {
  execFileSync(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-sandbox",
      `--window-size=${width},${height}`,
      `--force-device-scale-factor=${scale}`,
      "--virtual-time-budget=2000",
      `--screenshot=${outPng}`,
      `file://${htmlPath}`,
    ],
    { stdio: "pipe" },
  );
}

function main() {
  const args = process.argv.slice(2);
  const previewIdx = args.indexOf("--preview");
  const previewOut = previewIdx >= 0 ? args[previewIdx + 1] : null;
  const skipTiff = args.includes("--preview-only");

  const chromePath = findChrome();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "linkr2-dmg-bg-"));
  try {
    const outDir = path.join(ROOT, "src-tauri/icons");

    if (!skipTiff) {
      const bgHtmlPath = path.join(tmpDir, "dmg-bg.html");
      fs.writeFileSync(
        bgHtmlPath,
        buildHtml({ preview: false, appIconUri: "", applicationsIconUri: null }),
        "utf8",
      );

      const png1x = path.join(tmpDir, "dmg-background@1x.png");
      const png2x = path.join(tmpDir, "dmg-background@2x.png");
      const outTiff = path.join(outDir, "dmg-background.tiff");
      const outPng2x = path.join(outDir, "dmg-background@2x.png");

      renderWithChrome(chromePath, bgHtmlPath, png1x, DMG_LAYOUT.width, DMG_LAYOUT.height, 1);
      renderWithChrome(chromePath, bgHtmlPath, png2x, DMG_LAYOUT.width, DMG_LAYOUT.height, 2);

      execFileSync("tiffutil", ["-cathidpicheck", png1x, png2x, "-out", outTiff], {
        stdio: "pipe",
      });
      fs.copyFileSync(png2x, outPng2x);
      console.log(`Generated ${path.relative(ROOT, outTiff)} & ${path.relative(ROOT, outPng2x)}`);
    }

    if (previewOut) {
      const appIconUri = toDataUri(
        path.join(ROOT, "src-tauri/icons/icon-512.png"),
        "image/png",
      );
      const applicationsIconUri = getApplicationsIconDataUri(tmpDir);
      const previewHtmlPath = path.join(tmpDir, "dmg-preview.html");
      fs.writeFileSync(
        previewHtmlPath,
        buildHtml({ preview: true, appIconUri, applicationsIconUri }),
        "utf8",
      );
      fs.mkdirSync(path.dirname(path.resolve(previewOut)), { recursive: true });
      renderWithChrome(
        chromePath,
        previewHtmlPath,
        path.resolve(previewOut),
        DMG_LAYOUT.width + 96,
        DMG_LAYOUT.height + 124,
        2,
      );
      console.log(`Generated preview ${previewOut}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  main();
}
