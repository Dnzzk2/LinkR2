import { useEffect, useId, useState } from "react";
import { ArrowUpRight, KeyRound, ShieldCheck } from "lucide-react";

import { Dialog } from "@/components/Dialog";
import { AsyncButton } from "@/components/AsyncButton";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n";
import { messageOf } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ConnectionFixMode, ConnectionInfo, ConnectionIssue } from "@/types";

const TOKEN_URL = "https://dash.cloudflare.com/?to=/:account/r2/api-tokens";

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
  const [retrying, setRetrying] = useState(false);

  const open = connection !== null;

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setBucketName("");
    setError(null);
    setBusy(false);
    setRetrying(false);
  }, [open, connection?.id, initialMode]);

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
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            disabled={busy || retrying}
            onClick={() => void retry()}
          >
            {retrying ? t("正在检测…") : t("重新检测")}
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              {t("取消")}
            </Button>
            {mode === "bucket" ? (
              <AsyncButton
                type="button"
                busy={busy}
                spinnerDelay={0}
                onClick={() => void applyBucket()}
              >
                {t("保存并打开")}
              </AsyncButton>
            ) : (
              <Button type="button" onClick={onEditCredentials}>
                {t("重新填写凭证")}
              </Button>
            )}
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
            <span className="text-xs text-muted-foreground">{t("需要新的 Secret")}</span>
          </button>
        </div>

        <div className="fix-panel">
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
                    t("打开 R2 的 Manage API Tokens，新建一个 Token。"),
                    t("权限选 Object Read & Write；要列桶就选 Admin Read & Write。"),
                    t("Secret 只显示一次，复制后填到连接设置里。"),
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
                    onClick={() => window.open(TOKEN_URL, "_blank", "noopener")}
                  >
                    {t("打开 Dashboard")}
                    <ArrowUpRight className="opacity-60" />
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground text-pretty">
                  {t(
                    "只想用一个桶？创建 Token 时选 Specify bucket，再回到左边填桶名，效果一样。",
                  )}
                </p>
              </div>
            )}
          </div>
        </div>

        {error ? (
          <div className="animate-list-enter">
            <FieldError>{error}</FieldError>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
