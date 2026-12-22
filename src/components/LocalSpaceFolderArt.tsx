import { useEffect, useId, useRef, useState } from "react";

import documentDark from "@/assets/spacedrive-icons/Document.webp";
import documentLight from "@/assets/spacedrive-icons/Document_Light.webp";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { api } from "@/lib/api";
import { extensionOf, fileKind } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { LocalFileEntry } from "@/types";

const localFolderPreviewCache = new Map<string, LocalFileEntry[]>();
const localFolderPreviewInflight = new Map<string, Promise<LocalFileEntry[]>>();

export function invalidateLocalFolderPreview(spaceId: string, relativePath?: string) {
  if (!relativePath) {
    for (const key of localFolderPreviewCache.keys()) {
      if (key.startsWith(`${spaceId}:`)) localFolderPreviewCache.delete(key);
    }
    return;
  }
  localFolderPreviewCache.delete(`${spaceId}:${relativePath}`);
}

function pickLocalPreviewFiles(files: LocalFileEntry[]): LocalFileEntry[] {
  if (files.length === 0) return [];
  const images = files.filter(
    (f) => fileKind(f.name) === "image" || f.contentType.startsWith("image/"),
  );
  const others = files.filter(
    (f) => !(fileKind(f.name) === "image" || f.contentType.startsWith("image/")),
  );
  return [...images, ...others].slice(0, 2);
}

function useLocalFolderPreviewFiles(
  spaceId: string,
  relativePath: string,
  tileRef: React.RefObject<HTMLDivElement | null>,
): LocalFileEntry[] {
  const cacheKey = `${spaceId}:${relativePath}`;
  const [files, setFiles] = useState<LocalFileEntry[]>(
    () => localFolderPreviewCache.get(cacheKey) ?? [],
  );

  useEffect(() => {
    const cached = localFolderPreviewCache.get(cacheKey);
    if (cached) {
      setFiles(cached);
      return;
    }
    setFiles([]);
    const node = tileRef.current;
    if (!node) return;

    let cancelled = false;
    const load = () => {
      let req = localFolderPreviewInflight.get(cacheKey);
      if (!req) {
        req = api
          .listLocal(spaceId, relativePath)
          .then((res) => {
            const picked = pickLocalPreviewFiles(res.files);
            localFolderPreviewCache.set(cacheKey, picked);
            return picked;
          })
          .catch(() => {
            localFolderPreviewCache.set(cacheKey, []);
            return [];
          })
          .finally(() => {
            localFolderPreviewInflight.delete(cacheKey);
          });
        localFolderPreviewInflight.set(cacheKey, req);
      }
      void req.then((picked) => {
        if (!cancelled) setFiles(picked);
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      },
      { rootMargin: "140px" },
    );
    observer.observe(node);

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [cacheKey, relativePath, spaceId, tileRef]);

  return files;
}

function LocalFolderPeekSheet({
  spaceId,
  file,
  position,
}: {
  spaceId: string;
  file?: LocalFileEntry;
  position: "left" | "right";
}) {
  const [imgError, setImgError] = useState(false);
  const isImage =
    Boolean(file) &&
    (fileKind(file!.name) === "image" || file!.contentType.startsWith("image/"));
  const thumb = isImage && file ? api.localThumbUrl(spaceId, file.relativePath, 160) : null;
  const showImage = Boolean(thumb && !imgError);

  const placementClass =
    position === "left"
      ? "left-[14px] top-[10px] w-[42px] h-[34px] -rotate-[4deg] group-hover/item:-translate-y-[3px] group-hover/item:-rotate-[6deg]"
      : "right-[12px] top-[12px] w-[40px] h-[32px] rotate-[5deg] group-hover/item:-translate-y-[2.5px] group-hover/item:rotate-[7deg]";

  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute overflow-hidden rounded-[6px] border border-white/95 bg-white/95 shadow-[0_2px_6px_rgba(12,48,108,0.20)] transition-transform duration-200 ease-[var(--ease-out-strong)] motion-reduce:transition-none dark:border-white/25 dark:bg-[#1f293a]/95",
        placementClass,
      )}
    >
      {showImage ? (
        <img
          src={thumb!}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setImgError(true)}
          className="h-full w-full object-cover"
        />
      ) : file ? (
        <div className="flex h-full w-full items-center justify-center bg-gradient-to-b from-white to-slate-100 dark:from-[#263246] dark:to-[#1a2230]">
          <FileTypeIcon name={file.name} size={15} />
        </div>
      ) : (
        <div className="flex h-full w-full flex-col justify-center gap-[3px] bg-gradient-to-b from-white to-sky-50/90 px-2 dark:from-white/20 dark:to-white/10">
          <span className="h-[2px] w-3/4 rounded-full bg-sky-200/90 dark:bg-white/25" />
          <span className="h-[2px] w-1/2 rounded-full bg-sky-200/70 dark:bg-white/18" />
        </div>
      )}
    </div>
  );
}

/** Shared SVG clip-path defs for sculpted S-curve liquid-glass folders in LocalSpaceView. */
export function LocalFolderClipDefs() {
  return (
    <svg
      width="0"
      height="0"
      className="pointer-events-none absolute"
      aria-hidden="true"
    >
      <defs>
        <clipPath id="linkr2-local-folder-back" clipPathUnits="objectBoundingBox">
          <path d="M 0 0.14 Q 0 0 0.08 0 L 0.34 0 C 0.415 0 0.445 0.10 0.515 0.10 L 0.92 0.10 Q 1 0.10 1 0.22 L 1 0.88 Q 1 1 0.92 1 L 0.08 1 Q 0 1 0 0.88 Z" />
        </clipPath>
        <clipPath id="linkr2-local-folder-front" clipPathUnits="objectBoundingBox">
          <path d="M 0 0.11 Q 0 0 0.075 0 L 0.33 0 C 0.405 0 0.435 0.115 0.505 0.115 L 0.925 0.115 Q 1 0.115 1 0.225 L 1 0.875 Q 1 1 0.925 1 L 0.075 1 Q 0 1 0 0.875 Z" />
        </clipPath>
      </defs>
    </svg>
  );
}

/** Sculpted frosted liquid-glass macOS folder matching LinkR2's R2 bucket grid. */
export function LocalFolderArt({
  spaceId,
  relativePath,
}: {
  spaceId: string;
  relativePath: string;
}) {
  const tileRef = useRef<HTMLDivElement>(null);
  const previewFiles = useLocalFolderPreviewFiles(spaceId, relativePath, tileRef);
  const uid = useId();
  const rimGradId = `${uid}-rim`;
  const bevelGradId = `${uid}-bevel`;
  const backRimGradId = `${uid}-back-rim`;

  return (
    <div
      ref={tileRef}
      className="relative h-[74px] w-[90px] drop-shadow-[0_7px_14px_rgba(37,99,235,0.18)] drop-shadow-[0_2px_4px_rgba(15,23,42,0.08)] dark:drop-shadow-[0_10px_18px_rgba(0,0,0,0.52)] dark:drop-shadow-[0_2px_6px_rgba(56,149,248,0.18)]"
    >
      <div
        aria-hidden="true"
        style={{ clipPath: "url(#linkr2-local-folder-back)" }}
        className="absolute inset-0 bg-gradient-to-b from-[#55b0fb] via-[#348fed] to-[#216fd4] dark:from-[#3d89d8] dark:via-[#2667b3] dark:to-[#18457f]"
      >
        <div className="pointer-events-none absolute inset-x-0 top-[22%] bottom-0 bg-gradient-to-b from-[#0b2a5b]/20 via-transparent to-[#071f47]/22 dark:from-black/32 dark:to-black/35" />
        <svg
          viewBox="0 0 248 204"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <linearGradient id={backRimGradId} x1="0" y1="0" x2="1" y2="0.4">
              <stop offset="0%" stopColor="rgba(255,255,255,0.68)" />
              <stop offset="48%" stopColor="rgba(255,255,255,0.34)" />
              <stop offset="100%" stopColor="rgba(255,255,255,0.14)" />
            </linearGradient>
          </defs>
          <path
            d="M 1.5 29 Q 1.5 1.5 20 1.5 L 84 1.5 C 102.6 1.5 110.2 21.8 127.6 21.8 L 228 21.8 Q 246.5 21.8 246.5 45"
            fill="none"
            stroke={`url(#${backRimGradId})`}
            strokeWidth="2.2"
          />
        </svg>
      </div>

      <LocalFolderPeekSheet spaceId={spaceId} file={previewFiles[0]} position="left" />
      {previewFiles.length !== 1 ? (
        <LocalFolderPeekSheet spaceId={spaceId} file={previewFiles[1]} position="right" />
      ) : null}

      <div
        aria-hidden="true"
        style={{ clipPath: "url(#linkr2-local-folder-front)" }}
        className="pointer-events-none absolute inset-x-0 top-[24.5%] bottom-0 bg-gradient-to-b from-[#0d3572]/18 via-transparent to-transparent blur-[1px] dark:from-black/35"
      />

      <div
        style={{ clipPath: "url(#linkr2-local-folder-front)" }}
        className="origin-bottom absolute inset-x-0 bottom-0 top-[26%] flex flex-col justify-end overflow-hidden bg-[linear-gradient(168deg,rgba(224,244,255,0.58)_0%,rgba(128,200,255,0.44)_36%,rgba(62,155,245,0.54)_74%,rgba(40,128,234,0.68)_100%)] px-2.5 pb-1.5 backdrop-blur-[8px] backdrop-saturate-[190%] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:[transform:perspective(680px)_rotateX(-11deg)] motion-reduce:group-hover/item:transform-none dark:bg-[linear-gradient(168deg,rgba(168,218,255,0.34)_0%,rgba(78,154,234,0.36)_40%,rgba(38,106,192,0.52)_76%,rgba(24,80,158,0.68)_100%)]"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[linear-gradient(132deg,rgba(255,255,255,0.54)_0%,rgba(255,255,255,0.18)_28%,rgba(255,255,255,0.03)_50%,rgba(255,255,255,0)_64%)] opacity-90 transition-opacity duration-200 group-hover/item:opacity-100 dark:bg-[linear-gradient(132deg,rgba(255,255,255,0.28)_0%,rgba(255,255,255,0.08)_28%,rgba(255,255,255,0.01)_52%,rgba(255,255,255,0)_64%)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_78%_48%_at_50%_104%,rgba(204,240,255,0.54)_0%,rgba(147,212,255,0.18)_48%,transparent_76%)] dark:bg-[radial-gradient(ellipse_78%_48%_at_50%_104%,rgba(134,205,255,0.3)_0%,rgba(96,170,245,0.1)_48%,transparent_76%)]"
        />
        <svg
          viewBox="0 0 248 168"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <linearGradient id={rimGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(255,255,255,0.95)" />
              <stop offset="32%" stopColor="rgba(255,255,255,0.44)" />
              <stop offset="76%" stopColor="rgba(218,242,255,0.26)" />
              <stop offset="100%" stopColor="rgba(218,244,255,0.72)" />
            </linearGradient>
            <linearGradient id={bevelGradId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="rgba(255,255,255,0)" />
              <stop offset="16%" stopColor="rgba(255,255,255,0.36)" />
              <stop offset="68%" stopColor="rgba(255,255,255,0.22)" />
              <stop offset="100%" stopColor="rgba(255,255,255,0)" />
            </linearGradient>
          </defs>
          <path
            d="M 1.5 19.5 Q 1.5 1.5 19.6 1.5 L 81.8 1.5 C 100.4 1.5 107.9 20.8 125.2 20.8 L 228.4 20.8 Q 246.5 20.8 246.5 38.8 L 246.5 146.5 Q 246.5 166.5 228.4 166.5 L 19.6 166.5 Q 1.5 166.5 1.5 146.5 Z"
            fill="none"
            stroke={`url(#${rimGradId})`}
            strokeWidth="2.4"
          />
          <path
            d="M 4 21 Q 4 5.7 20 5.7 L 81.5 5.7 C 99.2 5.7 106.8 25 124.8 25 L 228 25 Q 244 25 244 40"
            fill="none"
            stroke={`url(#${bevelGradId})`}
            strokeWidth="2"
          />
        </svg>
        <div className="relative space-y-[2.5px] opacity-75" aria-hidden="true">
          <div className="h-px bg-[#0c3a75]/[0.08] shadow-[0_1px_0_rgba(255,255,255,0.36)] dark:bg-black/20 dark:shadow-[0_1px_0_rgba(255,255,255,0.18)]" />
          <div className="h-px bg-[#0c3a75]/[0.08] shadow-[0_1px_0_rgba(255,255,255,0.36)] dark:bg-black/20 dark:shadow-[0_1px_0_rgba(255,255,255,0.18)]" />
        </div>
      </div>
    </div>
  );
}

/** Finder-style natural-aspect thumbnail + Spacedrive 3D document icon for Mode A (`grid`). */
export function LocalFinderFileArt({
  spaceId,
  file,
}: {
  spaceId: string;
  file: LocalFileEntry;
}) {
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);
  const isImage =
    fileKind(file.name) === "image" || file.contentType.startsWith("image/");
  const thumbUrl = isImage ? api.localThumbUrl(spaceId, file.relativePath, 320) : null;
  const showImage = Boolean(isImage && thumbUrl && !imgError);
  const ext = extensionOf(file.name).toUpperCase().slice(0, 5) || "FILE";

  return (
    <div className="relative flex h-[92px] w-[92px] items-center justify-center">
      {isImage ? (
        <div
          aria-hidden="true"
          className={cn(
            "flex h-[76px] w-[84px] flex-col items-center justify-center gap-1 rounded-[10px] border border-border/70 bg-muted/50 text-muted-foreground transition-opacity duration-250 ease-[var(--ease-out)] dark:border-white/10 dark:bg-muted/35",
            showImage && !imgLoaded && "animate-pulse bg-muted/65",
            showImage && imgLoaded && "opacity-0",
          )}
        >
          <FileTypeIcon name={file.name} size={22} className="opacity-80" />
          {!showImage || imgError ? (
            <span className="text-[9.5px] font-medium tracking-[0.08em] uppercase text-muted-foreground/65">
              {ext}
            </span>
          ) : null}
        </div>
      ) : (
        <>
          <img
            src={documentLight}
            alt=""
            draggable={false}
            className="h-[84px] w-[84px] object-contain dark:hidden"
          />
          <img
            src={documentDark}
            alt=""
            draggable={false}
            className="hidden h-[84px] w-[84px] object-contain dark:block"
          />
          <span className="pointer-events-none absolute top-[56%] left-1/2 flex -translate-x-1/2 -translate-y-1/2">
            <FileTypeIcon name={file.name} size={30} />
          </span>
        </>
      )}

      {showImage ? (
        <img
          src={thumbUrl!}
          alt={file.name}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setImgLoaded(true)}
          onError={() => setImgError(true)}
          className={cn(
            "absolute inset-0 m-auto max-h-full max-w-full rounded-[7px] object-contain drop-shadow-[0_2px_8px_rgba(15,23,42,0.10)] transition-[opacity,transform] duration-300 ease-[var(--ease-out-strong)] motion-reduce:transition-opacity dark:drop-shadow-[0_4px_12px_rgba(0,0,0,0.4)]",
            imgLoaded ? "scale-100 opacity-100" : "scale-[0.96] opacity-0",
          )}
        />
      ) : null}
    </div>
  );
}
