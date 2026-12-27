import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type RefObject,
} from "react";

import { wasContextMenuJustClosed } from "@/components/ui/context-menu";
import { attachGridMarquee, type MarqueeBox } from "@/lib/gridMarquee";
import type { LocalViewMode } from "@/lib/localSort";
import type { LocalFileEntry, LocalFolderEntry } from "@/types";

const DOUBLE_CLICK_DELAY_MS = 220;
const SLOW_DOUBLE_CLICK_ROLLBACK_MS = 500;

type PlainSelectionSnapshot = {
  key: string;
  at: number;
  prevSelected: Set<string>;
  prevFocused: string | null;
};

type LocalSpaceSelectionOptions = {
  viewMode: LocalViewMode;
  listingExists: boolean;
  filteredFiles: LocalFileEntry[];
  canvasRef: RefObject<HTMLDivElement | null>;
  itemRefs: MutableRefObject<Map<string, HTMLDivElement>>;
};

/**
 * Selection state for local entries plus the marquee gesture wiring and the
 * portal host used by the floating selection bar.
 */
export function useLocalSpaceSelection({
  viewMode,
  listingExists,
  filteredFiles,
  canvasRef,
  itemRefs,
}: LocalSpaceSelectionOptions) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const anchorFileKeyRef = useRef<string | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const lastPlainSelectRef = useRef<PlainSelectionSnapshot | null>(null);
  const latestFocusedKeyRef = useRef<string | null>(focusedKey);
  latestFocusedKeyRef.current = focusedKey;
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<MarqueeBox | null>(null);
  const [marqueePortalHost, setMarqueePortalHost] = useState<HTMLElement | null>(null);
  const [selectionPortalHost, setSelectionPortalHost] = useState<HTMLElement | null>(null);

  // Keep marquee selection snapshot fresh without re-binding listeners
  const marqueeItems = useMemo(
    () => filteredFiles.map((file) => ({ key: file.relativePath })),
    [filteredFiles],
  );
  const latestSelectionRef = useRef({
    selected,
    sortedFiles: marqueeItems,
    onSelectSet: setSelected,
  });
  latestSelectionRef.current = {
    selected,
    sortedFiles: marqueeItems,
    onSelectSet: setSelected,
  };

  const cancelPendingClick = useCallback(() => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  }, []);

  const prepareForDoubleClick = useCallback(
    (fileKey?: string) => {
      cancelPendingClick();
      const snapshot = lastPlainSelectRef.current;
      if (
        fileKey &&
        snapshot &&
        snapshot.key === fileKey &&
        Date.now() - snapshot.at <= SLOW_DOUBLE_CLICK_ROLLBACK_MS
      ) {
        lastPlainSelectRef.current = null;
        setSelected(new Set(snapshot.prevSelected));
        setFocusedKey(snapshot.prevFocused);
      }
    },
    [cancelPendingClick],
  );

  const scheduleClearSuppressClick = useCallback(() => {
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressNextClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, 80);
  }, []);

  const hasMarqueeCanvas =
    listingExists && viewMode !== "list" && filteredFiles.length > 0;

  useEffect(() => {
    if (!hasMarqueeCanvas) {
      setMarqueePortalHost(null);
      setMarqueeBox(null);
      document.documentElement.classList.remove("is-marquee-selecting");
      return;
    }
    const scrollContainer =
      (canvasRef.current?.closest(".app-scroll") as HTMLElement | null) ?? null;
    if (!scrollContainer) return;
    setMarqueePortalHost(scrollContainer);

    return attachGridMarquee(scrollContainer, {
      latestSelectionRef,
      itemRefs,
      anchorFileKey: anchorFileKeyRef,
      suppressNextClickRef,
      cancelPendingClick,
      scheduleClearSuppressClick,
      setFocusedKey,
      setMarqueeBox,
    });
  }, [canvasRef, hasMarqueeCanvas, itemRefs, cancelPendingClick, scheduleClearSuppressClick]);

  useEffect(() => {
    setSelectionPortalHost(
      (canvasRef.current?.closest('[data-stage-column="true"]') as HTMLElement | null) ??
        (canvasRef.current?.closest("main") as HTMLElement | null) ??
        null,
    );
  }, [canvasRef]);

  useEffect(() => {
    return () => {
      cancelPendingClick();
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
    };
  }, [cancelPendingClick]);

  const toggleSelect = (relativePath: string) => {
    cancelPendingClick();
    lastPlainSelectRef.current = null;
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(relativePath)) next.delete(relativePath);
      else next.add(relativePath);
      return next;
    });
  };

  const handleFileSelectClick = (
    file: LocalFileEntry,
    index: number,
    event: ReactMouseEvent,
  ) => {
    if (event.detail > 1 || suppressNextClickRef.current || wasContextMenuJustClosed()) {
      cancelPendingClick();
      return;
    }
    const rowId = `file:${file.relativePath}`;

    if (event.shiftKey && anchorFileKeyRef.current) {
      cancelPendingClick();
      lastPlainSelectRef.current = null;
      const anchorIndex = filteredFiles.findIndex(
        (entry) => entry.relativePath === anchorFileKeyRef.current,
      );
      if (anchorIndex >= 0) {
        const [start, end] =
          anchorIndex < index ? [anchorIndex, index] : [index, anchorIndex];
        const next = new Set(event.metaKey || event.ctrlKey ? selected : []);
        for (let i = start; i <= end; i += 1) {
          next.add(filteredFiles[i]!.relativePath);
        }
        setFocusedKey(rowId);
        setSelected(next);
        return;
      }
    }

    if (event.metaKey || event.ctrlKey) {
      cancelPendingClick();
      lastPlainSelectRef.current = null;
      setFocusedKey(rowId);
      toggleSelect(file.relativePath);
      anchorFileKeyRef.current = file.relativePath;
      return;
    }

    // Defer plain single-click briefly so double-click opens preview without SelectionBar flash.
    cancelPendingClick();
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      const prevSelected = new Set(latestSelectionRef.current.selected);
      const prevFocused = latestFocusedKeyRef.current;
      if (prevSelected.has(file.relativePath) && prevSelected.size === 1) {
        lastPlainSelectRef.current = null;
        setSelected(new Set());
        anchorFileKeyRef.current = null;
        setFocusedKey(null);
      } else {
        lastPlainSelectRef.current = {
          key: file.relativePath,
          at: Date.now(),
          prevSelected,
          prevFocused,
        };
        setSelected(new Set([file.relativePath]));
        anchorFileKeyRef.current = file.relativePath;
        setFocusedKey(rowId);
      }
    }, DOUBLE_CLICK_DELAY_MS);
  };

  const handleFolderSelectClick = (folder: LocalFolderEntry, detail = 1) => {
    if (detail > 1 || suppressNextClickRef.current || wasContextMenuJustClosed()) {
      cancelPendingClick();
      return;
    }
    cancelPendingClick();
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      lastPlainSelectRef.current = null;
      const rowId = `folder:${folder.relativePath}`;
      setSelected(new Set());
      anchorFileKeyRef.current = null;
      setFocusedKey((current) => (current === rowId ? null : rowId));
    }, DOUBLE_CLICK_DELAY_MS);
  };

  const selectedFiles = useMemo(
    () => filteredFiles.filter((file) => selected.has(file.relativePath)),
    [filteredFiles, selected],
  );

  return {
    selected,
    setSelected,
    focusedKey,
    setFocusedKey,
    anchorFileKeyRef,
    suppressNextClickRef,
    marqueeBox,
    marqueePortalHost,
    selectionPortalHost,
    toggleSelect,
    cancelPendingClick,
    prepareForDoubleClick,
    handleFileSelectClick,
    handleFolderSelectClick,
    selectedFiles,
  };
}
