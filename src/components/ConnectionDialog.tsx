import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ChevronRight, CircleHelp, ExternalLink, KeyRound, ShieldCheck } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import {
  CF_API_TOKEN_TEMPLATE_URL,
  CF_R2_S3_TOKEN_URL,
  openExternalUrl,
} from "@/lib/platform";
import { settleSpinner } from "@/lib/timing";
import { cn } from "@/lib/utils";
import type { ConnectionInfo, ConnectionInput } from "@/types";
import { AsyncButton } from "./AsyncButton";
import { Dialog } from "./Dialog";

type ConnectionDialogProps = {
  open: boolean;
  connection?: ConnectionInfo | null;
  onClose: () => void;
  onSaved: (connection: ConnectionInfo) => void;
};

export function ConnectionDialog({
  open,
  connection,
  onClose,
  onSaved,
}: ConnectionDialogProps) {
  const formId = useId();
  const endpointRef = useRef<HTMLInputElement>(null);
  const [displayConnection, setDisplayConnection] = useState<ConnectionInfo | null>(
    connection ?? null,
  );
  const shownConnection = open ? (connection ?? null) : displayConnection;
  const editing = Boolean(shownConnection);
  const [name, setName] = useState("");
  const [accountLabel, setAccountLabel] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [bucket, setBucket] = useState("");
  const [analyticsToken, setAnalyticsToken] = useState("");
  const [clearToken, setClearToken] = useState(false);
  const [editingS3Keys, setEditingS3Keys] = useState(false);
  const [editingCfToken, setEditingCfToken] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(connection?.name ?? "");
    setAccountLabel(connection?.accountLabel ?? "");
    setEndpoint(connection?.endpoint ?? "");
    setBucket(connection?.bucket ?? "");
    setAccessKeyId("");
    setSecretAccessKey("");
    setAnalyticsToken("");
    setClearToken(false);
    setEditingS3Keys(!connection);
    setEditingCfToken(!connection);
    setHelpOpen(false);
    setAdvancedOpen(Boolean(connection?.bucket));
    setError(null);
    setDisplayConnection(connection ?? null);
    if (connection) return;
    const frame = requestAnimationFrame(() => {
      endpointRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, connection]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    if (!endpoint.trim()) {
      setError(t("Account ID 或 Endpoint 要填。"));
      return;
    }
    if (!editing && (!accessKeyId.trim() || !secretAccessKey.trim())) {
      setError(t("Access Key 和 Secret 都要填。"));
      return;
    }
    if (accessKeyId.trim() && !secretAccessKey.trim()) {
      setError(t("还要填 Secret。"));
      return;
    }
    if (!accessKeyId.trim() && secretAccessKey.trim()) {
      setError(t("Access Key 和 Secret 都要填。"));
      return;
    }

    const input = endpoint.trim();
    const resolvedEndpoint = /^[0-9a-f]{32}$/i.test(input)
      ? `https://${input}.r2.cloudflarestorage.com`
      : input;

    const base: ConnectionInput = {
      name: name.trim() || undefined,
      accountLabel: accountLabel.trim() || undefined,
      endpoint: resolvedEndpoint,
      accessKeyId: accessKeyId.trim(),
      secretAccessKey: secretAccessKey.trim(),
      bucket: bucket.trim() || undefined,
      analyticsToken: analyticsToken.trim() || undefined,
    };

    const startedAt = performance.now();
    setBusy(true);
    setError(null);
    try {
      const result = connection
        ? await api.updateConnection(connection.id, {
            name: base.name,
            accountLabel: base.accountLabel ?? "",
            endpoint: base.endpoint,
            bucket: bucket.trim(),
            ...(clearToken
              ? { analyticsToken: "" }
              : analyticsToken.trim()
                ? { analyticsToken: analyticsToken.trim() }
                : {}),
            ...(base.accessKeyId
              ? {
                  accessKeyId: base.accessKeyId,
                  secretAccessKey: base.secretAccessKey,
                }
              : {}),
          })
        : await api.createConnection(base);
      onSaved(result.connection);
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt, 1000);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  const hasSavedCfToken = Boolean(shownConnection?.hasAnalyticsToken && !clearToken);

  return (
    <Dialog
      open={open}
      title={t(editing ? "编辑连接" : "添加连接")}
      initialFocus={!editing}
      onClose={() => {
        if (busy) return;
        onClose();
      }}
      className="sm:max-w-lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
          >
            {t("取消")}
          </Button>
          <AsyncButton type="submit" form={formId} busy={busy}>
            {t("保存")}
          </AsyncButton>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit}>
        <FieldGroup className="gap-4 sm:grid sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="connection-name">{t("名称")}</FieldLabel>
            <Input
              id="connection-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Personal R2"
              disabled={busy}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="connection-account-label">{t("账号名称")}</FieldLabel>
            <Input
              id="connection-account-label"
              value={accountLabel}
              onChange={(event) => setAccountLabel(event.target.value)}
              placeholder={t("例如 name@example.com")}
              disabled={busy}
            />
          </Field>

          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="connection-endpoint">Account ID / Endpoint</FieldLabel>
            <Input
              id="connection-endpoint"
              ref={endpointRef}
              value={endpoint}
              onChange={(event) => setEndpoint(event.target.value)}
              placeholder={t("32 位 Account ID 或 https://…")}
              spellCheck={false}
              disabled={busy}
            />
          </Field>

          {editing ? (
            <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3 sm:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <KeyRound className="size-3.5 text-muted-foreground" />
                  <span className="font-medium">{t("R2 S3 密钥")}</span>
                  <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                    {t("已配置")}
                  </Badge>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setEditingS3Keys((v) => !v);
                    setAccessKeyId("");
                    setSecretAccessKey("");
                  }}
                >
                  {editingS3Keys ? t("取消更换") : t("更换密钥")}
                </Button>
              </div>

              <div
                className={cn(
                  "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  editingS3Keys ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                )}
              >
                <div className="overflow-hidden">
                  <div className="grid gap-3 pt-2 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="connection-access">Access Key ID</FieldLabel>
                      <Input
                        id="connection-access"
                        value={accessKeyId}
                        onChange={(event) => setAccessKeyId(event.target.value)}
                        placeholder={t("输入新的 Access Key ID")}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={busy || !editingS3Keys}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="connection-secret">Secret Access Key</FieldLabel>
                      <Input
                        id="connection-secret"
                        type="password"
                        value={secretAccessKey}
                        onChange={(event) => setSecretAccessKey(event.target.value)}
                        placeholder={t("输入新的 Secret")}
                        autoComplete="off"
                        disabled={busy || !editingS3Keys}
                      />
                    </Field>
                  </div>
                </div>
              </div>

              <div className="border-t border-border/60 pt-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <ShieldCheck className="size-3.5 text-muted-foreground" />
                    <span className="font-medium">Cloudflare API Token</span>
                    <Badge
                      variant={hasSavedCfToken ? "secondary" : "outline"}
                      className="h-5 px-1.5 text-[10px]"
                    >
                      {hasSavedCfToken ? t("已配置") : t("未配置")}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1">
                    {hasSavedCfToken ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="h-6 px-2 text-xs text-muted-foreground hover:text-destructive"
                        onClick={() => {
                          setClearToken(true);
                          setAnalyticsToken("");
                          setEditingCfToken(false);
                        }}
                      >
                        {t("清除")}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        setEditingCfToken((v) => !v);
                        setAnalyticsToken("");
                      }}
                    >
                      {editingCfToken
                        ? t("取消")
                        : hasSavedCfToken
                          ? t("更换")
                          : t("配置")}
                    </Button>
                  </div>
                </div>

                <div
                  className={cn(
                    "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    editingCfToken ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                  )}
                >
                  <div className="overflow-hidden">
                    <div className="mt-2 space-y-2">
                      <Input
                        id="connection-cf-token"
                        type="password"
                        value={analyticsToken}
                        onChange={(event) => {
                          setAnalyticsToken(event.target.value);
                          setClearToken(false);
                        }}
                        placeholder={t("粘贴生成的 Cloudflare API Token")}
                        autoComplete="off"
                        disabled={busy || !editingCfToken}
                      />
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span>{t("已预选所需权限，打开后直接生成即可。")}</span>
                        <button
                          type="button"
                          onClick={() => void openExternalUrl(CF_API_TOKEN_TEMPLATE_URL)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-[var(--brand)] hover:underline"
                        >
                          {t("一键生成 Token")}
                          <ExternalLink className="size-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="connection-access">Access Key ID</FieldLabel>
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(CF_R2_S3_TOKEN_URL)}
                    className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--brand)] hover:underline"
                  >
                    {t("前往获取")}
                    <ExternalLink className="size-3" />
                  </button>
                </div>
                <Input
                  id="connection-access"
                  value={accessKeyId}
                  onChange={(event) => setAccessKeyId(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="connection-secret">Secret Access Key</FieldLabel>
                <Input
                  id="connection-secret"
                  type="password"
                  value={secretAccessKey}
                  onChange={(event) => setSecretAccessKey(event.target.value)}
                  autoComplete="off"
                  disabled={busy}
                />
              </Field>

              <Field className="sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="connection-cf-token">
                    {t("Cloudflare API Token（可选）")}
                  </FieldLabel>
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(CF_API_TOKEN_TEMPLATE_URL)}
                    className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--brand)] hover:underline"
                  >
                    {t("一键前往 Cloudflare 生成")}
                    <ExternalLink className="size-3" />
                  </button>
                </div>
                <Input
                  id="connection-cf-token"
                  type="password"
                  value={analyticsToken}
                  onChange={(event) => setAnalyticsToken(event.target.value)}
                  placeholder={t("粘贴生成的 Cloudflare API Token")}
                  autoComplete="off"
                  disabled={busy}
                />
                <p className="text-[11px] leading-relaxed text-muted-foreground text-pretty">
                  {t(
                    "点上方链接已为你预选好全部权限（Analytics、R2、Zone、DNS），直接点击生成即可。解锁用量统计、公开域名与 CORS。",
                  )}
                </p>
              </Field>
            </>
          )}

          {error ? (
            <div className="sm:col-span-2">
              <FieldError>{error}</FieldError>
            </div>
          ) : null}

          <div className="divide-y divide-border/60 border-t border-border/60 sm:col-span-2">
            {/* Help disclosure */}
            <div className="py-2.5">
              <button
                type="button"
                aria-expanded={helpOpen}
                onClick={() => setHelpOpen((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <CircleHelp className="size-3.5" />
                  {t("如何获取密钥与 API Token？")}
                </span>
                <ChevronRight
                  className={cn(
                    "size-3.5 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    helpOpen && "rotate-90",
                  )}
                />
              </button>
              <div
                className={cn(
                  "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  helpOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                )}
              >
                <div className="overflow-hidden">
                  <ol className="mt-2.5 list-decimal space-y-1.5 pl-4 text-[11px] leading-relaxed text-muted-foreground">
                    <li>
                      <span className="font-medium text-foreground/85">{t("R2 S3 密钥")}：</span>
                      {t("前往 R2 → Manage R2 API Tokens，推荐选 Admin Read & Write，复制 Access Key ID 与 Secret。")}
                    </li>
                    <li>
                      <span className="font-medium text-foreground/85">Cloudflare API Token：</span>
                      {t("点击上方「一键前往 Cloudflare 生成」，所需权限已预选好，点 Continue → Create Token 即可。")}
                    </li>
                  </ol>
                </div>
              </div>
            </div>

            {/* Advanced disclosure: single bucket pin */}
            <div className="pt-2.5">
              <button
                type="button"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <span className="font-medium">
                  {t("高级选项：仅限单个存储桶")}
                  {bucket.trim() ? (
                    <span className="ml-1.5 font-normal text-foreground/75">
                      · {bucket.trim()}
                    </span>
                  ) : null}
                </span>
                <ChevronRight
                  className={cn(
                    "size-3.5 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    advancedOpen && "rotate-90",
                  )}
                />
              </button>
              <div
                className={cn(
                  "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  advancedOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                )}
              >
                <div className="overflow-hidden">
                  <div className="pt-3">
                    <Field>
                      <FieldLabel htmlFor="connection-bucket">{t("Bucket（可选）")}</FieldLabel>
                      <Input
                        id="connection-bucket"
                        value={bucket}
                        onChange={(event) => setBucket(event.target.value)}
                        placeholder={t("可选，例如 my-bucket")}
                        spellCheck={false}
                        disabled={busy || !advancedOpen}
                      />
                      <p className="text-[11px] leading-relaxed text-muted-foreground text-pretty">
                        {t(
                          "填了它，连接就只访问这个桶，也不需要 ListBuckets 权限。Token 只授权了一个桶时，这是最省事的选择。",
                        )}
                      </p>
                    </Field>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </FieldGroup>
      </form>
    </Dialog>
  );
}
