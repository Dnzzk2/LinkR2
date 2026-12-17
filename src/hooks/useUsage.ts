import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";

import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { notify } from "@/lib/notify";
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

  const syncAllUsage = useCallback(
    async (force = false) => {
      if (connections.length === 0) return;
      setUsageLoading(true);
      setUsageErrors({});
      try {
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
        return nextUsages;
      } finally {
        setUsageLoading(false);
      }
    },
    [connections, syncConnectionUsage],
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
    if (connections.length > 0 && (view === "usage" || Object.keys(usageByConnection).length === 0)) {
      void syncAllUsage();
    }
    // Sync once on initial connection load (cached) and whenever entering Usage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, connections.length]);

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
        onCredentialsUpdated?.();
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
    syncConnectionUsage,
    syncAllUsage,
    chooseUploadTarget,
    validateUploadTarget,
    handleUsageSaved,
  };
}

export type UseUsageApi = ReturnType<typeof useUsage>;
