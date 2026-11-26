/**
 * Main-thread facade for the image worker. One worker, sequential jobs — a
 * handful of images at a time is all a paste/drop ever produces.
 */

export type ImageProcessingOptions = {
  /** Longest edge of the stored image. */
  maxEdge?: number;
  /** Longest edge of the grid thumbnail. */
  thumbEdge?: number;
  quality?: number;
};

export type ProcessedImage = {
  blob: Blob;
  thumb: Blob;
  width: number;
  height: number;
  hash: string;
  type: string;
};

type Pending = {
  resolve: (value: ProcessedImage) => void;
  reject: (error: Error) => void;
};

let worker: Worker | null = null;
const pending = new Map<string, Pending>();

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./imageWorker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent) => {
    const data = event.data as
      | { id: string; ok: true; blob: Blob; thumb: Blob; width: number; height: number; hash: string; type: string }
      | { id: string; ok: false; error: string };
    const entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (data.ok) {
      entry.resolve({
        blob: data.blob,
        thumb: data.thumb,
        width: data.width,
        height: data.height,
        hash: data.hash,
        type: data.type,
      });
    } else {
      entry.reject(new Error(data.error));
    }
  };
  return worker;
}

export function extensionForType(type: string): string {
  if (type === "image/jpeg") return "jpg";
  if (type === "image/png") return "png";
  if (type === "image/avif") return "avif";
  return "webp";
}

export function isProcessableImage(file: File): boolean {
  return file.type.startsWith("image/") && file.type !== "image/svg+xml";
}

export function processImage(
  file: File,
  options: ImageProcessingOptions = {},
): Promise<ProcessedImage> {
  const { maxEdge = 2048, thumbEdge = 480, quality = 0.82 } = options;
  const id = crypto.randomUUID();
  return new Promise<ProcessedImage>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ensureWorker().postMessage({ id, file, maxEdge, thumbEdge, quality });
  });
}
