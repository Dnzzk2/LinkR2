import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { AsyncButton } from "./AsyncButton";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { CircleHelp } from "lucide-react";

import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { messageOf } from "@/lib/format";
import { settleSpinner } from "@/lib/timing";
import type { ConnectionInfo, ConnectionInput } from "@/types";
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
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(connection?.name ?? "");
    setAccountLabel(connection?.accountLabel ?? "");
    setEndpoint(connection?.endpoint ?? "");
    setBucket(connection?.bucket ?? "");
    setPublicBaseUrl(connection?.publicBaseUrl ?? "");
    setAccessKeyId("");
    setSecretAccessKey("");
    setError(null);
    setDisplayConnection(connection ?? null);
    const frame = requestAnimationFrame(() => {
      endpointRef.current?.focus();
      const length = endpointRef.current?.value.length ?? 0;
      endpointRef.current?.setSelectionRange(length, length);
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
      publicBaseUrl: publicBaseUrl.trim() || undefined,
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
            publicBaseUrl: publicBaseUrl.trim(),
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

  return (
    <Dialog
      open={open}
      title={t(editing ? "编辑连接" : "添加连接")}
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

          <Field>
            <FieldLabel htmlFor="connection-access">Access Key ID</FieldLabel>
            <Input
              id="connection-access"
              value={accessKeyId}
              onChange={(event) => setAccessKeyId(event.target.value)}
              placeholder={editing ? t("留空保持不变") : undefined}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
            />
          </Field>

          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor="connection-secret">Secret Access Key</FieldLabel>
            <Input
              id="connection-secret"
              type="password"
              value={secretAccessKey}
              onChange={(event) => setSecretAccessKey(event.target.value)}
              placeholder={editing ? t("留空保持不变") : undefined}
              autoComplete="off"
              disabled={busy}
            />
            {error ? <FieldError>{error}</FieldError> : null}
          </Field>

          <details className="rounded-lg border border-border/70 px-3 py-2 sm:col-span-2">
            <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-foreground">
              <CircleHelp className="size-3.5 text-muted-foreground" />
              {t("如何获取 Access Key？")}
            </summary>
            <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-[11px] leading-relaxed text-muted-foreground">
              <li>
                {t("打开 Cloudflare Dashboard → R2 → Manage R2 API Tokens → Create API Token。")}
              </li>
              <li>
                {t("只管理文件选 Object Read & Write；要列出、创建或删除存储桶，选 Admin Read & Write。")}
              </li>
              <li>
                {t("复制 Access Key ID 和 Secret Access Key；Secret 只显示一次。")}
              </li>
              <li>
                {t("Token 只能访问一个桶？把桶名填到下面的 Bucket，LinkR2 就不会去列桶。")}
              </li>
            </ol>
          </details>

          <Field>
            <FieldLabel htmlFor="connection-bucket">{t("Bucket（可选）")}</FieldLabel>
            <Input
              id="connection-bucket"
              value={bucket}
              onChange={(event) => setBucket(event.target.value)}
              placeholder={t("可选，例如 my-bucket")}
              spellCheck={false}
              disabled={busy}
            />
            <p className="text-[11px] leading-relaxed text-muted-foreground text-pretty">
              {t(
                "填了它，连接就只访问这个桶，也不需要 ListBuckets 权限。Token 只授权了一个桶时，这是最省事的选择。",
              )}
            </p>
          </Field>

          <Field>
            <FieldLabel htmlFor="connection-public-url">{t("公开域名（可选）")}</FieldLabel>
            <Input
              id="connection-public-url"
              value={publicBaseUrl}
              onChange={(event) => setPublicBaseUrl(event.target.value)}
              placeholder="https://cdn.example.com"
              spellCheck={false}
              disabled={busy}
            />
            <p className="text-[11px] leading-relaxed text-muted-foreground text-pretty">
              {t(
                "给这个桶绑定自定义域名后填在这里，复制 Markdown 时就会用永久链接；留空则使用会过期的临时链接。",
              )}
            </p>
          </Field>


        </FieldGroup>
      </form>
    </Dialog>
  );
}
