import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Clipboard,
  Copy,
  Fingerprint,
  ImagePlus,
  LockKeyhole,
  Pin,
  Settings2,
  UploadCloud,
} from "lucide-react";
import { toast } from "sonner";

import { AsyncButton } from "@/components/AsyncButton";
import { Brand } from "@/components/Brand";
import { BucketIcon } from "@/components/Icons";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Toaster } from "@/components/ui/sonner";
import { useTheme } from "@/hooks/useTheme";
import { api, readDesktopSyncToken } from "@/lib/api";
import { errorCodeOf, formatBytes, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { bucketDisplayName } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { ConnectionInfo, QuickUploadConfig, QuickUploadItem, VaultStatus } from "@/types";

type TargetBucketOption = {
  value: string;
  connectionId: string;
  bucket: string;
  label: string;
};

const TARGET_SEP = "::";

function makeTargetValue(connectionId: string, bucket: string): string {
  return `${connectionId}${TARGET_SEP}${bucket}`;
}

export function TrayPopoverApp() {
  const { t } = useI18n();
  const { theme } = useTheme();
  const fileInput = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [vault, setVault] = useState<VaultStatus | null>(null);
  const [config, setConfig] = useState<QuickUploadConfig | null>(null);
  const [bucketOptions, setBucketOptions] = useState<TargetBucketOption[]>([]);
  const [savingTarget, setSavingTarget] = useState(false);
  const [history, setHistory] = useState<QuickUploadItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [uploadingName, setUploadingName] = useState<string | null>(null);
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadState = useCallback(async (syncTokenOverride?: string) => {
    try {
      const auth = await api.authStatus();
      let status = auth.vault ?? {
        initialized: auth.required,
        unlocked: auth.authenticated,
      };
      let authenticated = auth.authenticated;

      // If the main window already unlocked the vault, sync a valid HttpOnly
      // session cookie into this sibling WKWebView automatically.
      if (status.initialized && status.unlocked && !authenticated) {
        const token = syncTokenOverride || readDesktopSyncToken();
        if (token) {
          try {
            const synced = await api.syncDesktopSession(token);
            status = synced.vault;
            authenticated = Boolean(synced.vault.unlocked);
          } catch {
            // Fall back to locked view if sync is unavailable.
          }
        }
      }

      const unlocked = Boolean(authenticated && status.unlocked);
      setVault({ ...status, unlocked });
      if (!unlocked) {
        setConfig(null);
        setBucketOptions([]);
        setHistory([]);
        return;
      }
      const [cfgRes, histRes, connRes] = await Promise.all([
        api.getQuickUploadConfig(),
        api.quickUploadHistory(),
        api.connections().catch(() => ({ connections: [] as ConnectionInfo[] })),
      ]);
      const nextConfig = cfgRes.config;
      setConfig(nextConfig);
      setHistory(histRes.items);

      const conns = connRes.connections;
      const discovered = await Promise.allSettled(
        conns.map(async (conn) => {
          if (conn.bucket) return { conn, names: [conn.bucket] };
          const res = await api.buckets(conn.id);
          return { conn, names: res.buckets.map((b) => b.name).filter(Boolean) };
        }),
      );

      const options: TargetBucketOption[] = [];
      const seen = new Set<string>();
      const multiConn = conns.length > 1;
      for (const item of discovered) {
        if (item.status !== "fulfilled") continue;
        const { conn, names } = item.value;
        for (const name of names) {
          const value = makeTargetValue(conn.id, name);
          if (seen.has(value)) continue;
          seen.add(value);
          const display = bucketDisplayName(conn, name);
          options.push({
            value,
            connectionId: conn.id,
            bucket: name,
            label: multiConn ? `${conn.name} / ${display}` : display,
          });
        }
      }
      if (nextConfig.connectionId && nextConfig.bucket) {
        const currentValue = makeTargetValue(nextConfig.connectionId, nextConfig.bucket);
        if (!seen.has(currentValue)) {
          const owner = conns.find((c) => c.id === nextConfig.connectionId);
          const display = bucketDisplayName(owner, nextConfig.bucket);
          options.unshift({
            value: currentValue,
            connectionId: nextConfig.connectionId,
            bucket: nextConfig.bucket,
            label: multiConn && owner ? `${owner.name} / ${display}` : display,
          });
        }
      }
      setBucketOptions(options);
    } catch {
      // Keep calm fallback if local server is restarting.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void api
      .desktopWindowAction(theme === "dark" ? "popover_theme_dark" : "popover_theme_light")
      .catch(() => {});
  }, [theme]);

  useEffect(() => {
    void loadState();
    const onFocus = () => {
      // Resume auto-dismiss after native file picker returns focus.
      void api.desktopWindowAction("resume_popover_blur").catch(() => {});
      void loadState();
    };
    const onVaultState = (event: Event) => {
      const detail = (event as CustomEvent<{ unlocked?: boolean; token?: string }>).detail;
      if (!detail || typeof detail.unlocked !== "boolean") return;
      if (!detail.unlocked) {
        setVault((prev) => (prev ? { ...prev, unlocked: false } : { initialized: true, unlocked: false }));
        setConfig(null);
        setBucketOptions([]);
        setHistory([]);
        return;
      }
      void loadState(typeof detail.token === "string" ? detail.token : undefined);
    };
    const onUploaded = () => {
      api
        .quickUploadHistory()
        .then((res) => setHistory(res.items))
        .catch(() => {});
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void api.desktopWindowAction("hide_popover").catch(() => {});
      }
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("linkr2:vault-state", onVaultState);
    window.addEventListener("linkr2:quick-upload-done", onUploaded);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("linkr2:vault-state", onVaultState);
      window.removeEventListener("linkr2:quick-upload-done", onUploaded);
      window.removeEventListener("keydown", onKeyDown);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, [loadState]);

  function togglePin() {
    const next = !pinned;
    setPinned(next);
    void api.desktopWindowAction(next ? "pin_popover" : "unpin_popover").catch(() => {});
  }

  function openFilePicker() {
    if (uploadingName) return;
    // Prevent macOS file dialog from triggering blur auto-dismiss.
    void api.desktopWindowAction("suspend_popover_blur").catch(() => {});
    fileInput.current?.click();
  }

  async function uploadFiles(files: File[]) {
    if (files.length === 0 || uploadingName) return;
    let uploadedCount = 0;
    const links: string[] = [];

    void api.desktopWindowAction("suspend_popover_blur").catch(() => {});
    try {
      for (const file of files.slice(0, 10)) {
        setUploadingName(file.name);
        try {
          const res = await api.uploadQuickFile(file);
          uploadedCount += res.result.items.length;
          for (const item of res.result.items) {
            links.push(item.formattedLink);
          }
        } catch (cause) {
          toast.error(messageOf(cause));
        }
      }
    } finally {
      setUploadingName(null);
      void api.desktopWindowAction("resume_popover_blur").catch(() => {});
    }

    if (uploadedCount > 0) {
      if (links.length > 0) {
        try {
          await navigator.clipboard.writeText(links.join("\n"));
        } catch {
          // Backend already copied via NSPasteboard.
        }
      }
      const fresh = await api.quickUploadHistory().catch(() => null);
      if (fresh) setHistory(fresh.items);
      toast.success(
        uploadedCount === 1
          ? t("已上传并复制外链")
          : t("已上传 {count} 个文件并复制外链", { count: uploadedCount }),
      );
    }
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dragging) setDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) {
      void uploadFiles(files);
    }
  }

  function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    void api.desktopWindowAction("resume_popover_blur").catch(() => {});
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length > 0) {
      void uploadFiles(files);
    }
  }

  async function handleClipboardUpload() {
    if (clipboardBusy || uploadingName) return;
    setClipboardBusy(true);
    try {
      const res = await api.triggerClipboardUpload();
      const fresh = await api.quickUploadHistory().catch(() => null);
      if (fresh) setHistory(fresh.items);
      toast.success(
        res.result.items.length === 1
          ? t("已上传 {key} 并复制链接", { key: res.result.items[0]!.key })
          : t("已上传 {count} 个文件并复制链接", { count: res.result.items.length }),
      );
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setClipboardBusy(false);
    }
  }

  async function handleTouchIdUnlock() {
    if (bioBusy) return;
    setBioBusy(true);
    void api.desktopWindowAction("suspend_popover_blur").catch(() => {});
    try {
      await api.unlockVaultWithBiometrics();
      await loadState();
    } catch (cause) {
      const code = errorCodeOf(cause);
      if (
        code === "BIOMETRICS_USER_CANCELED" ||
        code === "BIOMETRICS_SYSTEM_CANCELED" ||
        code === "BIOMETRICS_CANCELED"
      ) {
        return;
      }
      toast.error(messageOf(cause));
    } finally {
      setBioBusy(false);
      void api.desktopWindowAction("resume_popover_blur").catch(() => {});
    }
  }

  async function handleSelectTarget(nextValue: string) {
    const selected = bucketOptions.find((opt) => opt.value === nextValue);
    if (!selected || savingTarget) return;
    const prevConfig = config;
    setSavingTarget(true);
    setConfig((prev) =>
      prev
        ? { ...prev, connectionId: selected.connectionId, bucket: selected.bucket }
        : prev,
    );
    try {
      const res = await api.updateQuickUploadConfig({
        connectionId: selected.connectionId,
        bucket: selected.bucket,
      });
      setConfig(res.config);
    } catch (cause) {
      setConfig(prevConfig);
      toast.error(messageOf(cause));
    } finally {
      setSavingTarget(false);
    }
  }

  async function copyItemLink(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1500);
      toast.success(t("已复制链接"));
    } catch {
      toast.error(t("复制链接失败"));
    }
  }

  const unlocked = Boolean(vault?.unlocked);
  const canBiometrics = Boolean(
    vault?.initialized && !unlocked && vault.biometrics?.supported && vault.biometrics?.enabled,
  );

  return (
    <div className="popover-shell flex h-dvh w-full flex-col overflow-hidden rounded-[16px] text-foreground select-none">
      {/* Frosted glass top rail matching LinkR2's identity */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-black/[0.06] bg-white/20 px-3.5 dark:border-white/[0.09] dark:bg-white/[0.02]">
        <Brand className="gap-2 [&_img]:size-6 [&_span]:text-[15px]" />
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={togglePin}
            aria-pressed={pinned}
            aria-label={pinned ? t("取消固定") : t("固定在最前")}
            title={pinned ? t("取消固定") : t("固定在最前")}
            className={cn(
              "inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
              pinned
                ? "border-[#257CF5]/30 bg-[#257CF5]/14 text-[#257CF5] dark:border-[#60A5FA]/35 dark:bg-[#60A5FA]/18 dark:text-[#60A5FA]"
                : "border-transparent text-foreground/65 hover:bg-black/[0.05] hover:text-foreground dark:text-white/65 dark:hover:bg-white/[0.08] dark:hover:text-white",
            )}
          >
            <Pin className={cn("size-3.5 transition-transform", pinned && "-rotate-45")} />
          </button>

          {unlocked ? (
            <button
              type="button"
              aria-label={t("快捷图床设置")}
              title={t("快捷图床设置")}
              onClick={() => void api.desktopWindowAction("open_quick_upload_prefs")}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-foreground/65 transition-colors hover:bg-black/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 dark:text-white/65 dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              <Settings2 className="size-3.5" />
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => void api.desktopWindowAction("show_main")}
            className="popover-glass-control ml-0.5 inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-[11.5px] font-medium text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <span>{t("主窗口")}</span>
            <ArrowUpRight className="size-3 text-foreground/60 dark:text-white/60" />
          </button>
        </div>
      </header>

      <div className="app-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3.5">
        {loading ? (
          <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
            {t("加载中…")}
          </div>
        ) : !unlocked ? (
          <div className="popover-glass-card flex flex-1 flex-col items-center justify-center gap-3.5 p-6 text-center">
            <span className="flex size-11 items-center justify-center rounded-[13px] border border-white/80 bg-white/55 text-foreground/80 shadow-[0_2px_8px_rgba(15,23,42,0.06),inset_0_1px_0_rgba(255,255,255,0.9)] dark:border-white/[0.14] dark:bg-white/[0.08] dark:text-white/85 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]">
              <LockKeyhole className="size-[18px]" strokeWidth={1.75} />
            </span>
            <div className="space-y-1">
              <p className="text-sm font-semibold tracking-[-0.01em] text-foreground">
                {t("应用已锁定")}
              </p>
              <p className="max-w-[220px] text-xs leading-relaxed text-foreground/65 dark:text-white/60">
                {t("解锁后可直接拖放图片到这里上传到 R2")}
              </p>
            </div>
            <div className="flex w-full flex-col gap-2 pt-1">
              {canBiometrics ? (
                <AsyncButton
                  type="button"
                  size="sm"
                  className="btn-toolbar-primary h-8 w-full rounded-lg text-xs"
                  busy={bioBusy}
                  icon={<Fingerprint className="size-3.5" />}
                  onClick={() => void handleTouchIdUnlock()}
                >
                  {t("使用 Touch ID 解锁")}
                </AsyncButton>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant={canBiometrics ? "outline" : "default"}
                className={cn(
                  "h-8 w-full rounded-lg text-xs",
                  canBiometrics && "popover-glass-control border-0 text-foreground hover:text-foreground",
                )}
                onClick={() => void api.desktopWindowAction("show_main")}
              >
                {t("打开主窗口解锁")}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* Target Bucket Selector */}
            <div className="flex items-center gap-2">
              {bucketOptions.length > 0 ? (() => {
                const currentValue =
                  config?.connectionId && config?.bucket
                    ? makeTargetValue(config.connectionId, config.bucket)
                    : "";
                const currentOption = bucketOptions.find((opt) => opt.value === currentValue);
                return (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        disabled={savingTarget}
                        aria-label={t("选择存储桶")}
                        className="popover-glass-control flex h-8.5 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-[10px] px-2.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-[#257CF5]/14 text-[#257CF5] dark:bg-[#60A5FA]/18 dark:text-[#60A5FA]">
                            <BucketIcon size={12} />
                          </span>
                          <span
                            className={cn(
                              "truncate",
                              currentOption ? "font-medium text-foreground" : "text-muted-foreground",
                            )}
                          >
                            {currentOption?.label ?? t("选择存储桶")}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {config?.outputFormat && config.outputFormat !== "original" ? (
                            <span className="rounded-[5px] border border-black/[0.08] bg-white/50 px-1.5 py-0.5 font-mono text-[10px] leading-none uppercase text-foreground/70 dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-white/75">
                              {config.outputFormat}
                            </span>
                          ) : null}
                          <ChevronDown className="size-3.5 text-foreground/55 dark:text-white/55" />
                        </span>
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      sideOffset={5}
                      className="w-[var(--radix-dropdown-menu-trigger-width)] rounded-xl border-white/70 bg-white/85 p-1 shadow-xl backdrop-blur-xl dark:border-white/[0.14] dark:bg-[#161922]/90"
                    >
                      {bucketOptions.map((option) => {
                        const selected = option.value === currentValue;
                        return (
                          <DropdownMenuItem
                            key={option.value}
                            onSelect={() => void handleSelectTarget(option.value)}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <BucketIcon size={13} className="shrink-0 text-muted-foreground" />
                              <span className="truncate">{option.label}</span>
                            </span>
                            {selected ? (
                              <Check className="size-3.5 shrink-0 text-[#257CF5] dark:text-[#60A5FA]" />
                            ) : null}
                          </DropdownMenuItem>
                        );
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                );
              })() : (
                <div className="popover-glass-control flex h-8.5 min-w-0 flex-1 items-center rounded-[10px] px-3 text-[11.5px] text-foreground/65 dark:text-white/60">
                  <span className="truncate">
                    {config?.bucket
                      ? t("目标：{bucket}", { bucket: config.bucket })
                      : t("请在快捷图床设置中选择存储桶")}
                  </span>
                </div>
              )}
            </div>

            {/* Unified Frosted Glass Dropzone + Clipboard Upload Card */}
            <div className="popover-glass-card overflow-hidden">
              <div
                role="button"
                tabIndex={0}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onClick={openFilePicker}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openFilePicker();
                  }
                }}
                className={cn(
                  "group relative flex cursor-pointer flex-col items-center justify-center gap-2.5 px-4 py-5 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60",
                  dragging
                    ? "bg-[#257CF5]/[0.12] dark:bg-[#60A5FA]/[0.15]"
                    : "hover:bg-white/25 dark:hover:bg-white/[0.03]",
                )}
              >
                <span
                  className={cn(
                    "flex size-10 items-center justify-center rounded-[11px] border transition-all duration-150",
                    dragging
                      ? "scale-105 border-[#257CF5]/40 bg-[#257CF5]/20 text-[#257CF5] shadow-[0_0_0_4px_rgba(37,124,245,0.12)] dark:border-[#60A5FA]/45 dark:bg-[#60A5FA]/24 dark:text-[#60A5FA]"
                      : "border-[#257CF5]/22 bg-gradient-to-b from-[#4DB5FF]/20 to-[#257CF5]/10 text-[#257CF5] shadow-[0_2px_6px_rgba(37,124,245,0.10),inset_0_1px_0_rgba(255,255,255,0.65)] group-hover:border-[#257CF5]/35 dark:border-[#60A5FA]/28 dark:from-[#60A5FA]/22 dark:to-[#257CF5]/12 dark:text-[#60A5FA] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]",
                  )}
                >
                  <UploadCloud className="size-[18px]" strokeWidth={1.8} />
                </span>
                <div className="space-y-0.5">
                  <p className="max-w-[250px] truncate text-[12.5px] font-medium text-foreground">
                    {uploadingName
                      ? t("正在上传 {name}…", { name: uploadingName })
                      : t("拖放图片或文件到此处")}
                  </p>
                  <p className="text-[11px] text-foreground/60 dark:text-white/55">
                    {t("或点击选择文件 · 自动复制外链")}
                  </p>
                </div>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  onChange={handleFileInput}
                />
              </div>

              <div className="border-t border-black/[0.06] bg-white/20 p-2 dark:border-white/[0.08] dark:bg-black/15">
                <AsyncButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="popover-glass-control flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-xs font-medium text-foreground"
                  busy={clipboardBusy}
                  disabled={Boolean(uploadingName)}
                  icon={<Clipboard className="size-3.5 text-foreground/60 dark:text-white/65" />}
                  onClick={() => void handleClipboardUpload()}
                >
                  <span className="flex flex-1 items-center justify-between gap-2">
                    <span>{t("上传剪贴板")}</span>
                    <kbd className="rounded-[5px] border border-black/[0.08] bg-white/55 px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium text-foreground/65 dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-white/70">
                      ⌘⇧U
                    </kbd>
                  </span>
                </AsyncButton>
              </div>
            </div>

            {/* Recent Uploads Glass Ledger */}
            {history.length > 0 ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <p className="text-[11px] font-medium text-foreground/60 dark:text-white/55">
                    {t("最近上传")}
                  </p>
                  <span className="font-mono text-[10.5px] text-foreground/50 tabular-nums dark:text-white/45">
                    {Math.min(history.length, 5)}
                  </span>
                </div>
                <div className="popover-glass-card divide-y divide-black/[0.05] overflow-hidden dark:divide-white/[0.07]">
                  {history.slice(0, 5).map((item) => {
                    const name = item.key.split("/").pop() || item.key;
                    const isCopied = copiedId === item.id;
                    return (
                      <div
                        key={item.id}
                        className="group flex h-9.5 items-center justify-between gap-2 px-2.5 transition-colors hover:bg-white/35 dark:hover:bg-white/[0.06]"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-black/[0.05] text-foreground/65 dark:bg-white/[0.08] dark:text-white/70">
                            <ImagePlus className="size-3" />
                          </span>
                          <MiddleTruncate
                            text={name}
                            className="text-[12px] font-medium text-foreground"
                          />
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-[10.5px] text-foreground/55 tabular-nums dark:text-white/50">
                            {formatBytes(item.size)}
                          </span>
                          <button
                            type="button"
                            aria-label={isCopied ? t("已复制") : t("复制")}
                            title={isCopied ? t("已复制") : t("复制")}
                            onClick={() => void copyItemLink(item.id, item.formattedLink)}
                            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground/60 transition-colors hover:bg-black/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 dark:text-white/60 dark:hover:bg-white/[0.10] dark:hover:text-white"
                          >
                            {isCopied ? (
                              <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Copy className="size-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Frosted status footer */}
      <footer className="flex h-7.5 shrink-0 items-center justify-between border-t border-black/[0.06] bg-black/[0.02] px-3.5 text-[10.5px] text-foreground/60 dark:border-white/[0.08] dark:bg-black/20 dark:text-white/55">
        <span className="inline-flex items-center gap-1.5 truncate">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              pinned ? "bg-[#257CF5] dark:bg-[#60A5FA]" : "bg-foreground/30 dark:bg-white/30",
            )}
          />
          <span className="truncate">
            {pinned ? t("已固定置顶 · 可跨窗口拖放") : t("点击外部自动收起")}
          </span>
        </span>
        <kbd className="shrink-0 rounded-[4px] border border-black/[0.08] bg-white/45 px-1 py-0.5 font-mono text-[9.5px] leading-none text-foreground/60 dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-white/65">
          ESC
        </kbd>
      </footer>

      <Toaster theme={theme} position="bottom-center" />
    </div>
  );
}
