import type { LocalCloudCheck, LocalMaterialStatus } from "@/lib/localStatus";
import type { FileEntry, LocalFileEntry, LocalReceiptMatch } from "@/types";

export type LocalInspectorTarget = {
  kind: "local";
  spaceId: string;
  subpath: string;
  spaceName: string;
  onRevealFolder?: () => void;
  /** Compact 44x44 inline micro-thumbnail enabled only in list view. */
  showThumbnail?: boolean;
  files: LocalFileEntry[];
  cloudChecksByPath: ReadonlyMap<string, ReadonlyMap<string, LocalCloudCheck>>;
  statusByPath: ReadonlyMap<string, LocalMaterialStatus>;
  busyAction?: boolean;
  onPreview: (file: LocalFileEntry) => void;
  onCopyCloudLink: (paths: string[]) => void;
  onPromote: (paths: string[]) => void;
  onMove: (paths: string[]) => void;
  onDuplicate: (path: string) => void;
  onRename: (path: string, name: string) => void;
  onReveal: (path: string) => void;
  onDelete: (files: LocalFileEntry[]) => void;
  onOpenRemoteLocation: (connectionId: string, bucket: string, key: string) => void;
  onReceiptMutated: () => void;
};

export type CloudInspectorTarget = {
  kind: "r2";
  connectionId: string;
  bucket: string;
  publicBaseUrl?: string;
  /** Compact 44x44 inline micro-thumbnail enabled only in list view. */
  showThumbnail?: boolean;
  files: FileEntry[];
  onPreview: (file: FileEntry) => void;
  onDownload: (file: FileEntry) => void;
  onDownloadMany?: (files: FileEntry[]) => void;
  onShare: (files: FileEntry[]) => void;
  onMove: (files: FileEntry[]) => void;
  onCopy: (files: FileEntry[]) => void;
  onDelete: (files: FileEntry[]) => void;
  onOpenLocalSource?: (match: LocalReceiptMatch) => void;
};

export type InspectorTarget = LocalInspectorTarget | CloudInspectorTarget;
