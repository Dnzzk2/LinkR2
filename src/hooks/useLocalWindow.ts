import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import {
  fixedRows, LIST_ROW_HEIGHT, reflowScrollDelta, rowAt, VIRTUAL_THRESHOLD, windowFor, type RowMap,
} from "@/lib/localWindow";
import type { LocalFileEntry, LocalFolderEntry } from "@/types";

export type WindowController = {
  map: RowMap;
  reveal: (index: number) => void;
};

export function useLocalWindow<T extends RowMap = RowMap>(
  element: RefObject<HTMLElement | null>,
  controller: RefObject<WindowController | null>,
  files: LocalFileEntry[],
  folders: LocalFolderEntry[],
  focus: string | null,
  layout: "grid" | "list" | ((width: number) => T),
  preferredKey = focus,
  beforeReflow?: (from: number, to: number) => void,
) {
  const count = files.length + folders.length;
  const virtual = count > VIRTUAL_THRESHOLD;
  const [size, setSize] = useState<{
    top: number; height: number; width: number; previousMap: RowMap | null;
  }>({ top: 0, height: 800, width: 0, previousMap: null });
  const columns = layout === "grid" ? Math.max(1, Math.floor(((size.width || 800) + 16) / 132)) : 1;
  const gallery = useMemo(() => typeof layout === "function" ? layout(size.width) : null,
    [layout, size.width]);
  const map = useMemo(() => gallery ??
    fixedRows(count, columns, layout === "grid" ? 210 : LIST_ROW_HEIGHT), [layout, gallery, count, columns]);
  const id = (i: number) => i < folders.length
    ? `folder:${folders[i]?.relativePath}`
    : `file:${files[i - folders.length]?.relativePath}`;

  // Resolve the new virtual slice before React reconciles the tiles. Otherwise
  // deep scrolling can briefly replace the whole viewport with different files.
  let top = size.top;
  if (size.previousMap) {
    const visible = windowFor(size.previousMap, top, size.height, true);
    let preferredIndex: number | undefined;
    for (let i = visible.from; preferredKey && i < visible.to; i++) {
      if (id(i) === preferredKey) { preferredIndex = i; break; }
    }
    top += reflowScrollDelta(size.previousMap, map, top, size.height, preferredIndex);
  }
  const range = windowFor(map, top, size.height, virtual);
  useLayoutEffect(() => {
    if (!size.previousMap) return;
    const node = element.current;
    const viewport = node?.closest<HTMLElement>(".app-scroll");
    if (!node || !viewport) return;
    // The browser may already have clamped scrollTop against a shorter wall.
    const offset = () => viewport.getBoundingClientRect().top - node.getBoundingClientRect().top;
    viewport.scrollTop += top - offset();
    setSize({ ...size, top: offset(), previousMap: null });
  }, [size, top, element]);

  const pendingFocus = useRef<number | null>(null);
  useLayoutEffect(() => {
    const index = pendingFocus.current;
    if (index == null || index < range.from || index >= range.to) return;
    pendingFocus.current = null;
    const row = element.current?.querySelector<HTMLElement>(`[data-local-index="${index}"]`);
    if (!row || row.dataset.localRow !== focus) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  });
  useLayoutEffect(() => {
    const node = element.current;
    const viewport = node?.closest<HTMLElement>(".app-scroll");
    if (!node || !viewport) return;
    let lastTop = viewport.scrollTop;
    const read = (resizing = false) => {
      const bounds = node.getBoundingClientRect();
      const top = viewport.getBoundingClientRect().top - bounds.top;
      const height = viewport.clientHeight;
      const width = bounds.width;
      lastTop = viewport.scrollTop;
      if (resizing && beforeReflow && width !== size.width && size.width > 0) {
        const visible = windowFor(map, top, height, true);
        beforeReflow(visible.from, visible.to);
      }
      setSize((prev) => {
        if (prev.width === width && prev.height === height &&
            rowAt(map.offsets, prev.top) === rowAt(map.offsets, top) &&
            rowAt(map.offsets, prev.top + height) === rowAt(map.offsets, top + height)) return prev;
        const reflow = width > 0 && prev.width > 0 && prev.width !== width &&
          (typeof layout === "function" || (layout === "grid" && virtual));
        return { top, height, width, previousMap: reflow ? map : null };
      });
    };
    const onScroll = () => {
      // A scrollbar drag can jump past all overscan in a single event.
      // Commit that window before paint. Ordinary wheel deltas stay batched.
      if (Math.abs(viewport.scrollTop - lastTop) >= viewport.clientHeight) flushSync(read);
      else read();
    };
    read();
    const resize = new ResizeObserver(() => read(true));
    if (virtual) resize.observe(viewport);
    if (virtual || layout !== "list") resize.observe(node);
    if (virtual) viewport.addEventListener("scroll", onScroll, { passive: true });
    controller.current = {
      map,
      reveal(index) {
        pendingFocus.current = index;
        const row = rowAt(map.starts, index);
        const top = viewport.getBoundingClientRect().top - node.getBoundingClientRect().top;
        const delta = map.offsets[row] - top;
        viewport.scrollTop += delta - viewport.clientHeight / 3;
        read();
      },
    };
    return () => {
      controller.current = null;
      resize.disconnect();
      viewport.removeEventListener("scroll", onScroll);
    };
  }, [controller, element, layout, map, virtual, beforeReflow, size.width]);
  let tabStop = id(virtual ? range.firstVisible : 0);
  for (let i = range.from; focus && i < range.to; i++) {
    if (id(i) === focus) { tabStop = focus; break; }
  }
  return { ...range, tabStop, virtual, gallery, columns };
}
