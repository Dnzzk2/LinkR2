import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";

import type { RoutingStrategy } from "@/components/UsageCenter";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import { combineAccountUsage } from "@/lib/usage";
import type {
  AppView,
  ConnectionHealth,
  ConnectionInfo,
  Usage,
} from "@/types";

type UsageInput = {
  connections: ConnectionInfo[];
  activeConnectionId: string;
  bucket: string;
  connectionHealth: Record<string, ConnectionHealth>;
  setConnections: (connections: ConnectionInfo[]) => void;
  setUsageSettings: Dispatch<SetStateAction<ConnectionInfo | null>>;
  view: AppView;
  t: Translate;
};

/**
 * Account-level usage: Cloudflare Analytics when a token exists, otherwise the
 * local bucket scan + operation ledger. Also owns upload routing (manual vs
 * headroom-first) because routing needs the same numbers.
 */
export function useUsage({
  connections,
  activeConnectionId,
  bucket,
  connectionHealth,
  setConnections,
  setUsageSettings,
  view,
  t,
}: UsageInput) {
  const [usageByConnection, setUsageByConnection] = useState<Record<string, Usage>>({});
  const [usageErrors, setUsageErrors] = useState<Record<string, string>>({});
  const [usageLoading, setUsageLoading] = useState(false);
  const [routingStrategy, setRoutingStrategy] = useState<RoutingStrategy>(() =>
    localStorage.getItem("linkr2:routing") === "headroom" ? "headroom" : "manual",
  );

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
    [activeConnectionId, bucket, t],
  );

  const syncAllUsage = useCallback(
    async (force = false) => {
      if (connections.length === 0) return;
      setUsageLoading(true);
      setUsageErrors({});
      const results = await Promise.all(
        connections.map(async (connection) => {
          try {
            return {
              id: connection.id,
              usage: await syncConnectionUsage(connection, force),
              error: null,
            };
          } catch (cause) {
            return { id: connection.id, usage: null, error: messageOf(cause) };
          }
        }),
      );

      const nextUsages: Record<string, Usage> = {};
      const nextErrors: Record<string, string> = {};
      for (const result of results) {
        if (result.usage) nextUsages[result.id] = result.usage;
        if (result.error) nextErrors[result.id] = result.error;
      }
      setUsageByConnection(nextUsages);
      setUsageErrors(nextErrors);
      setUsageLoading(false);
      return nextUsages;
    },
    [connections, syncConnectionUsage],
  );


  useEffect(() => {
    localStorage.setItem("linkr2:routing", routingStrategy);
  }, [routingStrategy]);

  useEffect(() => {
    if (view === "usage" && connections.length > 0) {
      void syncAllUsage();
    }
    // Only re-run when entering the panel or the connection set changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, connections.length]);

  useEffect(() => {
    localStorage.setItem("linkr2:routing", routingStrategy);
  }, [routingStrategy]);

  useEffect(() => {
    if (view === "usage" && connections.length > 0) {
      void syncAllUsage();
    }
    // Only re-run when entering the panel or the connection set changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, connections.length]);

  const chooseUploadTarget = useCallback(
    async (
      totalBytes: number,
    ): Promise<{ connection: ConnectionInfo; bucket: string } | null> => {
      const active = connections.find((item) => item.id === activeConnectionId) ?? null;

      if (routingStrategy === "manual" || connections.length < 2) {
        const targetBucket = active?.bucket || bucket;
        return active && targetBucket ? { connection: active, bucket: targetBucket } : null;
      }

      let usages = usageByConnection;
      if (Object.keys(usages).length === 0) {
        usages = (await syncAllUsage()) ?? {};
      }

      const groups = new Map<string, ConnectionInfo[]>();
      for (const connection of connections) {
        const group = groups.get(connection.accountKey) ?? [];
        group.push(connection);
        groups.set(connection.accountKey, group);
      }

      const candidates: Array<{
        connection: ConnectionInfo;
        bucket: string;
        worst: number;
      }> = [];

      for (const group of groups.values()) {
        const usage = combineAccountUsage(
          group,
          usages,
          activeConnectionId,
          bucket,
        );
        if (!usage) continue;

        const targetConnection =
          group.find(
            (connection) =>
              connection.id === activeConnectionId &&
              (connection.bucket || bucket) &&
              connectionHealth[connection.id] !== "error",
          ) ??
          group.find(
            (connection) =>
              connection.bucket && connectionHealth[connection.id] !== "error",
          ) ??
          group.find((connection) => connection.bucket);
        if (!targetConnection) continue;

        const targetBucket =
          targetConnection.bucket ||
          (targetConnection.id === activeConnectionId ? bucket : "");
        if (!targetBucket) continue;

        const quota = targetConnection.quota;
        const storageLimit = quota.storageGB * 1_000_000_000;
        if (storageLimit > 0 && usage.storageBytes + totalBytes > storageLimit) {
          continue;
        }
        if (quota.classA > 0 && usage.classA !== null && usage.classA >= quota.classA) {
          continue;
        }
        if (quota.classB > 0 && usage.classB !== null && usage.classB >= quota.classB) {
          continue;
        }

        const ratios = [
          storageLimit > 0 ? (usage.storageBytes / storageLimit) * 100 : 0,
          quota.classA > 0 && usage.classA !== null
            ? (usage.classA / quota.classA) * 100
            : 0,
          quota.classB > 0 && usage.classB !== null
            ? (usage.classB / quota.classB) * 100
            : 0,
        ];
        candidates.push({
          connection: targetConnection,
          bucket: targetBucket,
          worst: Math.max(...ratios),
        });
      }

      candidates.sort((left, right) => left.worst - right.worst);
      const target = candidates[0];
      return target ? { connection: target.connection, bucket: target.bucket } : null;
    },
    [
      activeConnectionId,
      bucket,
      connectionHealth,
      connections,
      routingStrategy,
      syncAllUsage,
      usageByConnection,
    ],
  );

  function handleUsageSaved(connection: ConnectionInfo) {
    void (async () => {
      try {
        const result = await api.connections();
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
        const syncTarget =
          accountConnections.find((item) => item.id === updated.id && item.bucket) ??
          accountConnections.find((item) => item.bucket) ??
          updated;
        setUsageByConnection((current) => {
          const next = { ...current };
          for (const id of accountIds) delete next[id];
          return next;
        });

        const usage = await syncConnectionUsage(syncTarget, true);
        setUsageByConnection((current) => {
          const next = { ...current };
          for (const id of accountIds) next[id] = usage;
          return next;
        });
        setUsageErrors((current) => {
          const next = { ...current };
          for (const id of accountIds) delete next[id];
          return next;
        });
      } catch (cause) {
        notify(messageOf(cause), "error");
      }
    })();
  }

  const resetUsage = useCallback(() => {
    setUsageByConnection({});
    setUsageErrors({});
    setUsageLoading(false);
  }, []);

  return {
    resetUsage,
    usageByConnection,
    usageErrors,
    usageLoading,
    routingStrategy,
    setRoutingStrategy,
    syncConnectionUsage,
    syncAllUsage,
    chooseUploadTarget,
    handleUsageSaved,
  };
}

export type UseUsageApi = ReturnType<typeof useUsage>;
