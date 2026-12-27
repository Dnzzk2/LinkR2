import { useId, useState } from "react";
import { ArrowUpRight, KeyRound, ShieldCheck } from "lucide-react";

import { Dialog } from "@/components/Dialog";
import { AsyncButton } from "@/components/AsyncButton";
import { Button } from "@/components/ui/button";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n";
import { messageOf } from "@/lib/format";
import { cfApiTokenTemplateUrl, openExternalUrl } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type { ConnectionFixMode, ConnectionInfo, ConnectionIssue } from "@/types";

type ConnectionFixDialogProps = {
  connection: ConnectionInfo | null;
  initialMode: ConnectionFixMode;
  issue: ConnectionIssue | null;
  onClose: () => void;
  /** Pin the connection to a bucket; resolves once the bucket is open. */
  onApplyBucket: (bucketName: string) => Promise<void>;
  /** Re-check the current configuration without changing it. */
  onRetry: () => Promise<void>;
  onEditCredentials: () => void;
};

type FixMode = "bucket" | "token";

/**
 * Two ways out of a connection that cannot list buckets:
 *   1. pin it to the one bucket the token can reach (fastest, no new secret);
 *   2. create a token with ListBuckets and paste the new secret.
 *
 * The panel height animates between the two so switching never jumps.
 */
export function ConnectionFixDialog({
  connection,
  initialMode,
  issue,
  onClose,
  onApplyBucket,
  onRetry,
  onEditCredentials,
}: ConnectionFixDialogProps) {
  const { t } = useI18n();
  const bucketFieldId = useId();
  const [mode, setMode] = useState<FixMode>("bucket");
  const [bucketName, setBucketName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelHeightRef = useAnimatedHeight<HTMLDivElement>(260);
  const [retrying, setRetrying] = useState(false);

  const open = connection !== null;
  const resetKey = open ? `${connection.id}\0${initialMode}` : null;
  const [prevResetKey, setPrevResetKey] = useState<string | null>(resetKey);
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    if (open) {
      setMode(initialMode);
      setBucketName("");
      setError(null);
      setBusy(false);
      setRetrying(false);
    }
  }

  async function applyBucket() {
    const name = bucketName.trim();
    if (!name) {
      setError(t("请填写桶名。"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onApplyBucket(name);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  async function retry() {
    setRetrying(true);
    setError(null);
    try {
      await onRetry();
      onClose();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setRetrying(false);
    }
  }

  const bucketScoped = issue?.code === "list_buckets_denied";

  return (
    <Dialog
      open={open}
      title={t("修复连接")}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <AsyncButton
            type="button"
            variant="outline"
            size="sm"
            busy={retrying}
            spinnerDelay={0}
            disabled={busy}
            onClick={() => void retry()}
          >
            {t("重新检测")}
          </AsyncButton>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              {t("取消")}
            </Button>
            <AsyncButton
              type="button"
              busy={mode === "bucket" && busy}
              onClick={() => {
                if (mode === "bucket") {
                  void applyBucket();
                } else {
                  onEditCredentials();
                }
              }}
            >
              {t(mode === "bucket" ? "保存并打开" : "重新填写凭证")}
            </AsyncButton>
          </div>
        </div>
      }
    >
      <div className="space-y-4 py-1">
        <p className="text-sm text-muted-foreground text-pretty">
          {bucketScoped
            ? t(
                "这个 Token 只被授权访问一个桶，所以没有列桶权限。选一种方式，连接就可以正常使用。",
              )
            : t("这个连接暂时不可用。可以重新检测，或换一个有效的 Token。")}
        </p>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            aria-pressed={mode === "bucket"}
            onClick={() => {
              setMode("bucket");
              setError(null);
            }}
            className={cn(
              "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-[background-color,border-color,box-shadow] duration-[var(--duration-sm)] ease-[var(--ease-out)]",
              mode === "bucket"
                ? "border-border bg-muted/60 shadow-xs"
                : "border-transparent bg-muted/25 hover:bg-muted/40",
            )}
          >
            <span className="flex items-center gap-1.5 text-sm font-medium">
              <KeyRound className="size-4 text-muted-foreground" />
              {t("限定到一个桶")}
            </span>
            <span className="text-xs text-muted-foreground">{t("不用换 Token")}</span>
          </button>

          <button
            type="button"
            aria-pressed={mode === "token"}
            onClick={() => {
              setMode("token");
              setError(null);
            }}
            className={cn(
              "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-[background-color,border-color,box-shadow] duration-[var(--duration-sm)] ease-[var(--ease-out)]",
              mode === "token"
                ? "border-border bg-muted/60 shadow-xs"
                : "border-transparent bg-muted/25 hover:bg-muted/40",
            )}
          >
            <span className="flex items-center gap-1.5 text-sm font-medium">
              <ShieldCheck className="size-4 text-muted-foreground" />
              {t("换一个有权限的 Token")}
            </span>
            <span className="text-xs text-muted-foreground">{t("单 Token 自动派生 S3 密钥")}</span>
          </button>
        </div>

        <div ref={panelHeightRef} className="fix-panel">
          <div key={mode} className="animate-list-enter">
            {mode === "bucket" ? (
              <div className="space-y-3">
                <Field>
                  <FieldLabel htmlFor={bucketFieldId}>{t("桶名")}</FieldLabel>
                  <Input
                    id={bucketFieldId}
                    value={bucketName}
                    onChange={(event) => {
                      setBucketName(event.target.value);
                      setError(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void applyBucket();
                      }
                    }}
                    placeholder="my-bucket"
                    spellCheck={false}
                    autoComplete="off"
                    autoFocus
                  />
                </Field>
                <p className="text-xs text-muted-foreground text-pretty">
                  {t(
                    "填 Token 能访问的那个桶。保存后 LinkR2 直接打开它，不再请求桶列表。",
                  )}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <ol className="space-y-2.5 text-sm">
                  {[
                    t("打开 Cloudflare，确认目标账号和预选权限（含 Billing Read）。"),
                    t("直接点击 Continue to summary → Create Token 生成并复制令牌。"),
                    t("回到连接设置粘贴该 API Token，LinkR2 会自动派生并更新 S3 密钥。"),
                  ].map((step, index) => (
                    <li key={step} className="flex items-start gap-2.5">
                      <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-medium text-muted-foreground tabular-nums">
                        {index + 1}
                      </span>
                      <span className="min-w-0 text-muted-foreground text-pretty">{step}</span>
                    </li>
                  ))}
                </ol>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void openExternalUrl(cfApiTokenTemplateUrl(connection?.accountId ?? connection?.accountKey))}
                  >
                    {t("一键前往 Cloudflare 生成")}
                    <ArrowUpRight className="opacity-60" />
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground text-pretty">
                  {t(
                    "Billing Read 仅用于读取账期，文件操作无需此权限。",
                  )}
                </p>
              </div>
            )}
          </div>
        </div>

        <FieldError reserveSpace>{error}</FieldError>
      </div>
    </Dialog>
  );
}
