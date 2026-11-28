import { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { toast } from "sonner";

import { AsyncButton } from "@/components/AsyncButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { resolvePublicBaseUrl } from "@/lib/paths";
import type { ConnectionInfo } from "@/types";
import { Dialog } from "./Dialog";

type Access = Awaited<ReturnType<typeof api.publicAccess>>;

type BucketAccessDialogProps = {
  open: boolean;
  connection: ConnectionInfo | null;
  bucket: string;
  onClose: () => void;
  onConnectionChange: (connection: ConnectionInfo) => void;
};

/**
 * Per-bucket public domain settings plus read-only Cloudflare discovery of
 * r2.dev and custom domains attached to this bucket.
 */
export function BucketAccessDialog({
  open,
  connection,
  bucket,
  onClose,
  onConnectionChange,
}: BucketAccessDialogProps) {
  const { t } = useI18n();
  const [access, setAccess] = useState<Access | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [customUrl, setCustomUrl] = useState("");

  useEffect(() => {
    if (!open || !connection || !bucket) return;
    setCustomUrl(resolvePublicBaseUrl(connection, bucket) ?? "");
    let cancelled = false;
    setLoading(true);
    setError(null);
    setAccess(null);
    void api
      .publicAccess(bucket, connection.id)
      .then((value) => {
        if (!cancelled) setAccess(value);
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, connection, bucket]);

  async function saveBucketUrl(rawUrl: string) {
    if (!connection || !bucket) return;
    const normalized = rawUrl.trim().replace(/\/+$/, "");
    setSaving(true);
    try {
      const result = await api.updateConnection(connection.id, {
        publicBaseUrls: { [bucket]: normalized },
      });
      onConnectionChange(result.connection);
      setCustomUrl(normalized);
      toast.success(
        normalized ? t("已保存该桶的公开域名") : t("已清除该桶的公开域名"),
      );
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setSaving(false);
    }
  }

  const domains = access?.customDomains ?? [];
  const currentBucketUrl = resolvePublicBaseUrl(connection, bucket) ?? "";

  return (
    <Dialog
      open={open}
      title={t("公开访问 · {bucket}", { bucket })}
      onClose={onClose}
      footer={
        <Button type="button" variant="outline" onClick={onClose}>
          {t("关闭")}
        </Button>
      }
    >
      <div className="space-y-4">
        <section className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium">{t("当前桶公开域名")}</h3>
            {currentBucketUrl ? (
              <button
                type="button"
                disabled={saving}
                className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-destructive"
                onClick={() => void saveBucketUrl("")}
              >
                {t("清除")}
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Input
              value={customUrl}
              onChange={(event) => setCustomUrl(event.target.value)}
              placeholder="https://cdn.example.com"
              spellCheck={false}
              disabled={saving}
              className="h-8 text-xs"
            />
            <AsyncButton
              type="button"
              size="sm"
              busy={saving}
              disabled={customUrl.trim().replace(/\/+$/, "") === currentBucketUrl}
              onClick={() => void saveBucketUrl(customUrl)}
            >
              {t("保存")}
            </AsyncButton>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t("仅作用于当前桶，分享链接、预览和复制 Markdown 时会使用该域名生成永久直链。")}
          </p>
        </section>

        {loading ? (
          <div className="space-y-4" aria-label={t("读取 Cloudflare 域名状态…")}>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="h-4 w-14 animate-pulse rounded bg-muted-foreground/15" />
                <div className="h-5 w-12 animate-pulse rounded-full bg-muted-foreground/15" />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2">
                <div className="h-4 w-48 animate-pulse rounded bg-muted-foreground/12" />
                <div className="h-6 w-16 animate-pulse rounded bg-muted-foreground/15" />
              </div>
            </div>
            <div className="space-y-2">
              <div className="h-4 w-20 animate-pulse rounded bg-muted-foreground/15" />
              <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2">
                <div className="h-4 w-40 animate-pulse rounded bg-muted-foreground/12" />
                <div className="h-6 w-16 animate-pulse rounded bg-muted-foreground/15" />
              </div>
            </div>
          </div>
        ) : error ? (
          <div className="rounded-md border border-border/70 px-3 py-2 text-xs text-muted-foreground animate-in fade-in-0 duration-200">
            <p>{t("未自动检测到 Cloudflare 域名（仍可在上方手动填写）：")}</p>
            <p className="mt-1 text-[11px] opacity-80">{error}</p>
          </div>
        ) : access ? (
          <div className="space-y-4 animate-in fade-in-0 duration-200">
            <section className="space-y-2">
              <header className="flex items-center justify-between">
                <h3 className="text-sm font-medium">r2.dev</h3>
                <Badge variant={access.managed.enabled ? "secondary" : "outline"}>
                  {access.managed.enabled ? t("已开启") : t("未开启")}
                </Badge>
              </header>
              {access.managed.domain ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
                  <span className="min-w-0 truncate text-sm">{access.managed.domain}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={saving}
                    onClick={() => void saveBucketUrl(`https://${access.managed.domain!}`)}
                  >
                    {t("用这个域名")}
                  </Button>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {t("r2.dev 是开发用域名，有速率限制，不建议生产使用。")}
                </p>
              )}
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-medium">{t("自定义域名")}</h3>
              {domains.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("这个桶还没有绑定自定义域名。")}
                </p>
              ) : (
                domains.map((item) => (
                  <div
                    key={item.domain}
                    className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2"
                  >
                    <span className="min-w-0 truncate text-sm">
                      {item.domain}
                      {item.enabled ? null : (
                        <span className="ml-2 text-xs text-muted-foreground">{t("未生效")}</span>
                      )}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={saving}
                      onClick={() => void saveBucketUrl(`https://${item.domain}`)}
                    >
                      {t("用这个域名")}
                    </Button>
                  </div>
                ))
              )}
            </section>

            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <Globe className="mt-0.5 size-3.5 shrink-0" />
              {t("上方状态从 Cloudflare 只读同步，选用后仅保存在本机，不会改动 Cloudflare 配置。")}
            </p>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
