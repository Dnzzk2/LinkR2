import { lazy, Suspense, type Dispatch, type SetStateAction } from "react";
import { Check, CloudUpload, Folder, FolderOpen } from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { KeyDialog } from "@/components/KeyDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { api } from "@/lib/api";
import { invalidateLocalFolderPreview } from "@/components/LocalSpaceFolderArt";
import { messageOf } from "@/lib/format";
import { resolvePublicBaseUrl, bucketDisplayName } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type {
  BucketInfo,
  ConnectionInfo,
  FileEntry,
  LocalFileEntry,
  LocalSpaceSummary,
  UploadReceipt,
} from "@/types";

const PreviewDialog = lazy(() =>
  import("./PreviewDialog").then((module) => ({ default: module.PreviewDialog })),
);

type DeleteTarget = {
  paths: string[];
  names: string[];
  receipts: UploadReceipt[];
  isFolder?: boolean;
};

type LocalSpaceDialogsProps = {
  space: LocalSpaceSummary;
  subpath: string;
  connections: ConnectionInfo[];
  bucketsByConnection: Record<string, BucketInfo[]>;
  newFolderOpen: boolean;
  setNewFolderOpen: Dispatch<SetStateAction<boolean>>;
  renameTarget: { relativePath: string; name: string } | null;
  setRenameTarget: Dispatch<SetStateAction<{ relativePath: string; name: string } | null>>;
  moveTargetPaths: string[] | null;
  setMoveTargetPaths: Dispatch<SetStateAction<string[] | null>>;
  moveDestination: string;
  setMoveDestination: Dispatch<SetStateAction<string>>;
  availableMoveFolders: string[];
  loadingFolders: boolean;
  busyAction: boolean;
  setBusyAction: Dispatch<SetStateAction<boolean>>;
  actionError: string | null;
  setActionError: Dispatch<SetStateAction<string | null>>;
  load: (silent?: boolean) => Promise<void>;
  moveEntriesTo: (paths: string[], targetSubpath: string) => Promise<void>;
  deleteTarget: DeleteTarget | null;
  setDeleteTarget: Dispatch<SetStateAction<DeleteTarget | null>>;
  alsoDeleteRemote: boolean;
  setAlsoDeleteRemote: Dispatch<SetStateAction<boolean>>;
  hasPublicHostReceipt: boolean;
  confirmDelete: () => Promise<void>;
  previewEntry: FileEntry | null;
  previewEntries: FileEntry[];
  previewFile: LocalFileEntry | null;
  previewIndex: number | null;
  setPreviewIndex: Dispatch<SetStateAction<number | null>>;
  filteredFiles: LocalFileEntry[];
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  onOpenInspector?: () => void;
  openPromoteDialog: (paths: string[], mode?: "upload" | "link") => void;
  handleCopyCloudLink: (paths: string[]) => Promise<void> | void;
  promotePaths: string[] | null;
  setPromotePaths: Dispatch<SetStateAction<string[] | null>>;
  promoteMode: "upload" | "link";
  promoteConnId: string;
  setPromoteConnId: Dispatch<SetStateAction<string>>;
  promoteBucket: string;
  setPromoteBucket: Dispatch<SetStateAction<string>>;
  promoteDir: string;
  setPromoteDir: Dispatch<SetStateAction<string>>;
  promoteTrashLocal: boolean;
  setPromoteTrashLocal: Dispatch<SetStateAction<boolean>>;
  promoteBuckets: BucketInfo[];
  promoteConn: ConnectionInfo | null;
  promoteSelectedPublicUrl?: string;
  promoteLinkStats: { total: number; reused: number; toUpload: number };
  confirmPromote: () => Promise<void>;
};

export function LocalSpaceDialogs(props: LocalSpaceDialogsProps) {
  const {
    space,
    subpath,
    connections,
    bucketsByConnection,
    newFolderOpen,
    setNewFolderOpen,
    renameTarget,
    setRenameTarget,
    moveTargetPaths,
    setMoveTargetPaths,
    moveDestination,
    setMoveDestination,
    availableMoveFolders,
    loadingFolders,
    busyAction,
    setBusyAction,
    actionError,
    setActionError,
    load,
    moveEntriesTo,
    deleteTarget,
    setDeleteTarget,
    alsoDeleteRemote,
    setAlsoDeleteRemote,
    hasPublicHostReceipt,
    confirmDelete,
    previewEntry,
    previewEntries,
    previewFile,
    setPreviewIndex,
    filteredFiles,
    setSelected,
    onOpenInspector,
    openPromoteDialog,
    handleCopyCloudLink,
    promotePaths,
    setPromotePaths,
    promoteMode,
    promoteConnId,
    setPromoteConnId,
    promoteBucket,
    setPromoteBucket,
    promoteDir,
    setPromoteDir,
    promoteTrashLocal,
    setPromoteTrashLocal,
    promoteBuckets,
    promoteConn,
    promoteSelectedPublicUrl,
    promoteLinkStats,
    confirmPromote,
  } = props;

  return (
    <>
      {/* New subfolder dialog */}
      <KeyDialog
        open={newFolderOpen}
        title="新建子文件夹"
        label="文件夹名称"
        initialValue=""
        submitLabel="创建"
        busy={busyAction}
        error={actionError}
        onSubmit={(value) => {
          void (async () => {
            setBusyAction(true);
            setActionError(null);
            try {
              await api.createLocalFolder(space.id, subpath, value);
              invalidateLocalFolderPreview(space.id, subpath || undefined);
              setNewFolderOpen(false);
              void load(true);
            } catch (cause) {
              setActionError(messageOf(cause));
            } finally {
              setBusyAction(false);
            }
          })();
        }}
        onClose={() => {
          if (!busyAction) setNewFolderOpen(false);
        }}
      />

      {/* Rename entry dialog */}
      <KeyDialog
        open={renameTarget !== null}
        title="重命名"
        label="新名称"
        initialValue={renameTarget?.name ?? ""}
        submitLabel="保存"
        busy={busyAction}
        error={actionError}
        onSubmit={(value) => {
          if (!renameTarget) return;
          void (async () => {
            setBusyAction(true);
            setActionError(null);
            try {
              await api.renameLocalEntry(space.id, renameTarget.relativePath, value);
              invalidateLocalFolderPreview(space.id);
              setRenameTarget(null);
              void load(true);
            } catch (cause) {
              setActionError(messageOf(cause));
            } finally {
              setBusyAction(false);
            }
          })();
        }}
        onClose={() => {
          if (!busyAction) setRenameTarget(null);
        }}
      />

      {/* Strictly-local Move to Folder dialog */}
      <Dialog
        open={moveTargetPaths !== null}
        title={
          moveTargetPaths && moveTargetPaths.length > 1
            ? `移动 ${moveTargetPaths.length} 个本地项目`
            : "移动到本地文件夹"
        }
        onClose={() => {
          if (!busyAction) setMoveTargetPaths(null);
        }}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setMoveTargetPaths(null)}
              disabled={busyAction}
            >
              取消
            </Button>
            <AsyncButton
              type="button"
              busy={busyAction}
              onClick={() => {
                if (!moveTargetPaths) return;
                void moveEntriesTo(moveTargetPaths, moveDestination).then(() => {
                  setMoveTargetPaths(null);
                });
              }}
            >
              移动到此处
            </AsyncButton>
          </div>
        }
      >
        <p className="text-xs text-muted-foreground">
          仅在「{space.name}」本地磁盘目录内移动，不会改动任何 R2 云端对象。
        </p>
        <ScrollArea className="mt-3 max-h-60 rounded-xl border border-border/70 bg-muted/20 p-1.5">
          {loadingFolders ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              读取文件夹列表…
            </p>
          ) : (
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => setMoveDestination("")}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors",
                  moveDestination === ""
                    ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                    : "text-foreground hover:bg-muted/60",
                )}
              >
                <FolderOpen className="size-3.5 shrink-0" />
                <span className="truncate">{space.name}（根目录）</span>
                {moveDestination === "" ? <Check className="ml-auto size-3.5" /> : null}
              </button>
              {availableMoveFolders.map((folderPath) => {
                const depth = folderPath.split("/").length - 1;
                const active = moveDestination === folderPath;
                return (
                  <button
                    key={folderPath}
                    type="button"
                    onClick={() => setMoveDestination(folderPath)}
                    style={{ paddingLeft: `${10 + depth * 14}px` }}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-lg py-2 pr-2.5 text-left text-xs font-medium transition-colors",
                      active
                        ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                        : "text-foreground hover:bg-muted/60",
                    )}
                  >
                    <Folder className="size-3.5 shrink-0 opacity-80" />
                    <span className="truncate">{folderPath}</span>
                    {active ? <Check className="ml-auto size-3.5" /> : null}
                  </button>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </Dialog>

      {/* Delete confirmation dialog (strictly local Trash by default; cloud copy opt-in only) */}
      <Dialog
        open={deleteTarget !== null}
        title={
          deleteTarget?.isFolder
            ? "移走文件夹到废纸篓"
            : deleteTarget && deleteTarget.paths.length > 1
              ? `将 ${deleteTarget.paths.length} 项素材移入废纸篓`
              : "移入废纸篓"
        }
        initialFocus={false}
        onClose={() => {
          if (!busyAction) setDeleteTarget(null);
        }}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeleteTarget(null)}
              disabled={busyAction}
            >
              取消
            </Button>
            <AsyncButton
              type="button"
              variant="destructive"
              busy={busyAction}
              onClick={() => void confirmDelete()}
            >
              {alsoDeleteRemote ? "同时清理本地与云端" : "移入废纸篓"}
            </AsyncButton>
          </div>
        }
      >
        <p className="text-sm text-muted-foreground">
          本地文件将移入 macOS 废纸篓，可随时在废纸篓中恢复。
        </p>

        {deleteTarget && deleteTarget.names.length > 0 ? (
          <div className="mt-3 rounded-lg bg-muted/70 px-3 py-2 text-xs text-foreground">
            {deleteTarget.names.slice(0, 6).join("、")}
            {deleteTarget.names.length > 6 ? ` 等 ${deleteTarget.names.length} 项` : ""}
          </div>
        ) : null}

        {deleteTarget && deleteTarget.receipts.length > 0 ? (
          <label className="mt-3.5 flex cursor-pointer items-start gap-2.5 rounded-xl border border-border/80 bg-card p-3 text-xs">
            <input
              type="checkbox"
              checked={alsoDeleteRemote}
              onChange={(e) => setAlsoDeleteRemote(e.target.checked)}
              className="mt-0.5 size-3.5 accent-destructive"
            />
            <span className="min-w-0 flex-1 space-y-1">
              <span className="block font-medium text-foreground">
                同时删除 {deleteTarget.receipts.length} 个已上传的 R2 云端副本（可选）
              </span>
              <span className="block truncate font-mono text-[11px] text-muted-foreground">
                {deleteTarget.receipts
                  .slice(0, 2)
                  .map((r) => `${r.bucket} / ${r.key}`)
                  .join("；")}
                {deleteTarget.receipts.length > 2
                  ? ` 等 ${deleteTarget.receipts.length} 个`
                  : ""}
              </span>
              {hasPublicHostReceipt ? (
                <span className="block text-[11px] text-amber-600 dark:text-amber-400">
                  注意：包含已配置公开域名的图床链接，勾选删除后外部文章或笔记中的图片外链将失效。
                </span>
              ) : null}
            </span>
          </label>
        ) : null}
      </Dialog>

      {/* Unified full-format PreviewDialog (same engine as R2 cloud objects!) */}
      <Suspense fallback={null}>
        <PreviewDialog
          file={previewEntry}
          files={previewEntries}
          bucket={space.name}
          connectionId=""
          localSpaceId={space.id}
          localActions={
            previewFile
              ? {
                  hasUploads: previewFile.uploads.length > 0,
                  dimensionsLabel:
                    previewFile.width && previewFile.height
                      ? `${previewFile.width} × ${previewFile.height}`
                      : undefined,
                  onReveal: (rel) => void api.revealLocalEntry(space.id, rel),
                  onPromote: (rel) => openPromoteDialog([rel], "upload"),
                  onCopyCloudLink: (rel) => void handleCopyCloudLink([rel]),
                }
              : undefined
          }
          onOpenInspector={
            onOpenInspector
              ? () => {
                  if (previewFile) setSelected(new Set([previewFile.relativePath]));
                  setPreviewIndex(null);
                  onOpenInspector();
                }
              : undefined
          }
          onClose={() => setPreviewIndex(null)}
          onNavigate={(next) => {
            const idx = filteredFiles.findIndex((f) => f.relativePath === next.key);
            if (idx >= 0) {
              setPreviewIndex(idx);
              setSelected(new Set([next.key]));
            }
          }}
        />
      </Suspense>

      {/* Promote / Upload-before-Link confirmation dialog (placed after PreviewDialog so it stacks cleanly above preview) */}
      <Dialog
        open={promotePaths !== null}
        title={
          promoteMode === "link"
            ? promotePaths && promotePaths.length > 1
              ? `上传并获取 ${promotePaths.length} 项云端链接`
              : "上传并获取云端链接"
            : promotePaths && promotePaths.length > 1
              ? `上传 ${promotePaths.length} 个素材到 R2 桶`
              : "上传素材到 R2 桶"
        }
        onClose={() => {
          if (!busyAction) setPromotePaths(null);
        }}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPromotePaths(null)}
              disabled={busyAction}
            >
              取消
            </Button>
            <AsyncButton
              type="button"
              busy={busyAction}
              disabled={!promoteConnId || !promoteBucket}
              onClick={() => void confirmPromote()}
            >
              {promoteMode === "link"
                ? "上传并复制链接"
                : promoteTrashLocal
                  ? "归档并清理本地"
                  : "上传到桶"}
            </AsyncButton>
          </div>
        }
      >
        {connections.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            尚未配置 R2 连接，请先在侧边栏添加连接。
          </p>
        ) : (
          <div className="space-y-3.5">
            {promoteMode === "link" ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.07] px-3 py-2.5 text-xs leading-relaxed text-foreground">
                <CloudUpload className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="space-y-0.5">
                  <p className="font-medium">
                    {promoteLinkStats.reused > 0
                      ? `其中 ${promoteLinkStats.toUpload} 项仅存于本地，需要先上传到 R2 桶才能生成云端链接`
                      : "该素材目前仅保存在本地，获取云端链接需要先上传到所选 R2 存储桶"}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {promoteLinkStats.reused > 0
                      ? `其余 ${promoteLinkStats.reused} 项已有云端记录，将直接复用现有链接并一并复制；本地文件均保持不变。`
                      : "请确认目标存储桶后再继续，上传完成后会自动复制链接，本机文件不受影响。"}
                  </p>
                </div>
              </div>
            ) : null}

            {connections.length > 1 ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">R2 连接</label>
                <div className="flex flex-wrap gap-1.5">
                  {connections.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setPromoteConnId(c.id);
                        const list = bucketsByConnection[c.id] ?? [];
                        const pub =
                          promoteMode === "link"
                            ? list.find((b) => Boolean(resolvePublicBaseUrl(c, b.name)))?.name
                            : undefined;
                        setPromoteBucket(pub || c.bucket || list[0]?.name || "");
                      }}
                      className={cn(
                        "cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                        promoteConnId === c.id
                          ? "border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {c.name}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">目标存储桶</label>
              <div className="flex flex-wrap gap-1.5">
                {promoteBuckets.map((b) => {
                  const label = bucketDisplayName(promoteConn, b.name);
                  const hasPublic = Boolean(resolvePublicBaseUrl(promoteConn, b.name));
                  return (
                    <button
                      key={b.name}
                      type="button"
                      onClick={() => setPromoteBucket(b.name)}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                        promoteBucket === b.name
                          ? "border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {hasPublic ? (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-emerald-500"
                        />
                      ) : null}
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
              {promoteBucket ? (
                <p className="text-[11px] text-muted-foreground">
                  {promoteSelectedPublicUrl ? (
                    <>
                      已配置公网域名{" "}
                      <span className="font-mono text-foreground/80">
                        {promoteSelectedPublicUrl}
                      </span>
                      ，将生成永久公开外链
                    </>
                  ) : (
                    "该桶尚未配置公网域名，上传后将生成 1 小时临时签名链接"
                  )}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                目标目录（留空为根目录）
              </label>
              <Input
                value={promoteDir}
                onChange={(e) => setPromoteDir(e.target.value)}
                placeholder="例如：refs/ui"
                className="font-mono text-xs"
              />
            </div>

            {promoteMode === "upload" ? (
              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border/70 bg-muted/40 p-3 text-xs">
                <input
                  type="checkbox"
                  checked={promoteTrashLocal}
                  onChange={(e) => setPromoteTrashLocal(e.target.checked)}
                  className="mt-0.5 size-3.5 accent-[var(--brand)]"
                />
                <span className="space-y-0.5">
                  <span className="block font-medium text-foreground">
                    上传成功后将本地原图移入废纸篓
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    归档会保留原始格式、尺寸和元数据。上传成功且本地内容未变时，原图才会移入废纸篓。
                  </span>
                </span>
              </label>
            ) : null}
          </div>
        )}
      </Dialog>
    </>
  );
}
