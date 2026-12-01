import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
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
import { Brand } from "./Brand";

let biometricUnlockInFlight = false;

type VaultGateProps = {
  status: VaultStatus;
  autoPromptBiometrics?: boolean;
  onUnlocked: (result: {
    vault: VaultStatus;
    connections: ConnectionInfo[];
  }) => void | Promise<void>;
};

export function VaultGate({
  status,
  autoPromptBiometrics = true,
  onUnlocked,
}: VaultGateProps) {
  const { locale, t } = useI18n();
  const setup = !status.initialized;
  const canBiometrics = !setup && Boolean(status.biometrics?.supported && status.biometrics?.enabled);
  const [restoreMode, setRestoreMode] = useState(false);
  const [backupFileName, setBackupFileName] = useState("");
  const [backupRaw, setBackupRaw] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const needsPromptRef = useRef(autoPromptBiometrics);
  const lastPromptEndAtRef = useRef(0);
  const onUnlockedRef = useRef(onUnlocked);
  onUnlockedRef.current = onUnlocked;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const bioBusyRef = useRef(bioBusy);
  bioBusyRef.current = bioBusy;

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
      setBackupRaw(text);
      setBackupFileName(file.name);
    } catch {
      setError(t("读取备份文件失败。"));
    }
  }

  const handleBiometricUnlock = useCallback(async () => {
    if (
      busyRef.current ||
      bioBusyRef.current ||
      !canBiometrics ||
      biometricUnlockInFlight
    ) {
      return;
    }
    const startedAt = performance.now();
    biometricUnlockInFlight = true;
    setBioBusy(true);
    setError(null);
    try {
      const result = await api.unlockVaultWithBiometrics();
      await onUnlockedRef.current(result);
    } catch (cause) {
      const code = errorCodeOf(cause);
      if (code === "BIOMETRICS_SYSTEM_CANCELED") {
        needsPromptRef.current = true;
        return;
      }
      if (code === "BIOMETRICS_USER_CANCELED" || code === "BIOMETRICS_CANCELED") {
        needsPromptRef.current = false;
        requestAnimationFrame(() => passwordInputRef.current?.focus());
        return;
      }
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      setError(message);
    } finally {
      lastPromptEndAtRef.current = Date.now();
      biometricUnlockInFlight = false;
      setBioBusy(false);
    }
  }, [canBiometrics]);

  useEffect(() => {
    if (!canBiometrics) return;

    let timer: number | null = null;
    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const schedulePrompt = () => {
      if (
        !needsPromptRef.current ||
        biometricUnlockInFlight ||
        document.visibilityState !== "visible"
      ) {
        return;
      }
      if (Date.now() - lastPromptEndAtRef.current < 1000) return;

      clearTimer();
      timer = window.setTimeout(() => {
        timer = null;
        if (
          !needsPromptRef.current ||
          biometricUnlockInFlight ||
          document.visibilityState !== "visible" ||
          !document.hasFocus() ||
          Date.now() - lastPromptEndAtRef.current < 1000
        ) {
          return;
        }
        needsPromptRef.current = false;
        void handleBiometricUnlock();
      }, 150);
    };

    schedulePrompt();

    const handleFocus = () => {
      schedulePrompt();
    };

    const handleBlur = () => {
      clearTimer();
      if (!biometricUnlockInFlight && Date.now() - lastPromptEndAtRef.current >= 1000) {
        needsPromptRef.current = true;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        clearTimer();
        if (!biometricUnlockInFlight) {
          needsPromptRef.current = true;
        }
      } else if (document.visibilityState === "visible") {
        schedulePrompt();
      }
    };

    window.addEventListener("focus", handleFocus);
    window.addEventListener("blur", handleBlur);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("blur", handleBlur);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      clearTimer();
    };
  }, [canBiometrics, handleBiometricUnlock]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || bioBusy) return;

    if (setup && restoreMode) {
      if (!backupRaw) {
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
        const result = await api.restoreVaultBackup(backupRaw, password);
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
    <div className="onboarding-step-forward">
      <Brand className="mb-10" />
      <div className="mb-8">
        <h1
          className={cn(
            "text-3xl font-medium tracking-tight",
            locale === "en" && "font-display text-4xl font-normal",
          )}
        >
          {t(setup ? (restoreMode ? "从加密备份恢复" : "创建保险库") : "欢迎回来")}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {t(
            setup
              ? restoreMode
                ? "导入之前导出的加密备份文件，并输入原主密码。"
                : "设置一个主密码，密钥只保存在本地。"
              : "输入主密码或使用 Touch ID 解锁加密保险库。",
          )}
        </p>
      </div>

      <form onSubmit={handleSubmit}>
        <FieldGroup className="gap-4">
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
            {setup && !restoreMode ? <FieldDescription>{t("至少 8 位。")}</FieldDescription> : null}
            {error ? <FieldError>{error}</FieldError> : null}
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
            {t(setup ? (restoreMode ? "验证并恢复" : "创建保险库") : "解锁")}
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
              {t(restoreMode ? "改为新建空白保险库" : "从加密备份恢复…")}
            </Button>
          ) : null}
        </FieldGroup>
      </form>

      <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <LockKeyhole className="size-3" />
        {t("主密码只保存在本机")}
      </p>
    </div>
  );
}
