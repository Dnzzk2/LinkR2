import { useEffect, useState } from "react";
import { Check, ChevronRight, Copy, Plus, Trash2 } from "lucide-react";
import { notify } from "@/lib/notify";

import { AsyncButton } from "@/components/AsyncButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { resolvePublicBaseUrl } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { ConnectionInfo } from "@/types";
import { Dialog } from "./Dialog";

type Access = Awaited<ReturnType<typeof api.publicAccess>>;
type Zone = { id: string; name: string };
type CustomDomainConflict = {
  domain: string;
  records: Array<{
    id: string | null;
    type: string;
    name: string;
    content: string;
    proxied: boolean | null;
  }>;
  workerRoutes: Array<{
    id: string | null;
    pattern: string;
    script: string;
  }>;
};

type BucketAccessDialogProps = {
  open: boolean;
  connection: ConnectionInfo | null;
  bucket: string;
  onClose: () => void;
  onConnectionChange: (connection: ConnectionInfo) => void;
};

/**
 * Per-bucket public access management: live Cloudflare r2.dev toggle, custom
 * domain binding/unbinding, and local active public-URL selection.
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
  const [zones, setZones] = useState<Zone[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingUrl, setSavingUrl] = useState(false);
  const [togglingManaged, setTogglingManaged] = useState(false);
  const [bindingDomain, setBindingDomain] = useState(false);
  const [removingDomain, setRemovingDomain] = useState<string | null>(null);

  const [bindOpen, setBindOpen] = useState(false);
  const [newDomain, setNewDomain] = useState("");
  const [selectedZoneId, setSelectedZoneId] = useState("");
  const [domainConflicts, setDomainConflicts] = useState<CustomDomainConflict | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const accessHeightRef = useAnimatedHeight<HTMLDivElement>(260);
  const [manualUrl, setManualUrl] = useState("");

  useEffect(() => {
    if (!open || !connection || !bucket) return;
    const saved = resolvePublicBaseUrl(connection, bucket) ?? "";
    setManualUrl(saved);
    setBindOpen(false);
    setManualOpen(false);
    setNewDomain("");
    setDomainConflicts(null);
    let cancelled = false;
    setLoading(true);
    setError(null);
    setAccess(null);

    void Promise.all([
      api.publicAccess(bucket, connection.id),
      api.cloudflareZones(connection.id).catch(() => ({ zones: [] as Zone[] })),
    ])
      .then(([accessValue, zoneResult]) => {
        if (cancelled) return;
        setAccess(accessValue);
        setZones(zoneResult.zones);
        if (zoneResult.zones.length > 0) {
          setSelectedZoneId((prev) =>
            zoneResult.zones.some((z) => z.id === prev) ? prev : zoneResult.zones[0].id,
          );
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setError(messageOf(cause));
          setManualOpen(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, connection?.id, bucket]);

  async function refreshAccess() {
    if (!connection || !bucket) return;
    const fresh = await api.publicAccess(bucket, connection.id);
    setAccess(fresh);
  }

  async function saveBucketUrl(rawUrl: string) {
    if (!connection || !bucket) return;
    const normalized = rawUrl.trim().replace(/\/+$/, "");
    setSavingUrl(true);
    try {
      const result = await api.updateConnection(connection.id, {
        publicBaseUrls: { [bucket]: normalized },
      });
      onConnectionChange(result.connection);
      setManualUrl(normalized);
      notify(
        normalized ? t("已保存该桶的公开域名") : t("已清除该桶的公开域名"), "success"
      );
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setSavingUrl(false);
    }
  }

  async function toggleManaged() {
    if (!connection || !bucket || !access || togglingManaged) return;
    const nextEnabled = !access.managed.enabled;
    setTogglingManaged(true);
    try {
      const result = await api.setManagedPublicAccess(bucket, nextEnabled, connection.id);
      setAccess((current) =>
        current
          ? {
              ...current,
              managed: {
                ...current.managed,
                enabled: result.enabled,
                domain: result.domain ?? current.managed.domain,
              },
            }
          : current,
      );
      notify(nextEnabled ? t("已开启 r2.dev") : t("已关闭 r2.dev"), "success");
      if (nextEnabled && result.domain && !resolvePublicBaseUrl(connection, bucket)) {
        await saveBucketUrl(`https://${result.domain}`);
      }
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setTogglingManaged(false);
    }
  }

  async function bindCustomDomain(confirmed = false) {
    if (!connection || !bucket || bindingDomain) return;
    const zone = zones.find((item) => item.id === selectedZoneId);
    const raw = newDomain.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    if (!raw || !zone) return;
    const fqdn = raw.includes(".") ? raw : `${raw}.${zone.name}`;
    setBindingDomain(true);
    try {
      if (!confirmed) {
        try {
          const check = await api.customDomainConflicts(
            bucket,
            fqdn,
            zone.id,
            connection.id,
          );
          if (check.records.length > 0 || check.workerRoutes.length > 0) {
            setDomainConflicts({
              domain: fqdn,
              records: check.records,
              workerRoutes: check.workerRoutes,
            });
            return;
          }
        } catch {
          // DNS record listing needs Zone DNS:Read, which the R2 token does not
          // always have. Let Cloudflare's bind endpoint validate the conflict
          // itself instead of blocking with an "unable to check" warning.
        }
      }
      setDomainConflicts(null);
      await api.addCustomDomain(bucket, fqdn, zone.id, connection.id);
      await refreshAccess();
      setNewDomain("");
      setBindOpen(false);
      notify(t("已绑定域名 {domain}", { domain: fqdn }), "success");
      if (!resolvePublicBaseUrl(connection, bucket)) {
        await saveBucketUrl(`https://${fqdn}`);
      }
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setBindingDomain(false);
    }
  }

  async function unbindCustomDomain(domain: string) {
    if (!connection || !bucket || removingDomain) return;
    setRemovingDomain(domain);
    try {
      await api.removeCustomDomain(bucket, domain, connection.id);
      setAccess((current) =>
        current
          ? {
              ...current,
              customDomains: current.customDomains.filter((d) => d.domain !== domain),
            }
          : current,
      );
      if (resolvePublicBaseUrl(connection, bucket) === `https://${domain}`) {
        await saveBucketUrl("");
      }
      notify(t("已解绑域名 {domain}", { domain }), "success");
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setRemovingDomain(null);
    }
  }

  async function copyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      notify(t("已复制"), "success");
    } catch {
      notify(t("复制失败，请手动选择。"), "error");
    }
  }

  const domains = access?.customDomains ?? [];
  const currentBucketUrl = resolvePublicBaseUrl(connection, bucket) ?? "";
  const managedUrl = access?.managed.domain ? `https://${access.managed.domain}` : "";
  const isManagedActive = Boolean(managedUrl && currentBucketUrl === managedUrl);
  const selectedZone = zones.find((z) => z.id === selectedZoneId);

  return (
    <Dialog
      open={open}
      title={t("公开访问 · {bucket}", { bucket })}
      initialFocus={false}
      onClose={onClose}
      footer={
        <Button type="button" variant="outline" onClick={onClose}>
          {t("关闭")}
        </Button>
      }
    >
      <div ref={accessHeightRef} className="divide-y divide-border/60">
        {loading ? (
          <div className="space-y-5 py-1" aria-label={t("读取 Cloudflare 域名状态…")}>
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="h-4 w-16 animate-pulse rounded bg-muted" />
                <div className="h-3 w-48 animate-pulse rounded bg-muted/70" />
              </div>
              <div className="h-5 w-9 animate-pulse rounded-full bg-muted" />
            </div>
            <div className="space-y-2.5 border-t border-border/60 pt-4">
              <div className="flex items-center justify-between">
                <div className="h-4 w-24 animate-pulse rounded bg-muted" />
                <div className="h-6 w-18 animate-pulse rounded bg-muted" />
              </div>
              <div className="flex items-center justify-between py-1">
                <div className="h-4 w-44 animate-pulse rounded bg-muted/80" />
                <div className="h-6 w-16 animate-pulse rounded bg-muted" />
              </div>
            </div>
          </div>
        ) : error ? (
          <div className="pb-4 text-xs text-muted-foreground">
            <p>{t("未自动检测到 Cloudflare 域名（仍可在下方手动填写）：")}</p>
            <p className="mt-1 text-[11px] opacity-75">{error}</p>
          </div>
        ) : access ? (
          <>
            {/* Section 1: r2.dev managed domain */}
            <section className="pb-4">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <h3 className="text-sm font-medium text-foreground">r2.dev</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("r2.dev 是开发用域名，有速率限制，不建议生产使用。")}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={access.managed.enabled}
                  aria-label="r2.dev"
                  disabled={togglingManaged}
                  onClick={() => void toggleManaged()}
                  className={cn(
                    "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] disabled:opacity-50",
                    access.managed.enabled ? "bg-foreground" : "bg-muted-foreground/30",
                  )}
                >
                  <span
                    className={cn(
                      "pointer-events-none block size-4 rounded-full bg-background shadow-xs transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                      access.managed.enabled ? "translate-x-[18px]" : "translate-x-[2px]",
                    )}
                  />
                </button>
              </div>

              <div
                className={cn(
                  "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  access.managed.enabled && managedUrl
                    ? "grid-rows-[1fr] opacity-100"
                    : "grid-rows-[0fr] opacity-0",
                )}
              >
                <div className="overflow-hidden">
                  <div className="mt-3 flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2">
                    <span className="min-w-0 truncate font-mono text-xs text-foreground">
                      {access.managed.domain}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className="text-muted-foreground hover:text-foreground"
                        aria-label={t("复制")}
                        onClick={() => void copyUrl(managedUrl)}
                      >
                        <Copy />
                      </Button>
                      {isManagedActive ? (
                        <span className="inline-flex h-6 min-w-[4.75rem] items-center justify-center gap-1 rounded-full bg-foreground/8 px-2 text-[11px] font-medium text-foreground">
                          <Check className="size-3" />
                          {t("当前直链")}
                        </span>
                      ) : (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="min-w-[4.75rem]"
                          disabled={savingUrl}
                          onClick={() => void saveBucketUrl(managedUrl)}
                        >
                          {t("设为直链")}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Section 2: Custom domains */}
            <section className="py-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium text-foreground">{t("自定义域名")}</h3>
                {zones.length > 0 ? (
                  <AsyncButton
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="gap-1 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      const next = !bindOpen;
                      setBindOpen(next);
                      if (!next) setDomainConflicts(null);
                    }}
                  >
                    <Plus className="size-3.5" />
                    {bindOpen ? t("取消") : t("绑定域名")}
                  </AsyncButton>
                ) : null}
              </div>

              <div
                className={cn(
                  "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  bindOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                )}
              >
                <div className="overflow-hidden">
                  <div className="mt-3 space-y-2 rounded-lg bg-muted/35 p-3">
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        value={newDomain}
                        onChange={(event) => {
                          setNewDomain(event.target.value);
                          setDomainConflicts(null);
                        }}
                        placeholder={
                          selectedZone ? `cdn.${selectedZone.name}` : "cdn.example.com"
                        }
                        spellCheck={false}
                        disabled={bindingDomain || !bindOpen}
                        className="h-8 flex-1 text-xs"
                      />
                      {zones.length > 1 ? (
                        <Select
                          value={selectedZoneId}
                          onValueChange={(value) => {
                            setSelectedZoneId(value);
                            setDomainConflicts(null);
                          }}
                          disabled={bindingDomain}
                        >
                          <SelectTrigger size="sm" className="h-8 w-full text-xs sm:w-40">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {zones.map((zone) => (
                              <SelectItem key={zone.id} value={zone.id}>
                                {zone.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : null}
                      <AsyncButton
                        type="button"
                        size="sm"
                        className="h-8 shrink-0"
                        busy={bindingDomain}
                        disabled={
                          !newDomain.trim() ||
                          !selectedZoneId ||
                          Boolean(domainConflicts)
                        }
                        onClick={() => void bindCustomDomain()}
                      >
                        {t("绑定")}
                      </AsyncButton>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {t(
                        "将在 Cloudflare 自动添加 DNS 记录并签发 HTTPS 证书；如果该主机名已有记录，会被替换。",
                      )}
                    </p>
                    {domainConflicts ? (
                      <div
                        role="alert"
                        className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed text-amber-800 dark:text-amber-200"
                      >
                        {domainConflicts.records.length > 0 ? (
                          <>
                            <p className="font-medium">
                              {t("这个主机名已经有 DNS 记录：{domain}", {
                                domain: domainConflicts.domain,
                              })}
                            </p>
                            <p className="mt-1">
                              {t(
                                "继续绑定会覆盖 Cloudflare 中的这些记录。如果它属于其他服务，请先修改子域名或到 Cloudflare DNS 删除记录。",
                              )}
                            </p>
                            <ul className="mt-1.5 space-y-0.5 font-mono">
                              {domainConflicts.records.slice(0, 4).map((record) => (
                                <li
                                  key={
                                    record.id ??
                                    `${record.type}:${record.name}:${record.content}`
                                  }
                                  
                                  className="truncate"
                                >
                                  {record.type} · {record.content || "—"}
                                </li>
                              ))}
                              {domainConflicts.records.length > 4 ? (
                                <li>+{domainConflicts.records.length - 4}</li>
                              ) : null}
                            </ul>
                          </>
                        ) : null}
                        {domainConflicts.workerRoutes.length > 0 ? (
                          <div className={domainConflicts.records.length > 0 ? "mt-2" : undefined}>
                            <p className="font-medium">
                              {t("这个域名会被以下 Worker 路由优先接管：")}
                            </p>
                            <ul className="mt-1.5 space-y-0.5 font-mono">
                              {domainConflicts.workerRoutes.slice(0, 4).map((route) => (
                                <li key={route.id ?? route.pattern} className="truncate">
                                  {route.pattern} → {route.script}
                                </li>
                              ))}
                              {domainConflicts.workerRoutes.length > 4 ? (
                                <li>+{domainConflicts.workerRoutes.length - 4}</li>
                              ) : null}
                            </ul>
                            <p className="mt-1">
                              {t(
                                "Worker Routes 会先于 R2 自定义域名处理请求，访问可能返回 Worker 的 404。请到 Workers Routes 删除或缩小匹配该域名的路由。",
                              )}
                            </p>
                          </div>
                        ) : null}
                        <div className="mt-2 flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-8"
                            onClick={() => setDomainConflicts(null)}
                          >
                            {t("取消")}
                          </Button>
                          <AsyncButton
                            type="button"
                            size="sm"
                            className="h-8"
                            busy={bindingDomain}
                            onClick={() => void bindCustomDomain(true)}
                          >
                            {t("仍然绑定")}
                          </AsyncButton>
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>

              {domains.length === 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t("这个桶还没有绑定自定义域名。")}
                </p>
              ) : (
                <ul className="mt-2.5 divide-y divide-border/50">
                  {domains.map((item) => {
                    const url = `https://${item.domain}`;
                    const isActive = currentBucketUrl === url;
                    const busy = removingDomain === item.domain;
                    return (
                      <li
                        key={item.domain}
                        className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                      >
                        <div data-optical-font="mono" className="flex min-w-0 items-center gap-2">
                          <span
                            data-slot="status-dot"
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              item.enabled ? "bg-emerald-500" : "bg-amber-500",
                            )}
                          />
                          <span className="truncate font-mono text-xs text-foreground">
                            {item.domain}
                          </span>
                          {!item.enabled ? (
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              {t("未生效")}
                            </span>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            className="text-muted-foreground hover:text-foreground"
                            aria-label={t("复制")}
                            onClick={() => void copyUrl(url)}
                          >
                            <Copy />
                          </Button>
                          {isActive ? (
                            <span
                              data-optical-pill="fixed"
                              className="inline-flex h-6 min-w-[4.75rem] items-center justify-center gap-1 rounded-full bg-foreground/8 px-2 text-[11px] font-medium text-foreground"
                            >
                              <Check className="size-3" />
                              {t("当前直链")}
                            </span>
                          ) : (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              className="min-w-[4.75rem]"
                              disabled={savingUrl || busy}
                              onClick={() => void saveBucketUrl(url)}
                            >
                              {t("设为直链")}
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={busy}
                            aria-label={t("解绑")}
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => void unbindCustomDomain(item.domain)}
                          >
                            <Trash2 />
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </>
        ) : null}

        {/* Section 3: Collapsible manual override */}
        <section className="pt-3.5">
          <button
            type="button"
            aria-expanded={manualOpen}
            onClick={() => setManualOpen((v) => !v)}
            className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <span className="min-w-0 truncate font-medium">
              {t("手动指定公开直链")}
              {currentBucketUrl && !manualOpen ? (
                <span className="ml-1.5 font-mono font-normal text-foreground/75">
                  · {currentBucketUrl.replace(/^https?:\/\//, "")}
                </span>
              ) : null}
            </span>
            <ChevronRight
              className={cn(
                "size-3.5 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                manualOpen && "rotate-90",
              )}
            />
          </button>

          <div
            className={cn(
              "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
              manualOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
            )}
          >
            <div className="overflow-hidden">
              <div className="mt-3 space-y-2">
                <div className="flex items-center gap-2">
                  <Input
                    value={manualUrl}
                    onChange={(event) => setManualUrl(event.target.value)}
                    placeholder="https://cdn.example.com"
                    spellCheck={false}
                    disabled={savingUrl || !manualOpen}
                    className="h-8 text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-8 px-2 text-xs text-muted-foreground hover:text-destructive"
                    disabled={savingUrl || !currentBucketUrl}
                    onClick={() => void saveBucketUrl("")}
                  >
                    {t("清除")}
                  </Button>
                  <AsyncButton
                    type="button"
                    size="sm"
                    className="h-8"
                    busy={savingUrl}
                    disabled={manualUrl.trim().replace(/\/+$/, "") === currentBucketUrl}
                    onClick={() => void saveBucketUrl(manualUrl)}
                  >
                    {t("保存")}
                  </AsyncButton>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {t("仅作用于当前桶，分享链接、预览和复制 Markdown 时会使用该域名生成永久直链。")}
                </p>
              </div>
            </div>
          </div>
        </section>
      </div>
    </Dialog>
  );
}
