import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";

import { logActivity } from "@/lib/activity";
import { api } from "@/lib/api";
import { collectDroppedEntries, type FsEntry, type UploadCandidate } from "@/lib/droppedEntries";
import {
  classifyUploadFailure,
  groupUploadFailures,
  isUploadRectVisible,
  isUploadTaskVisible,
  sanitizeErrorDetail,
  uploadBatchToastId,
  uploadProgressToastId,
  uploadTaskToastId,
  type UploadFailureGroup,
} from "@/lib/errorFeedback";
import { errorCodeOf, messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { folderAncestors } from "@/lib/paths";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import {
  dismissNotification,
  notify,
  notifyDesktop,
  notifyStructured,
} from "@/lib/notify";
import {
  UploadConflictError,
  inspectUploadConflicts,
  planUpload,
  plannedUploadBytes,
  type ObjectPageQuery,
  type UploadConflictPolicy,
  type UploadConflictInspection,
} from "@/lib/uploadConflicts";
import {
  countResumable,
  isMultipartFile,
  savedUploadState,
  uploadFile,
} from "@/lib/upload";
import {
  buildUploadQuotaBlockedNotice,
  buildUploadRoutePlan,
  resolveRouteConfirmation,
  type UploadRoutePlan,
  type UploadTargetChoice,
} from "@/lib/uploadRouting";
import { useLastValue } from "@/hooks/useLastValue";
import type {
  ConnectionInfo,
  Listing,
  UploadItem,
  UploadReservationClaim,
} from "@/types";

export type { UploadConflictPolicy } from "@/lib/uploadConflicts";

export type PendingUpload = {
  candidates: UploadCandidate[];
  emptyDirs: string[];
  target: { connection: ConnectionInfo; bucket: string };
  targetPrefix: string;
  existing: Map<string, Set<string>>;
  /** Unique paths that exist remotely or repeat in this batch. */
  conflicts: string[];
  remoteConflicts?: string[];
  duplicatePaths?: string[];
};

export type PendingUploadRoute = UploadRoutePlan & {
  candidates: UploadCandidate[];
  emptyDirs: string[];
};

type UploadInput = {
  activeConnectionId: string;
  bucket: string;
  prefix: string;
  listing: Listing | null;
  connections: ConnectionInfo[];
  canDrop?: boolean;
  /** Whether the upload list at the current location is on screen. */
  uploadsVisible: boolean;
  /** Navigate to the original connection/bucket/prefix of a failed upload. */
  onRevealUpload?: (upload: UploadItem) => void;
  /** Open the account usage center from a quota-blocked upload notice. */
  onOpenUsage?: () => void;
  chooseUploadTarget: (
    totalBytes: number,
    claimsFor?: (target: {
      connectionId: string;
      bucket: string;
    }) => UploadReservationClaim[],
  ) => Promise<UploadTargetChoice>;
  validateUploadTarget: (
    connectionId: string,
    bucket: string,
    totalBytes: number,
    claims?: UploadReservationClaim[],
  ) => Promise<{ allowed: boolean; reason?: string | null }>;
  refresh: () => void;
  t: Translate;
};

function hasDraggedFiles(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types ?? []).includes("Files");
}

function formatRetryClock(epochMs: number): string {
  const date = new Date(epochMs);
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

/**
 * Upload queue: single PUT and 8 MiB multipart with retry/resume, conflict
 * resolution before the batch starts, ZIP import, and drag-and-drop of file or
 * directory trees. Bytes go straight from the browser to R2.
 */
export function useUploads({
  activeConnectionId,
  bucket,
  prefix,
  listing,
  connections,
  canDrop = true,
  uploadsVisible,
  onRevealUpload,
  chooseUploadTarget,
  validateUploadTarget,
  onOpenUsage,
  refresh,
  t,
}: UploadInput) {
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(null);
  const lastPendingUpload = useLastValue(pendingUpload);
  const [pendingRoute, setPendingRoute] = useState<PendingUploadRoute | null>(null);
  const lastPendingRoute = useLastValue(pendingRoute);
  const [resumableCount, setResumableCount] = useState(() => countResumable());
  const [dragging, setDragging] = useState(false);
  const [visibleUploadIds, setVisibleUploadIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [feedbackRevision, setFeedbackRevision] = useState(0);

  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const controllers = useRef<Map<string, AbortController>>(new Map());
  const activeKeys = useRef<Set<string>>(new Set());
  // Bumped whenever the queue is reset (lock/logout). A running batch compares
  // against it so it stops instead of starting the next file with a new
  // controller after the queue was cleared.
  const uploadRuns = useRef(0);
  const uploadRefreshTimer = useRef<number | null>(null);
  const retryingIds = useRef<Set<string>>(new Set());
  const uploadsRef = useRef<UploadItem[]>([]);
  uploadsRef.current = uploads;
  const uploadsVisibleRef = useRef(uploadsVisible);
  uploadsVisibleRef.current = uploadsVisible;
  const visibleUploadIdsRef = useRef<ReadonlySet<string>>(visibleUploadIds);
  visibleUploadIdsRef.current = visibleUploadIds;
  const activeLocationRef = useRef({ connectionId: activeConnectionId, bucket, prefix });
  activeLocationRef.current = { connectionId: activeConnectionId, bucket, prefix };
  const onRevealUploadRef = useRef(onRevealUpload);
  onRevealUploadRef.current = onRevealUpload;
  type UploadToastRecord = {
    taskIds: string[];
    connectionId: string;
    bucket: string;
    prefix: string;
    kind: "task" | "batch";
  };
  const failureToasts = useRef<Map<string, UploadToastRecord>>(new Map());
  const failureNotified = useRef<Set<string>>(new Set());
  const activeBatches = useRef<Set<string>>(new Set());

  const scheduleUploadRefresh = useCallback(() => {
    if (uploadRefreshTimer.current !== null) {
      window.clearTimeout(uploadRefreshTimer.current);
    }
    uploadRefreshTimer.current = window.setTimeout(() => {
      uploadRefreshTimer.current = null;
      refresh();
    }, 400);
  }, [refresh]);

  const showUploadQuotaBlocked = useCallback(
    (
      connectionId: string,
      targetBucket: string,
      reason: string,
      noFilesWritten = true,
    ) => {
      const connection = connections.find((item) => item.id === connectionId) ?? null;
      const notice = buildUploadQuotaBlockedNotice(
        connection,
        connectionId,
        targetBucket,
        reason,
        noFilesWritten,
      );
      notifyStructured({
        id: `upload-quota-blocked:${connectionId}:${targetBucket}`,
        tone: "warning",
        title: t(notice.title),
        description: `${t(notice.fields[0].label)}：${notice.fields[0].value} · ${t(notice.fields[1].label)}：${notice.fields[1].value}`,
        details: {
          fields: notice.fields.map((field) => ({
            label: t(field.label),
            value: field.value,
          })),
        },
        action: onOpenUsage
          ? { label: t(notice.actionLabel), onClick: onOpenUsage }
          : undefined,
        duration: 15000,
      });
    },
    [connections, onOpenUsage, t],
  );

  const reportVisibleUploads = useCallback((ids: string[]) => {
    setVisibleUploadIds((current) => {
      if (
        current.size === ids.length &&
        ids.every((id) => current.has(id))
      ) {
        return current;
      }
      return new Set(ids);
    });
  }, []);

  useEffect(() => {
    if (uploadsVisible) return;
    setVisibleUploadIds((current) => (current.size === 0 ? current : new Set()));
  }, [uploadsVisible, activeConnectionId, bucket, prefix]);

  function currentlyVisibleUploadIds(): ReadonlySet<string> {
    const ids = new Set<string>();
    if (typeof document === "undefined") return ids;
    for (const element of document.querySelectorAll<HTMLElement>("[data-upload-id]")) {
      const id = element.getAttribute("data-upload-id");
      if (!id) continue;
      const scroller = element.closest<HTMLElement>(".app-scroll");
      if (!scroller) continue;
      if (
        isUploadRectVisible(
          element.getBoundingClientRect(),
          scroller.getBoundingClientRect(),
        )
      ) {
        ids.add(id);
      }
    }
    return ids;
  }

  function isTaskCurrentlyVisible(
    upload: UploadItem,
    domVisibleIds?: ReadonlySet<string>,
  ): boolean {
    if (!uploadsVisibleRef.current) return false;
    const location = activeLocationRef.current;
    if (isUploadTaskVisible(upload, location, visibleUploadIdsRef.current)) {
      return true;
    }
    return isUploadTaskVisible(
      upload,
      location,
      domVisibleIds ?? currentlyVisibleUploadIds(),
    );
  }

  useEffect(() => {
    if (!listing) return;
    setUploads((current) =>
      current.filter(
        (upload) =>
          !(
            upload.status === "done" &&
            upload.bucket === bucket &&
            upload.prefix === listing.prefix
          ),
      ),
    );
  }, [listing, bucket]);

  function dismissFailureToast(toastId: string) {
    failureToasts.current.delete(toastId);
    dismissNotification(toastId);
  }

  function uploadFailureCopy(upload: UploadItem) {
    const kind = classifyUploadFailure(upload.error);
    const retryable = Boolean(upload.file && upload.bucket && upload.connectionId);
    // Long names use the same middle-ellipsis component as the file grid; the
    // full destination path stays in the collapsed details disclosure.
    const longName = upload.name.length > 20;
    const middleName = longName
      ? createElement(MiddleTruncate, {
          text: upload.name,
          className: "min-w-0 flex-1",
        })
      : null;
    const nameTitle = longName
      ? createElement(
          "span",
          { className: "flex min-w-0 items-baseline gap-1" },
          createElement("span", { className: "shrink-0" }, t("未能上传")),
          middleName,
        )
      : t("未能上传 {name}", { name: upload.name });
    const nameWithReason = (reason: string) =>
      createElement(
        "span",
        { className: "flex min-w-0 flex-col gap-0.5" },
        longName
          ? createElement(MiddleTruncate, {
              text: upload.name,
              className: "w-full min-w-0",
            })
          : createElement(
              "span",
              { className: "min-w-0 truncate", title: upload.name },
              upload.name,
            ),
        createElement(
          "span",
          { className: "text-muted-foreground" },
          reason,
        ),
      );
    if (!retryable) {
      return {
        title: kind === "network" ? t("上传中断") : nameTitle,
        description:
          kind === "network"
            ? nameWithReason(t("请重新选择文件后上传。"))
            : t("请重新选择文件后上传。"),
      };
    }
    if (kind === "network") {
      return {
        title: t("上传中断"),
        description: nameWithReason(t("网络连接已断开")),
      };
    }
    return {
      title: nameTitle,
      description: t("请检查连接后重试。"),
    };
  }

  function revealUploadTask(upload: UploadItem, toastId?: string) {
    if (toastId) dismissFailureToast(toastId);
    onRevealUploadRef.current?.(upload);
  }

  function showUploadTaskFailure(upload: UploadItem, toastId: string) {
    if (isTaskCurrentlyVisible(upload)) {
      if (failureToasts.current.has(toastId)) dismissFailureToast(toastId);
      return;
    }

    const copy = uploadFailureCopy(upload);
    const retryable = Boolean(upload.file && upload.bucket && upload.connectionId);
    const canReveal = Boolean(
      upload.connectionId && upload.bucket && onRevealUploadRef.current,
    );
    const fields: Array<{ label: string; value: string }> = [];
    const target = [upload.bucket, upload.key].filter(Boolean).join("/");
    if (target) fields.push({ label: t("目标"), value: target });
    const detail = sanitizeErrorDetail(upload.error);
    if (detail) fields.push({ label: t("错误信息"), value: detail });
    const hasDetails = Boolean(upload.errorCode || fields.length > 0 || canReveal);

    failureNotified.current.add(upload.id);
    notifyStructured({
      id: toastId,
      tone: "error",
      title: copy.title,
      description: copy.description,
      action: retryable
        ? {
            label: t("重试"),
            pendingLabel: t("正在重试…"),
            onClick: () => retryUploadFromToast(upload.id, toastId),
          }
        : undefined,
      details: hasDetails
        ? {
            code: upload.errorCode,
            fields,
            action: canReveal
              ? {
                  label: t("回到上传列表"),
                  onClick: () => revealUploadTask(upload, toastId),
                }
              : undefined,
          }
        : undefined,
      duration: Number.POSITIVE_INFINITY,
      onDismiss: () => {
        failureToasts.current.delete(toastId);
      },
    });
    failureToasts.current.set(toastId, {
      taskIds: [upload.id],
      connectionId: upload.connectionId ?? "",
      bucket: upload.bucket ?? "",
      prefix: upload.prefix ?? "",
      kind: "task",
    });
  }

  function showUploadBatchFailure(group: UploadFailureGroup) {
    const first = group.failed[0];
    if (!first) return;
    const domVisible = currentlyVisibleUploadIds();
    if (group.failed.every((item) => isTaskCurrentlyVisible(item, domVisible))) {
      return;
    }

    const toastId = uploadBatchToastId(group.batchId);
    const canReveal = Boolean(onRevealUploadRef.current);
    for (const item of group.failed) failureNotified.current.add(item.id);
    notifyStructured({
      id: toastId,
      tone: "error",
      title: t("{total} 个文件中有 {failed} 个未上传", {
        total: group.total,
        failed: group.failed.length,
      }),
      description: t("失败文件保留在上传列表中，可逐项重试。"),
      action: canReveal
        ? {
            label: t("查看失败项"),
            variant: "quiet",
            onClick: () => revealUploadTask(first, toastId),
          }
        : undefined,
      duration: Number.POSITIVE_INFINITY,
      onDismiss: () => {
        failureToasts.current.delete(toastId);
      },
    });
    failureToasts.current.set(toastId, {
      taskIds: group.failed.map((item) => item.id),
      connectionId: first.connectionId ?? "",
      bucket: first.bucket ?? "",
      prefix: first.prefix ?? "",
      kind: "batch",
    });
  }

  const performUpload = useCallback(
    async (pending: PendingUpload, policy: UploadConflictPolicy) => {
      const { target, targetPrefix } = pending;
      const targetBucket = target.bucket;
      const run = uploadRuns.current;

      const plan = planUpload(pending.candidates, pending.existing, policy);
      const batchId = crypto.randomUUID();
      const batchTotal = plan.uploads.length;
      const resolved = plan.uploads.map((upload) => ({
        file: upload.candidate.file,
        path: upload.path,
      }));

      // Validate the bytes that will really be written (Skip and duplicate
      // policies may remove files), and credit reservations this resumed upload
      // already owns so they are not counted a second time.
      const totalBytes = plannedUploadBytes(plan);
      if (resolved.length > 0) {
        const claims: UploadReservationClaim[] = resolved.map((item) => {
          const key = `${targetPrefix}${item.path}`;
          const saved = savedUploadState(
            target.bucket,
            key,
            item.file,
            target.connection.id,
          );
          return { key, uploadId: saved?.uploadId ?? "" };
        });
        const validation = await validateUploadTarget(
          target.connection.id,
          target.bucket,
          totalBytes,
          claims,
        );
        if (run !== uploadRuns.current) return;
        if (!validation.allowed) {
          showUploadQuotaBlocked(
            target.connection.id,
            target.bucket,
            validation.reason ?? t("额度校验未通过。"),
          );
          return;
        }
      }

      if (plan.skippedRemoteCount > 0) {
        notify(
          t("已跳过 {count} 个同名文件。", { count: plan.skippedRemoteCount }),
          "warning",
        );
      }
      if (plan.skippedDuplicateCount > 0) {
        notify(
          t("已跳过 {count} 个重复路径的输入。", { count: plan.skippedDuplicateCount }),
          "warning",
        );
      }
      if (policy === "rename" && plan.renamedCount > 0) {
        notify(t("已重命名 {count} 个同名文件。", { count: plan.renamedCount }), "success");
      }

      const succeeded: UploadCandidate[] = [];
      const failedUploads: UploadItem[] = [];
      const progressToastId = uploadProgressToastId(batchId);
      activeBatches.current.add(batchId);
      if (resolved.length > 0) {
        notifyStructured({
          id: progressToastId,
          tone: "loading",
          title:
            resolved.length === 1
              ? t("正在上传 {name}…", { name: resolved[0].path })
              : t("正在上传 {count} 个文件…", { count: resolved.length }),
        });
      }

      for (const candidate of resolved) {
        // Vault locked or queue reset while the previous file was in flight.
        if (run !== uploadRuns.current) return;
        const key = `${targetPrefix}${candidate.path}`;
        const activeKey = `${target.connection.id}:${targetBucket}:${key}`;
        if (activeKeys.current.has(activeKey)) {
          notify(t("{name} 正在上传，已跳过重复选择。", { name: candidate.path }), "warning");
          continue;
        }
        activeKeys.current.add(activeKey);

        const file = candidate.file;
        const contentType = file.type || "application/octet-stream";
        const id = crypto.randomUUID();
        const multipart = isMultipartFile(file);
        const controller = new AbortController();
        controllers.current.set(id, controller);

        setUploads((current) => [
          {
            id,
            name: candidate.path,
            key,
            progress: 0,
            startedAt: Date.now(),
            size: file.size,
            bucket: targetBucket,
            connectionId: target.connection.id,
            prefix: targetPrefix,
            file,
            status: "uploading",
            mode: multipart ? "multipart" : "single",
            detail: multipart ? t("准备分片…") : undefined,
            batchId,
            batchTotal,
          },
          ...current,
        ]);

        let lastProgressAt = 0;
        let lastProgressDetail: string | undefined;
        try {
          const result = await uploadFile({
            bucket: targetBucket,
            key,
            file,
            contentType,
            connectionId: target.connection.id,
            signal: controller.signal,
            onProgress: (progress, detail) => {
              const now = performance.now();
              if (
                progress > 0 &&
                progress < 1 &&
                detail === lastProgressDetail &&
                now - lastProgressAt < 80
              ) {
                return;
              }
              lastProgressAt = now;
              lastProgressDetail = detail;
              setUploads((current) =>
                current.map((item) =>
                  item.id === id ? { ...item, progress, detail } : item,
                ),
              );
            },
            onRetryWait: ({ delayMs, retryAt }) => {
              const detail = t(
                "限流等待，将于 {time} 重试（约 {seconds} 秒）",
                {
                  time: formatRetryClock(retryAt),
                  seconds: Math.max(1, Math.ceil(delayMs / 1000)),
                },
              );
              setUploads((current) =>
                current.map((item) =>
                  item.id === id ? { ...item, detail } : item,
                ),
              );
            },
          });

          succeeded.push(candidate);
          setUploads((current) =>
            current.map((item) =>
              item.id === id
                ? {
                    ...item,
                    progress: 1,
                    status: "done",
                    detail:
                      result.mode === "multipart"
                        ? result.resumedParts > 0
                          ? t("完成 · {parts} 片（恢复 {resumed} 片）", {
                              parts: result.parts,
                              resumed: result.resumedParts,
                            })
                          : t("完成 · {parts} 片", { parts: result.parts })
                        : undefined,
                  }
                : item,
            ),
          );
          logActivity({
            type: "upload",
            connectionId: target.connection.id,
            bucket: targetBucket,
            key,
            size: file.size,
          });
        } catch (cause) {
          const canceled = controller.signal.aborted;
          const errMsg = messageOf(cause);
          const errorCode = errorCodeOf(cause);
          const failedItem: UploadItem = {
            id,
            name: candidate.path,
            key,
            progress: 0,
            startedAt: Date.now(),
            size: file.size,
            bucket: targetBucket,
            connectionId: target.connection.id,
            prefix: targetPrefix,
            file,
            status: canceled ? "canceled" : "error",
            mode: multipart ? "multipart" : "single",
            error: canceled ? t("已取消") : errMsg,
            errorCode,
            batchId,
            batchTotal,
          };
          if (!canceled) failedUploads.push(failedItem);
          setUploads((current) =>
            current.map((item) =>
              item.id === id
                ? {
                    ...item,
                    status: canceled ? "canceled" : "error",
                    error: canceled ? t("已取消") : errMsg,
                    errorCode,
                  }
                : item,
            ),
          );
          if (!controller.signal.aborted) {
            logActivity({
              type: "upload",
              status: "failed",
              connectionId: target.connection.id,
              bucket: targetBucket,
              key,
              size: file.size,
              error: errMsg,
            });
          }
        } finally {
          controllers.current.delete(id);
          activeKeys.current.delete(activeKey);
        }
      }

      if (run !== uploadRuns.current) return;

      const failureGroups = groupUploadFailures(failedUploads);
      for (const group of failureGroups) {
        if (group.failed.length === 1) {
          const item = group.failed[0];
          const kind = classifyUploadFailure(item.error);
          const desktopTitle =
            kind === "network"
              ? t("上传中断")
              : t("未能上传 {name}", { name: item.name });
          const desktopBody =
            kind === "network"
              ? t("{name} · 网络连接已断开", { name: item.name })
              : t("请检查连接后重试。");
          notifyDesktop("LinkR2", `${desktopTitle} · ${desktopBody}`);
        } else {
          notifyDesktop(
            "LinkR2",
            t("{total} 个文件中有 {failed} 个未上传", {
              total: group.total,
              failed: group.failed.length,
            }),
          );
        }
      }

      activeBatches.current.delete(batchId);
      if (failureGroups.length > 0) {
        dismissNotification(progressToastId);
        // The failed rows are in the DOM after the next commit. Let the
        // visibility-aware effect decide whether a toast is still needed.
        setFeedbackRevision((value) => value + 1);
      }

      if (failureGroups.length === 0 && succeeded.length > 0) {
        notifyStructured({
          id: progressToastId,
          tone: "success",
          title:
            succeeded.length === 1
              ? t("已上传 {name}", { name: succeeded[0].path })
              : t("已上传 {count} 个文件", { count: succeeded.length }),
        });
        notifyDesktop(
          "LinkR2",
          succeeded.length === 1
            ? t("已上传 {name}", { name: succeeded[0].path })
            : t("已完成 {count} 个文件上传", { count: succeeded.length }),
        );
      } else if (failureGroups.length === 0) {
        dismissNotification(progressToastId);
      }

      const folders = new Set(pending.emptyDirs);
      for (const candidate of succeeded) {
        for (const dir of folderAncestors(candidate.path)) folders.add(dir);
      }
      let folderErrorShown = false;
      for (const dir of folders) {
        const key = `${targetPrefix}${dir}`;
        try {
          await api.createFolder(target.bucket, key, target.connection.id);
        } catch (cause) {
          if (!folderErrorShown) {
            folderErrorShown = true;
            notify(t("创建空文件夹失败：{message}", { message: messageOf(cause) }), "error");
          }
        }
      }

      setResumableCount(countResumable());
      scheduleUploadRefresh();
    },
    [notify, refresh, showUploadQuotaBlocked, t, validateUploadTarget],
  );

  const startUploadWithTarget = useCallback(
    async (route: PendingUploadRoute) => {
      const { candidates, emptyDirs, target, prefix: targetPrefix } = route;
      const query: ObjectPageQuery = (dirPrefix, { token, refresh }) =>
        api.objects(
          target.bucket,
          `${targetPrefix}${dirPrefix}`,
          token,
          target.connection.id,
          refresh,
        );

      let inspection: UploadConflictInspection;
      try {
        inspection = await inspectUploadConflicts(candidates, query);
      } catch (cause) {
        notify(
          cause instanceof UploadConflictError && cause.code === "duplicate-token"
            ? t("检查同名文件时服务端返回了重复的分页令牌，已停止上传。")
            : t("无法检查同名文件：{message}", { message: messageOf(cause) }),
          "error",
        );
        return;
      }

      const pending: PendingUpload = {
        candidates,
        emptyDirs,
        target,
        targetPrefix,
        existing: inspection.existing,
        conflicts: inspection.conflicts,
        remoteConflicts: inspection.remoteConflicts,
        duplicatePaths: inspection.duplicatePaths,
      };

      if (pending.conflicts.length > 0) {
        setPendingUpload(pending);
        return;
      }

      await performUpload(pending, "overwrite");
    },
    [performUpload, t],
  );

  const uploadFiles = useCallback(
    async (input: UploadCandidate[], emptyDirs: string[] = []) => {
      // Keep every input: repeated destination paths must reach the conflict
      // prompt instead of being silently merged by a Map.
      const candidates = input.filter((candidate) => candidate.path);
      if (candidates.length === 0 && emptyDirs.length === 0) return;

      const totalBytes = candidates.reduce((total, item) => total + item.file.size, 0);
      const claimsForTarget = (target: { connectionId: string; bucket: string }) =>
        candidates.map((candidate) => {
          const key = `${prefix}${candidate.path}`;
          const saved = savedUploadState(
            target.bucket,
            key,
            candidate.file,
            target.connectionId,
          );
          return { key, uploadId: saved?.uploadId ?? "" };
        });
      const choice = await chooseUploadTarget(totalBytes, claimsForTarget);
      if (!choice.ok) {
        notify(choice.reason, "warning");
        return;
      }

      const plan = buildUploadRoutePlan(
        { connection: choice.connection, bucket: choice.bucket },
        { connectionId: activeConnectionId, bucket, prefix },
        choice.reason,
      );
      const route: PendingUploadRoute = {
        ...plan,
        candidates,
        emptyDirs,
      };
      if (plan.changed) {
        setPendingRoute(route);
        return;
      }
      await startUploadWithTarget(route);
    },
    [
      activeConnectionId,
      bucket,
      chooseUploadTarget,
      notify,
      prefix,
      startUploadWithTarget,
    ],
  );

  function cancelUpload(id: string) {
    controllers.current.get(id)?.abort();
  }

  async function retryUpload(upload: UploadItem, toastId?: string) {
    if (!upload.file || !upload.bucket || !upload.connectionId) return;
    if (retryingIds.current.has(upload.id)) return;
    retryingIds.current.add(upload.id);
    failureNotified.current.delete(upload.id);

    try {
      const activeKey = `${upload.connectionId}:${upload.bucket}:${upload.key}`;
      if (activeKeys.current.has(activeKey)) return;

      const saved = savedUploadState(
        upload.bucket,
        upload.key,
        upload.file,
        upload.connectionId,
      );
      const validation = await validateUploadTarget(
        upload.connectionId,
        upload.bucket,
        upload.file.size,
        [{ key: upload.key, uploadId: saved?.uploadId ?? "" }],
      );
      if (!validation.allowed) {
        const reason = validation.reason ?? t("额度校验未通过。");
        showUploadQuotaBlocked(upload.connectionId, upload.bucket, reason, false);
        if (toastId) {
          showUploadTaskFailure(
            { ...upload, status: "error", error: reason, errorCode: undefined },
            toastId,
          );
        }
        return;
      }

      const controller = new AbortController();
      controllers.current.set(upload.id, controller);
      activeKeys.current.add(activeKey);
      setUploads((current) =>
        current.map((item) =>
          item.id === upload.id
            ? {
                ...item,
                progress: 0,
                startedAt: Date.now(),
                status: "uploading",
                error: undefined,
                errorCode: undefined,
                detail: undefined,
              }
            : item,
        ),
      );

      try {
        const result = await uploadFile({
          bucket: upload.bucket,
          key: upload.key,
          file: upload.file,
          contentType: upload.file.type || "application/octet-stream",
          connectionId: upload.connectionId,
          signal: controller.signal,
          onProgress: (progress, detail) => {
            setUploads((current) =>
              current.map((item) =>
                item.id === upload.id ? { ...item, progress, detail } : item,
              ),
            );
          },
          onRetryWait: ({ delayMs, retryAt }) => {
            const detail = t(
              "限流等待，将于 {time} 重试（约 {seconds} 秒）",
              {
                time: formatRetryClock(retryAt),
                seconds: Math.max(1, Math.ceil(delayMs / 1000)),
              },
            );
            setUploads((current) =>
              current.map((item) =>
                item.id === upload.id ? { ...item, detail } : item,
              ),
            );
          },
        });
        setUploads((current) =>
          current.map((item) =>
            item.id === upload.id
              ? {
                  ...item,
                  progress: 1,
                  status: "done",
                  error: undefined,
                  errorCode: undefined,
                  detail:
                    result.mode === "multipart"
                      ? t("完成 · {parts} 片", { parts: result.parts })
                      : undefined,
                }
              : item,
          ),
        );
        if (toastId) {
          failureToasts.current.delete(toastId);
          if (isTaskCurrentlyVisible(upload)) {
            dismissNotification(toastId);
          } else {
            notifyStructured({
              id: toastId,
              tone: "success",
              title: t("已上传 {name}", { name: upload.name }),
            });
          }
        }
        scheduleUploadRefresh();
      } catch (cause) {
        const canceled = controller.signal.aborted;
        const errMsg = canceled ? t("已取消") : messageOf(cause);
        const failedItem: UploadItem = {
          ...upload,
          status: canceled ? "canceled" : "error",
          error: errMsg,
          errorCode: canceled ? undefined : errorCodeOf(cause),
        };
        setUploads((current) =>
          current.map((item) =>
            item.id === upload.id
              ? {
                  ...item,
                  status: canceled ? "canceled" : "error",
                  error: errMsg,
                  errorCode: canceled ? undefined : errorCodeOf(cause),
                }
              : item,
          ),
        );
        if (canceled) {
          if (toastId) dismissFailureToast(toastId);
        } else if (toastId) {
          showUploadTaskFailure(failedItem, toastId);
        } else if (!isTaskCurrentlyVisible(upload)) {
          showUploadTaskFailure(failedItem, uploadTaskToastId(upload.id));
        }
      } finally {
        controllers.current.delete(upload.id);
        activeKeys.current.delete(activeKey);
      }
    } finally {
      retryingIds.current.delete(upload.id);
    }
  }

  async function retryUploadFromToast(uploadId: string, toastId: string) {
    const upload = uploadsRef.current.find((item) => item.id === uploadId);
    if (!upload || !upload.file || !upload.bucket || !upload.connectionId) {
      failureToasts.current.delete(toastId);
      notifyStructured({
        id: toastId,
        tone: "error",
        title: t("任务已失效，请重新选择文件后上传。"),
      });
      return;
    }
    await retryUpload(upload, toastId);
  }

  function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void uploadFiles(files.map((file) => ({ file, path: file.name })));
  }

  function handleFolderInput(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    const candidates = files.map((file) => ({
      file,
      path:
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name,
    }));
    void uploadFiles(candidates);
  }

  async function handleZipInput(event: ChangeEvent<HTMLInputElement>) {
    const archive = event.target.files?.[0];
    event.target.value = "";
    if (!archive) return;
    if (archive.size > 200 * 1024 * 1024) {
      notify(t("ZIP 超过 200 MB，暂不导入。"), "warning");
      return;
    }

    try {
      const { unzipSync } = await import("fflate");
      const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
      const root =
        archive.name.replace(/\.zip$/i, "").replace(/[\\/]+/g, "-").trim() ||
        "import";
      const candidates: UploadCandidate[] = [];
      const emptyDirs: string[] = [];
      let total = 0;

      for (const [rawPath, data] of Object.entries(entries)) {
        const clean = rawPath.replace(/^\/+/, "");
        if (!clean || clean.split("/").includes("..")) continue;
        total += data.byteLength;
        if (total > 512 * 1024 * 1024) {
          notify(t("ZIP 解压后超过 512 MB，暂不导入。"), "warning");
          return;
        }
        if (clean.endsWith("/")) {
          emptyDirs.push(`${root}/${clean}`);
          continue;
        }
        const parts = clean.split("/");
        const name = parts.pop() ?? clean;
        const dir = parts.length > 0 ? `${parts.join("/")}/` : "";
        candidates.push({
          file: new File([data], name, { type: "application/octet-stream" }),
          path: `${root}/${dir}${name}`,
        });
      }

      if (candidates.length === 0 && emptyDirs.length === 0) {
        notify(t("这个 ZIP 里没有文件。"), "warning");
        return;
      }
      notify(t("正在导入 {name}…", { name: archive.name }), "info");
      await uploadFiles(candidates, emptyDirs);
    } catch (cause) {
      notify(t("ZIP 导入失败：{message}", { message: messageOf(cause) }), "error");
    }
  }

  useEffect(() => {
    if (!canDrop) {
      dragDepth.current = 0;
      setDragging(false);
    }
    const clearDrag = () => {
      dragDepth.current = 0;
      setDragging(false);
    };
    window.addEventListener("dragend", clearDrag);
    window.addEventListener("blur", clearDrag);
    return () => {
      window.removeEventListener("dragend", clearDrag);
      window.removeEventListener("blur", clearDrag);
    };
  }, [canDrop]);

  function handleDragEnter(event: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (!canDrop) return;
    dragDepth.current += 1;
    setDragging(true);
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (!canDrop) {
      event.dataTransfer.dropEffect = "none";
      return;
    }
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLElement>) {
    const nextTarget = event.relatedTarget as Node | null;
    const leftContainer = !nextTarget || !event.currentTarget.contains(nextTarget);
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (leftContainer || dragDepth.current === 0) {
      dragDepth.current = 0;
      setDragging(false);
    }
  }

  async function handleDroppedEntries(entries: FsEntry[]) {
    try {
      const result = await collectDroppedEntries(entries);
      await uploadFiles(result.candidates, result.emptyDirs);
    } catch (cause) {
      notify(t("读取拖入的文件夹失败：{message}", { message: messageOf(cause) }), "error");
    }
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (!canDrop) return;

    const entries = Array.from(event.dataTransfer.items)
      .map((item) =>
        (
          item as unknown as {
            webkitGetAsEntry?: () => FsEntry | null;
          }
        ).webkitGetAsEntry?.(),
      )
      .filter((entry): entry is FsEntry => Boolean(entry));

    if (entries.length > 0) {
      void handleDroppedEntries(entries);
      return;
    }

    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      void uploadFiles(files.map((file) => ({ file, path: file.name })));
    }
  }

  function resolvePendingUpload(policy: UploadConflictPolicy) {
    const pending = pendingUpload;
    if (!pending) return;
    setPendingUpload(null);
    void performUpload(pending, policy);
  }

  function resolvePendingRoute(confirmed: boolean) {
    const route = pendingRoute;
    if (!route) return;
    setPendingRoute(null);
    const decision = resolveRouteConfirmation(route, confirmed);
    if (!decision.proceed) {
      notify(t("已取消上传。"), "info");
      return;
    }
    void startUploadWithTarget(decision.plan);
  }

  // A toast may only disappear on its own after every failed row it represents
  // is genuinely visible (location, query filter and scroll viewport all
  // match). Navigating to the bucket alone must not hide a still-offscreen row.
  useEffect(() => {
    if (!uploadsVisible) return;
    const uploadsById = new Map(uploadsRef.current.map((item) => [item.id, item]));
    const domVisible = currentlyVisibleUploadIds();
    for (const [toastId, record] of failureToasts.current) {
      const tasks = record.taskIds
        .map((id) => uploadsById.get(id))
        .filter((item): item is UploadItem => Boolean(item));
      if (tasks.length === 0) {
        failureToasts.current.delete(toastId);
        dismissNotification(toastId);
        continue;
      }
      if (tasks.every((item) => isTaskCurrentlyVisible(item, domVisible))) {
        failureToasts.current.delete(toastId);
        dismissNotification(toastId);
      }
    }
  }, [
    uploads,
    uploadsVisible,
    activeConnectionId,
    bucket,
    prefix,
    visibleUploadIds,
    feedbackRevision,
  ]);

  // Failures are checked after the render that inserted their rows. A task is
  // only suppressed when it is actually inside the current scroll viewport and
  // passes the active filter; visibleUploadIds changes re-run this effect when
  // the user scrolls, filters, navigates or the observer reports new tiles.
  useEffect(() => {
    const pending = uploads.filter(
      (upload) =>
        upload.status === "error" &&
        !failureNotified.current.has(upload.id) &&
        !(upload.batchId && activeBatches.current.has(upload.batchId)),
    );
    if (pending.length === 0) return;
    for (const group of groupUploadFailures(pending)) {
      if (group.failed.length === 1) {
        showUploadTaskFailure(group.failed[0], uploadTaskToastId(group.failed[0].id));
      } else {
        showUploadBatchFailure(group);
      }
    }
  }, [
    uploads,
    uploadsVisible,
    activeConnectionId,
    bucket,
    prefix,
    visibleUploadIds,
    feedbackRevision,
  ]);

  function dismissUpload(id: string) {
    setUploads((current) => current.filter((item) => item.id !== id));
    failureNotified.current.delete(id);
    const toastId = uploadTaskToastId(id);
    if (failureToasts.current.has(toastId)) {
      dismissFailureToast(toastId);
    }
  }

  const visibleUploads = uploads.filter(
    (upload) =>
      upload.connectionId === activeConnectionId &&
      upload.bucket === bucket &&
      upload.prefix === prefix &&
      !(
        upload.status === "done" &&
        listing?.files.some((file) => file.key === upload.key)
      ),
  );


  /** Abort in-flight uploads and drop the queue (used when locking the vault). */
  const resetUploads = useCallback(() => {
    // Invalidate running batches first: aborting only the current controller
    // would let the loop start the next candidate with a fresh one.
    uploadRuns.current += 1;
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
    activeKeys.current.clear();
    retryingIds.current.clear();
    for (const batchId of activeBatches.current) {
      dismissNotification(uploadProgressToastId(batchId));
    }
    for (const toastId of failureToasts.current.keys()) dismissNotification(toastId);
    failureToasts.current.clear();
    failureNotified.current.clear();
    activeBatches.current.clear();
    setUploads([]);
    setResumableCount(0);
    setPendingUpload(null);
    setPendingRoute(null);
  }, []);

  return {
    resetUploads,
    uploads,
    setResumableCount,
    setUploads,
    dismissUpload,
    pendingUpload,
    setPendingUpload,
    lastPendingUpload,
    pendingRoute,
    lastPendingRoute,
    resolvePendingRoute,
    resumableCount,
    dragging,
    fileInput,
    folderInput,
    zipInput,
    uploadFiles,
    cancelUpload,
    retryUpload,
    handleFileInput,
    handleFolderInput,
    handleZipInput,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    resolvePendingUpload,
    reportVisibleUploads,
    visibleUploads,
  };
}

export type UseUploadsApi = ReturnType<typeof useUploads>;
