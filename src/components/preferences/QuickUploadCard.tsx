import { useEffect, useMemo, useState } from "react";
import { Clipboard, Copy, ImagePlus, Save } from "lucide-react";
import { toast } from "sonner";

import { AsyncButton } from "@/components/AsyncButton";
import { SettingRow } from "@/components/preferences/SettingRow";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import { formatBytes, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { bucketDisplayName } from "@/lib/paths";
import type { ConnectionInfo, QuickUploadConfig, QuickUploadItem } from "@/types";

const DEFAULT_QUICK_UPLOAD: QuickUploadConfig = {
  enabled: true,
  connectionId: "",
  bucket: "",
  prefix: "",
  pathTemplate: "{yyyy}/{mm}/{hash8}.{ext}",
  outputFormat: "original",
  quality: 82,
  maxWidth: 0,
  stripExif: true,
  linkFormat: "markdown",
  shortcutEnabled: true,
  shortcut: "Cmd+Shift+U",
};

const SHORTCUT_OPTIONS = ["Cmd+Shift+U", "Cmd+Option+U", "Ctrl+Shift+U"];

type QuickUploadCardProps = {
  connections: ConnectionInfo[];
  bucketsByConnection: Record<string, string[]>;
  onUploaded?: (items: QuickUploadItem[]) => void;
};

export function QuickUploadCard({
  connections,
  bucketsByConnection,
  onUploaded,
}: QuickUploadCardProps) {
  const { t } = useI18n();
  const [form, setForm] = useState<QuickUploadConfig>(DEFAULT_QUICK_UPLOAD);
  const [history, setHistory] = useState<QuickUploadItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([api.getQuickUploadConfig(), api.quickUploadHistory()])
      .then(([cfgRes, histRes]) => {
        if (!active) return;
        setForm(cfgRes.config);
        setHistory(histRes.items);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });

    const onExternalDone = () => {
      api
        .quickUploadHistory()
        .then((res) => setHistory(res.items))
        .catch(() => {});
    };
    window.addEventListener("linkr2:quick-upload-done", onExternalDone);
    return () => {
      active = false;
      window.removeEventListener("linkr2:quick-upload-done", onExternalDone);
    };
  }, []);

  const selectedConnection = useMemo(() => {
    if (form.connectionId) {
      return connections.find((c) => c.id === form.connectionId) ?? connections[0] ?? null;
    }
    return connections[0] ?? null;
  }, [connections, form.connectionId]);

  const bucketOptions = useMemo(() => {
    if (!selectedConnection) return [];
    if (selectedConnection.bucket) return [selectedConnection.bucket];
    return bucketsByConnection[selectedConnection.id] ?? [];
  }, [selectedConnection, bucketsByConnection]);

  const previewPath = useMemo(() => {
    const ext =
      form.outputFormat === "webp"
        ? "webp"
        : form.outputFormat === "jpeg"
          ? "jpg"
          : "png";
    const tpl = (form.pathTemplate || "{yyyy}/{mm}/{hash8}.{ext}")
      .replace(/\{yyyy\}/g, "2026")
      .replace(/\{mm\}/g, "11")
      .replace(/\{dd\}/g, "30")
      .replace(/\{timestamp\}/g, "1796050000")
      .replace(/\{hash8\}/g, "a1b2c3d4")
      .replace(/\{rand6\}/g, "9f8e7d")
      .replace(/\{name\}/g, "screenshot")
      .replace(/\{ext\}/g, ext)
      .replace(/^\/+|\/+$/g, "");
    const prefix = form.prefix.trim().replace(/^\/+|\/+$/g, "");
    return prefix ? `${prefix}/${tpl}` : tpl;
  }, [form.pathTemplate, form.prefix, form.outputFormat]);

  function update(patch: Partial<QuickUploadConfig>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      const payload: QuickUploadConfig = {
        ...form,
        connectionId: form.connectionId || selectedConnection?.id || "",
        bucket: selectedConnection?.bucket || form.bucket.trim(),
      };
      const res = await api.updateQuickUploadConfig(payload);
      setForm(res.config);
      toast.success(t("快捷图床设置已保存"));
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setSaving(false);
    }
  }

  async function runClipboardUpload() {
    if (uploading) return;
    setUploading(true);
    try {
      const res = await api.triggerClipboardUpload();
      const freshHistory = await api.quickUploadHistory().catch(() => null);
      if (freshHistory) setHistory(freshHistory.items);
      onUploaded?.(res.result.items);
      toast.success(
        res.result.items.length === 1
          ? t("已上传 {key} 并复制链接", { key: res.result.items[0]!.key })
          : t("已上传 {count} 个文件并复制链接", { count: res.result.items.length }),
      );
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setUploading(false);
    }
  }

  async function copyLink(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("已复制链接"));
    } catch {
      toast.error(t("复制链接失败"));
    }
  }

  return (
    <div className="divide-y divide-border/60">
      <section className="space-y-5 pb-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-medium text-foreground">
              {t("快捷图床与剪贴板上传")}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t("通过全局快捷键或菜单栏图标一键上传剪贴板截图/文件，可选去 EXIF、缩放与转码并自动写入外链。")}
            </p>
          </div>
          <AsyncButton
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void runClipboardUpload()}
            busy={uploading}
            disabled={!loaded || !form.enabled || connections.length === 0}
            icon={<Clipboard className="size-3.5" />}
          >
            {t("立即上传剪贴板")}
          </AsyncButton>
        </div>

        <div className="divide-y divide-border/50 border-y border-border/50 py-1">
          <SettingRow
            title={t("启用快捷图床")}
            description={t("允许通过菜单栏弹窗或剪贴板一键上传图片与文件。")}
            control={
              <Checkbox
                aria-label={t("启用快捷图床")}
                checked={form.enabled}
                onCheckedChange={(v) => update({ enabled: v === true })}
              />
            }
          />
          <SettingRow
            title={t("上传前抹除照片 EXIF / GPS 元数据")}
            description={t("自动剥离拍摄设备、时间与地理位置等敏感元数据。")}
            control={
              <Checkbox
                aria-label={t("上传前抹除照片 EXIF / GPS 元数据")}
                checked={form.stripExif}
                onCheckedChange={(v) => update({ stripExif: v === true })}
              />
            }
          />
          <SettingRow
            title={t("启用全局快捷键")}
            description={t("在任意应用中按下快捷键即可直接上传当前剪贴板内容。")}
            control={
              <Checkbox
                aria-label={t("启用全局快捷键")}
                checked={form.shortcutEnabled}
                onCheckedChange={(v) => update({ shortcutEnabled: v === true })}
              />
            }
          />
        </div>

        <FieldGroup className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel>{t("目标连接")}</FieldLabel>
            <Select
              value={selectedConnection?.id || ""}
              onValueChange={(value) => {
                const nextConn = connections.find((c) => c.id === value);
                update({
                  connectionId: value,
                  bucket: nextConn?.bucket || "",
                });
              }}
              disabled={connections.length === 0}
            >
              <SelectTrigger>
                <SelectValue placeholder={t("选择 R2 连接")} />
              </SelectTrigger>
              <SelectContent>
                {connections.map((conn) => (
                  <SelectItem key={conn.id} value={conn.id}>
                    {conn.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field>
            <FieldLabel>{t("目标存储桶")}</FieldLabel>
            {selectedConnection?.bucket ? (
              <Input value={bucketDisplayName(selectedConnection, selectedConnection.bucket)} disabled />
            ) : bucketOptions.length > 0 ? (
              <Select
                value={form.bucket}
                onValueChange={(value) => update({ bucket: value })}
              >
                <SelectTrigger>
                  <SelectValue placeholder={t("选择目标桶")} />
                </SelectTrigger>
                <SelectContent>
                  {bucketOptions.map((name) => (
                    <SelectItem key={name} value={name}>
                      {selectedConnection ? bucketDisplayName(selectedConnection, name) : name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                value={form.bucket}
                onChange={(event) => update({ bucket: event.target.value })}
                placeholder={t("例如 images")}
              />
            )}
          </Field>

          <Field>
            <FieldLabel htmlFor="qu-prefix">{t("固定前缀目录")}</FieldLabel>
            <Input
              id="qu-prefix"
              value={form.prefix}
              onChange={(event) => update({ prefix: event.target.value })}
              placeholder="uploads/"
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="qu-template">{t("对象路径模板")}</FieldLabel>
            <Input
              id="qu-template"
              value={form.pathTemplate}
              onChange={(event) => update({ pathTemplate: event.target.value })}
              placeholder="{yyyy}/{mm}/{hash8}.{ext}"
            />
            <FieldDescription className="truncate font-mono text-[11px]">
              {t("示例：{path}", { path: previewPath })}
            </FieldDescription>
          </Field>

          <Field>
            <FieldLabel>{t("图片输出格式")}</FieldLabel>
            <Select
              value={form.outputFormat}
              onValueChange={(value) =>
                update({ outputFormat: value as QuickUploadConfig["outputFormat"] })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="original">{t("保持原格式（仍可去 EXIF）")}</SelectItem>
                <SelectItem value="webp">{t("无损 WebP")}</SelectItem>
                <SelectItem value="jpeg">{t("JPEG 压缩")}</SelectItem>
              </SelectContent>
            </Select>
          </Field>

          <Field>
            <FieldLabel>{t("复制链接格式")}</FieldLabel>
            <Select
              value={form.linkFormat}
              onValueChange={(value) =>
                update({ linkFormat: value as QuickUploadConfig["linkFormat"] })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="markdown">Markdown ![alt](url)</SelectItem>
                <SelectItem value="url">{t("纯直链 URL")}</SelectItem>
                <SelectItem value="html">HTML &lt;img&gt;</SelectItem>
              </SelectContent>
            </Select>
          </Field>

          <Field>
            <FieldLabel htmlFor="qu-max-width">{t("最大宽度（像素，0 为不缩放）")}</FieldLabel>
            <NumericInput
              id="qu-max-width"
              min={0}
              max={8192}
              fallback={0}
              value={form.maxWidth}
              onValueChange={(next) => update({ maxWidth: next })}
              className="tabular-nums"
            />
          </Field>

          <Field>
            <FieldLabel>{t("全局快捷键")}</FieldLabel>
            <Select
              value={form.shortcut}
              onValueChange={(value) => update({ shortcut: value })}
              disabled={!form.shortcutEnabled}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SHORTCUT_OPTIONS.map((combo) => (
                  <SelectItem key={combo} value={combo}>
                    {combo}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {form.outputFormat === "jpeg" ? (
            <Field>
              <FieldLabel htmlFor="qu-quality">{t("JPEG 压缩质量（50–95）")}</FieldLabel>
              <NumericInput
                id="qu-quality"
                min={50}
                max={95}
                fallback={82}
                value={form.quality}
                onValueChange={(next) => update({ quality: next })}
                className="tabular-nums"
              />
            </Field>
          ) : null}
        </FieldGroup>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-4">
          <p className="text-xs text-muted-foreground">
            {t("保存后立即同步全局快捷键与默认上传目标。")}
          </p>
          <AsyncButton
            type="button"
            size="sm"
            onClick={() => void save()}
            busy={saving}
            disabled={!loaded}
            icon={<Save className="size-3.5" />}
          >
            {t("保存图床配置")}
          </AsyncButton>
        </div>
      </section>

      {history.length > 0 ? (
        <section className="pt-7">
          <div>
            <h2 className="text-base font-medium text-foreground">{t("最近快捷上传")}</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("本次会话最近快捷上传（最多保留 20 条）")}
            </p>
          </div>
          <div className="mt-3 max-h-56 divide-y divide-border/50 overflow-y-auto">
            {history.slice(0, 8).map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 py-2.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <ImagePlus className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate font-medium text-foreground">{item.key}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {formatBytes(item.size)}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 shrink-0 gap-1 px-2"
                  onClick={() => void copyLink(item.formattedLink)}
                >
                  <Copy className="size-3" />
                  {t("复制")}
                </Button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
