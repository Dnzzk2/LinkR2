import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { GenerationTracker, ListingCache, listingCacheKey } from "@/lib/listingCache";
import { notify } from "@/lib/notify";
import { prefersReducedMotion, supportsViewTransition } from "@/lib/motion";
import { useDelayedFlag } from "@/lib/useDelayedFlag";
import type { BucketInfo, FileEntry, Listing } from "@/types";

type ListingInput = {
  activeConnectionId: string;
  t: Translate;
  /** Invalidate derived caches (search results) after a listing mutation. */
  onMutate: () => void;
};

/**
 * The bucket/prefix browser: current listing, pagination, the client-side
 * 30s directory cache, and in-place patching after mutations so that
 * deletes/renames/copies cost no extra ListObjects requests.
 */
export function useListing({ activeConnectionId, t, onMutate }: ListingInput) {
  const [buckets, setBuckets] = useState<BucketInfo[]>([]);
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [navDirection, setNavDirection] = useState<"enter" | "in" | "out">("enter");
  const [loadId, setLoadId] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [query, setQuery] = useState("");

  const loadMoreRef = useRef<HTMLDivElement>(null);
  const [listingCacheInstance] = useState(() => new ListingCache());
  const [locationGenInstance] = useState(() => new GenerationTracker());
  const listingCache = useRef(listingCacheInstance);
  const locationGenRef = useRef(locationGenInstance);
  const forceListingRefresh = useRef(false);
  const manualRefresh = useRef(false);
  const lastCommittedLocation = useRef<{
    connectionId: string;
    bucket: string;
    prefix: string;
  } | null>(null);
  const currentBucketRef = useRef(bucket);
  const currentConnectionRef = useRef(activeConnectionId);

  useEffect(() => {
    currentBucketRef.current = bucket;
    currentConnectionRef.current = activeConnectionId;
  }, [bucket, activeConnectionId]);

  const showFileSkeleton = useDelayedFlag(
    (!listing || listing.prefix !== prefix) && loading,
    300,
    500,
  );

  const refresh = useCallback((manual = false) => {
    listingCache.current.clear();
    forceListingRefresh.current = true;
    if (manual) manualRefresh.current = true;
    setRefreshKey((value) => value + 1);
  }, []);

  const patchListing = useCallback(
    (mutate: (listing: Listing) => Listing) => {
      onMutate();
      const cacheKey = listingCacheKey(activeConnectionId, bucket, prefix);
      setListing((current) => {
        if (!current) return current;
        const next = mutate(current);
        if (next === current) return current;
        listingCache.current.patch(cacheKey, next);
        return next;
      });
    },
    [activeConnectionId, bucket, prefix, onMutate],
  );

  const fileEntryFor = useCallback((key: string, size: number): FileEntry => {
    return {
      key,
      name: key.slice(key.lastIndexOf("/") + 1),
      size,
      lastModified: new Date().toISOString(),
    };
  }, []);

  const commitListing = useCallback((data: Listing) => {
    const prev = lastCommittedLocation.current;
    const nextConnection = currentConnectionRef.current;
    const nextBucket = currentBucketRef.current;
    const nextPrefix = data.prefix;
    const sameLocation = prev?.connectionId === nextConnection &&
      prev.bucket === nextBucket && prev.prefix === nextPrefix;
    lastCommittedLocation.current = {
      connectionId: nextConnection,
      bucket: nextBucket,
      prefix: nextPrefix,
    };

    let navClass: "folder-nav-in" | "folder-nav-out" | null = null;
    if (
      prev &&
      prev.connectionId === nextConnection &&
      prev.bucket === nextBucket &&
      prev.prefix !== nextPrefix
    ) {
      if (nextPrefix.startsWith(prev.prefix) && nextPrefix.length > prev.prefix.length) {
        navClass = "folder-nav-in";
      } else if (prev.prefix.startsWith(nextPrefix) && prev.prefix.length > nextPrefix.length) {
        navClass = "folder-nav-out";
      } else {
        const prevDepth = prev.prefix.split("/").filter(Boolean).length;
        const nextDepth = nextPrefix.split("/").filter(Boolean).length;
        navClass = nextDepth >= prevDepth ? "folder-nav-in" : "folder-nav-out";
      }
    }
    const nextDirection: "enter" | "in" | "out" =
      navClass === "folder-nav-in"
        ? "in"
        : navClass === "folder-nav-out"
          ? "out"
          : "enter";

    const update = () => {
      flushSync(() => {
        setListing(data);
        // Changing data-nav would replay the tile entrance on a same-folder refresh.
        if (!sameLocation) setNavDirection(nextDirection);
        setLoadId((value) => value + 1);
        setLoading(false);
      });
    };
    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => {
        finished?: Promise<unknown>;
      };
    };
    const root = document.documentElement;
    const canTransitionFileList =
      !sameLocation &&
      data.files.length + data.folders.length <= 30 &&
      supportsViewTransition &&
      !prefersReducedMotion() &&
      Boolean(doc.startViewTransition) &&
      !root.classList.contains("auth-transition") &&
      Boolean(document.querySelector(".file-list"));
    if (canTransitionFileList && doc.startViewTransition) {
      root.classList.remove("folder-nav-in", "folder-nav-out", "view-mode-swap");
      if (navClass) root.classList.add(navClass);
      try {
        const transition = doc.startViewTransition(update);
        transition?.finished
          ?.catch(() => {})
          .finally(() => {
            if (navClass) root.classList.remove(navClass);
          });
        return;
      } catch {
        if (navClass) root.classList.remove(navClass);
        // Fall through to the direct update.
      }
    }
    update();
  }, []);

  useEffect(() => {
    locationGenRef.current.bump();
    setLoadingMore(false);

    if (!bucket) {
      setListing(null);
      return;
    }

    let cancelled = false;
    const cacheKey = listingCacheKey(activeConnectionId, bucket, prefix);
    const cached = listingCache.current.get(cacheKey);
    if (cached) {
      setError(null);
      void Promise.resolve().then(() => {
        if (!cancelled) commitListing(cached);
      });
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    setError(null);
    const force = forceListingRefresh.current;
    forceListingRefresh.current = false;

    api
      .objects(bucket, prefix, undefined, activeConnectionId, force)
      .then((data) => {
        if (!cancelled) {
          listingCache.current.set(cacheKey, data);
          commitListing(data);
          if (manualRefresh.current) {
            manualRefresh.current = false;
            notify(t("已刷新"), "success");
          }
        }
      })
      .catch((cause: unknown) => {
        manualRefresh.current = false;
        if (!cancelled) {
          setError(messageOf(cause));
          setListing(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [bucket, prefix, refreshKey, activeConnectionId, commitListing]);

  useEffect(() => {
    const node = loadMoreRef.current;
    if (!node || !listing?.nextToken || loadingMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: "240px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing?.nextToken, loadingMore, bucket, prefix]);

  async function loadMore() {
    if (!listing?.nextToken || loadingMore || !bucket) return;

    const gen = locationGenRef.current.current();
    const reqConn = activeConnectionId;
    const reqBucket = bucket;
    const reqPrefix = prefix;
    setLoadingMore(true);
    try {
      const next = await api.objects(
        reqBucket,
        reqPrefix,
        listing.nextToken,
        reqConn,
      );
      if (!locationGenRef.current.isCurrent(gen)) return;
      const cacheKey = listingCacheKey(reqConn, reqBucket, reqPrefix);
      const merged: Listing = {
        ...next,
        folders: [...listing.folders, ...next.folders],
        files: [...listing.files, ...next.files],
      };
      listingCache.current.set(cacheKey, merged);
      setListing(merged);
    } catch (cause) {
      if (locationGenRef.current.isCurrent(gen)) {
        notify(messageOf(cause), "error");
      }
    } finally {
      // A request can finish after navigation has already started a new
      // listing. Only the request that owns the current location may clear
      // that location's loading indicator.
      if (locationGenRef.current.isCurrent(gen)) {
        setLoadingMore(false);
      }
    }
  }

  const clearListingCache = useCallback(() => listingCache.current.clear(), []);

  const resetListingState = useCallback(() => {
    listingCache.current.clear();
    locationGenRef.current.bump();
    lastCommittedLocation.current = null;
    setBuckets([]);
    setBucket("");
    setPrefix("");
    setQuery("");
    setListing(null);
  }, []);

  return {
    buckets,
    setBuckets,
    bucket,
    setBucket,
    prefix,
    setPrefix,
    listing,
    setListing,
    navDirection,
    loadId,
    loading,
    loadingMore,
    error,
    query,
    setQuery,
    refresh,
    patchListing,
    fileEntryFor,
    loadMore,
    loadMoreRef,
    showFileSkeleton,
    clearListingCache,
    forceListingRefresh,
    manualRefresh,
    resetListingState,
  };
}

export type UseListingApi = ReturnType<typeof useListing>;
