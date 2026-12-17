import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowUp,
  Check,
  ChevronRight,
  Clock3,
  Folder,
  Home,
  LoaderCircle,
  Monitor,
  X,
} from "lucide-react";

import { Dialog as DialogPrimitive } from "radix-ui";

import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { LOCATION_KEY, readSavedLocation } from "@/lib/location";
import {
  bucketOptionLabel,
  bucketOptionValue,
  defaultDestination,
  destinationKey,
  displayUploadDirectory,
  mergeBucketOptions,
  normalizeUploadDirectory,
  parentUploadDirectory,
  recentDestinations,
  sameDestination,
  uploadDirectoryTrail,
  type UploadBucketOption,
} from "@/lib/quickUploadDestination";
import { cn } from "@/lib/utils";
import type {
  ConnectionInfo,
  Listing,
  QuickUploadConfig,
  QuickUploadItem,
  QuickUploadTarget,
} from "@/types";

type QuickUploadDestinationDialogProps = {
  open: boolean;
  config: QuickUploadConfig | null;
  activeTarget: QuickUploadTarget | null;
  connections: ConnectionInfo[];
  bucketOptions: UploadBucketOption[];
  history: QuickUploadItem[];
  onClose: () => void;
  onReturnFocus: () => void;
  onUseOnce: (target: QuickUploadTarget) => void;
  onSetDefault: (target: QuickUploadTarget) => Promise<boolean>;
};

type QuickOptionProps = {
  icon: ReactNode;
  title: string;
  subtitle?: string;
  selected?: boolean;
  disabled?: boolean;
  onClick: () => void;
};

function QuickOption({
  icon,
  title,
  subtitle,
  selected = false,
  disabled = false,
  onClick,
}: QuickOptionProps) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60 disabled:cursor-default disabled:opacity-55",
        selected
          ? "bg-[var(--tray-upload-tint)]"
          : "hover:bg-foreground/[0.05]",
      )}
    >
      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] font-medium leading-4 text-foreground">
          {title}
        </span>
        {subtitle ? (
          <span className="mt-0.5 block truncate text-[11px] leading-[14px] text-muted-foreground">
            {subtitle}
          </span>
        ) : null}
      </span>
      {selected ? (
        <Check
          className="size-3.5 shrink-0 text-[var(--tray-upload-ink)]"
          aria-hidden
        />
      ) : null}
    </button>
  );
}

/**
 * Tray-scoped destination picker. The pending target is local state: closing
 * or pressing Escape never calls the config endpoint. Only "设为默认" writes
 * to the vault and therefore changes the global shortcut's target.
 */
export function QuickUploadDestinationDialog({
  open,
  config,
  activeTarget,
  connections,
  bucketOptions,
  history,
  onClose,
  onReturnFocus,
  onUseOnce,
  onSetDefault,
}: QuickUploadDestinationDialogProps) {
  const { t } = useI18n();
  const defaultTarget = useMemo(() => defaultDestination(config), [config]);
  const [mainTarget, setMainTarget] = useState<QuickUploadTarget | null>(null);
  const recent = useMemo(
    () => recentDestinations(history, history.length)
      .filter((target) => !sameDestination(target, defaultTarget) && !sameDestination(target, mainTarget))
      .slice(0, 2),
    [history, defaultTarget, mainTarget],
  );
  const [pending, setPending] = useState<QuickUploadTarget | null>(null);
  const [view, setView] = useState<"quick" | "browse">("quick");
  const [listing, setListing] = useState<Listing | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [savingDefault, setSavingDefault] = useState(false);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      setPending(activeTarget ?? defaultTarget ?? null);
      setView("quick");
      setSavingDefault(false);
    }
    wasOpen.current = open;
  }, [open, activeTarget, defaultTarget]);

  useEffect(() => {
    if (!open) return;
    const read = () => {
      const saved = readSavedLocation();
      setMainTarget(
        saved?.connectionId && saved.bucket
          ? {
              connectionId: saved.connectionId,
              bucket: saved.bucket,
              directory: normalizeUploadDirectory(saved.prefix),
            }
          : null,
      );
    };
    read();
    const onStorage = (event: StorageEvent) => {
      if (event.key === LOCATION_KEY || event.key === null) read();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [open]);

  const mergedBuckets = useMemo(
    () =>
      mergeBucketOptions(
        bucketOptions,
        [defaultTarget, mainTarget, activeTarget, ...recent, pending],
        connections,
      ),
    [bucketOptions, defaultTarget, mainTarget, activeTarget, recent, pending, connections],
  );

  const bucketValue = pending ? bucketOptionValue(pending) : "";
  const bucketLabel = pending
    ? bucketOptionLabel(pending, mergedBuckets, connections)
    : "";

  useEffect(() => {
    if (!open || view !== "browse" || !pending?.connectionId || !pending.bucket) {
      setListing(null);
      setBrowseError(null);
      setBrowseLoading(false);
      return;
    }
    const target = pending;
    let cancelled = false;
    setBrowseLoading(true);
    setBrowseError(null);
    api
      .objects(target.bucket, target.directory, undefined, target.connectionId)
      .then((res) => {
        if (!cancelled) setListing(res);
      })
      .catch((cause) => {
        if (cancelled) return;
        setListing(null);
        setBrowseError(messageOf(cause));
      })
      .finally(() => {
        if (!cancelled) setBrowseLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, view, pending?.connectionId, pending?.bucket, pending?.directory, retryToken]);

  function targetSubtitle(target: QuickUploadTarget): string {
    const directory = displayUploadDirectory(target.directory) || t("根目录");
    return `${bucketOptionLabel(target, mergedBuckets, connections)} / ${directory}`;
  }

  function selectTarget(target: QuickUploadTarget | null) {
    if (target) setPending(target);
  }

  function changeBucket(value: string) {
    const option = mergedBuckets.find(
      (item) => bucketOptionValue(item) === value,
    );
    if (!option) return;
    setPending({
      connectionId: option.connectionId,
      bucket: option.bucket,
      directory: "",
    });
  }

  function navigateDirectory(directory: string) {
    if (!pending) return;
    setPending({ ...pending, directory });
  }

  function useOnce() {
    if (!pending || savingDefault) return;
    onUseOnce(pending);
    onClose();
  }

  async function setAsDefault() {
    if (!pending || savingDefault) return;
    setSavingDefault(true);
    try {
      const ok = await onSetDefault(pending);
      if (ok) onClose();
    } finally {
      setSavingDefault(false);
    }
  }

  const canApply = Boolean(pending?.connectionId && pending.bucket);
  const canBrowse = Boolean(pending?.connectionId && pending.bucket);
  const trail = pending ? uploadDirectoryTrail(pending.directory) : [];

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !savingDefault) onClose();
      }}
    >
      <DialogContent
        aria-describedby="quick-upload-destination-description"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
        overlayClassName="bg-slate-950/20 backdrop-blur-[2px] dark:bg-black/40"
        className="tray-upload-theme flex max-h-[calc(100dvh-1.5rem)] w-[calc(100vw-1.5rem)] max-w-[328px] flex-col gap-0 overflow-hidden rounded-2xl bg-card p-0 shadow-xl sm:max-w-[328px]"
      >
        <DialogHeader className="relative shrink-0 gap-1 px-3.5 pt-3.5 pb-2.5 pr-11 text-left">
          <DialogTitle className="flex items-center gap-2 text-[15px] leading-5 tracking-[-0.015em]">
            <Folder className="size-4 text-[var(--tray-upload-ink)]" aria-hidden />
            {t("上传到")}
          </DialogTitle>
          <DialogDescription
            id="quick-upload-destination-description"
            className="text-[11px] leading-4"
          >
            {t("仅本次使用；设为默认才会更改全局快捷键目标。")}
          </DialogDescription>
          <DialogPrimitive.Close
            aria-label={t("关闭")}
            disabled={savingDefault}
            className="absolute top-2.5 right-2.5 flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <X className="size-4" aria-hidden />
          </DialogPrimitive.Close>
        </DialogHeader>

        <ScrollArea
          className="min-h-0 flex-1"
          viewportClassName="app-scroll space-y-2 px-3.5 pr-4 pb-2"
        >
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[10.5px] font-medium text-foreground/60 dark:text-white/55">
              {t("目标存储桶")}
            </span>
            <Select value={bucketValue} onValueChange={changeBucket}>
              <SelectTrigger
                size="sm"
                className="h-8 min-w-0 flex-1 rounded-md bg-foreground/[0.025] text-[12px] shadow-none"
                aria-label={t("目标存储桶")}
                disabled={mergedBuckets.length === 0}
              >
                <SelectValue placeholder={t("选择存储桶")}>
                  {bucketLabel}
                </SelectValue>
              </SelectTrigger>
              <SelectContent
                position="popper"
                className="max-w-[calc(100vw-2rem)]"
              >
                {mergedBuckets.map((option) => (
                  <SelectItem
                    key={bucketOptionValue(option)}
                    value={bucketOptionValue(option)}
                    className="text-xs"
                  >
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div
            role="group"
            aria-label={t("目录选择方式")}
            className="flex gap-4 border-b border-border px-1"
          >
            <button
              type="button"
              aria-pressed={view === "quick"}
              onClick={() => setView("quick")}
              className={cn(
                "-mb-px h-8 cursor-pointer border-b-2 px-1 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60",
                view === "quick"
                  ? "border-[var(--tray-upload-ink)] text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t("快速选择")}
            </button>
            <button
              type="button"
              aria-pressed={view === "browse"}
              onClick={() => setView("browse")}
              className={cn(
                "-mb-px h-8 cursor-pointer border-b-2 px-1 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60",
                view === "browse"
                  ? "border-[var(--tray-upload-ink)] text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t("逐层浏览")}
            </button>
          </div>

          <div className={cn("space-y-0.5", view !== "quick" && "hidden")}>
            <QuickOption
              icon={<Home className="size-3.5" />}
              title={t("默认目录")}
              subtitle={defaultTarget ? targetSubtitle(defaultTarget) : t("尚未配置默认位置")}
              selected={sameDestination(pending, defaultTarget)}
              disabled={!defaultTarget}
              onClick={() => selectTarget(defaultTarget)}
            />
            <QuickOption
              icon={<Monitor className="size-3.5" />}
              title={t("主窗口当前目录")}
              subtitle={mainTarget ? targetSubtitle(mainTarget) : t("主窗口尚未打开文件目录")}
              selected={sameDestination(pending, mainTarget)}
              disabled={!mainTarget}
              onClick={() => selectTarget(mainTarget)}
            />
          </div>

          <div className={cn("space-y-0.5 border-t border-border/75 pt-2", view !== "quick" && "hidden")}>
            <p className="flex items-center gap-1.5 px-1 text-[10.5px] font-medium text-foreground/60 dark:text-white/55">
              <Clock3 className="size-3" aria-hidden />
              {t("最近使用")}
            </p>
            {recent.length > 0 ? (
              recent.map((target) => (
                <QuickOption
                  key={destinationKey(target)}
                  icon={<Folder className="size-3.5" />}
                  title={displayUploadDirectory(target.directory) || t("根目录")}
                  subtitle={bucketOptionLabel(target, mergedBuckets, connections)}
                  selected={sameDestination(pending, target)}
                  onClick={() => selectTarget(target)}
                />
              ))
            ) : (
              <p className="px-2 py-1.5 text-[10.5px] text-foreground/50 dark:text-white/45">
                {t("暂无最近使用")}
              </p>
            )}
          </div>

          <div className={cn("space-y-1.5", view !== "browse" && "hidden")}>
            <div className="flex min-w-0 items-center gap-1.5">
              <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto rounded-[9px] border border-black/[0.06] bg-white/30 px-1.5 py-1 [scrollbar-width:none] dark:border-white/[0.08] dark:bg-white/[0.04] [&::-webkit-scrollbar]:hidden">
                <button
                  type="button"
                  onClick={() => navigateDirectory("")}
                  aria-label={t("根目录")}
                  aria-current={pending && !pending.directory ? "location" : undefined}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[10.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                    pending && !pending.directory
                      ? "bg-[#257CF5]/10 font-medium text-[#257CF5] dark:bg-[#60A5FA]/14 dark:text-[#60A5FA]"
                      : "text-foreground/65 hover:bg-black/[0.05] dark:text-white/60 dark:hover:bg-white/[0.08]",
                  )}
                >
                  <Home className="size-3" aria-hidden />
                  {t("根目录")}
                </button>
                {trail.map((entry) => (
                  <span
                    key={entry.prefix}
                    className="inline-flex shrink-0 items-center gap-0.5"
                  >
                    <ChevronRight
                      className="size-3 text-foreground/30 dark:text-white/25"
                      aria-hidden
                    />
                    <button
                      type="button"
                      onClick={() => navigateDirectory(entry.prefix)}
                      aria-current={
                        entry.prefix === pending?.directory ? "location" : undefined
                      }
                      className={cn(
                        "max-w-[120px] truncate rounded-[6px] px-1.5 py-0.5 text-[10.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                        entry.prefix === pending?.directory
                          ? "bg-[#257CF5]/10 font-medium text-[#257CF5] dark:bg-[#60A5FA]/14 dark:text-[#60A5FA]"
                          : "text-foreground/65 hover:bg-black/[0.05] dark:text-white/60 dark:hover:bg-white/[0.08]",
                      )}
                    >
                      {entry.label}
                    </button>
                  </span>
                ))}
              </div>
              {pending?.directory ? (
                <button
                  type="button"
                  aria-label={t("返回上一级")}
                  title={t("返回上一级")}
                  onClick={() => navigateDirectory(parentUploadDirectory(pending.directory))}
                  className="inline-flex size-5 items-center justify-center rounded-[6px] text-foreground/55 transition-colors hover:bg-black/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 dark:text-white/55 dark:hover:bg-white/[0.08] dark:hover:text-white"
                >
                  <ArrowUp className="size-3" aria-hidden />
                </button>
              ) : null}
            </div>

            <ScrollArea
              className="max-h-[148px]"
              viewportClassName="divide-y divide-border/65 pr-1"
            >
              {!canBrowse ? (
                <p className="px-2.5 py-3 text-[10.5px] text-foreground/50 dark:text-white/45">
                  {t("先选择存储桶")}
                </p>
              ) : browseLoading ? (
                <p className="flex items-center gap-2 px-2.5 py-3 text-[11px] leading-[14px] text-muted-foreground">
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
                  {t("加载目录中…")}
                </p>
              ) : browseError ? (
                <div className="flex items-center justify-between gap-2 px-2.5 py-2.5">
                  <span className="min-w-0 flex-1 text-[10.5px] leading-relaxed text-foreground/60 dark:text-white/55">
                    {browseError}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setRetryToken((value) => value + 1)}
                  >
                    {t("重试")}
                  </Button>
                </div>
              ) : listing && listing.folders.length > 0 ? (
                listing.folders.map((folder) => (
                  <button
                    key={folder.prefix}
                    type="button"
                    onClick={() => navigateDirectory(folder.prefix)}
                    className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] text-foreground/80 transition-colors hover:bg-black/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60 dark:text-white/80 dark:hover:bg-white/[0.06]"
                  >
                    <Folder
                      className="size-3.5 shrink-0 text-[#257CF5]/75 dark:text-[#60A5FA]/80"
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                    <ChevronRight
                      className="size-3 shrink-0 text-foreground/30 dark:text-white/25"
                      aria-hidden
                    />
                  </button>
                ))
              ) : (
                <p className="px-2.5 py-3 text-[10.5px] text-foreground/50 dark:text-white/45">
                  {t("此目录下没有子文件夹")}
                </p>
              )}
            </ScrollArea>
          </div>
        </ScrollArea>

        <DialogFooter className="flex shrink-0 flex-row items-center justify-between gap-2 border-t border-border/75 bg-foreground/[0.018] px-3.5 py-2.5 sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 min-w-0 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
            title={t("设为默认，将更改全局快捷键的上传目标")}
            disabled={!canApply || savingDefault}
            onClick={() => void setAsDefault()}
          >
            {savingDefault ? <LoaderCircle className="size-3 animate-spin" aria-hidden /> : null}
            {t("设为默认")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="tray-upload-primary h-8 rounded-md px-3 text-[11px]"
            title={t("只用于这一次上传，不修改全局快捷键目标")}
            disabled={!canApply || savingDefault}
            onClick={useOnce}
          >
            {t("仅本次")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
