import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ChevronRight, ExternalLink, KeyRound, ShieldCheck } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useLastValue } from "@/hooks/useLastValue";
import { SegmentedControl } from "./SegmentedControl";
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
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";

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
  const lastConnection = useLastValue(open ? (connection ?? null) : null);
  const shownConnection = open ? (connection ?? null) : lastConnection;
  const editing = Boolean(shownConnection);
  const [name, setName] = useState("");
  const [accountLabel, setAccountLabel] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [bucket, setBucket] = useState("");
  const [analyticsToken, setAnalyticsToken] = useState("");
  const [authMode, setAuthMode] = useState<"single" | "manual">("single");
  const [deriveS3OnEdit, setDeriveS3OnEdit] = useState(true);
  const [clearToken, setClearToken] = useState(false);
  const [editingS3Keys, setEditingS3Keys] = useState(false);
  const [editingCfToken, setEditingCfToken] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const authModeHeightRef = useAnimatedHeight<HTMLDivElement>(260);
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
    setAuthMode("single");
    setDeriveS3OnEdit(true);
    setClearToken(false);
    setEditingS3Keys(!connection);
    setEditingCfToken(!connection);
    setHelpOpen(false);
    setAdvancedOpen(Boolean(connection?.bucket));
    setError(null);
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

    const useSingleTokenOnCreate = !editing && authMode === "single";
    if (useSingleTokenOnCreate) {
      if (!analyticsToken.trim()) {
        setError(t("请填写 Cloudflare API Token。"));
        return;
      }
    } else {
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
    }

    const input = endpoint.trim();
    const resolvedEndpoint = /^[0-9a-f]{32}$/i.test(input)
      ? `https://${input}.r2.cloudflarestorage.com`
      : input;

    const base: ConnectionInput = {
      name: name.trim() || undefined,
      accountLabel: accountLabel.trim() || undefined,
      endpoint: resolvedEndpoint,
      accessKeyId: useSingleTokenOnCreate ? undefined : accessKeyId.trim() || undefined,
      secretAccessKey: useSingleTokenOnCreate ? undefined : secretAccessKey.trim() || undefined,
      deriveS3FromToken: useSingleTokenOnCreate || undefined,
      bucket: bucket.trim() || undefined,
      analyticsToken: analyticsToken.trim() || undefined,
    };

    const startedAt = performance.now();
    setBusy(true);
    setError(null);
    try {
      const shouldDeriveOnEdit =
        Boolean(connection) &&
        !clearToken &&
        Boolean(analyticsToken.trim()) &&
        !base.accessKeyId &&
        deriveS3OnEdit;
      const result = connection
        ? await api.updateConnection(connection.id, {
            name: base.name,
            accountLabel: base.accountLabel ?? "",
            endpoint: base.endpoint,
            bucket: bucket.trim(),
            ...(clearToken
              ? { analyticsToken: "" }
              : analyticsToken.trim()
                ? {
                    analyticsToken: analyticsToken.trim(),
                    ...(shouldDeriveOnEdit ? { deriveS3FromToken: true } : {}),
                  }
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
                <AsyncButton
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
                </AsyncButton>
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
                    <AsyncButton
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
                    </AsyncButton>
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
                        <span>{t("已为你预选全部所需权限，打开后直接生成即可。")}</span>
                        <button
                          type="button"
                          onClick={() => void openExternalUrl(CF_API_TOKEN_TEMPLATE_URL)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-[var(--brand)] hover:underline"
                        >
                          {t("一键前往 Cloudflare 生成")}
                          <ExternalLink className="size-3" />
                        </button>
                      </div>
                      {!editingS3Keys ? (
                        <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11px] text-muted-foreground">
                          <Checkbox
                            checked={deriveS3OnEdit}
                            onCheckedChange={(checked) => setDeriveS3OnEdit(Boolean(checked))}
                            disabled={busy || !editingCfToken}
                          />
                          <span>{t("同时由此 Token 自动派生并更新 R2 S3 密钥")}</span>
                        </label>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 sm:col-span-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("认证方式")}
                </span>
                <SegmentedControl
                  value={authMode}
                  onChange={(next) => {
                    setAuthMode(next);
                    setError(null);
                  }}
                  options={[
                    { value: "single", label: t("单 Token（推荐）") },
                    { value: "manual", label: t("手动 S3 密钥") },
                  ]}
                  ariaLabel={t("认证方式")}
                />
              </div>

              <div ref={authModeHeightRef} className="sm:col-span-2">
                <div className="grid gap-3.5 sm:grid-cols-2">
                  {authMode === "single" ? (
                    <Field className="sm:col-span-2">
                      <div className="flex items-center justify-between gap-2">
                        <FieldLabel htmlFor="connection-cf-token">
                          Cloudflare API Token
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
                          "点击上方链接已预选好全部权限（R2 Storage、Analytics、Zone、DNS），直接点击生成即可。保存时自动派生 S3 凭据，单 Token 覆盖全部功能。",
                        )}
                      </p>
                    </Field>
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
                            {t("前往 Cloudflare 创建")}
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
                            "配置包含 Account Analytics: Read 与 Workers R2 Storage 权限的 Token，解锁用量统计、公开域名与 CORS。",
                          )}
                        </p>
                      </Field>
                    </>
                  )}
                </div>
              </div>
            </>
          )}

          <div className="sm:col-span-2">
            <FieldError reserveSpace>{error}</FieldError>
          </div>

          <div className="divide-y divide-border/60 border-t border-border/60 sm:col-span-2">
            {/* Help disclosure */}
            <div className="py-2.5">
              <button
                type="button"
                aria-expanded={helpOpen}
                onClick={() => setHelpOpen((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <span className="font-medium">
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
                      <span className="font-medium text-foreground/85">{t("单 Token 模式（推荐）")}：</span>
                      {t("前往 Cloudflare → 账户 API 令牌（或用户 API 令牌）创建自定义令牌，勾选 Workers R2 Storage: Edit 与 Account Analytics: Read，LinkR2 会自动派生 S3 凭据。")}
                    </li>
                    <li>
                      <span className="font-medium text-foreground/85">{t("手动 S3 密钥")}：</span>
                      {t("如需独立 S3 密钥，前往 R2 → Manage R2 API Tokens 创建并复制 Access Key ID 与 Secret。")}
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
