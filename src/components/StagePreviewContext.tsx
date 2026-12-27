import { createContext, useContext, type ReactNode } from "react";

export type StagePreviewContextValue = {
  /** Portal host element (`main.app-main.glass-stage`) where image and text previews mount directly. */
  stageHostEl: HTMLElement | null;
  /** True while a stage preview is active (triggers B2 sidebar recede). */
  imageViewerActive: boolean;
  /** Expand/restore the workspace without changing the sidebar preference. */
  setImageViewerActive: (active: boolean) => void;
  /** User's underlying sidebar preference (independent of preview state). */
  workspaceSidebarOpen: boolean;
};

const DEFAULT_VALUE: StagePreviewContextValue = {
  stageHostEl: null,
  imageViewerActive: false,
  setImageViewerActive: () => {},
  workspaceSidebarOpen: false,
};

const StagePreviewContext = createContext<StagePreviewContextValue>(DEFAULT_VALUE);

export function StagePreviewProvider({
  value,
  children,
}: {
  value: StagePreviewContextValue;
  children: ReactNode;
}) {
  return (
    <StagePreviewContext.Provider value={value}>
      {children}
    </StagePreviewContext.Provider>
  );
}

export function useStagePreview(): StagePreviewContextValue {
  return useContext(StagePreviewContext);
}
