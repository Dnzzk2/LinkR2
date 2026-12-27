import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { clearOverviewCache } from "@/lib/overviewCache";
import { api, setActiveConnection } from "@/lib/api";
import { errorCodeOf, messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import { holdDeleteIndicator } from "@/lib/timing";
import { useLastValue } from "@/hooks/useLastValue";
import type {
  AppView,
  BucketInfo,
  ConnectionFixMode,
  ConnectionHealth,
  ConnectionInfo,
  ConnectionIssue,
  ConnectionIssueCode,
  FileEntry,
  QuotaPolicy,
} from "@/types";

type ConnectionsInput = {
  t: Translate;
  activeConnectionId: string;
  bucket: string;
  view: AppView;
  setActiveConnectionId: (id: string) => void;
  setView: (view: AppView) => void;
  setSelected: (next: Set<string>) => void;
  setPreview: (file: FileEntry | null) => void;
  setPendingDelete: (file: FileEntry | null) => void;
  setPendingFolderDelete: (folder: { prefix: string; name: string } | null) => void;
  setBucket: (bucket: string) => void;
  setPrefix: (prefix: string) => void;
  setQuery: (query: string) => void;
  setListing: (listing: null) => void;
  setBuckets: Dispatch<SetStateAction<BucketInfo[]>>;
  setPreferences: (policy: QuotaPolicy) => void;
  setUsageSettings: (connection: ConnectionInfo | null) => void;
  resetListingState: () => void;
};

/**
 * Connections and their bucket discovery: the connection list, per-connection
 * health and errors, lazy bucket loading, CRUD dialogs, and the switch that
 * binds a connection's credentials to the file browser.
 */
export function useConnections({
  t,
  activeConnectionId,
  bucket,
  view,
  setActiveConnectionId,
  setView,
  setSelected,
  setPreview,
  setPendingDelete,
  setPendingFolderDelete,
  setBucket,
  setPrefix,
  setQuery,
  setListing,
  setBuckets,
  setPreferences,
  setUsageSettings,
  resetListingState,
}: ConnectionsInput) {
  const [suppressLocationSave, setSuppressLocationSave] = useState(false);
  const activation = useRef(0);
  const [credentialsRevision, setCredentialsRevision] = useState(0);

  const bumpCredentialsRevision = useCallback(() => {
    clearOverviewCache();
    setCredentialsRevision((n) => n + 1);
  }, []);

  function clearIssue(connectionId: string) {
    setConnectionIssues((current) => {
      if (!(connectionId in current)) return current;
      const next = { ...current };
      delete next[connectionId];
      return next;
    });
  }

  /** Narrow a thrown request into a code the UI can act on. */
  function issueFrom(cause: unknown): ConnectionIssue {
    const known: ConnectionIssueCode[] = [
      "list_buckets_denied",
      "access_denied",
      "credentials",
      "network",
      "unknown",
    ];
    const code = errorCodeOf(cause);
    return {
      code: known.includes(code as ConnectionIssueCode)
        ? (code as ConnectionIssueCode)
        : "unknown",
      message: messageOf(cause),
    };
  }

  function openFix(connection: ConnectionInfo, mode: ConnectionFixMode = "bucket") {
    setFixMode(mode);
    setFixTarget(connection);
  }

  /**
   * Quick repair for a bucket-scoped token: pin the connection to one bucket so
   * LinkR2 never needs ListBuckets, then reopen it. The write doubles as the
   * check — a bad bucket name surfaces as an inline error and is rolled back.
   */
  async function applyBucketPin(connection: ConnectionInfo, bucketName: string) {
    const name = bucketName.trim().replace(/^\/+|\/+$/g, "");
    if (!name) throw new Error(t("请填写桶名。"));

    const previous = connection.bucket ?? "";
    setBucketsByConnection((current) => {
      const next = { ...current };
      delete next[connection.id];
      return next;
    });
    await api.updateConnection(connection.id, { bucket: name });
    try {
      await activateConnection({ ...connection, bucket: name }, true, name);
    } catch (cause) {
      await api.updateConnection(connection.id, { bucket: previous }).catch(() => {});
      throw cause;
    }

    const refreshed = await api.connections();
    setConnections(refreshed.connections);
    clearIssue(connection.id);
    setFixTarget(null);
  }
  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [editingConnection, setEditingConnection] = useState<ConnectionInfo | null>(null);
  const [pendingConnectionDelete, setPendingConnectionDelete] =
    useState<ConnectionInfo | null>(null);
  const lastPendingConnectionDelete = useLastValue(pendingConnectionDelete);
  const [connectionDeleting, setConnectionDeleting] = useState(false);
  const [expandedConnections, setExpandedConnections] = useState<Set<string>>(new Set());
  const [bucketsByConnection, setBucketsByConnection] = useState<Record<string, BucketInfo[]>>({});
  const [connectionHealth, setConnectionHealth] = useState<
    Record<string, ConnectionHealth>
  >({});
  const [connectionIssues, setConnectionIssues] = useState<Record<string, ConnectionIssue>>({});
  /** Connection whose fix flow is open, if any. */
  const [fixTarget, setFixTarget] = useState<ConnectionInfo | null>(null);
  const [fixMode, setFixMode] = useState<ConnectionFixMode>("bucket");
  const [loadingBuckets, setLoadingBuckets] = useState<Set<string>>(new Set());
  const [bucketCreateFor, setBucketCreateFor] = useState<ConnectionInfo | null>(null);
  const [pendingBucketDelete, setPendingBucketDelete] = useState<{
    connection: ConnectionInfo;
    name: string;
  } | null>(null);
  const [bucketDeleteInput, setBucketDeleteInput] = useState("");
  const [bucketDeleting, setBucketDeleting] = useState(false);

  const activateConnection = useCallback(async (
    connection: ConnectionInfo,
    selectBucket = true,
    initialBucket?: string,
    initialPrefix?: string,
  ) => {
    const generation = ++activation.current;
    // Background discovery during a local restore must not freeze local
    // navigation. Only a pending cloud destination needs to defer history.
    setSuppressLocationSave(selectBucket);
    setConnectionHealth((current) => ({ ...current, [connection.id]: "testing" }));
    setActiveConnectionId(connection.id);
    setActiveConnection(connection.id);
    setUsageSettings(null);
    resetListingState();
    setSelected(new Set());
    setPreview(null);
    setPendingDelete(null);
    setPendingFolderDelete(null);

    try {
      // A pinned connection can only reach one bucket, and its token often
      // lacks ListBuckets permission, so never ask the API for a list.
      const buckets = connection.bucket
        ? [{ name: connection.bucket }]
        : (await api.buckets(connection.id)).buckets;
      if (generation !== activation.current) return;
      setBuckets(buckets);
      setBucketsByConnection((current) => ({ ...current, [connection.id]: buckets }));
      if (selectBucket) {
        const nextBucket =
          initialBucket && buckets.some((item) => item.name === initialBucket)
            ? initialBucket
            : "";
        setBucket(nextBucket);
        setPrefix(nextBucket ? (initialPrefix ?? "") : "");
        if (nextBucket) {
          setExpandedConnections((current) => new Set(current).add(connection.id));
        }
      }
      setConnectionHealth((current) => ({ ...current, [connection.id]: "ok" }));
      clearIssue(connection.id);
    } catch (cause) {
      if (generation !== activation.current) return;
      setConnectionHealth((current) => ({ ...current, [connection.id]: "error" }));
      setConnectionIssues((current) => ({
        ...current,
        [connection.id]: issueFrom(cause),
      }));
      throw cause;
    } finally {
      if (generation === activation.current) setSuppressLocationSave(false);
    }
  }, []);

  function openOverview() {
    cancelActivation();
    setView("objects");
    setBucket("");
    setPrefix("");
    setQuery("");
    setListing(null);
    setSelected(new Set());
    setPreview(null);
  }

  function changeBucket(nextBucket: string) {
    cancelActivation();
    if (activeConnectionId) {
      setExpandedConnections((current) => new Set(current).add(activeConnectionId));
    }
    if (nextBucket === bucket) {
      // Already inside this bucket: keep the current view untouched.
      if (view !== "objects") setView("objects");
      return;
    }

    setView("objects");
    setBucket(nextBucket);
    setPrefix("");
    setQuery("");
    setListing(null);
    setPreview(null);
    setPendingDelete(null);
    setPendingFolderDelete(null);
    setSelected(new Set());
  }

  async function changeConnection(connection: ConnectionInfo) {
    setView("objects");
    if (connection.id === activeConnectionId) {
      return;
    }
    try {
      await activateConnection(connection);
    } catch (cause) {
      notify(messageOf(cause), "error");
    }
  }

  async function loadConnectionBuckets(
    connection: ConnectionInfo,
    force = false,
  ): Promise<BucketInfo[]> {
    const cached = bucketsByConnection[connection.id];
    if (cached && !force) return cached;
    if (connection.bucket) {
      const list: BucketInfo[] = [{ name: connection.bucket }];
      setBucketsByConnection((current) => ({ ...current, [connection.id]: list }));
      return list;
    }
    setLoadingBuckets((current) => new Set(current).add(connection.id));
    try {
      const result = await api.buckets(connection.id);
      setBucketsByConnection((current) => ({ ...current, [connection.id]: result.buckets }));
      clearIssue(connection.id);
      setConnectionHealth((current) => ({ ...current, [connection.id]: "ok" }));
      return result.buckets;
    } catch (cause) {
      setConnectionIssues((current) => ({
        ...current,
        [connection.id]: issueFrom(cause),
      }));
      setConnectionHealth((current) => ({ ...current, [connection.id]: "error" }));
      throw cause;
    } finally {
      setLoadingBuckets((current) => {
        const next = new Set(current);
        next.delete(connection.id);
        return next;
      });
    }
  }

  async function retryConnection(connection: ConnectionInfo) {
    try {
      await loadConnectionBuckets(connection, true);
      setExpandedConnections((current) => new Set(current).add(connection.id));
    } catch (cause) {
      notify(messageOf(cause), "error");
    }
  }

  async function toggleConnectionGroup(connection: ConnectionInfo) {
    const open = expandedConnections.has(connection.id);
    if (open) {
      setExpandedConnections((current) => {
        const next = new Set(current);
        next.delete(connection.id);
        return next;
      });
      return;
    }
    setExpandedConnections((current) => new Set(current).add(connection.id));
    if (!bucketsByConnection[connection.id]) {
      try {
        await loadConnectionBuckets(connection);
      } catch {
        // The error is shown inline under the connection, not as a toast.
      }
    }
  }

  async function handleBucketCreated(connection: ConnectionInfo, name: string) {
    const activeConnection = connections.find((item) => item.id === activeConnectionId);
    const shared = connections.filter(
      (item) => item.accountKey === connection.accountKey && !item.bucket,
    );
    setBucketsByConnection((current) => {
      const next = { ...current };
      for (const item of shared) {
        if (!next[item.id]) continue;
        next[item.id] = [...next[item.id], { name }];
      }
      return next;
    });
    if (
      activeConnection &&
      activeConnection.accountKey === connection.accountKey &&
      !activeConnection.bucket
    ) {
      setBuckets((current) =>
        current.some((item) => item.name === name) ? current : [...current, { name }],
      );
    }
    setExpandedConnections((current) => new Set(current).add(connection.id));
    bumpCredentialsRevision();
    notify(t("已创建存储桶 {name}", { name }), "success");
    await openBucketEntry(connection, name);
  }

  async function confirmBucketDelete() {
    if (!pendingBucketDelete || bucketDeleting) return;
    const { connection, name } = pendingBucketDelete;
    setBucketDeleting(true);
    try {
      await api.deleteBucket(name, connection.id);
      const shared = connections.filter((item) => item.accountKey === connection.accountKey);
      const sharedIds = new Set(shared.map((item) => item.id));
      const activeConnection = connections.find((item) => item.id === activeConnectionId);
      const activeSharesAccount =
        activeConnection?.accountKey === connection.accountKey;
      setBucketsByConnection((current) => {
        const next = { ...current };
        for (const item of shared) {
          if (!next[item.id]) continue;
          next[item.id] = next[item.id].filter((entry) => entry.name !== name);
        }
        return next;
      });
      setConnections((current) =>
        current.map((item) => {
          if (!sharedIds.has(item.id)) return item;
          const nextAliases = item.bucketAliases
            ? Object.fromEntries(Object.entries(item.bucketAliases).filter(([k]) => k !== name))
            : undefined;
          const nextUrls = item.publicBaseUrls
            ? Object.fromEntries(Object.entries(item.publicBaseUrls).filter(([k]) => k !== name))
            : undefined;
          return {
            ...item,
            bucketAliases: nextAliases,
            publicBaseUrls: nextUrls,
          };
        }),
      );
      if (activeSharesAccount) {
        setBuckets((current) => current.filter((item) => item.name !== name));
        if (bucket === name) openOverview();
      }
      bumpCredentialsRevision();
      notify(t("已删除存储桶 {name}", { name }), "success");
      setPendingBucketDelete(null);
      setBucketDeleteInput("");
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setBucketDeleting(false);
    }
  }

  async function openBucketEntry(connection: ConnectionInfo, name: string) {
    if (connection.id !== activeConnectionId) {
      setView("objects");
      try {
        await activateConnection(connection, true, name);
      } catch (cause) {
        notify(messageOf(cause), "error");
      }
      return;
    }
    changeBucket(name);
  }

  async function handleConnectionSaved(connection: ConnectionInfo) {
    setConnectionOpen(false);
    setEditingConnection(null);
    // Immediately clear stale errors/fix modals for this connection so the UI
    // never keeps showing pre-fix warnings while refreshing.
    clearIssue(connection.id);
    setFixTarget((current) => (current?.id === connection.id ? null : current));
    setConnectionHealth((current) => ({ ...current, [connection.id]: "testing" }));
    try {
      try {
        const prefs = await api.preferences();
        setPreferences(prefs.preferences);
      } catch {
        // Preferences are optional for boot; defaults are safe.
      }

      const result = await api.connections();
      setConnections(result.connections);
      // Editing a connection can change its endpoint, so its bucket list is stale.
      setBucketsByConnection((current) => {
        const next = { ...current };
        delete next[connection.id];
        return next;
      });
      if (result.connections.length === 1 || connection.id === activeConnectionId) {
        await activateConnection(connection);
      } else {
        setExpandedConnections((current) => new Set(current).add(connection.id));
        try {
          const fresh = connection.bucket
            ? { buckets: [{ name: connection.bucket }] }
            : await api.buckets(connection.id);
          setBucketsByConnection((current) => ({
            ...current,
            [connection.id]: fresh.buckets,
          }));
          setConnectionHealth((current) => ({ ...current, [connection.id]: "ok" }));
          clearIssue(connection.id);
        } catch (cause) {
          setConnectionHealth((current) => ({ ...current, [connection.id]: "error" }));
          setConnectionIssues((current) => ({
            ...current,
            [connection.id]: issueFrom(cause),
          }));
        }
      }
      bumpCredentialsRevision();
    } catch (cause) {
      notify(messageOf(cause), "error");
    }
  }

  async function testConnection(connection: ConnectionInfo) {
    setConnectionHealth((current) => ({ ...current, [connection.id]: "testing" }));
    try {
      const result = await api.testConnection(connection.id);
      setConnectionHealth((current) => ({ ...current, [connection.id]: "ok" }));
      clearIssue(connection.id);
      setFixTarget((current) => (current?.id === connection.id ? null : current));
      notify(t("连接正常 · {count} 个桶", { count: result.buckets.length }), "success");
    } catch (cause) {
      setConnectionHealth((current) => ({ ...current, [connection.id]: "error" }));
      setConnectionIssues((current) => ({
        ...current,
        [connection.id]: issueFrom(cause),
      }));
      notify(messageOf(cause), "error");
    }
  }

  async function confirmConnectionDelete() {
    if (!pendingConnectionDelete) return;
    const target = pendingConnectionDelete;
    const startedAt = performance.now();
    setConnectionDeleting(true);
    try {
      await api.deleteConnection(target.id);
      try {
        const prefs = await api.preferences();
        setPreferences(prefs.preferences);
      } catch {
        // Preferences are optional for boot; defaults are safe.
      }

      const result = await api.connections();
      setConnections(result.connections);
      setConnectionHealth((current) => {
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      await holdDeleteIndicator(startedAt);
      setPendingConnectionDelete(null);
      setBucketsByConnection((current) => {
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      setExpandedConnections((current) => {
        const next = new Set(current);
        next.delete(target.id);
        return next;
      });

      if (target.id === activeConnectionId) {
        const next = result.connections[0];
        if (next) {
          await activateConnection(next);
        } else {
          setActiveConnection("");
          setActiveConnectionId("");
          setBuckets([]);
          setBucket("");
          setListing(null);
          setSelected(new Set());
        }
      }
      bumpCredentialsRevision();
      notify(t("已删除连接 {name}", { name: target.name }), "success");
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setConnectionDeleting(false);
    }
  }

  function cancelActivation() {
    activation.current++;
    setSuppressLocationSave(false);
  }

  return {
    cancelActivation,
    connections,
    setConnections,
    connectionOpen,
    setConnectionOpen,
    editingConnection,
    setEditingConnection,
    pendingConnectionDelete,
    lastPendingConnectionDelete,
    setPendingConnectionDelete,
    connectionDeleting,
    expandedConnections,
    setExpandedConnections,
    bucketsByConnection,
    setBucketsByConnection,
    connectionHealth,
    setConnectionHealth,
    connectionIssues,
    setConnectionIssues,
    fixTarget,
    setFixTarget,
    fixMode,
    openFix,
    applyBucketPin,
    loadingBuckets,
    bucketCreateFor,
    setBucketCreateFor,
    pendingBucketDelete,
    setPendingBucketDelete,
    bucketDeleteInput,
    setBucketDeleteInput,
    bucketDeleting,
    suppressLocationSave,
    activateConnection,
    openOverview,
    changeBucket,
    changeConnection,
    loadConnectionBuckets,
    retryConnection,
    toggleConnectionGroup,
    handleBucketCreated,
    confirmBucketDelete,
    openBucketEntry,
    handleConnectionSaved,
    testConnection,
    confirmConnectionDelete,
    credentialsRevision,
    bumpCredentialsRevision,
  };
}

export type UseConnectionsApi = ReturnType<typeof useConnections>;
