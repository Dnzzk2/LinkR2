import { useEffect, useRef } from "react";

import type { LocalInspectorTarget } from "@/components/inspector/inspectorTypes";
import { api } from "@/lib/api";
import type { LocalMaterialStatus } from "@/lib/localStatus";
import type { LocalViewMode } from "@/lib/localSort";
import type { LocalFileEntry, LocalSpaceSummary } from "@/types";

type LocalSpaceInspectorCallbacks = {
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

type LocalSpaceInspectorOptions = {
  onInspectorTargetChange?: (target: LocalInspectorTarget | null) => void;
  space: LocalSpaceSummary;
  subpath: string;
  viewMode: LocalViewMode;
  selectedFiles: LocalFileEntry[];
  cloudChecksByPath: LocalInspectorTarget["cloudChecksByPath"];
  statusByPath: ReadonlyMap<string, LocalMaterialStatus>;
  busyAction: boolean;
  callbacks: LocalSpaceInspectorCallbacks;
};

/**
 * Publishes the current local-space selection to the shared Right Inspector.
 * Callback identities are read through a ref so the target is only rebuilt when
 * the selection, folder, or busy state actually changes.
 */
export function useLocalSpaceInspectorTarget({
  onInspectorTargetChange,
  space,
  subpath,
  viewMode,
  selectedFiles,
  statusByPath,
  cloudChecksByPath,
  busyAction,
  callbacks,
}: LocalSpaceInspectorOptions) {
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  useEffect(() => {
    if (!onInspectorTargetChange) return;
    onInspectorTargetChange({
      kind: "local",
      spaceId: space.id,
      subpath,
      spaceName: space.name,
      onRevealFolder: () => void api.revealLocalEntry(space.id, subpath),
      showThumbnail: viewMode === "list",
      files: selectedFiles,
      statusByPath,
      cloudChecksByPath,
      busyAction,
      onPreview: (file) => callbacksRef.current.onPreview(file),
      onCopyCloudLink: (paths) => callbacksRef.current.onCopyCloudLink(paths),
      onPromote: (paths) => callbacksRef.current.onPromote(paths),
      onMove: (paths) => callbacksRef.current.onMove(paths),
      onDuplicate: (path) => callbacksRef.current.onDuplicate(path),
      onRename: (path, name) => callbacksRef.current.onRename(path, name),
      onReveal: (path) => callbacksRef.current.onReveal(path),
      onDelete: (files) => callbacksRef.current.onDelete(files),
      onOpenRemoteLocation: (connectionId, bucket, key) =>
        callbacksRef.current.onOpenRemoteLocation(connectionId, bucket, key),
      onReceiptMutated: () => callbacksRef.current.onReceiptMutated(),
    });
  }, [
    busyAction,
    onInspectorTargetChange,
    selectedFiles,
    statusByPath,
    cloudChecksByPath,
    space.id,
    space.name,
    subpath,
    viewMode,
  ]);

  useEffect(() => () => onInspectorTargetChange?.(null), [onInspectorTargetChange]);
}
