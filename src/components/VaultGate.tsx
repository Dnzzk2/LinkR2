import { useState, type FormEvent } from "react";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";

import { Button } from "@/components/ui/button";
import { AsyncButton } from "./AsyncButton";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { messageOf } from "@/lib/format";
import { settleSpinner } from "@/lib/timing";
import type { ConnectionInfo, VaultStatus } from "@/types";
import { cn } from "@/lib/utils";
import { Brand } from "./Brand";

type VaultGateProps = {
  status: VaultStatus;
  onUnlocked: (result: {
    vault: VaultStatus;
    connections: ConnectionInfo[];
  }) => void | Promise<void>;
};

export function VaultGate({ status, onUnlocked }: VaultGateProps) {
  const { locale, t } = useI18n();
  const setup = !status.initialized;
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    if (setup && password !== confirm) {
      setError(t("两次输入不一致。"));
      return;
    }
    if (setup && password.length < 8) {
      setError(t("至少 8 位。"));
      return;
    }
    if (!password) {
      setError(t("请输入主密码。"));
      return;
    }

    const startedAt = performance.now();
    setBusy(true);
    setError(null);
    try {
      const result = setup
        ? await api.setupVault(password)
        : await api.unlockVault(password);
      await onUnlocked(result);
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="onboarding-step-forward">
      <Brand className="mb-10" />
      <div className="mb-8">
        <h1
          className={cn(
            "text-3xl font-medium tracking-tight",
            locale === "en" && "font-display text-4xl font-normal",
          )}
        >
          {t(setup ? "创建保险库" : "欢迎回来")}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {t(
            setup
              ? "设置一个主密码，密钥只保存在本地。"
              : "输入主密码解锁加密保险库。",
          )}
        </p>
      </div>

      <form onSubmit={handleSubmit}>
        <FieldGroup className="gap-4">
          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor="vault-password">{t("主密码")}</FieldLabel>
            <div className="relative">
              <Input
                id="vault-password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={Boolean(error)}
                autoFocus
                autoComplete={setup ? "new-password" : "current-password"}
                disabled={busy}
                className="h-11 pr-10"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground hover:bg-transparent hover:text-foreground"
                aria-label={t(showPassword ? "隐藏主密码" : "显示主密码")}
                onClick={() => setShowPassword((visible) => !visible)}
                disabled={busy}
              >
                {showPassword ? <EyeOff /> : <Eye />}
              </Button>
            </div>
            {setup ? <FieldDescription>{t("至少 8 位。")}</FieldDescription> : null}
            {error ? <FieldError>{error}</FieldError> : null}
          </Field>

          {setup ? (
            <Field>
              <FieldLabel htmlFor="vault-confirm">{t("确认主密码")}</FieldLabel>
              <Input
                id="vault-confirm"
                type={showPassword ? "text" : "password"}
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                autoComplete="new-password"
                disabled={busy}
                className="h-11"
              />
            </Field>
          ) : null}

          <AsyncButton type="submit" className="h-11 w-full" busy={busy}>
            {t(setup ? "创建保险库" : "解锁")}
          </AsyncButton>
        </FieldGroup>
      </form>

      <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <LockKeyhole className="size-3" />
        {t("主密码只保存在本机")}
      </p>
    </div>
  );
}
