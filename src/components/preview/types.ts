import type { LocalImageWarmup } from "@/lib/imageViewer";

/** Local-space actions exposed by the image viewer's information panel. */
export type LocalPreviewActions = {
  imageWarmup: LocalImageWarmup;
  hasUploads: boolean;
  dimensionsLabel?: string;
  onReveal: (relativePath: string) => void;
  onPromote: (relativePath: string) => void;
  onCopyCloudLink: (relativePath: string) => void;
};
