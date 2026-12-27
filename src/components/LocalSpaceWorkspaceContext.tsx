import type { WindowController } from "@/hooks/useLocalWindow";
import {
  createContext,
  useContext,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";

import type { MarqueeBox } from "@/lib/gridMarquee";
import type {
  LocalCloudFilter,
  LocalSortField,
  LocalSortState,
  LocalViewMode,
} from "@/lib/localSort";
import type { LocalMaterialStatus } from "@/lib/localStatus";
import type {
  LocalFileEntry,
  LocalFolderEntry,
  LocalListing,
  LocalSpaceSummary,
} from "@/types";

type ReorderDropTarget = { path: string; position: "before" | "after" };

/** Directory contents and view-derived data owned by LocalSpaceView. */
export type LocalSpaceWorkspaceContent = {
  space: LocalSpaceSummary;
  subpath: string;
  listing: LocalListing | null;
  error: string | null;
  loading: boolean;
  hasActiveFilter: boolean;
  files: LocalFileEntry[];
  folders: LocalFolderEntry[];
  statusByPath: ReadonlyMap<string, LocalMaterialStatus>;
};

/** Controls that change how the directory is presented (query, sort, view mode). */
export type LocalSpaceWorkspaceView = {
  viewMode: LocalViewMode;
  sort: LocalSortState;
  sortLabels: Record<LocalSortField, string>;
  masonrySize: number;
  inspectorKey?: string;
  onCanvasScroll: (scrolled: boolean) => void;
  setQuery: (query: string) => void;
  setCloudFilter: (filter: LocalCloudFilter) => void;
  setViewMode: (mode: LocalViewMode) => void;
  updateSortField: (field: LocalSortField) => void;
  setPreviewIndex: (index: number) => void;
  clearFilters: () => void;
  openNewFolder: () => void;
  openImportPicker: () => void;
  refresh: () => void;
};

/** Selection, focus and inline-rename state shared by every view mode. */
export type LocalSpaceWorkspaceSelection = {
  selected: Set<string>;
  focusedKey: string | null;
  allSelected: boolean;
  someSelected: boolean;
  selectedFiles: LocalFileEntry[];
  allSelectedUploaded: boolean;
  inlineRenamePath: string | null;
  inlineRenameDraft: string;
  inlineRenameBusy: boolean;
  setSelected: (selected: Set<string>) => void;
  setFocusedKey: (key: string | null) => void;
  setInlineRenamePath: (path: string | null) => void;
  setInlineRenameDraft: (draft: string) => void;
  toggleSelect: (relativePath: string) => void;
  cancelPendingClick: () => void;
  prepareForDoubleClick: (fileKey?: string) => void;
  handleFileSelectClick: (
    file: LocalFileEntry,
    index: number,
    event: ReactMouseEvent,
  ) => void;
  handleFolderSelectClick: (folder: LocalFolderEntry, detail?: number) => void;
  commitInlineRename: (relativePath: string, originalName: string) => void | Promise<void>;
};

/** Internal drag state and handlers for reordering and moving entries. */
export type LocalSpaceWorkspaceDrag = {
  dropFolderTarget: string | null;
  draggingPaths: Set<string>;
  reorderDropTarget: ReorderDropTarget | null;
  startLocalDrag: (event: ReactDragEvent, file: LocalFileEntry) => void;
  endLocalDrag: () => void;
  handleFileDragOver: (
    event: ReactDragEvent,
    file: LocalFileEntry,
    axis: "vertical" | "horizontal",
  ) => void;
  handleFileDragLeave: (relativePath: string) => void;
  handleFileDrop: (event: ReactDragEvent, file: LocalFileEntry) => void;
  startLocalFolderDrag: (event: ReactDragEvent, folder: LocalFolderEntry) => void;
  handleFolderDragOver: (event: ReactDragEvent, targetSubpath: string) => void;
  handleFolderDragLeave: (targetSubpath: string) => void;
  handleFolderDrop: (event: ReactDragEvent, targetSubpath: string) => void;
};

/** DOM handles owned by LocalSpaceView but used by the rendered views. */
export type LocalSpaceWorkspaceCanvas = {
  canvasRef: RefObject<HTMLDivElement | null>;
  gridContainerRef: RefObject<HTMLDivElement | null>;
  windowRef: RefObject<WindowController | null>;
  itemRefs: MutableRefObject<Map<string, HTMLDivElement>>;
  inlineRenameInputRef: RefObject<HTMLInputElement | null>;
  suppressNextClickRef: MutableRefObject<boolean>;
  anchorFileKeyRef: MutableRefObject<string | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  marqueeBox: MarqueeBox | null;
  marqueePortalHost: HTMLElement | null;
};

/** Mutations and navigation callbacks, implemented by LocalSpaceView. */
export type LocalSpaceWorkspaceActions = {
  onSubpathChange: (next: string) => void;
  openMoveDialog: (paths: string[]) => void;
  openRename: (relativePath: string, name: string) => void;
  duplicateEntry: (relativePath: string) => void | Promise<void>;
  requestDeleteFiles: (files: LocalFileEntry[]) => void;
  requestDeleteFolder: (folder: LocalFolderEntry) => void;
  handleCopyCloudLink: (paths: string[]) => void | Promise<void>;
  openPromoteDialog: (paths: string[], mode?: "upload" | "link") => void;
  openInspector?: () => void;
  inspectFile: (file: LocalFileEntry) => void;
  openExternalUrl: (url: string) => void | Promise<void>;
  revealLocalEntry: (spaceId: string, path: string) => unknown;
};

export type LocalSpaceWorkspace = {
  content: LocalSpaceWorkspaceContent;
  view: LocalSpaceWorkspaceView;
  selection: LocalSpaceWorkspaceSelection;
  drag: LocalSpaceWorkspaceDrag;
  canvas: LocalSpaceWorkspaceCanvas;
  actions: LocalSpaceWorkspaceActions;
};

const LocalSpaceWorkspaceContext = createContext<LocalSpaceWorkspace | null>(null);

export function LocalSpaceWorkspaceProvider({
  value,
  children,
}: {
  value: LocalSpaceWorkspace;
  children: ReactNode;
}) {
  return (
    <LocalSpaceWorkspaceContext.Provider value={value}>
      {children}
    </LocalSpaceWorkspaceContext.Provider>
  );
}

export function useLocalSpaceWorkspace(): LocalSpaceWorkspace {
  const value = useContext(LocalSpaceWorkspaceContext);
  if (!value) {
    throw new Error("useLocalSpaceWorkspace must be used within LocalSpaceWorkspaceProvider");
  }
  return value;
}
