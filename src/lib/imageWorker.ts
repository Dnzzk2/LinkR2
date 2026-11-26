/// <reference lib="webworker" />

/**
 * Off-main-thread image processing: resize, re-encode to WebP (which also
 * strips EXIF), build a grid thumbnail, and hash the result for a stable,
 * unguessable key.
 */

type ProcessRequest = {
  id: string;
  file: File;
  maxEdge: number;
  thumbEdge: number;
  quality: number;
};

type ProcessResult =
  | {
      id: string;
      ok: true;
      blob: Blob;
      thumb: Blob;
      width: number;
      height: number;
      hash: string;
      type: string;
    }
  | { id: string; ok: false; error: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

async function encode(
  source: ImageBitmap,
  width: number,
  height: number,
  quality: number,
): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas 2d context unavailable");
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, width, height);
  return canvas.convertToBlob({ type: "image/webp", quality });
}

async function sha256(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

scope.onmessage = async (event: MessageEvent<ProcessRequest>) => {
  const { id, file, maxEdge, thumbEdge, quality } = event.data;
  try {
    // `from-image` applies the EXIF orientation before we throw the metadata away.
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const blob = await encode(bitmap, width, height, quality);

    const thumbScale = Math.min(1, thumbEdge / Math.max(width, height));
    const thumb = await encode(
      bitmap,
      Math.max(1, Math.round(width * thumbScale)),
      Math.max(1, Math.round(height * thumbScale)),
      0.7,
    );
    bitmap.close();

    const result: ProcessResult = {
      id,
      ok: true,
      blob,
      thumb,
      width,
      height,
      hash: await sha256(blob),
      type: blob.type || "image/webp",
    };
    scope.postMessage(result);
  } catch (error) {
    scope.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    } satisfies ProcessResult);
  }
};
