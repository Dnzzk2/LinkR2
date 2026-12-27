import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { api } from "@/lib/api";
import { publishBucketUsage } from "@/lib/bucketUsageCache";
import { messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import { usageScope } from "@/lib/usage";
import {
  migrateHeadroomRouting,
  selectManualTargetForConnections,
  type RawTargetChoice,
  type UploadTargetChoice,
} from "@/lib/uploadRouting";
import type {
  AppView,
  ConnectionInfo,
  UploadReservationClaim,
  Usage,
} from "@/types";

function localizeTargetChoice(choice: RawTargetChoice, t: Translate): UploadTargetChoice {
  if (choice.ok) {
    return {
      ok: true,
      connection: choice.connection,
      bucket: choice.bucket,
      reason: t("手动指定当前连接与存储桶。"),
    };
  }
  switch (choice.code) {
    case "no-connection":
      return { ok: false, reason: t("没有可用的连接。") };
    case "no-bucket":
      return { ok: false, reason: t("没有可用的上传目标：请先为连接设置 Bucket。") };
  }
}

type UsageInput = {
  connections: ConnectionInfo[];
  activeConnectionId: string;
  bucket: string;
  setConnections: (connections: ConnectionInfo[]) => void;
  setUsageSettings: Dispatch<SetStateAction<ConnectionInfo | null>>;
  view: AppView;
  t: Translate;
  onCredentialsUpdated?: () => void;
};

/**
 * Account-level usage: Cloudflare Analytics when a token exists, otherwise the
 * local bucket scan + operation ledger. Upload targets are always chosen
 * manually from the active connection and bucket.
 */
export function useUsage({
  connections,
  activeConnectionId,
  bucket,
  setConnections,
  setUsageSettings,
  view,
  t,
  onCredentialsUpdated,
}: UsageInput) {
  const [usageByConnection, setUsageByConnection] = useState<Record<string, Usage>>({});
  const [usageErrors, setUsageErrors] = useState<Record<string, string>>({});
  const [usageLoading, setUsageLoading] = useState(false);
  const syncGeneration = useRef(0);
  const refreshedThrough = useRef(0);
  const settingsGeneration = useRef(0);
  const dialogRequest = useRef(0);
  const duringBatch = useRef<Map<string, Usage> | null>(null);

  const syncConnectionUsage = useCallback(
    async (connection: ConnectionInfo, force = false) => {
      // Quotas and Analytics are account-level; a bucket is only needed for the
      // local storage scan. The server reports storage as unknown without one,
      // so there is nothing to block here.
      const targetBucket =
        connection.bucket || (connection.id === activeConnectionId ? bucket : "");
      const result = await api.usage(connection.id, targetBucket, force);
      return result.usage;
    },
    [activeConnectionId, bucket],
  );

  const syncSettingsUsage = useCallback(
    async (connection: ConnectionInfo, force = false) => {
      const generation = syncGeneration.current;
      const request = ++dialogRequest.current;
      const snapshot = await syncConnectionUsage(connection, force);
      if (generation !== syncGeneration.current || request !== dialogRequest.current) return;

      const scope = (item: ConnectionInfo) => usageScope(item, snapshot.source === "cloudflare", activeConnectionId, bucket);
      const target = scope(connection);
      const ids = connections.filter(item => scope(item) === target).map(item => item.id);
      publishBucketUsage(new Set(ids), connection.bucket || (connection.id === activeConnectionId ? bucket : ""), snapshot, force);
      // A slower "sync all" must not replace a newer period from the dialog.
      for (const id of ids) duringBatch.current?.set(id, snapshot);
      setUsageByConnection(current => {
        const next = { ...current };
        for (const id of ids) next[id] = snapshot;
        return next;
      });
      setUsageErrors(current => {
        if (!ids.some(id => current[id])) return current;
        const next = { ...current };
        for (const id of ids) delete next[id];
        return next;
      });
    },
    [connections, activeConnectionId, bucket, syncConnectionUsage],
  );

  const syncAllUsage = useCallback(
    async (force = false) => {
      if (connections.length === 0) return;
      const generation = ++syncGeneration.current;
      const overrides = new Map<string, Usage>();
      duringBatch.current = overrides;
      setUsageLoading(true);
      // Replace the previous snapshot and its errors together when the batch settles.
      try {
        const analytics = new Set(connections.filter((c) => c.hasAnalyticsToken).map((c) => c.accountKey));
        const pending = new Map<string, Promise<Usage>>();
        const results = await Promise.all(
          connections.map(async (connection) => {
            try {
              // An Analytics response covers the account. Local scans cover
              // only one bucket, even when they share the operation ledger.
              const scope = usageScope(connection, analytics.has(connection.accountKey), activeConnectionId, bucket);
              const request = pending.get(scope) ?? syncConnectionUsage(connection, force);
              pending.set(scope, request);
              return {
                id: connection.id,
                usage: await request,
                error: null,
              };
            } catch (cause) {
              return { id: connection.id, usage: null, error: messageOf(cause) };
            }
          }),
        );

        if (syncGeneration.current !== generation) return;
        const nextUsages: Record<string, Usage> = {};
        const nextErrors: Record<string, string> = {};
        for (const result of results) {
          const snapshot = overrides.get(result.id) ?? result.usage;
          if (snapshot) nextUsages[result.id] = snapshot;
          else if (result.error) nextErrors[result.id] = result.error;
        }
        setUsageByConnection(nextUsages);
        setUsageErrors(nextErrors);
        const scopes = new Map<Usage, { ids: Set<string>; bucket: string }>();
        for (const connection of connections) {
          const snapshot = nextUsages[connection.id];
          if (!snapshot) continue;
          const scope = scopes.get(snapshot) ?? {
            ids: new Set<string>(),
            bucket: connection.bucket || (connection.id === activeConnectionId ? bucket : ""),
          };
          scope.ids.add(connection.id);
          scopes.set(snapshot, scope);
        }
        for (const [snapshot, scope] of scopes) publishBucketUsage(scope.ids, scope.bucket, snapshot, force);
        return nextUsages;
      } finally {
        if (duringBatch.current === overrides) duringBatch.current = null;
        if (syncGeneration.current === generation) setUsageLoading(false);
      }
    },
    [activeConnectionId, bucket, connections, syncConnectionUsage],
  );


  useEffect(() => {
    const migration = migrateHeadroomRouting(
      typeof localStorage === "undefined" ? null : localStorage,
    );
    if (migration.explain) {
      notify(
        t(
          "已切换为手动选择上传目标。上传始终使用当前连接与存储桶，不再按余量自动切换账号。",
        ),
        "info",
      );
    }
  }, [t]);

  useEffect(() => {
    if (view !== "local" && connections.length > 0 && (view === "usage" || Object.keys(usageByConnection).length === 0)) {
      void syncAllUsage();
    }
    // Restoring a local directory should not start storage scans. Sync on
    // the first cloud view (cached) and whenever entering Usage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, connections.length]);

  // Keep an open window in the correct period, including after sleep. Only
  // refresh once a boundary is crossed. Background polling would incur LISTs.
  useEffect(() => {
    const ends = Object.values(usageByConnection)
      .map((value) => Date.parse(value.periodEnd ?? ""))
      .filter(end => Number.isFinite(end) && end > refreshedThrough.current);
    if (!ends.length || !connections.length || usageLoading) return;
    const boundary = Math.min(...ends);
    let timer: number;
    function schedule() {
      window.clearTimeout(timer);
      const remaining = boundary - Date.now();
      if (remaining <= 0) {
        if (!document.hidden && boundary > refreshedThrough.current) {
          // A stale response or a clock skew must not create a LIST loop.
          refreshedThrough.current = Date.now();
          void syncAllUsage();
        }
        return;
      }
      timer = window.setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    }
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [usageByConnection, usageLoading, connections.length, syncAllUsage]);

  const chooseUploadTarget = useCallback(
    async (
      _totalBytes: number,
      _claimsFor?: (target: {
        connectionId: string;
        bucket: string;
      }) => UploadReservationClaim[],
    ): Promise<UploadTargetChoice> => {
      return localizeTargetChoice(
        selectManualTargetForConnections(connections, activeConnectionId, bucket),
        t,
      );
    },
    [activeConnectionId, bucket, connections, t],
  );

  // Re-run the same read-only Rust evaluation right before writes, so a
  // preview that aged out cannot start an upload the quota would reject.
  const validateUploadTarget = useCallback(
    async (
      connectionId: string,
      targetBucket: string,
      totalBytes: number,
      claims: UploadReservationClaim[] = [],
    ): Promise<{ allowed: boolean; reason?: string | null }> => {
      try {
        const preview = await api.previewUpload(
          connectionId,
          targetBucket,
          totalBytes,
          claims,
        );
        return { allowed: preview.allowed, reason: preview.reason };
      } catch (cause) {
        return { allowed: false, reason: messageOf(cause) };
      }
    },
    [],
  );

  function handleUsageSaved(connection: ConnectionInfo) {
    const generation = ++settingsGeneration.current;
    void (async () => {
      try {
        const result = await api.connections();
        if (settingsGeneration.current !== generation) return;
        syncGeneration.current++;
        setUsageLoading(false);
        setConnections(result.connections);
        const updated =
          result.connections.find((item) => item.id === connection.id) ?? connection;
        setUsageSettings((current) =>
          current?.id === connection.id ? updated : current,
        );

        const accountConnections = result.connections.filter(
          (item) => item.accountKey === updated.accountKey,
        );
        const accountIds = new Set(accountConnections.map((item) => item.id));
        setUsageByConnection((current) => {
          const next = { ...current };
          for (const id of accountIds) delete next[id];
          return next;
        });

        // App invalidates the bucket caches and forces one fresh sync for
        // each scope when credentialsRevision changes.
        setUsageErrors((current) => {
          const next = { ...current };
          for (const id of accountIds) delete next[id];
          return next;
        });
        if (onCredentialsUpdated) onCredentialsUpdated();
        else void syncAllUsage(true);
      } catch (cause) {
        if (settingsGeneration.current === generation) {
          notify(messageOf(cause), "error");
        }
      }
    })();
  }

  const resetUsage = useCallback(() => {
    duringBatch.current = null;
    settingsGeneration.current++;
    syncGeneration.current++;
    setUsageByConnection({});
    setUsageErrors({});
    setUsageLoading(false);
  }, []);

  return {
    resetUsage,
    usageByConnection,
    usageErrors,
    usageLoading,
    syncSettingsUsage,
    syncAllUsage,
    chooseUploadTarget,
    validateUploadTarget,
    handleUsageSaved,
  };
}

export type UseUsageApi = ReturnType<typeof useUsage>;
