import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import {
  Clipboard,
  Copy,
  Fingerprint,
  ImagePlus,
  LockKeyhole,
  Settings2,
  UploadCloud,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { AsyncButton } from "@/components/AsyncButton";
import { Brand } from "@/components/Brand";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { useTheme } from "@/hooks/useTheme";
import { api } from "@/lib/api";
import { errorCodeOf, formatBytes, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { QuickUploadConfig, QuickUploadItem, VaultStatus } from "@/types";

export function TrayPopoverApp() {
  const { t } = useI18n();
  const { theme } = useTheme();
  const fileInput = useRef<HTMLInputElement>(null);

  const [vault, setVault] = useState<VaultStatus | null>(null);
  const [config, setConfig] = useState<QuickUploadConfig | null>(null);
  const [history, setHistory] = useState<QuickUploadItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [uploadingName, setUploadingName] = useState<string | null>(null);
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);

  const loadState = useCallback(async () => {
    try {
      const auth = await api.authStatus();
      const status = auth.vault ?? {
        initialized: auth.required,
        unlocked: auth.authenticated,
      };
      const unlocked = Boolean(auth.authenticated && status.unlocked);
      setVault({ ...status, unlocked });
      if (!unlocked) {
        setConfig(null);
        setHistory([]);
        return;
      }
      const [cfgRes, histRes] = await Promise.all([
        api.getQuickUploadConfig(),
        api.quickUploadHistory(),
      ]);
      setConfig(cfgRes.config);
      setHistory(histRes.items);
    } catch {
      // Keep calm fallback if local server is restarting.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState();
    const onFocus = () => void loadState();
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
    window.addEventListener("linkr2:quick-upload-done", onUploaded);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("linkr2:quick-upload-done", onUploaded);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [loadState]);

  async function uploadFiles(files: File[]) {
    if (files.length === 0 || uploadingName) return;
    let uploadedCount = 0;
    const links: string[] = [];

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

    setUploadingName(null);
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
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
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
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground select-none">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-border/70 px-3">
        <Brand className="gap-1.5 [&_img]:size-6 [&_span]:text-sm" />
        <div className="flex items-center gap-1">
          {unlocked ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("快捷图床设置")}
              title={t("快捷图床设置")}
              onClick={() => void api.desktopWindowAction("open_quick_upload_prefs")}
            >
              <Settings2 className="size-3.5" />
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-6 px-2 text-[11px]"
            onClick={() => void api.desktopWindowAction("show_main")}
          >
            {t("主窗口")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("关闭")}
            onClick={() => void api.desktopWindowAction("hide_popover")}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </header>

      <div className="app-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {loading ? (
          <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
            {t("加载中…")}
          </div>
        ) : !unlocked ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-border/75 bg-muted/20 p-5 text-center">
            <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <LockKeyhole className="size-4" />
            </span>
            <div>
              <p className="text-sm font-medium">{t("保险库已锁定")}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("解锁后可直接拖放图片到这里上传到 R2")}
              </p>
            </div>
            <div className="flex w-full flex-col gap-2 pt-1">
              {canBiometrics ? (
                <AsyncButton
                  type="button"
                  size="sm"
                  className="w-full"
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
                className="w-full"
                onClick={() => void api.desktopWindowAction("show_main")}
              >
                {t("打开主窗口解锁")}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span className="truncate">
                {config?.bucket
                  ? t("目标：{bucket}", { bucket: config.bucket })
                  : t("请在快捷图床设置中选择存储桶")}
              </span>
              {config?.outputFormat && config.outputFormat !== "original" ? (
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] uppercase">
                  {config.outputFormat}
                </span>
              ) : null}
            </div>

            <div
              role="button"
              tabIndex={0}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={() => fileInput.current?.click()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileInput.current?.click();
                }
              }}
              className={cn(
                "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors",
                dragging
                  ? "border-[var(--brand)] bg-[var(--brand-soft)]"
                  : "border-border/80 bg-muted/20 hover:border-foreground/30 hover:bg-muted/35",
              )}
            >
              <span className="flex size-9 items-center justify-center rounded-xl bg-background shadow-xs">
                <UploadCloud className="size-4 text-foreground" />
              </span>
              <div>
                <p className="text-xs font-medium text-foreground">
                  {uploadingName
                    ? t("正在上传 {name}…", { name: uploadingName })
                    : t("拖放图片或文件到此处")}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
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

            <AsyncButton
              type="button"
              variant="outline"
              size="sm"
              className="w-full"
              busy={clipboardBusy}
              disabled={Boolean(uploadingName)}
              icon={<Clipboard className="size-3.5" />}
              onClick={() => void handleClipboardUpload()}
            >
              {t("上传剪贴板内容 (⌘⇧U)")}
            </AsyncButton>

            {history.length > 0 ? (
              <div className="space-y-1.5 pt-1">
                <p className="text-[11px] font-medium text-muted-foreground">
                  {t("最近上传")}
                </p>
                <div className="divide-y divide-border/60 rounded-lg border border-border/75">
                  {history.slice(0, 5).map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <ImagePlus className="size-3 shrink-0 text-muted-foreground" />
                        <span className="truncate text-[11px] font-medium">
                          {item.key.split("/").pop() || item.key}
                        </span>
                        <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                          {formatBytes(item.size)}
                        </span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="size-6 shrink-0"
                        aria-label={t("复制")}
                        onClick={() => void copyText(item.formattedLink)}
                      >
                        <Copy className="size-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      <Toaster theme={theme} position="bottom-center" />
    </div>
  );
}
