import { useEffect, useState } from "react";
import { Check, Copy, Globe, Link2 } from "lucide-react";

import { AsyncButton } from "./AsyncButton";
import { Button } from "@/components/ui/button";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import { fileKind, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { buildPublicUrl } from "@/lib/paths";
import type { ConnectionInfo, FileEntry } from "@/types";
import { Dialog } from "./Dialog";

const HISTORY_KEY = "linkr2:share-links";
const MAX_HISTORY = 12;
const EXPIRY_OPTIONS = ["900", "3600", "86400"] as const;

export type ShareLink = {
  id: string;
  connectionId?: string;
  bucket: string;
  key: string;
  name: string;
  downloadFilename?: string;
  url: string;
  createdAt: number;
  expiresAt: number;
};

function readHistory(): ShareLink[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ShareLink =>
        Boolean(item) && typeof item.url === "string" && typeof item.expiresAt === "number",
    );
  } catch {
    return [];
  }
}

function writeHistory(list: ShareLink[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, MAX_HISTORY)));
  } catch {
    // History is a convenience; never block the copy action.
  }
}

export function ShareDialog({
  open,
  files,
  bucket,
  connectionId,
  connections,
  publicBaseUrl,
  onClose,
}: {
  open: boolean;
  files: FileEntry[];
  bucket: string;
  connectionId?: string;
  connections: ConnectionInfo[];
  publicBaseUrl?: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [expiry, setExpiry] = useState<string>("3600");
  const [filename, setFilename] = useState("");
  const [generated, setGenerated] = useState<ShareLink[]>([]);
  const [history, setHistory] = useState<ShareLink[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const resultsHeightRef = useAnimatedHeight<HTMLDivElement>(260);
  const filesKey = files.map((f) => f.key).join("\0");
  const resetKey = open ? filesKey : null;
  const [prevResetKey, setPrevResetKey] = useState<string | null>(resetKey);
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    if (open) {
      setExpiry("3600");
      setFilename(files.length === 1 ? files[0]?.name ?? "" : "");
      setGenerated([]);
      setError(null);
      setCopied(null);
      setHistory(readHistory());
      setNow(Date.now());
    }
  }

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  function remainingText(expiresAt: number): string {
    const left = expiresAt - now;
    if (left <= 0) return t("已过期");
    const minutes = Math.floor(left / 60_000);
    if (minutes >= 1440) return t("{count} 天", { count: Math.floor(minutes / 1440) });
    if (minutes >= 60) return t("{count} 小时", { count: Math.floor(minutes / 60) });
    if (minutes >= 1) return t("{count} 分钟", { count: minutes });
    return t("{count} 秒", { count: Math.max(1, Math.floor(left / 1000)) });
  }

  async function copy(text: string, id: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      window.setTimeout(() => setCopied((current) => (current === id ? null : current)), 1500);
    } catch (cause) {
      setError(messageOf(cause));
    }
  }

  function requestedLifetime(item: ShareLink): number {
    const seconds = Math.round((item.expiresAt - item.createdAt) / 1000);
    return Number.isFinite(seconds) && seconds > 0
      ? Math.max(60, Math.min(86_400, seconds))
      : Number(expiry);
  }

  async function refreshShareLink(item: ShareLink): Promise<ShareLink> {
    const expiresIn = requestedLifetime(item);
    let resolvedConnectionId = item.connectionId;
    if (!resolvedConnectionId) {
      try {
        const linkHost = new URL(item.url).host.toLowerCase();
        resolvedConnectionId = connections.find((connection) => {
          try {
            return new URL(connection.endpoint).host.toLowerCase() === linkHost;
          } catch {
            return false;
          }
        })?.id;
      } catch {
        resolvedConnectionId = undefined;
      }
    }
    if (!resolvedConnectionId && item.bucket === bucket) {
      resolvedConnectionId = connectionId;
    }
    if (!resolvedConnectionId) {
      throw new Error(t("无法确定历史链接所属的 R2 连接，请在原连接中重新生成。"));
    }
    const { url } = await api.presignDownload(item.bucket, item.key, true, {
      expiresIn,
      filename: item.downloadFilename,
      connectionId: resolvedConnectionId,
    });
    const createdAt = Date.now();
    return { ...item, url, createdAt, expiresAt: createdAt + expiresIn * 1000 };
  }

  async function copyShareLink(item: ShareLink, id: string): Promise<void> {
    try {
      const refreshed = await refreshShareLink(item);
      setGenerated((current) => current.map((value) => value.id === id ? refreshed : value));
      setHistory((current) => {
        const next = current.map((value) => value.id === id ? refreshed : value);
        writeHistory(next);
        return next;
      });
      await copy(refreshed.url, id);
    } catch (cause) {
      setError(messageOf(cause));
    }
  }

  async function generate() {
    if (!bucket || files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const expiresIn = Number(expiry);
      const requestedFilename = files.length === 1 ? filename.trim() || undefined : undefined;
      const created: ShareLink[] = [];
      for (const file of files.slice(0, 50)) {
        const { url } = await api.presignDownload(bucket, file.key, true, {
          expiresIn,
          filename: requestedFilename,
          connectionId,
        });
        created.push({
          id: crypto.randomUUID(),
          connectionId: connectionId || undefined,
          bucket,
          key: file.key,
          name: file.name,
          downloadFilename: requestedFilename,
          url,
          createdAt: Date.now(),
          expiresAt: Date.now() + expiresIn * 1000,
        });
      }
      setGenerated(created);
      const next = [...created, ...readHistory()].slice(0, MAX_HISTORY);
      writeHistory(next);
      setHistory(next);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      title={t("分享链接")}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {t("关闭")}
          </Button>
          <AsyncButton
            type="button"
            busy={busy}
            spinnerDelay={0}
            icon={<Link2 />}
            onClick={() => void generate()}
            disabled={files.length === 0}
          >
            {t("生成链接")}
          </AsyncButton>
        </div>
      }
    >
      <div className="space-y-4">
        {publicBaseUrl && files.length > 0 ? (
          <div className="space-y-2 rounded-lg border border-border/70 bg-muted/25 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Globe className="size-3.5 text-muted-foreground" />
                <p className="text-xs font-medium">{t("公开直链")}</p>
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                  {t("永久")}
                </span>
              </div>
              {files.length > 1 ? (
                <button
                  type="button"
                  className="min-w-[4.5rem] text-right text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  onClick={() =>
                    void copy(
                      files.map((file) => buildPublicUrl(publicBaseUrl, file.key)).join("\n"),
                      "pub-all",
                    )
                  }
                >
                  {copied === "pub-all" ? t("已复制") : t("全部复制")}
                </button>
              ) : null}
            </div>
            <ScrollArea
              className="max-h-40"
              viewportClassName="app-scroll space-y-1.5 pr-4"
            >
              {files.slice(0, 50).map((file) => {
                const publicUrl = buildPublicUrl(publicBaseUrl, file.key);
                const isImage = fileKind(file.name) === "image";
                const markdown = isImage
                  ? `![${file.name}](${publicUrl})`
                  : `[${file.name}](${publicUrl})`;
                const html = isImage
                  ? `<img src="${publicUrl}" alt="${file.name}" />`
                  : `<a href="${publicUrl}">${file.name}</a>`;
                const urlId = `pub-url-${file.key}`;
                const mdId = `pub-md-${file.key}`;
                const htmlId = `pub-html-${file.key}`;
                return (
                  <div
                    key={file.key}
                    className="flex items-center gap-2 rounded-md border border-border/60 bg-background px-2.5 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs">{file.name}</p>
                      <p className="truncate font-mono text-[10px] text-muted-foreground">
                        {publicUrl}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="relative h-6 px-1.5 text-[10px]"
                        onClick={() => void copy(markdown, mdId)}
                      >
                        <span className={copied === mdId ? "opacity-0" : undefined}>MD</span>
                        {copied === mdId ? (
                          <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
                            <Check className="size-3" />
                          </span>
                        ) : null}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="relative h-6 px-1.5 text-[10px]"
                        onClick={() => void copy(html, htmlId)}
                      >
                        <span className={copied === htmlId ? "opacity-0" : undefined}>HTML</span>
                        {copied === htmlId ? (
                          <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
                            <Check className="size-3" />
                          </span>
                        ) : null}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("复制公开链接")}
                        
                        onClick={() => void copy(publicUrl, urlId)}
                      >
                        {copied === urlId ? <Check /> : <Copy />}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </ScrollArea>
          </div>
        ) : null}

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <p className="text-xs text-muted-foreground">{t("有效期")}</p>
            <Select value={expiry} onValueChange={setExpiry}>
              <SelectTrigger size="sm" className="h-8 w-32 py-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPIRY_OPTIONS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(
                      value === "900" ? "15 分钟" : value === "3600" ? "1 小时" : "24 小时",
                    )}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {files.length === 1 ? (
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="text-xs text-muted-foreground">{t("下载时的文件名")}</p>
              <Input
                value={filename}
                onChange={(event) => setFilename(event.target.value)}
                placeholder={files[0]?.name}
                className="h-8 text-xs"
              />
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t("将为 {count} 个文件各生成一条链接。", { count: files.length })}
            </p>
          )}
        </div>

        <p
          role={error ? "alert" : undefined}
          aria-live="polite"
          className="min-h-4 text-xs leading-4 text-destructive"
        >
          {error}
        </p>

        <div ref={resultsHeightRef} className="space-y-4">
        {generated.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium">{t("本次生成")}</p>
              <button
                type="button"
                className="min-w-[4.5rem] text-right text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                onClick={() => {
                  void Promise.all(generated.map((item) => refreshShareLink(item)))
                    .then(async (fresh) => {
                      setGenerated(fresh);
                      setHistory((current) => {
                        const refreshed = new Map(fresh.map((item) => [item.id, item]));
                        const next = current.map((item) => refreshed.get(item.id) ?? item);
                        writeHistory(next);
                        return next;
                      });
                      await copy(fresh.map((item) => item.url).join("\n"), "all");
                    })
                    .catch((cause) => setError(messageOf(cause)));
                }}
              >
                {copied === "all" ? t("已复制") : t("全部复制")}
              </button>
            </div>
            {generated.map((item) => (
              <div key={item.id} className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs">{item.name}</p>
                  <p className="truncate font-mono text-[10px] text-muted-foreground">{item.url}</p>
                </div>
                <span className="min-w-[6.5ch] shrink-0 text-right text-[10px] text-muted-foreground tabular-nums">
                  {remainingText(item.expiresAt)}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("复制链接")}
                  onClick={() => void copyShareLink(item, item.id)}
                >
                  {copied === item.id ? <Check /> : <Copy />}
                </Button>
              </div>
            ))}
          </div>
        ) : null}

        {history.length > 0 ? (
          <div className="space-y-2">
            <p className="text-xs font-medium">{t("最近生成")}</p>
            <div className="space-y-1">
              {history.slice(0, 6).map((item) => {
                const expired = item.expiresAt <= now;
                return (
                  <div
                    key={item.id}
                    className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[11px]"
                  >
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                    <span className="min-w-[6.5ch] shrink-0 text-right text-muted-foreground tabular-nums">
                      {remainingText(item.expiresAt)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("复制链接")}
                      title={expired ? t("复制时重新签发链接") : t("复制链接")}
                      onClick={() => void copyShareLink(item, item.id)}
                    >
                      {copied === item.id ? <Check /> : <Copy />}
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
        </div>

        <p className="rounded-md bg-muted px-3 py-2 text-[11px] text-muted-foreground">
          {t("预签名链接在过期前一直有效，无法撤销；需要立即失效只能轮换 Access Key。")}
        </p>
      </div>
    </Dialog>
  );
}
