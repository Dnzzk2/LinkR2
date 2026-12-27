import { lazy, Suspense } from "react";

import type { LocalImageWarmup } from "@/lib/imageViewer";
import { api } from "@/lib/api";
import type { FileEntry, LocalFileEntry } from "@/types";

const PreviewDialog = lazy(() =>
  import("./PreviewDialog").then((module) => ({ default: module.PreviewDialog })),
);

type LocalSpacePreviewDialogProps = {
  spaceId: string;
  spaceName: string;
  previewEntry: FileEntry | null;
  previewEntries: FileEntry[];
  previewFile: LocalFileEntry | null;
  imageWarmup: LocalImageWarmup;
  filteredFiles: LocalFileEntry[];
  setPreviewIndex: (index: number | null) => void;
  setSelected: (selected: Set<string>) => void;
  onOpenInspector?: () => void;
  openPromoteDialog: (paths: string[], mode?: "upload" | "link") => void;
  handleCopyCloudLink: (paths: string[]) => void | Promise<void>;
};

export function LocalSpacePreviewDialog({
  spaceId,
  spaceName,
  previewEntry,
  previewEntries,
  previewFile,
  imageWarmup,
  filteredFiles,
  setPreviewIndex,
  setSelected,
  onOpenInspector,
  openPromoteDialog,
  handleCopyCloudLink,
}: LocalSpacePreviewDialogProps) {
  return (
    <Suspense fallback={null}>
      <PreviewDialog
        file={previewEntry}
        files={previewEntries}
        bucket={spaceName}
        connectionId=""
        localSpaceId={spaceId}
        localActions={
          previewFile
            ? {
                imageWarmup,
                hasUploads: previewFile.uploads.length > 0,
                dimensionsLabel:
                  previewFile.width && previewFile.height
                    ? `${previewFile.width} × ${previewFile.height}`
                    : undefined,
                onReveal: (relativePath) =>
                  void api.revealLocalEntry(spaceId, relativePath),
                onPromote: (relativePath) => openPromoteDialog([relativePath], "upload"),
                onCopyCloudLink: (relativePath) =>
                  void handleCopyCloudLink([relativePath]),
              }
            : undefined
        }
        onOpenInspector={
          onOpenInspector
            ? () => {
                if (previewFile) setSelected(new Set([previewFile.relativePath]));
                setPreviewIndex(null);
                onOpenInspector();
              }
            : undefined
        }
        onClose={() => setPreviewIndex(null)}
        onNavigate={(next) => {
          const index = filteredFiles.findIndex((file) => file.relativePath === next.key);
          if (index >= 0) {
            setPreviewIndex(index);
          }
        }}
      />
    </Suspense>
  );
}
