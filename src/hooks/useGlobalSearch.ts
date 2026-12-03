import { useCallback, useEffect, useRef, useState } from "react";

import type { GlobalSearchState } from "@/components/GlobalSearchResults";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { FileEntry } from "@/types";

const SEARCH_MAX_PAGES = 30;
const SEARCH_CACHE_TTL = 60_000;

type GlobalSearchInput = {
  activeConnectionId: string;
  bucket: string;
  prefix: string;
  query: string;
};

/**
 * Two-layer search over the current bucket:
 * - prefix search: one ListObjectsV2 with Prefix (1 Class A request);
 * - whole-bucket scan: cancellable, page-capped recursion with live progress.
 * Results are cached for 60s per connection/bucket/prefix/query.
 */
export function useGlobalSearch({
  activeConnectionId,
  bucket,
  prefix,
  query,
}: GlobalSearchInput) {
  const [globalSearch, setGlobalSearch] = useState<GlobalSearchState | null>(null);
  const [searchSelected, setSearchSelected] = useState<Set<string>>(new Set());
  const [searchMaxPages, setSearchMaxPages] = useState(() => {
    const stored = Number(localStorage.getItem("linkr2:search-max-pages"));
    return [10, 30, 100].includes(stored) ? stored : SEARCH_MAX_PAGES;
  });
  const [globalSearchConfirm, setGlobalSearchConfirm] = useState(false);
  const globalSearchAbort = useRef<AbortController | null>(null);
  const searchCache = useRef(new Map<string, { state: GlobalSearchState; at: number }>());

  const locationKey = `${activeConnectionId}\0${bucket}\0${prefix}`;
  const [prevLocationKey, setPrevLocationKey] = useState(locationKey);
  if (locationKey !== prevLocationKey) {
    setPrevLocationKey(locationKey);
    setGlobalSearch(null);
    setGlobalSearchConfirm(false);
  }

  // Leaving the folder aborts any in-flight search request.
  useEffect(() => {
    return () => {
      globalSearchAbort.current?.abort();
      globalSearchAbort.current = null;
    };
  }, [activeConnectionId, bucket, prefix]);

  const patchResults = useCallback(
    (mutate: (results: FileEntry[]) => FileEntry[]) => {
      setGlobalSearch((current) =>
        current ? { ...current, results: mutate(current.results) } : current,
      );
    },
    [],
  );

  function stopGlobalSearch() {
    globalSearchAbort.current?.abort();
    globalSearchAbort.current = null;
    setGlobalSearch((current) =>
      current ? { ...current, running: false } : current,
    );
  }

  function exitGlobalSearch() {
    stopGlobalSearch();
    setGlobalSearch(null);
    setSearchSelected(new Set());
    setGlobalSearchConfirm(false);
  }

  function cachedSearch(key: string): GlobalSearchState | null {
    const hit = searchCache.current.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > SEARCH_CACHE_TTL) {
      searchCache.current.delete(key);
      return null;
    }
    return hit.state;
  }

  async function startPrefixSearch() {
    const q = query.trim();
    if (!q || !bucket) return;

    const key = `${activeConnectionId}:${bucket}:${prefix}:${q}:prefix`;
    globalSearchAbort.current?.abort();
    const hit = cachedSearch(key);
    if (hit) {
      setGlobalSearch({ ...hit, running: false });
      return;
    }

    const controller = new AbortController();
    globalSearchAbort.current = controller;
    setSearchSelected(new Set());
    setGlobalSearch({
      query: q,
      results: [],
      scanned: 0,
      pages: 0,
      running: true,
      complete: false,
      mode: "prefix",
    });

    try {
      // A prefix search is a single ListObjectsV2 with Prefix, one Class A op.
      const page = await api.searchObjects(
        bucket,
        q,
        undefined,
        activeConnectionId,
        controller.signal,
        prefix,
      );
      if (controller.signal.aborted) return;
      const next: GlobalSearchState = {
        query: q,
        results: page.files,
        scanned: page.scanned,
        pages: 1,
        running: false,
        complete: true,
        mode: "prefix",
        limited: Boolean(page.nextToken),
      };
      setGlobalSearch(next);
      searchCache.current.set(key, { state: next, at: Date.now() });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setGlobalSearch((current) =>
          current ? { ...current, running: false, error: messageOf(cause) } : current,
        );
      }
    } finally {
      if (globalSearchAbort.current === controller) {
        globalSearchAbort.current = null;
      }
    }
  }

  function updateSearchMaxPages(pages: number) {
    setSearchMaxPages(pages);
    localStorage.setItem("linkr2:search-max-pages", String(pages));
  }

  async function startGlobalSearch() {
    const q = query.trim();
    if (!q || !bucket) return;

    setGlobalSearchConfirm(false);
    const key = `${activeConnectionId}:${bucket}:${q}:bucket`;
    globalSearchAbort.current?.abort();
    const hit = cachedSearch(key);
    if (hit) {
      setGlobalSearch({ ...hit, running: false });
      return;
    }

    const controller = new AbortController();
    globalSearchAbort.current = controller;
    setSearchSelected(new Set());
    setGlobalSearch({
      query: q,
      results: [],
      scanned: 0,
      pages: 0,
      running: true,
      complete: false,
      mode: "bucket",
    });

    let token: string | undefined;
    const results: FileEntry[] = [];
    let scanned = 0;
    let pages = 0;
    try {
      while (!controller.signal.aborted) {
        if (pages >= searchMaxPages) {
          const next: GlobalSearchState = {
            query: q,
            results: [...results],
            scanned,
            pages,
            running: false,
            complete: true,
            mode: "bucket",
            limited: true,
          };
          setGlobalSearch(next);
          searchCache.current.set(key, { state: next, at: Date.now() });
          return;
        }
        const page = await api.searchObjects(
          bucket,
          q,
          token,
          activeConnectionId,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        results.push(...page.files);
        scanned += page.scanned;
        pages += 1;
        setGlobalSearch({
          query: q,
          results: [...results],
          scanned,
          pages,
          running: Boolean(page.nextToken),
          complete: !page.nextToken,
          mode: "bucket",
        });
        if (!page.nextToken) {
          const next: GlobalSearchState = {
            query: q,
            results: [...results],
            scanned,
            pages,
            running: false,
            complete: true,
            mode: "bucket",
          };
          searchCache.current.set(key, { state: next, at: Date.now() });
          return;
        }
        token = page.nextToken;
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setGlobalSearch((current) =>
          current ? { ...current, running: false, error: messageOf(cause) } : current,
        );
      }
    } finally {
      if (globalSearchAbort.current === controller) {
        globalSearchAbort.current = null;
      }
    }
  }

  const selectedFiles = useCallback(
    () => (globalSearch?.results ?? []).filter((file) => searchSelected.has(file.key)),
    [globalSearch, searchSelected],
  );

  const toggleSelected = useCallback((key: string, isSelected: boolean) => {
    setSearchSelected((current) => {
      const next = new Set(current);
      if (isSelected) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const toggleAllSelected = useCallback(
    (isSelected: boolean) => {
      setSearchSelected(
        isSelected ? new Set((globalSearch?.results ?? []).map((file) => file.key)) : new Set(),
      );
    },
    [globalSearch],
  );

  const clearSelection = useCallback(() => setSearchSelected(new Set()), []);

  /** Listed mutations invalidate cached search hits for the same prefix. */
  const clearCache = useCallback(() => searchCache.current.clear(), []);

  return {
    state: globalSearch,
    setState: setGlobalSearch,
    selected: searchSelected,
    setSelected: setSearchSelected,
    maxPages: searchMaxPages,
    confirmOpen: globalSearchConfirm,
    setConfirmOpen: setGlobalSearchConfirm,
    startPrefixSearch,
    startGlobalSearch,
    stop: stopGlobalSearch,
    exit: exitGlobalSearch,
    updateMaxPages: updateSearchMaxPages,
    patchResults,
    clearCache,
    selectedFiles,
    toggleSelected,
    toggleAllSelected,
    clearSelection,
  };
}

export type UseGlobalSearchApi = ReturnType<typeof useGlobalSearch>;
