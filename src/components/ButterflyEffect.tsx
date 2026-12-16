import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

export type EffectPalette =
  | "original"
  | "meadow"
  | "blue"
  | "amber"
  | "lavender"
  | "mono";

export type EffectSettings = {
  filter: "ascii" | "dither";
  mask: number;
  palette: EffectPalette;
  inkTone: "shadows" | "highlights";
  strength: number;
  size: number;
  spacing: number;
};

export const DITHER_SETTINGS: EffectSettings = {
  filter: "dither",
  mask: 48,
  palette: "blue",
  inkTone: "shadows",
  strength: 100,
  size: 15,
  spacing: 0,
};

export const ASCII_SETTINGS: EffectSettings = {
  filter: "ascii",
  mask: 90,
  palette: "original",
  inkTone: "shadows",
  strength: 100,
  size: 37,
  spacing: 0,
};

const PALETTES: Record<Exclude<EffectPalette, "original">, string[]> = {
  meadow: ["#2B361F", "#677D45", "#AEBA78", "#E5E1BD"],
  blue: ["#192A4D", "#326AC5", "#A2C2F1", "#EDF3FC"],
  amber: ["#3C200F", "#A74C15", "#EF9A46", "#F7E7CA"],
  lavender: ["#292144", "#6552AB", "#B3A5E4", "#F0ECFB"],
  mono: ["#151515", "#575757", "#A6A6A6", "#ECECEC"],
};

const ASCII_CHARS = "  .,:;-=+xX08S#&@";
const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const range = (value: number, min: number, max: number) =>
  min + ((max - min) * value) / 100;
const clamp = (value: number, min = 0, max = 1) =>
  Math.min(max, Math.max(min, value));

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ];
}

function buildLut(palette: Exclude<EffectPalette, "original">) {
  const stops = PALETTES[palette].map(hexToRgb);
  const positions = [0, 0.4, 0.74, 1];
  const lut = new Uint8ClampedArray(256 * 3);
  for (let index = 0; index < 256; index += 1) {
    const value = index / 255;
    let segment = 0;
    while (segment < positions.length - 2 && value > positions[segment + 1]) {
      segment += 1;
    }
    const local =
      (value - positions[segment]) /
      Math.max(1e-6, positions[segment + 1] - positions[segment]);
    for (let channel = 0; channel < 3; channel += 1) {
      lut[index * 3 + channel] = Math.round(
        stops[segment][channel] +
          (stops[segment + 1][channel] - stops[segment][channel]) * local,
      );
    }
  }
  return lut;
}

function applyPalette(data: Uint8ClampedArray, lut: Uint8ClampedArray) {
  for (let index = 0; index < data.length; index += 4) {
    const luminance =
      (0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2]) /
      255;
    const entry = Math.round(luminance * 255) * 3;
    data[index] = lut[entry];
    data[index + 1] = lut[entry + 1];
    data[index + 2] = lut[entry + 2];
    data[index + 3] = 255;
  }
}

function percentiles(data: Uint8ClampedArray): [number, number] {
  const pixels = data.length / 4;
  const step = Math.max(1, Math.floor(pixels / 12000));
  const values: number[] = [];
  for (let index = 0; index < pixels; index += step) {
    const offset = index * 4;
    values.push(
      (0.299 * data[offset] +
        0.587 * data[offset + 1] +
        0.114 * data[offset + 2]) /
        255,
    );
  }
  values.sort((left, right) => left - right);
  return [
    values[Math.floor(values.length * 0.08)] ?? 0,
    values[Math.floor(values.length * 0.92)] ?? 1,
  ];
}

function adjustedInk(r: number, g: number, b: number, strength: number, tone: number) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const value = max + (1 - max) * (0.24 + 0.18 * strength + 0.24 * tone);
  const saturation = min === max ? 0 : (max - min) / max;
  const nextSaturation = clamp(saturation * (1.16 + 0.2 * strength));
  if (nextSaturation === 0) {
    const grey = Math.round(value * 255);
    return `rgb(${grey}, ${grey}, ${grey})`;
  }
  const hue =
    max === r / 255
      ? ((g - b) / 255 / (max - min) + 6) % 6
      : max === g / 255
        ? (b - r) / 255 / (max - min) + 2
        : (r - g) / 255 / (max - min) + 4;
  const chroma = value * nextSaturation;
  const x = chroma * (1 - Math.abs((hue % 2) - 1));
  const m = value - chroma;
  const [rr, gg, bb] =
    hue < 1
      ? [chroma, x, 0]
      : hue < 2
        ? [x, chroma, 0]
        : hue < 3
          ? [0, chroma, x]
          : hue < 4
            ? [0, x, chroma]
            : hue < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  return `rgb(${Math.round((rr + m) * 255)}, ${Math.round((gg + m) * 255)}, ${Math.round((bb + m) * 255)})`;
}

function maskStop(base: number, mask: number) {
  return mask <= 50
    ? base * (mask / 50) ** 1.08
    : base + (100 - base) * ((mask - 50) / 50) ** 1.08;
}

export function ButterflyEffect({
  src,
  poster,
  settings = DITHER_SETTINGS,
  playbackRate = 0.65,
  className,
}: {
  src: string;
  poster?: string;
  settings?: EffectSettings;
  playbackRate?: number;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!host || !video || !canvas) return;

    const context = canvas.getContext("2d");
    if (!context) return;

    const sample = document.createElement("canvas");
    const sampleContext = sample.getContext("2d", { willReadFrequently: true });
    if (!sampleContext) return;

    let stopped = false;
    let animationFrame = 0;
    let videoFrame = 0;

    const draw = () => {
      if (stopped || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
        return;
      }

      const rect = host.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const dpr = Math.min(1.6, window.devicePixelRatio || 1);
      const maxScale = 2048 / Math.max(rect.width, rect.height);
      const pixelRatio = Math.min(dpr, maxScale);
      const width = Math.max(1, Math.round(rect.width * pixelRatio));
      const height = Math.max(1, Math.round(rect.height * pixelRatio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }

      const sampleScale = 480 / Math.max(rect.width, rect.height);
      const sampleWidth = Math.max(1, Math.round(rect.width * sampleScale));
      const sampleHeight = Math.max(1, Math.round(rect.height * sampleScale));
      if (sample.width !== sampleWidth || sample.height !== sampleHeight) {
        sample.width = sampleWidth;
        sample.height = sampleHeight;
      }

      sampleContext.setTransform(1, 0, 0, 1, 0, 0);
      sampleContext.fillStyle = "#fff";
      sampleContext.fillRect(0, 0, sampleWidth, sampleHeight);
      const cover = Math.max(
        sampleWidth / video.videoWidth,
        sampleHeight / video.videoHeight,
      );
      const drawWidth = video.videoWidth * cover;
      const drawHeight = video.videoHeight * cover;
      sampleContext.drawImage(
        video,
        (sampleWidth - drawWidth) / 2,
        (sampleHeight - drawHeight) / 2,
        drawWidth,
        drawHeight,
      );

      let image: ImageData;
      try {
        image = sampleContext.getImageData(0, 0, sampleWidth, sampleHeight);
      } catch {
        setFailed(true);
        stopped = true;
        return;
      }

      if (settings.palette !== "original") {
        applyPalette(image.data, buildLut(settings.palette));
        sampleContext.putImageData(image, 0, 0);
      }

      const strength = settings.strength / 100;
      const [low, high] = percentiles(image.data);
      const paletteInk =
        settings.palette === "original" ? null : PALETTES[settings.palette][0];
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, width, height);

      const paintMask = () => {
        const bases = [54, 20, 38];
        const gradient = context.createLinearGradient(0, 0, 0, height);
        const top = maskStop(bases[0], settings.mask) / 100;
        const middle = maskStop(bases[1], settings.mask) / 100;
        const bottom = maskStop(bases[2], settings.mask) / 100;
        gradient.addColorStop(0, `rgba(255,255,255,${top})`);
        gradient.addColorStop(0.42, `rgba(255,255,255,${middle})`);
        gradient.addColorStop(1, `rgba(255,255,255,${bottom})`);
        context.fillStyle = gradient;
        context.fillRect(0, 0, width, height);
      };

      if (settings.filter === "dither") {
        const block = Math.max(2, Math.round(range(settings.size, 2, 9)));
        const pattern = Math.max(1, Math.round(range(settings.spacing, 1, 4)));
        const levels = Math.max(2, Math.round(range(settings.strength, 8, 2)));
        const blend = range(settings.strength, 0.32, 1);
        const columns = Math.max(1, Math.ceil(rect.width / block));
        const rows = Math.max(1, Math.ceil(rect.height / block));
        const imageData = context.createImageData(columns, rows);

        for (let y = 0; y < rows; y += 1) {
          for (let x = 0; x < columns; x += 1) {
            const sx = Math.min(
              sampleWidth - 1,
              Math.floor(((x + 0.5) / columns) * sampleWidth),
            );
            const sy = Math.min(
              sampleHeight - 1,
              Math.floor(((y + 0.5) / rows) * sampleHeight),
            );
            const offset = (sy * sampleWidth + sx) * 4;
            const sourceR = image.data[offset];
            const sourceG = image.data[offset + 1];
            const sourceB = image.data[offset + 2];
            const luminance =
              (0.299 * sourceR + 0.587 * sourceG + 0.114 * sourceB) / 255;
            const saturation = 1 + 0.06 + 0.18 * strength;
            const r = clamp(luminance + (sourceR / 255 - luminance) * saturation) * 255;
            const g = clamp(luminance + (sourceG / 255 - luminance) * saturation) * 255;
            const b = clamp(luminance + (sourceB / 255 - luminance) * saturation) * 255;
            const threshold =
              (BAYER[Math.floor(y / pattern) % 4][Math.floor(x / pattern) % 4] + 0.5) /
              16;

            const quantize = (channel: number) => {
              const scaled = (channel / 255) * (levels - 1);
              const quantized =
                Math.floor(scaled) +
                (scaled - Math.floor(scaled) > threshold ? 1 : 0);
              return channel + ((quantized / (levels - 1)) * 255 - channel) * blend;
            };

            const target = (y * columns + x) * 4;
            imageData.data[target] = quantize(r);
            imageData.data[target + 1] = quantize(g);
            imageData.data[target + 2] = quantize(b);
            imageData.data[target + 3] = 255;
          }
        }

        const pixels = document.createElement("canvas");
        pixels.width = columns;
        pixels.height = rows;
        pixels.getContext("2d")?.putImageData(imageData, 0, 0);
        context.imageSmoothingEnabled = false;
        context.drawImage(pixels, 0, 0, width, height);
        paintMask();
      } else {
        context.imageSmoothingEnabled = true;
        context.drawImage(sample, 0, 0, width, height);
        paintMask();
        const fontSize = Math.round(range(settings.size, 7, 24));
        const size = (rect.width < 720 && fontSize >= 22 ? 22 : fontSize) * pixelRatio;
        context.font = `${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        const widest = context.measureText("@").width;
        const stepX = Math.max(range(settings.spacing, 8, 24) * pixelRatio, widest * 1.08);
        const lineHeight = Math.max(range(settings.spacing, 9, 26) * pixelRatio, size * 1.12);
        const darkInk = settings.inkTone === "shadows";
        const mix = 0.72 + 0.14 * strength;
        const black = 0.22 * strength;
        const white = 1 - 0.08 * strength;

        context.textAlign = "center";
        context.textBaseline = "middle";
        for (let y = lineHeight / 2; y < height; y += lineHeight) {
          for (let x = stepX / 2; x < width; x += stepX) {
            const sx = Math.min(
              sampleWidth - 1,
              Math.floor((x / width) * sampleWidth),
            );
            const sy = Math.min(
              sampleHeight - 1,
              Math.floor((y / height) * sampleHeight),
            );
            const offset = (sy * sampleWidth + sx) * 4;
            const r = image.data[offset];
            const g = image.data[offset + 1];
            const b = image.data[offset + 2];
            const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
            const raw = darkInk ? 1 - luminance : luminance;
            const normalized = darkInk
              ? (high - luminance) / Math.max(0.025, high - low)
              : (luminance - low) / Math.max(0.025, high - low);
            const t = raw * (1 - mix) + clamp(normalized) * mix;
            const level = clamp((t - black) / Math.max(1e-6, white - black));
            const smooth = level * level * (3 - 2 * level);
            const tone = level * (1 - strength) + smooth * strength;
            if (tone <= 0.02) continue;
            const character = ASCII_CHARS[Math.min(ASCII_CHARS.length - 1, Math.round(tone * 16))];
            if (character === " ") continue;
            const alpha = clamp(
              (0.12 + 0.7 * tone) * (0.72 + 0.28 * strength),
              0.06,
              0.94,
            );
            context.globalAlpha = alpha;
            context.fillStyle =
              paletteInk ?? adjustedInk(r, g, b, strength, tone);
            context.fillText(character, x, y);
          }
        }
        context.globalAlpha = 1;
      }


    };

    const schedule = () => {
      if (stopped) return;
      if (typeof video.requestVideoFrameCallback === "function") {
        videoFrame = video.requestVideoFrameCallback(() => {
          draw();
          schedule();
        });
      } else {
        const loop = () => {
          draw();
          if (!stopped) animationFrame = requestAnimationFrame(loop);
        };
        animationFrame = requestAnimationFrame(loop);
      }
    };

    const onReady = () => {
      video.playbackRate = playbackRate;
      void video.play().catch(() => undefined);
      draw();
      schedule();
    };

    video.addEventListener("loadeddata", onReady);
    if (video.readyState >= 2) onReady();

    const observer = new ResizeObserver(() => draw());
    observer.observe(host);

    return () => {
      stopped = true;
      video.removeEventListener("loadeddata", onReady);
      observer.disconnect();
      if (animationFrame) cancelAnimationFrame(animationFrame);
      if (videoFrame && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(videoFrame);
      }
    };
  }, [
    settings.filter,
    settings.mask,
    settings.palette,
    settings.inkTone,
    settings.strength,
    settings.size,
    settings.spacing,
    playbackRate,
  ]);

  return (
    <div
      ref={hostRef}
      className={cn("relative overflow-hidden bg-black", className)}
      style={
        poster
          ? {
              backgroundImage: `url(${poster})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }
          : undefined
      }
    >
      <video
        draggable={false}
        ref={videoRef}
        className="absolute inset-0 h-full w-full object-cover"
        src={src}
        poster={poster}
        muted
        loop
        playsInline
        autoPlay
        preload="auto"
        crossOrigin="anonymous"
        aria-hidden="true"
      />
      <canvas
        draggable={false}
        ref={canvasRef}
        className={cn(
          "pointer-events-none absolute inset-0 h-full w-full",
          failed && "hidden",
        )}
        aria-hidden="true"
      />
    </div>
  );
}
