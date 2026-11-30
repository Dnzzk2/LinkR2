import { useState, type ChangeEvent } from "react";
import {
  CheckCircle2,
  Download,
  Fingerprint,
  KeyRound,
  RotateCcw,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { AsyncButton } from "@/components/AsyncButton";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { LOCATION_KEY } from "@/lib/location";
import type { VaultBackupVerifyResult, VaultStatus } from "@/types";

type VaultSecurityCardProps = {
  vaultStatus: VaultStatus | null;
  onVaultStatusChange: (next: VaultStatus) => void;
  onReloadWorkspace: () => Promise<void> | void;
};

export function VaultSecurityCard({
  vaultStatus,
  onVaultStatusChange,
  onReloadWorkspace,
}: VaultSecurityCardProps) {
  const { t } = useI18n();
  const biometrics = vaultStatus?.biometrics;

  // Touch ID enrollment state
  const [bioPromptOpen, setBioPromptOpen] = useState(false);
  const [bioPassword, setBioPassword] = useState("");
  const [bioBusy, setBioBusy] = useState(false);

  // Password change state
  const [pwOpen, setPwOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pwBusy, setPwBusy] = useState(false);

  // Backup export/verify/restore state
  const [exportBusy, setExportBusy] = useState(false);
  const [backupOpen, setBackupOpen] = useState<"verify" | "restore" | null>(null);
  const [backupName, setBackupName] = useState("");
  const [backupRaw, setBackupRaw] = useState("");
  const [backupPassword, setBackupPassword] = useState("");
  const [restoreCurrentPassword, setRestoreCurrentPassword] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VaultBackupVerifyResult | null>(null);

  async function enableBiometrics() {
    if (bioBusy) return;
    if (!bioPassword) {
      toast.error(t("请输入当前主密码。"));
      return;
    }
    setBioBusy(true);
    try {
      const res = await api.enableBiometrics(bioPassword);
      if (vaultStatus) {
        onVaultStatusChange({ ...vaultStatus, biometrics: res.biometrics });
      }
      setBioPromptOpen(false);
      setBioPassword("");
      toast.success(t("已启用 Touch ID 解锁"));
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setBioBusy(false);
    }
  }

  async function disableBiometrics() {
    if (bioBusy) return;
    setBioBusy(true);
    try {
      const res = await api.disableBiometrics();
      if (vaultStatus) {
        onVaultStatusChange({ ...vaultStatus, biometrics: res.biometrics });
      }
      toast.success(t("已关闭 Touch ID 解锁"));
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setBioBusy(false);
    }
  }

  async function submitPasswordChange() {
    if (pwBusy) return;
    if (!currentPassword) {
      toast.error(t("请输入当前主密码。"));
      return;
    }
    if (newPassword.length < 8) {
      toast.error(t("新主密码至少 8 位。"));
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error(t("两次输入不一致。"));
      return;
    }
    setPwBusy(true);
    try {
      const res = await api.changeVaultPassword(currentPassword, newPassword);
      if (vaultStatus && res.biometrics) {
        onVaultStatusChange({ ...vaultStatus, biometrics: res.biometrics });
      }
      setPwOpen(false);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success(t("主密码已更新，全部连接凭据已重新加密"));
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setPwBusy(false);
    }
  }

  async function handleExportBackup() {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const { content, filename } = await api.exportVaultBackup();
      const blob = new Blob([content], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success(t("已导出加密保险库备份"));
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setExportBusy(false);
    }
  }

  async function handleBackupPick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setVerifyResult(null);
    if (file.size > 2 * 1024 * 1024) {
      toast.error(t("备份文件过大。"));
      return;
    }
    try {
      setBackupRaw(await file.text());
      setBackupName(file.name);
    } catch {
      toast.error(t("读取备份文件失败。"));
    }
  }

  async function runBackupAction() {
    if (backupBusy || !backupOpen) return;
    if (!backupRaw) {
      toast.error(t("先选择备份文件。"));
      return;
    }
    if (!backupPassword) {
      toast.error(t("请输入该备份文件对应的主密码。"));
      return;
    }
    if (backupOpen === "restore" && !restoreCurrentPassword) {
      toast.error(t("恢复前请输入当前主密码确认。"));
      return;
    }

    setBackupBusy(true);
    setVerifyResult(null);
    try {
      if (backupOpen === "verify") {
        const res = await api.verifyVaultBackup(backupRaw, backupPassword);
        setVerifyResult(res);
        toast.success(
          t("备份校验通过，包含 {count} 个连接", { count: res.connectionCount }),
        );
      } else {
        await api.restoreVaultBackup(backupRaw, backupPassword, restoreCurrentPassword);
        localStorage.removeItem(LOCATION_KEY);
        setBackupOpen(null);
        setBackupRaw("");
        setBackupName("");
        setBackupPassword("");
        setRestoreCurrentPassword("");
        toast.success(t("已从加密备份恢复保险库"));
        await onReloadWorkspace();
      }
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setBackupBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("保险库与桌面安全")}</CardTitle>
        <CardDescription>
          {t("管理 Touch ID 解锁、修改主密码，以及导出或校验端到端加密的保险库备份。")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {biometrics?.supported ? (
          <div className="rounded-lg border border-border/75 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Fingerprint className="size-4 text-muted-foreground" />
                <div>
                  <p className="text-sm font-medium">{t("Touch ID 解锁")}</p>
                  <p className="text-xs text-muted-foreground">
                    {biometrics.enabled
                      ? t("已开启，解锁密匙受 macOS 钥匙串保护（仅本机可用）")
                      : t("开启后可在锁屏界面使用指纹快速解锁，仍保留主密码兜底")}
                  </p>
                </div>
              </div>
              {biometrics.enabled ? (
                <AsyncButton
                  type="button"
                  variant="outline"
                  size="sm"
                  busy={bioBusy}
                  onClick={() => void disableBiometrics()}
                >
                  {t("关闭")}
                </AsyncButton>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setBioPromptOpen((v) => !v)}
                >
                  {t(bioPromptOpen ? "取消" : "开启 Touch ID")}
                </Button>
              )}
            </div>

            {bioPromptOpen && !biometrics.enabled ? (
              <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-border/60 pt-3">
                <Field className="min-w-[200px] flex-1">
                  <FieldLabel htmlFor="bio-current-pw">{t("验证当前主密码")}</FieldLabel>
                  <Input
                    id="bio-current-pw"
                    type="password"
                    value={bioPassword}
                    onChange={(event) => setBioPassword(event.target.value)}
                    disabled={bioBusy}
                  />
                </Field>
                <AsyncButton
                  type="button"
                  size="sm"
                  busy={bioBusy}
                  onClick={() => void enableBiometrics()}
                >
                  {t("验证并绑定指纹")}
                </AsyncButton>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="rounded-lg border border-border/75 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <KeyRound className="size-4 text-muted-foreground" />
              <div>
                <p className="text-sm font-medium">{t("修改主密码")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("使用新密钥原子重加密所有 R2 凭据与 API Token")}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setPwOpen((v) => !v)}
            >
              {t(pwOpen ? "收起" : "修改主密码")}
            </Button>
          </div>

          {pwOpen ? (
            <div className="mt-3 space-y-3 border-t border-border/60 pt-3">
              <FieldGroup className="grid gap-3 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor="chpw-current">{t("当前主密码")}</FieldLabel>
                  <Input
                    id="chpw-current"
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    disabled={pwBusy}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="chpw-new">{t("新主密码（≥8 位）")}</FieldLabel>
                  <Input
                    id="chpw-new"
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    disabled={pwBusy}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="chpw-confirm">{t("确认新主密码")}</FieldLabel>
                  <Input
                    id="chpw-confirm"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    disabled={pwBusy}
                  />
                </Field>
              </FieldGroup>
              <div className="flex justify-end">
                <AsyncButton
                  type="button"
                  size="sm"
                  busy={pwBusy}
                  onClick={() => void submitPasswordChange()}
                >
                  {t("确认修改")}
                </AsyncButton>
              </div>
            </div>
          ) : null}
        </div>

        <div className="rounded-lg border border-border/75 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="size-4 text-muted-foreground" />
              <div>
                <p className="text-sm font-medium">{t("加密备份与恢复")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("导出带 SHA-256 完整性摘要的加密 JSON 备份；所有密钥仍保持密文态")}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <AsyncButton
                type="button"
                variant="outline"
                size="sm"
                busy={exportBusy}
                icon={<Download className="size-3.5" />}
                onClick={() => void handleExportBackup()}
              >
                {t("导出加密备份")}
              </AsyncButton>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setBackupOpen((v) => (v === "verify" ? null : "verify"));
                  setVerifyResult(null);
                }}
              >
                {t("校验备份")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setBackupOpen((v) => (v === "restore" ? null : "restore"));
                  setVerifyResult(null);
                }}
              >
                <RotateCcw className="size-3.5" />
                {t("导入恢复")}
              </Button>
            </div>
          </div>

          {backupOpen ? (
            <div className="mt-3 space-y-3 border-t border-border/60 pt-3">
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-dashed border-border bg-muted/20 px-3 py-2 text-xs hover:bg-muted/40">
                <span className="min-w-0 truncate text-foreground">
                  {backupName || t("点击选择备份 JSON 文件")}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
                  <Upload className="size-3.5" />
                  {t("选择文件")}
                </span>
                <input
                  type="file"
                  accept=".json,application/json"
                  className="sr-only"
                  disabled={backupBusy}
                  onChange={(event) => void handleBackupPick(event)}
                />
              </label>

              <FieldGroup className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="bk-pw">{t("备份文件主密码")}</FieldLabel>
                  <Input
                    id="bk-pw"
                    type="password"
                    value={backupPassword}
                    onChange={(e) => setBackupPassword(e.target.value)}
                    disabled={backupBusy}
                  />
                </Field>
                {backupOpen === "restore" ? (
                  <Field>
                    <FieldLabel htmlFor="bk-cur-pw">{t("当前主密码确认")}</FieldLabel>
                    <Input
                      id="bk-cur-pw"
                      type="password"
                      value={restoreCurrentPassword}
                      onChange={(e) => setRestoreCurrentPassword(e.target.value)}
                      disabled={backupBusy}
                    />
                  </Field>
                ) : null}
              </FieldGroup>

              {verifyResult ? (
                <div className="flex items-center gap-2 rounded-md bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="size-4 shrink-0" />
                  <span>
                    {t("校验成功：{count} 个连接（格式 {format}）", {
                      count: verifyResult.connectionCount,
                      format: verifyResult.format,
                    })}
                  </span>
                </div>
              ) : null}

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setBackupOpen(null)}
                  disabled={backupBusy}
                >
                  {t("取消")}
                </Button>
                <AsyncButton
                  type="button"
                  variant={backupOpen === "restore" ? "destructive" : "default"}
                  size="sm"
                  busy={backupBusy}
                  onClick={() => void runBackupAction()}
                >
                  {t(backupOpen === "verify" ? "开始校验" : "确认恢复（将保留旧库快照）")}
                </AsyncButton>
              </div>
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
