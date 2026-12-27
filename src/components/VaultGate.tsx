import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Eye, EyeOff, Fingerprint, LockKeyhole, RotateCcw, Upload } from "lucide-react";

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
import { errorCodeOf, messageOf } from "@/lib/format";
import { settleSpinner } from "@/lib/timing";
import type { ConnectionInfo, VaultStatus } from "@/types";
import { cn } from "@/lib/utils";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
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
  const canBiometrics =
    !setup &&
    Boolean(
      status.biometrics?.supported &&
        status.biometrics?.enabled &&
        status.biometrics?.biometryType !== "none",
    );
  const [restoreMode, setRestoreMode] = useState(false);
  const [backupFileName, setBackupFileName] = useState("");
  const backupRawRef = useRef("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const formHeightRef = useAnimatedHeight<HTMLFormElement>(260);

  async function handleBackupFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    if (file.size > 2 * 1024 * 1024) {
      setError(t("备份文件过大。"));
      return;
    }
    try {
      const text = await file.text();
      backupRawRef.current = text;
      setBackupFileName(file.name);
    } catch {
      setError(t("读取备份文件失败。"));
    }
  }

  async function handleBiometricUnlock() {
    if (busy || bioBusy || !canBiometrics) return;
    const startedAt = performance.now();
    setBioBusy(true);
    setError(null);
    try {
      const result = await api.unlockVaultWithBiometrics();
      await onUnlocked(result);
    } catch (cause) {
      const code = errorCodeOf(cause);
      if (
        code === "BIOMETRICS_USER_CANCELED" ||
        code === "BIOMETRICS_SYSTEM_CANCELED" ||
        code === "BIOMETRICS_CANCELED"
      ) {
        // Cancelling is a choice, not an error: fall back to the password field.
        requestAnimationFrame(() => passwordInputRef.current?.focus());
        return;
      }
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      setError(message);
    } finally {
      setBioBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || bioBusy) return;

    if (setup && restoreMode) {
      if (!backupRawRef.current) {
        setError(t("先选择一个加密备份文件（.json）。"));
        return;
      }
      if (!password) {
        setError(t("请输入该备份文件对应的主密码。"));
        return;
      }
      const startedAt = performance.now();
      setBusy(true);
      setError(null);
      try {
        const result = await api.restoreVaultBackup(backupRawRef.current, password);
        await onUnlocked(result);
      } catch (cause) {
        const message = messageOf(cause);
        await settleSpinner(startedAt);
        setError(message);
      } finally {
        setBusy(false);
      }
      return;
    }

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
    <div className="onboarding-step-forward mx-auto w-full max-w-[380px]">
      <Brand className="mb-8 [@media(max-height:720px)]:mb-4" />
      <div className="mb-7 [@media(max-height:720px)]:mb-4">
        <h1
          className={cn(
            "text-3xl font-medium tracking-tight",
            locale === "en" && "font-display text-4xl font-normal",
          )}
        >
          {t(setup ? (restoreMode ? "从加密备份恢复" : "设置主密码") : "欢迎回来")}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {t(
            setup
              ? restoreMode
                ? "导入之前导出的加密备份文件，并输入原主密码。"
                : "主密码用于解锁工作区和保护连接凭据。设置后即可整理本地文件，无需 R2 账号。"
              : canBiometrics
                ? "输入主密码或使用 Touch ID 解锁。"
                : "输入主密码解锁。",
          )}
        </p>
      </div>

      <form ref={formHeightRef} onSubmit={handleSubmit}>
        <FieldGroup className="gap-4 [@media(max-height:720px)]:gap-3 [@media(max-height:720px)]:[&_[data-slot=field]]:gap-2">
          {setup && restoreMode ? (
            <Field>
              <FieldLabel>{t("备份文件")}</FieldLabel>
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-dashed border-border bg-muted/20 px-3 py-2.5 text-xs transition-colors hover:bg-muted/40">
                <span className="min-w-0 truncate text-foreground">
                  {backupFileName || t("点击选择 linkr2-vault-backup.json")}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
                  <Upload className="size-3.5" />
                  {t("选择文件")}
                </span>
                <input
                  type="file"
                  accept=".json,application/json"
                  className="sr-only"
                  disabled={busy}
                  onChange={(event) => void handleBackupFileChange(event)}
                />
              </label>
            </Field>
          ) : null}

          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor="vault-password">
              {t(setup && restoreMode ? "备份文件主密码" : "主密码")}
            </FieldLabel>
            <div className="relative">
              <Input
                ref={passwordInputRef}
                id="vault-password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={Boolean(error)}
                autoFocus={!canBiometrics}
                autoComplete={setup && !restoreMode ? "new-password" : "current-password"}
                disabled={busy || bioBusy}
                className="h-11 pr-10"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground hover:bg-transparent hover:text-foreground"
                aria-label={t(showPassword ? "隐藏主密码" : "显示主密码")}
                onClick={() => setShowPassword((visible) => !visible)}
                disabled={busy || bioBusy}
              >
                {showPassword ? <EyeOff /> : <Eye />}
              </Button>
            </div>
            {setup && !restoreMode && !error ? <FieldDescription>{t("至少 8 位。")}</FieldDescription> : null}
            <FieldError reserveSpace={!setup || restoreMode}>{error}</FieldError>
          </Field>

          {setup && !restoreMode ? (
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

          <AsyncButton type="submit" className="h-11 w-full" busy={busy} disabled={bioBusy}>
            {t(setup ? (restoreMode ? "验证并恢复" : "设置主密码") : "解锁")}
          </AsyncButton>

          {canBiometrics ? (
            <AsyncButton
              type="button"
              variant="outline"
              className="h-11 w-full"
              busy={bioBusy}
              disabled={busy}
              icon={<Fingerprint className="size-4" />}
              onClick={() => void handleBiometricUnlock()}
            >
              {t("使用 Touch ID 解锁")}
            </AsyncButton>
          ) : null}

          {setup ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full text-xs text-muted-foreground"
              disabled={busy}
              onClick={() => {
                setRestoreMode((v) => !v);
                setError(null);
                setPassword("");
                setConfirm("");
              }}
            >
              <RotateCcw className="size-3.5" />
              {t(restoreMode ? "改为从头设置" : "从加密备份恢复…")}
            </Button>
          ) : null}
        </FieldGroup>
      </form>

      <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-muted-foreground [@media(max-height:720px)]:mt-3">
        <LockKeyhole className="size-3 shrink-0" />
        {t("主密码不会保存，遗忘后无法找回。")}
      </p>
    </div>
  );
}
