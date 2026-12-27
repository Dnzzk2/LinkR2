import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { inspectLinkSelection, planPromotion, type PromotionAction } from "@/lib/localPromotionPlan";
import { receiptChecks } from "@/lib/localReceiptChecks";
import { reportPromotion } from "@/lib/localPromotion";
import { notify } from "@/lib/notify";
import { resolvePublicBaseUrl } from "@/lib/paths";
import type {
  BucketInfo,
  ConnectionInfo,
  LocalFileEntry,
} from "@/types";

type LocalSpacePromoteOptions = {
  spaceId: string;
  activeConnectionId: string;
  connections: ConnectionInfo[];
  bucketsByConnection: Record<string, BucketInfo[]>;
  fileByPath: ReadonlyMap<string, LocalFileEntry>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  reload: (silent?: boolean) => Promise<void>;
  setSelected: (selected: Set<string>) => void;
  setPreviewIndex: (index: number | null) => void;
  onRemoteMutated: () => void;
};

/**
 * Local -> R2 promotion flow: picking a target, uploading before generating
 * links, reusing existing receipts, and optional local-trash cleanup.
 */
export function useLocalSpacePromote({
  spaceId,
  activeConnectionId,
  connections,
  bucketsByConnection,
  fileByPath,
  busy,
  setBusy,
  reload,
  setSelected,
  setPreviewIndex,
  onRemoteMutated,
}: LocalSpacePromoteOptions) {
  const { t } = useI18n();
  const [promotePaths, setPromotePaths] = useState<string[] | null>(null);
  const [promoteMode, setPromoteMode] = useState<"upload" | "link">("upload");
  const [promoteConnId, setPromoteConnId] = useState("");
  const [promoteBucket, setPromoteBucket] = useState("");
  const [promoteDir, setPromoteDir] = useState("");
  const submitting = useRef(false);
  const [versions, setVersions] = useState<Record<string, string>>({});
  // Freeze reuse intent. A receipt disappearing while the dialog is open
  // must fail verification, never turn into a new upload.
  const [reuseIds, setReuseIds] = useState<Record<string, string>>({});
  const [promoteAction, setPromoteAction] = useState<PromotionAction>("original");
  const plan = useMemo(() => planPromotion(promotePaths ?? [], fileByPath, {
    action: promoteAction, versions,
  }), [promotePaths, fileByPath, promoteAction, versions]);
  const currentSpace = useRef(spaceId);
  useEffect(() => {
    currentSpace.current = spaceId;
    return () => { currentSpace.current = ""; };
  }, [spaceId]);
  const quickUploadDefaultRef = useRef<{
    connectionId?: string;
    bucket?: string;
    directory?: string;
  } | null>(null);

  useEffect(() => {
    void api
      .getQuickUploadConfig()
      .then((res) => {
        quickUploadDefaultRef.current = {
          connectionId: res.config.connectionId || undefined,
          bucket: res.config.bucket || undefined,
          directory: res.config.prefix || undefined,
        };
      })
      .catch(() => {
        // Optional hint only.
      });
  }, []);

  const openPromoteDialog = useCallback(
    (paths: string[], mode: "upload" | "link" = "upload", checked = fileByPath) => {
      if (paths.length === 0) return;
      const quick = quickUploadDefaultRef.current;
      let connectionId = "";
      let defaultBucket = "";
      let defaultDir = "";

      if (mode === "link" && quick?.connectionId && quick?.bucket) {
        const quickConn = connections.find((c) => c.id === quick.connectionId);
        const quickBuckets = quickConn ? bucketsByConnection[quickConn.id] ?? [] : [];
        if (quickConn && quickBuckets.some((b) => b.name === quick.bucket)) {
          connectionId = quickConn.id;
          defaultBucket = quick.bucket;
          defaultDir = quick.directory?.trim() ?? "";
        }
      }

      if (!connectionId) {
        const defaultConn =
          connections.find((c) => c.id === activeConnectionId) ?? connections[0] ?? null;
        connectionId = defaultConn?.id ?? "";
        const bucketList = connectionId ? bucketsByConnection[connectionId] ?? [] : [];
        const publicBucket =
          mode === "link" && defaultConn
            ? bucketList.find((b) => Boolean(resolvePublicBaseUrl(defaultConn, b.name)))?.name
            : undefined;
        defaultBucket = publicBucket || defaultConn?.bucket || bucketList[0]?.name || "";
      }

      setPromoteMode(mode);
      setPromoteConnId(connectionId);
      setPromoteBucket(defaultBucket);
      setPromoteDir(defaultDir);
      setPromoteAction("original");
      setVersions(Object.fromEntries(paths.map(path => [path, checked.get(path)?.version ?? ""])));
      setReuseIds(mode === "link" ? Object.fromEntries(paths.flatMap(path => {
        const receipt = checked.get(path)?.uploads[0];
        return receipt ? [[path, receipt.uploadId ?? ""]] : [];
      })) : {});
      setPromotePaths(paths);
    },
    [activeConnectionId, bucketsByConnection, connections, fileByPath],
  );

  const handleCopyCloudLink = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0 || busy || submitting.current) return;
      const selection = planPromotion(paths, fileByPath);
      if (!selection.valid) {
        openPromoteDialog(selection.paths, "link");
        return;
      }
      submitting.current = true;
      setBusy(true);
      try {
        const checked = await inspectLinkSelection(selection, fileByPath, async (pending) =>
          (await api.inspectLocal(spaceId, pending)).files,
        );
        if (currentSpace.current !== spaceId) return;
        if (selection.paths.some(path => !checked.get(path)?.uploads.length)) {
          openPromoteDialog(selection.paths, "link", checked);
          return;
        }
        const res = await api.promoteLocalFiles({
          spaceId,
          relativePaths: selection.paths,
          expectedVersions: selection.versions,
          expectedUploadIds: Object.fromEntries(selection.paths.map(path => [path, checked.get(path)?.uploads[0]?.uploadId ?? ""])),
          reuseExistingLink: true,
          copyClipboard: true,
        });
        await reportPromotion(res, true, t);
        if (res.errors.length) {
          for (const error of res.errors) {
            const receipt = checked.get(error.path)?.uploads[0];
            if (receipt) receiptChecks.invalidate(receipt);
          }
          void reload(true);
        }
      } catch (cause) {
        notify(messageOf(cause), "error");
      } finally {
        submitting.current = false;
        setBusy(false);
      }
    },
    [busy, fileByPath, openPromoteDialog, reload, setBusy, spaceId, t],
  );

  const confirmPromote = async () => {
    if (!promotePaths || !plan.valid || busy || submitting.current) return;
    if (!promoteConnId || !promoteBucket) {
      notify(t("请先选择目标连接与存储桶。"), "error");
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      const target = {
        connectionId: promoteConnId,
        bucket: promoteBucket,
        directory: promoteDir.trim(),
      };

      const reusePaths = Object.keys(reuseIds);
      const res = await api.promoteLocalFiles({
        spaceId,
        relativePaths: plan.paths,
        target,
        expectedVersions: plan.versions,
        trashLocalAfter: promoteMode === "upload" && promoteAction === "archive",
        publishWebp: promoteMode === "upload" && promoteAction === "webp",
        reusePaths,
        expectedUploadIds: reuseIds,
        copyClipboard: promoteMode === "link",
      });
      await reportPromotion(res, promoteMode === "link", t);
      setPromotePaths(null);
      setSelected(new Set([...res.errors, ...res.warnings].map((error) => error.path)));
      if (res.items.some((item) => !item.reusedExisting)) onRemoteMutated();
      if (res.items.some((item) => item.trashedLocal)) {
        setPreviewIndex(null);
      }
      void reload(true);
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const promoteConn = useMemo(
    () => connections.find((connection) => connection.id === promoteConnId) ?? null,
    [connections, promoteConnId],
  );
  const promoteBuckets = promoteConn?.bucket
    ? [{ name: promoteConn.bucket }]
    : bucketsByConnection[promoteConnId] ?? [];
  const promoteSelectedPublicUrl = useMemo(
    () => resolvePublicBaseUrl(promoteConn, promoteBucket),
    [promoteConn, promoteBucket],
  );
  const promoteLinkStats = useMemo(() => {
    if (!promotePaths) return { total: 0, reused: 0, toUpload: 0 };
    const reused = Object.keys(reuseIds).length;
    return {
      total: promotePaths.length,
      reused,
      toUpload: promotePaths.length - reused,
    };
  }, [reuseIds, promotePaths]);

  return {
    promotePaths,
    setPromotePaths,
    promoteMode,
    promoteConnId,
    setPromoteConnId,
    promoteBucket,
    setPromoteBucket,
    promoteDir,
    setPromoteDir,
    promoteAction,
    setPromoteAction,
    promotePlan: plan,
    promoteBuckets,
    promoteConn,
    promoteSelectedPublicUrl,
    promoteLinkStats,
    openPromoteDialog,
    handleCopyCloudLink,
    confirmPromote,
  };
}
