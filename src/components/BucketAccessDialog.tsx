import { useEffect, useState } from "react";
import { Globe, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { messageOf } from "@/lib/format";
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
 * Read-only view of a bucket's public access: the r2.dev domain and any custom
 * domains. Uses the account's Cloudflare API token (R2:Read, Zone:Read).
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

  useEffect(() => {
    if (!open || !connection || !bucket) return;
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

  async function useDomain(domain: string) {
    if (!connection) return;
    setSaving(true);
    try {
      const result = await api.updateConnection(connection.id, {
        publicBaseUrl: `https://${domain}`,
      });
      onConnectionChange(result.connection);
      toast.success(t("已设为这个连接的公开域名"));
      onClose();
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setSaving(false);
    }
  }

  const domains = access?.customDomains ?? [];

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
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> {t("读取中…")}
          </p>
        ) : error ? (
          <div className="rounded-md border border-border px-3 py-2 text-sm">
            <p className="text-destructive">{error}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("需要在连接里配置带 R2:Read 权限的 Cloudflare API Token。")}
            </p>
          </div>
        ) : access ? (
          <>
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
                    onClick={() => void useDomain(access.managed.domain!)}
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
                      onClick={() => void useDomain(item.domain)}
                    >
                      {t("用这个域名")}
                    </Button>
                  </div>
                ))
              )}
            </section>

            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <Globe className="mt-0.5 size-3.5 shrink-0" />
              {t("公开访问是桶级别的；这里只读取状态，不会改动 Cloudflare 配置。")}
            </p>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
