import { useRef, useState, type ChangeEvent } from "react";
import {
  CheckCircle2,
  Download,
  Fingerprint,
  KeyRound,
  RotateCcw,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { notify } from "@/lib/notify";

import { AsyncButton } from "@/components/AsyncButton";
import { SettingRow } from "@/components/preferences/SettingRow";
import {
  SettingsSection,
  SettingsSectionList,
} from "@/components/preferences/SettingsSection";
import { Button } from "@/components/ui/button";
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
import { cn } from "@/lib/utils";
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
  const backupRawRef = useRef("");
  const [backupPassword, setBackupPassword] = useState("");
  const [restoreCurrentPassword, setRestoreCurrentPassword] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VaultBackupVerifyResult | null>(null);

  async function enableBiometrics() {
    if (bioBusy) return;
    if (!bioPassword) {
      notify(t("请输入当前主密码。"), "error");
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
      notify(t("已启用 Touch ID 解锁"), "success");
    } catch (cause) {
      notify(messageOf(cause), "error");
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
      notify(t("已关闭 Touch ID 解锁"), "success");
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setBioBusy(false);
    }
  }

  async function submitPasswordChange() {
    if (pwBusy) return;
    if (!currentPassword) {
      notify(t("请输入当前主密码。"), "error");
      return;
    }
    if (newPassword.length < 8) {
      notify(t("新主密码至少 8 位。"), "error");
      return;
    }
    if (newPassword !== confirmPassword) {
      notify(t("两次输入不一致。"), "error");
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
      notify(t("主密码已更新，全部连接凭据已重新加密"), "success");
    } catch (cause) {
      notify(messageOf(cause), "error");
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
      notify(t("已导出加密备份"), "success");
    } catch (cause) {
      notify(messageOf(cause), "error");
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
      notify(t("备份文件过大。"), "error");
      return;
    }
    try {
      backupRawRef.current = await file.text();
      setBackupName(file.name);
    } catch {
      notify(t("读取备份文件失败。"), "error");
    }
  }

  async function runBackupAction() {
    if (backupBusy || !backupOpen) return;
    if (!backupRawRef.current) {
      notify(t("先选择备份文件。"), "error");
      return;
    }
    if (!backupPassword) {
      notify(t("请输入该备份文件对应的主密码。"), "error");
      return;
    }
    if (backupOpen === "restore" && !restoreCurrentPassword) {
      notify(t("恢复前请输入当前主密码确认。"), "error");
      return;
    }

    setBackupBusy(true);
    setVerifyResult(null);
    try {
      if (backupOpen === "verify") {
        const res = await api.verifyVaultBackup(backupRawRef.current, backupPassword);
        setVerifyResult(res);
        notify(
          t("备份校验通过，包含 {count} 个连接", { count: res.connectionCount }), "success"
        );
      } else {
        await api.restoreVaultBackup(backupRawRef.current, backupPassword, restoreCurrentPassword);
        localStorage.removeItem(LOCATION_KEY);
        setBackupOpen(null);
        backupRawRef.current = "";
        setBackupName("");
        setBackupPassword("");
        setRestoreCurrentPassword("");
        notify(t("已从加密备份恢复"), "success");
        await onReloadWorkspace();
      }
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setBackupBusy(false);
    }
  }

  const showBioDrawer = Boolean(bioPromptOpen && biometrics && !biometrics.enabled);
  const showBackupDrawer = backupOpen !== null;

  return (
    <SettingsSectionList>
      {biometrics?.supported ? (
        <SettingsSection
          title={t("解锁方式")}
          description={t("配置本机快捷解锁方式，不改变底层主密码加密机制。")}
        >
          <SettingRow
            title={
              <span className="inline-flex items-center gap-2">
                <Fingerprint className="size-4 text-muted-foreground" />
                <span>{t("Touch ID 解锁")}</span>
                <span
                  data-optical-pill="compact"
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium",
                    biometrics.enabled
                      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  <span
                    aria-hidden
                    data-slot="status-dot"
                    className={cn(
                      "size-1.5 rounded-full",
                      biometrics.enabled ? "bg-emerald-500" : "bg-muted-foreground/50",
                    )}
                  />
                  {t(biometrics.enabled ? "已启用" : "未开启")}
                </span>
              </span>
            }
            description={
              biometrics.enabled
                ? t("已开启，解锁密匙受 macOS 钥匙串保护（仅本机可用）")
                : t("开启后可在锁屏界面使用指纹快速解锁，仍保留主密码兜底")
            }
            control={
              biometrics.enabled ? (
                <AsyncButton
                  type="button"
                  variant="outline"
                  size="sm"
                  className="btn-toolbar-secondary h-8 rounded-lg px-3 text-xs font-medium"
                  busy={bioBusy}
                  onClick={() => void disableBiometrics()}
                >
                  {t("关闭")}
                </AsyncButton>
              ) : (
                <AsyncButton
                  type="button"
                  variant="outline"
                  size="sm"
                  className="btn-toolbar-secondary h-8 rounded-lg px-3 text-xs font-medium"
                  onClick={() => setBioPromptOpen((v) => !v)}
                >
                  {t(bioPromptOpen ? "取消" : "开启 Touch ID")}
                </AsyncButton>
              )
            }
          />

          <div
            className={cn(
              "grid transition-[grid-template-rows,opacity] duration-200 ease-[var(--ease-out-strong)] motion-reduce:transition-none",
              showBioDrawer
                ? "grid-rows-[1fr] opacity-100"
                : "pointer-events-none grid-rows-[0fr] opacity-0",
            )}
            aria-hidden={!showBioDrawer}
          >
            <div className="overflow-hidden">
              <div className="flex flex-wrap items-end gap-3 border-t border-border/60 bg-muted/35 px-5 py-4 dark:border-white/[0.07] dark:bg-black/30">
                <Field className="min-w-[200px] flex-1">
                  <FieldLabel htmlFor="bio-current-pw">{t("验证当前主密码")}</FieldLabel>
                  <Input
                    id="bio-current-pw"
                    type="password"
                    tabIndex={showBioDrawer ? 0 : -1}
                    value={bioPassword}
                    onChange={(event) => setBioPassword(event.target.value)}
                    disabled={bioBusy}
                    className="rounded-lg"
                  />
                </Field>
                <AsyncButton
                  type="button"
                  size="sm"
                  className="btn-toolbar-primary h-9 rounded-lg px-3.5 text-xs font-medium"
                  busy={bioBusy}
                  onClick={() => void enableBiometrics()}
                >
                  {t("验证并绑定指纹")}
                </AsyncButton>
              </div>
            </div>
          </div>
        </SettingsSection>
      ) : null}

      <SettingsSection
        title={t("加密备份与恢复")}
        description={t("备份包含加密的连接凭据和配置。连接名称、本地文件夹路径等信息为明文，请妥善保管。")}
      >
        <div className="divide-y divide-border/60 dark:divide-white/[0.06]">
          <SettingRow
            title={t("导出加密备份")}
            description={t("不含本地文件、采集来源、上传记录、自定义排序或扩展配对。请另行备份素材和本地索引。")}
            control={
              <AsyncButton
                type="button"
                variant="outline"
                size="sm"
                className="btn-toolbar-secondary h-8 gap-1.5 rounded-lg px-3 text-xs font-medium"
                busy={exportBusy}
                icon={<Download className="size-3.5" />}
                onClick={() => void handleExportBackup()}
              >
                {t("导出加密备份")}
              </AsyncButton>
            }
          />

          <div>
            <SettingRow
              title={t("校验或导入恢复")}
              description={t("校验备份完整性与连接数，或从已有加密备份覆盖恢复（恢复前自动保留旧库快照）。")}
              control={
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={cn(
                      "btn-toolbar-secondary h-8 gap-1.5 rounded-lg px-3 text-xs font-medium",
                      backupOpen === "verify" && "ring-1 ring-foreground/20",
                    )}
                    onClick={() => {
                      setBackupOpen((v) => (v === "verify" ? null : "verify"));
                      setVerifyResult(null);
                    }}
                  >
                    <ShieldCheck className="size-3.5" />
                    {t("校验备份")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={cn(
                      "h-8 gap-1.5 rounded-lg border-destructive/30 px-3 text-xs font-medium text-destructive hover:bg-destructive/10 hover:text-destructive",
                      backupOpen === "restore" && "bg-destructive/10",
                    )}
                    onClick={() => {
                      setBackupOpen((v) => (v === "restore" ? null : "restore"));
                      setVerifyResult(null);
                    }}
                  >
                    <RotateCcw className="size-3.5" />
                    {t("导入恢复")}
                  </Button>
                </>
              }
            />

            <div
              className={cn(
                "grid transition-[grid-template-rows,opacity] duration-200 ease-[var(--ease-out-strong)] motion-reduce:transition-none",
                showBackupDrawer
                  ? "grid-rows-[1fr] opacity-100"
                  : "pointer-events-none grid-rows-[0fr] opacity-0",
              )}
              aria-hidden={!showBackupDrawer}
            >
              <div className="overflow-hidden">
                <div className="space-y-3 border-t border-border/60 bg-muted/35 px-5 py-4 dark:border-white/[0.07] dark:bg-black/30">
                  <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-dashed border-border bg-background/70 px-3 py-2 text-xs transition-colors hover:bg-muted/50 dark:border-white/[0.12]">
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
                      disabled={backupBusy || !showBackupDrawer}
                      onChange={(event) => void handleBackupPick(event)}
                    />
                  </label>

                  <FieldGroup className="grid gap-3 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="bk-pw">{t("备份文件主密码")}</FieldLabel>
                      <Input
                        id="bk-pw"
                        type="password"
                        tabIndex={showBackupDrawer ? 0 : -1}
                        value={backupPassword}
                        onChange={(e) => setBackupPassword(e.target.value)}
                        disabled={backupBusy}
                        className="rounded-lg"
                      />
                    </Field>
                    <Field
                      className={cn(
                        "transition-opacity duration-150",
                        backupOpen !== "restore" && "opacity-40",
                      )}
                    >
                      <FieldLabel htmlFor="bk-cur-pw">{t("当前主密码确认")}</FieldLabel>
                      <Input
                        id="bk-cur-pw"
                        type="password"
                        tabIndex={backupOpen === "restore" ? 0 : -1}
                        value={restoreCurrentPassword}
                        onChange={(e) => setRestoreCurrentPassword(e.target.value)}
                        disabled={backupBusy || backupOpen !== "restore"}
                        className="rounded-lg"
                      />
                    </Field>
                  </FieldGroup>

                  {verifyResult ? (
                    <div className="flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400">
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
                      className="h-8 rounded-lg px-3 text-xs"
                      onClick={() => setBackupOpen(null)}
                      disabled={backupBusy}
                    >
                      {t("取消")}
                    </Button>
                    <AsyncButton
                      type="button"
                      variant={backupOpen === "restore" ? "destructive" : "default"}
                      size="sm"
                      className="h-8 rounded-lg px-3.5 text-xs font-medium"
                      busy={backupBusy}
                      onClick={() => void runBackupAction()}
                    >
                      {t(backupOpen === "verify" ? "开始校验" : "确认恢复（将保留旧库快照）")}
                    </AsyncButton>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        tone="danger"
        title={t("主密码与重加密")}
        description={t("修改主密码将使用新密钥原子重加密本机全部 R2 凭据与 API Token，操作前建议先导出备份。")}
      >
        <SettingRow
          title={
            <span className="inline-flex items-center gap-2">
              <KeyRound className="size-4 text-destructive/80" />
              <span>{t("修改主密码")}</span>
            </span>
          }
          description={t("使用新密钥原子重加密所有 R2 凭据与 API Token")}
          control={
            <AsyncButton
              type="button"
              variant="outline"
              size="sm"
              className="h-8 rounded-lg border-destructive/30 px-3 text-xs font-medium text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => setPwOpen((v) => !v)}
            >
              {t(pwOpen ? "收起" : "修改主密码")}
            </AsyncButton>
          }
        />

        <div
          className={cn(
            "grid transition-[grid-template-rows,opacity] duration-200 ease-[var(--ease-out-strong)] motion-reduce:transition-none",
            pwOpen
              ? "grid-rows-[1fr] opacity-100"
              : "pointer-events-none grid-rows-[0fr] opacity-0",
          )}
          aria-hidden={!pwOpen}
        >
          <div className="overflow-hidden">
            <div className="space-y-3 border-t border-border/60 bg-muted/35 px-5 py-4 dark:border-white/[0.07] dark:bg-black/30">
              <FieldGroup className="grid gap-3 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor="chpw-current">{t("当前主密码")}</FieldLabel>
                  <Input
                    id="chpw-current"
                    type="password"
                    tabIndex={pwOpen ? 0 : -1}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    disabled={pwBusy}
                    className="rounded-lg"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="chpw-new">{t("新主密码（≥8 位）")}</FieldLabel>
                  <Input
                    id="chpw-new"
                    type="password"
                    tabIndex={pwOpen ? 0 : -1}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    disabled={pwBusy}
                    className="rounded-lg"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="chpw-confirm">{t("确认新主密码")}</FieldLabel>
                  <Input
                    id="chpw-confirm"
                    type="password"
                    tabIndex={pwOpen ? 0 : -1}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    disabled={pwBusy}
                    className="rounded-lg"
                  />
                </Field>
              </FieldGroup>
              <div className="flex justify-end">
                <AsyncButton
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="h-8 rounded-lg px-3.5 text-xs font-medium"
                  busy={pwBusy}
                  onClick={() => void submitPasswordChange()}
                >
                  {t("确认修改")}
                </AsyncButton>
              </div>
            </div>
          </div>
        </div>
      </SettingsSection>
    </SettingsSectionList>
  );
}
