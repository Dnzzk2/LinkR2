import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

import { useVisibleLocalFiles } from "./useVisibleLocalFiles";
import {
  applyInspections, MAX_ACTIVE_CHECKS, receiptChecks, verificationScope, visibleChecks,
} from "@/lib/localReceiptChecks";
import { LocalListingRequests } from "@/lib/localListingRequests";
import { api } from "@/lib/api";
import { errorCodeOf, messageOf } from "@/lib/format";
import {
  filterAndSortLocalFiles,
  filterAndSortLocalFolders,
  summarizeLocalDirectory,
  type LocalCloudFilter,
  type LocalDirectoryStats,
  type LocalSortState,
  type LocalViewMode,
} from "@/lib/localSort";
import {
  isAssociationErrorMessage,
  localMaterialStatus,
  receiptIdentity,
  type LocalCloudCheck,
  type LocalMaterialStatus,
} from "@/lib/localStatus";
import type { LocalListing } from "@/types";

type LocalSpaceListingOptions = {
  canvasRef: RefObject<HTMLDivElement | null>;
  spaceId: string;
  subpath: string;
  onMissingFolder: () => void;
  query: string;
  sort: LocalSortState;
  cloudFilter: LocalCloudFilter;
  viewMode: LocalViewMode;
  onStatsChange?: (stats: LocalDirectoryStats | null) => void;
};

/**
 * Loads the current local directory, verifies its cloud receipts in the
 * background, and derives the filtered/sorted entries plus status summary.
 */
export function useLocalSpaceListing({
  canvasRef,
  spaceId,
  subpath,
  onMissingFolder,
  query,
  sort,
  cloudFilter,
  viewMode,
  onStatsChange,
}: LocalSpaceListingOptions) {
  const [listing, setListing] = useState<LocalListing | null>(null);
  const [cloudChecksByPath, setCloudChecksByPath] = useState<
    ReadonlyMap<string, ReadonlyMap<string, LocalCloudCheck>>
  >(() => new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [manualOrder, setManualOrder] = useState<string[]>([]);

  const requests = useMemo(() => new LocalListingRequests(spaceId, subpath), [spaceId, subpath]);
  const missing = useRef(onMissingFolder);
  missing.current = onMissingFolder;
  const inViewport = useVisibleLocalFiles(canvasRef, requests, Boolean(listing?.exists));
  const [requested, setRequested] = useState<ReadonlySet<string>>();
  const visible = useMemo(() => verificationScope(inViewport, cloudFilter === "unverified", requested),
    [inViewport, cloudFilter, requested]);
  useEffect(() => setRequested(undefined), [cloudFilter, requests]);
  useLayoutEffect(() => {
    requests.activate();
    return () => requests.dispose();
  }, [requests]);

  const load = useCallback(
    async (silent = false, refresh?: ReadonlySet<string>) => {
      if (!requests.active) return;
      if (!silent) setLoading(true);
      setError(null);
      await requests.run(api.listLocal, {
        success(res) {
          setListing(res);
          const known = new Map<string, Map<string, LocalCloudCheck>>();
          for (const file of res.files) {
            for (const receipt of file.uploads) {
              const check = receiptChecks.read(receipt);
              if (refresh?.has(file.relativePath)) receiptChecks.invalidate(receipt);
              if (!check) continue;
              const row = known.get(file.relativePath) ?? new Map();
              row.set(receiptIdentity(receipt), check);
              known.set(file.relativePath, row);
            }
          }
          setCloudChecksByPath(known);
          if (refresh) setRequested(refresh);
          setManualOrder(res.manualOrder ?? []);
        },
        error: cause => {
          if (requests.subpath && errorCodeOf(cause) === "LOCAL_FOLDER_UNAVAILABLE") missing.current();
          else setError(messageOf(cause));
        },
        done: () => setLoading(false),
      });
    },
    [requests],
  );

  const refreshVisible = useCallback(() => {
    return load(false, new Set(inViewport));
  }, [inViewport, load]);

  useEffect(() => {
    if (!listing || !visible.size || listing.space.id !== spaceId) return;
    const pending = listing.files.filter(file =>
      file.metadataPending && file.version && visible.has(file.relativePath),
    ).slice(0, 32);
    if (pending.length === 0) return;
    let active = true;
    void api.inspectLocal(spaceId, pending.map(file => ({
      relativePath: file.relativePath, version: file.version!,
    }))).then(({ files }) => {
      if (!active || !requests.active || !files.length) return;
      setListing(current => current === listing
        ? { ...current, files: applyInspections(current.files, files) }
        : current);
    }).catch(() => {
      // Remain unverified on I/O failure. A refresh retries without guessing
      // a receipt or replacing the local directory with an error page.
    });
    return () => { active = false; };
  }, [listing, requests, spaceId, visible]);

  useEffect(() => {
    if (!listing || listing.space.id !== spaceId || !visible.size) return;
    const queue = visibleChecks(listing.files, visible);
    if (queue.length === 0) return;
    let active = true;
    let frame = 0;
    let cursor = 0;
    type Change = { path: string; id: string; check: LocalCloudCheck };
    const changes: Change[] = [];
    const publish = (path: string, id: string, check: LocalCloudCheck) => {
      if (!active || !requests.active) return;
      changes.push({ path, id, check });
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        const batch = changes.splice(0);
        setCloudChecksByPath(previous => {
          const next = new Map(previous);
          for (const { path, id, check } of batch) {
            const row = new Map(next.get(path));
            row.set(id, check);
            next.set(path, row);
          }
          return next;
        });
      });
    };
    const worker = async () => {
      while (active && cursor < queue.length) {
        const { path, receipt, receiptId } = queue[cursor++];
        const cached = receiptChecks.read(receipt);
        if (!cached && cloudFilter === "all") publish(path, receiptId, { status: "checking" });
        const check = cached ?? await receiptChecks.verify(receipt, async () => {
          try {
            const result = await api.verifyLocalReceipt(spaceId, path, receipt);
            return {
              status: result.status,
              message: result.message,
              paused: result.code === "quota_paused",
              associationIssue: result.code === "association_error" || isAssociationErrorMessage(result.message),
            };
          } catch (cause) {
            const message = messageOf(cause);
            return { status: "error", message, associationIssue: isAssociationErrorMessage(message) };
          }
        }, Date.now(), () => active && requests.active);
        publish(path, receiptId, check);
      }
    };
    void Promise.all(Array.from({ length: Math.min(MAX_ACTIVE_CHECKS, queue.length) }, worker));
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [listing, requests, spaceId, visible, cloudFilter]);

  const statusByPath = useMemo<ReadonlyMap<string, LocalMaterialStatus>>(() => {
    const result = new Map<string, LocalMaterialStatus>();
    for (const file of listing?.files ?? []) {
      const checks = file.uploads.map(
        (receipt) =>
          cloudChecksByPath.get(file.relativePath)?.get(receiptIdentity(receipt)) ?? {
            status: "unknown" as const,
          },
      );
      result.set(file.relativePath, localMaterialStatus(file, checks));
    }
    return result;
  }, [listing?.files, cloudChecksByPath]);

  const filteredFolders = useMemo(
    () => cloudFilter === "all" ? filterAndSortLocalFolders(listing?.folders ?? [], query, sort) : [],
    [listing?.folders, query, sort, cloudFilter],
  );
  const activeStatusFilter = cloudFilter === "all" ? null : statusByPath;

  const filteredFiles = useMemo(
    () =>
      filterAndSortLocalFiles(listing?.files ?? [], {
        query,
        sort,
        cloudFilter,
        manualOrder,
        statusByPath,
      }),
    [listing?.files, query, sort, cloudFilter, manualOrder, activeStatusFilter],
  );

  const directoryStats = useMemo<LocalDirectoryStats | null>(() => {
    if (!listing || !listing.exists) return null;
    const filtering = query.trim().length > 0 || cloudFilter !== "all";
    return {
      ...summarizeLocalDirectory(listing.folders, listing.files, statusByPath),
      viewMode,
      filteredCount: filtering ? filteredFolders.length + filteredFiles.length : undefined,
    };
  }, [
    listing,
    statusByPath,
    viewMode,
    query,
    cloudFilter,
    filteredFolders.length,
    filteredFiles.length,
  ]);

  useEffect(() => {
    onStatsChange?.(directoryStats);
  }, [directoryStats, onStatsChange]);

  useEffect(() => () => onStatsChange?.(null), [onStatsChange]);

  return {
    listing,
    loading,
    error,
    manualOrder,
    statusByPath,
    cloudChecksByPath,
    filteredFolders,
    filteredFiles,
    load,
    refreshVisible,
    setManualOrder,
  };
}
