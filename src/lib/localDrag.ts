export const LOCAL_DRAG_MIME = "application/x-linkr2-local-paths";
export const LOCAL_FOLDER_DRAG_MIME = "application/x-linkr2-local-folder-move";

/** True when a local-space file or folder drag is in progress. */
export function isInternalLocalDrag(dataTransfer: DataTransfer): boolean {
  return (
    dataTransfer.types.includes(LOCAL_DRAG_MIME) ||
    dataTransfer.types.includes(LOCAL_FOLDER_DRAG_MIME)
  );
}
