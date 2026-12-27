import { useId } from "react";
import { CloudUpload } from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { MAX_PROMOTE_FILES, type PromotionAction, type PromotionPlan } from "@/lib/localPromotionPlan";
import { bucketDisplayName, resolvePublicBaseUrl } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { BucketInfo, ConnectionInfo } from "@/types";

type LocalSpacePromoteDialogProps = {
  connections: ConnectionInfo[];
  bucketsByConnection: Record<string, BucketInfo[]>;
  promotePaths: string[] | null;
  setPromotePaths: (paths: string[] | null) => void;
  promoteMode: "upload" | "link";
  promoteConnId: string;
  setPromoteConnId: (connectionId: string) => void;
  promoteBucket: string;
  setPromoteBucket: (bucket: string) => void;
  promoteDir: string;
  setPromoteDir: (directory: string) => void;
  promoteAction: PromotionAction;
  setPromoteAction: (value: PromotionAction) => void;
  promotePlan: PromotionPlan;
  promoteBuckets: BucketInfo[];
  promoteConn: ConnectionInfo | null;
  promoteSelectedPublicUrl?: string;
  promoteLinkStats: { reused: number; toUpload: number };
  busy: boolean;
  confirmPromote: () => Promise<void>;
};

function choiceClass(active: boolean) {
  return cn(
    "inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium break-all transition-colors focus-visible:ring-2 focus-visible:ring-ring",
    active
      ? "border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]"
      : "border-border text-muted-foreground hover:text-foreground",
  );
}

export function LocalSpacePromoteDialog({
  connections, bucketsByConnection, promotePaths, setPromotePaths, promoteMode,
  promoteConnId, setPromoteConnId, promoteBucket, setPromoteBucket,
  promoteDir, setPromoteDir, promoteAction, setPromoteAction, promotePlan: plan,
  promoteBuckets, promoteConn, promoteSelectedPublicUrl, promoteLinkStats,
  busy, confirmPromote,
}: LocalSpacePromoteDialogProps) {
  const { t } = useI18n();
  const dirId = useId();
  const link = promoteMode === "link";
  const archive = !link && promoteAction === "archive";
  const options = [
    { value: "original", label: t("上传原件") },
    { value: "webp", label: t("发布 WebP") },
    { value: "archive", label: t("归档原件") },
  ] as const;
  const action = link ? t("上传并复制链接")
    : archive ? t("归档并移入废纸篓")
    : promoteAction === "webp" ? t("发布 WebP") : t("上传原件");
  const hasDestination = !!promoteConn && promoteBuckets.some((b) => b.name === promoteBucket);

  return (
    <Dialog
      open={promotePaths !== null}
      title={link ? t("获取云端链接") : t("上传到 R2 桶")}
      onClose={() => { if (!busy) setPromotePaths(null); }}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => setPromotePaths(null)} disabled={busy}>
            {t("取消")}
          </Button>
          <AsyncButton
            type="button"
            variant={archive ? "destructive" : "default"}
            busy={busy}
            disabled={!hasDestination || !plan.valid}
            onClick={() => void confirmPromote()}
          >
            {action}
          </AsyncButton>
        </div>
      }
    >
      <fieldset disabled={busy} className="min-w-0 space-y-4 text-xs">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <span className="min-w-0 font-medium break-all">
            {plan.paths.length === 1 ? plan.paths[0] : t("已选 {count} 项", { count: plan.paths.length })}
            <span className="ml-2 font-normal text-muted-foreground">{formatBytes(plan.bytes)}</span>
          </span>
          <span className={plan.tooMany ? "text-destructive" : "text-muted-foreground"}>
            {t("每次最多 {count} 项，单个文件 ≤ 50 MiB", { count: MAX_PROMOTE_FILES })}
          </span>
        </div>
        {link ? (
          <div className="flex items-start gap-2.5 rounded-xl bg-muted/60 px-3 py-2.5 leading-relaxed">
            <CloudUpload aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--brand)]" />
            <div className="space-y-1">
              <p>{t("将上传 {count} 项原件并复制链接。原件可能含有 EXIF 和 GPS 信息，本地文件会保留。", { count: promoteLinkStats.toUpload })}</p>
              {promoteLinkStats.reused > 0 && (
                <p className="text-muted-foreground">
                  {t("另有 {count} 项已有上传记录。将逐项核对本地和云端版本，只复制核对成功的链接。", { count: promoteLinkStats.reused })}
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <SegmentedControl
              ariaLabel={t("上传方式")}
              value={promoteAction}
              options={options}
              onChange={setPromoteAction}
              className="h-auto w-full [&_button]:min-w-0 [&_button]:flex-1 [&_button]:px-1 [&_button]:focus-visible:ring-2 [&_button]:focus-visible:ring-ring"
            />
            <p aria-live="polite" className={cn("leading-relaxed", archive ? "text-destructive" : "text-muted-foreground")}>
              {archive
                ? t("上传含元数据的原件。云端版本和本地内容核对成功后，原件将移入废纸篓。")
                : promoteAction === "webp"
                  ? t("仅限 PNG 和 JPEG，最多 3200 万像素。宽度缩至 1920 像素以内，不放大。无损 WebP 编码，移除 EXIF 和 GPS 信息，保留本地原件。")
                  : t("保留原始内容和本地文件，包括可能存在的 EXIF 和 GPS 信息。同名文件会自动重命名。")}
            </p>
          </div>
        )}
        {(!plan.valid && plan.paths.length > 0) && (
          <div role="alert" className="space-y-1 text-destructive">
            {plan.tooMany && <p>{t("单次请选择 1 到 20 个本地文件。")}</p>}
            {plan.issues.length > 0 && (
              <ul className="app-scroll max-h-28 space-y-1 overflow-auto">
                {plan.issues.slice(0, MAX_PROMOTE_FILES).map(({ path, reason }) => (
                  <li key={path} className="break-all"><bdi>{path}</bdi> · {t(reason)}</li>
                ))}
                {plan.issues.length > MAX_PROMOTE_FILES && (
                  <li>{t("另有 {count} 项需检查", { count: plan.issues.length - MAX_PROMOTE_FILES })}</li>
                )}
              </ul>
            )}
          </div>
        )}
        {connections.length === 0 ? (
          <p className="text-muted-foreground">{t("先添加一个 R2 连接。")}</p>
        ) : (
          <>
            {connections.length > 1 && (
              <fieldset className="min-w-0">
                <legend className="mb-1.5 font-medium">{t("选择 R2 连接")}</legend>
                <div className="flex flex-wrap gap-1.5">
                  {connections.map((connection) => (
                    <button
                      key={connection.id}
                      type="button"
                      aria-pressed={promoteConnId === connection.id}
                      className={choiceClass(promoteConnId === connection.id)}
                      onClick={() => {
                        setPromoteConnId(connection.id);
                        const list = bucketsByConnection[connection.id] ?? [];
                        const preferred = link ? list.find((b) => resolvePublicBaseUrl(connection, b.name)) : undefined;
                        setPromoteBucket(connection.bucket || preferred?.name || list[0]?.name || "");
                      }}
                    >
                      {connection.name}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            <fieldset className="min-w-0 space-y-1.5">
              <legend className="mb-1.5 font-medium">{t("目标存储桶")}</legend>
              <div className="flex flex-wrap gap-1.5">
                {promoteBuckets.length === 0 && <span className="text-muted-foreground">{t("没有可用的存储桶。")}</span>}
                {promoteBuckets.map((bucket) => (
                  <button
                    key={bucket.name}
                    type="button"
                    onClick={() => setPromoteBucket(bucket.name)}
                    aria-pressed={promoteBucket === bucket.name}
                    className={choiceClass(promoteBucket === bucket.name)}
                  >
                    {resolvePublicBaseUrl(promoteConn, bucket.name) && (
                      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
                    )}
                    <bdi>{bucketDisplayName(promoteConn, bucket.name)}</bdi>
                  </button>
                ))}
              </div>
              {hasDestination && (
                <p className="text-muted-foreground break-all">
                  {promoteSelectedPublicUrl
                    ? t("公开访问域名为 {domain}", { domain: promoteSelectedPublicUrl })
                    : t("未配置公网域名。生成的签名链接有效期为 1 小时。")}
                </p>
              )}
            </fieldset>
            <div className="space-y-1.5">
              <label className="font-medium" htmlFor={dirId}>{t("目标目录")}</label>
              <Input
                id={dirId}
                value={promoteDir}
                onChange={(event) => setPromoteDir(event.target.value)}
                placeholder={t("留空上传到根目录")}
                className="font-mono text-xs"
              />
            </div>
          </>
        )}
      </fieldset>
    </Dialog>
  );
}
