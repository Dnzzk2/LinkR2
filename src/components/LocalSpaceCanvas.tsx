import { useI18n } from "@/lib/i18n";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  FolderOpen,
  FolderPlus,
  GripVertical,
  LayoutGrid,
  List,
  RefreshCw,
  Upload,
} from "lucide-react";

import {
  LocalSpaceEmptyState,
  LocalSpaceLoadError,
  LocalSpaceLoadingSkeleton,
  LocalSpaceMissingFolder,
} from "@/components/LocalSpacePlaceholders";
import { LocalSpaceGridView } from "@/components/LocalSpaceGridView";
import { LocalSpaceListView } from "@/components/LocalSpaceListView";
import { WaterfallIcon } from "@/components/LocalSpaceIcons";
import { LocalMasonryWall } from "@/components/LocalMasonryWall";
import { useLocalSpaceWorkspace } from "@/components/LocalSpaceWorkspaceContext";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
  wasContextMenuJustClosed,
} from "@/components/ui/context-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { LocalSortField } from "@/lib/localSort";
import { preloadPreview } from "@/lib/preload";
import { cn } from "@/lib/utils";

const SORT_FIELDS: readonly LocalSortField[] = ["manual", "modified", "name", "size", "type"];

/**
 * Scroll container and state dispatcher for the local-space workspace.
 * The actual rendering lives in the per-mode views; state and mutations live in
 * LocalSpaceView and reach this subtree through LocalSpaceWorkspaceContext.
 */
export function LocalSpaceCanvas() {
  const { t } = useI18n();
  const { content, view, selection, canvas, actions } = useLocalSpaceWorkspace();
  const { listing, error, loading, files, folders, space, subpath } = content;
  const hasItems = files.length > 0 || folders.length > 0;

  return (
    <>
      {/* Scrollable file canvas strictly below the pinned toolbar */}
      <ScrollArea
        provideMainContext
        className="min-h-0 flex-1"
        viewportClassName="app-scroll relative"
        viewportProps={{
          onScroll: (event) => view.onCanvasScroll(event.currentTarget.scrollTop > 4),
        }}
      >
        <div className={cn(
          "app-stage-rail flex min-h-full w-full flex-col px-5 pt-1 pb-20 md:px-7",
          view.viewMode !== "list" && "file-tile-rail",
        )}>
          {/* Main file canvas with background right-click ContextMenu */}
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div
                ref={canvas.canvasRef}
                className={cn(
                  "flex flex-1 flex-col select-none",
                  listing?.exists && !error && hasItems && "data-refresh-in",
                )}
                onPointerEnter={preloadPreview}
                onClick={(event) => {
                  if (canvas.suppressNextClickRef.current || wasContextMenuJustClosed()) {
                    return;
                  }
                  const target = event.target as HTMLElement | null;
                  if (
                    target?.closest(
                      '[data-grid-item="true"], tr, button, a, input, [role="checkbox"], [role="menu"], [role="menuitem"], [data-slot="context-menu-content"], [data-slot="dropdown-menu-content"], [data-selection-bar="true"]',
                    )
                  ) {
                    return;
                  }
                  selection.cancelPendingClick();
                  selection.setFocusedKey(null);
                  canvas.anchorFileKeyRef.current = null;
                  if (selection.selected.size > 0) selection.setSelected(new Set());
                }}
              >
                {listing && !listing.exists ? (
                  <LocalSpaceMissingFolder />
                ) : error ? (
                  <LocalSpaceLoadError />
                ) : loading && !listing ? (
                  <LocalSpaceLoadingSkeleton viewMode={view.viewMode} />
                ) : !hasItems ? (
                  <LocalSpaceEmptyState />
                ) : view.viewMode === "grid" ? (
                  <LocalSpaceGridView />
                ) : view.viewMode === "gallery" ? (
                  <LocalMasonryWall />
                ) : (
                  <LocalSpaceListView />
                )}

                {/* Marquee drag-selection box portal */}
                {canvas.marqueeBox && canvas.marqueePortalHost
                  ? createPortal(
                      <div
                        aria-hidden="true"
                        style={{
                          left: `${canvas.marqueeBox.left}px`,
                          top: `${canvas.marqueeBox.top}px`,
                          width: `${canvas.marqueeBox.width}px`,
                          height: `${canvas.marqueeBox.height}px`,
                        }}
                        className="pointer-events-none absolute z-30 rounded-[4px] selection-marquee"
                      />,
                      canvas.marqueePortalHost,
                    )
                  : null}
              </div>
            </ContextMenuTrigger>

            {/* Blank canvas right-click menu */}
            <ContextMenuContent className="w-max min-w-52 whitespace-nowrap">
              <ContextMenuItem onSelect={view.openNewFolder}>
                <FolderPlus /> {t("新建文件夹")}
              </ContextMenuItem>
              <ContextMenuItem onSelect={view.openImportPicker}>
                <Upload /> {t("导入文件…")}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuLabel className="text-[11px] font-medium text-muted-foreground">
                {t("视图")}
              </ContextMenuLabel>
              <ContextMenuItem onSelect={() => view.setViewMode("grid")}>
                <LayoutGrid /> {t("图标网格")}
                {view.viewMode === "grid" ? (
                  <ContextMenuShortcut>✓</ContextMenuShortcut>
                ) : null}
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => view.setViewMode("gallery")}>
                <WaterfallIcon className="size-4" /> {t("瀑布流")}
                {view.viewMode === "gallery" ? (
                  <ContextMenuShortcut>✓</ContextMenuShortcut>
                ) : null}
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => view.setViewMode("list")}>
                <List /> {t("列表视图")}
                {view.viewMode === "list" ? (
                  <ContextMenuShortcut>✓</ContextMenuShortcut>
                ) : null}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuLabel className="text-[11px] font-medium text-muted-foreground">
                {t("排序")}
              </ContextMenuLabel>
              {SORT_FIELDS.map((field) => (
                <ContextMenuItem
                  key={field}
                  onSelect={() => view.updateSortField(field)}
                >
                  {field === "manual" ? (
                    <GripVertical />
                  ) : view.sort.field === field && view.sort.dir === "asc" ? (
                    <ArrowUp />
                  ) : (
                    <ArrowDown />
                  )}
                  {field === "manual"
                    ? t("手动排序（拖拽）")
                    : t("按{field}", { field: t(view.sortLabels[field]) })}
                  {view.sort.field === field ? (
                    <ContextMenuShortcut>
                      {field === "manual"
                        ? "✓"
                        : view.sort.dir === "asc"
                          ? "↑"
                          : "↓"}
                    </ContextMenuShortcut>
                  ) : null}
                </ContextMenuItem>
              ))}
              <ContextMenuSeparator />
              <ContextMenuItem
                onSelect={() => void actions.revealLocalEntry(space.id, subpath)}
              >
                <FolderOpen /> {t("在 Finder 中打开")}
              </ContextMenuItem>
              <ContextMenuItem onSelect={view.refresh}>
                <RefreshCw /> {t("刷新")}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        </div>
      </ScrollArea>
    </>
  );
}
