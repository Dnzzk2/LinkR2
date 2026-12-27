import { useEffect, useMemo, useState } from "react";
import { Clipboard, Copy, ImagePlus, Save } from "lucide-react";
import { notify } from "@/lib/notify";

import { AsyncButton } from "@/components/AsyncButton";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { SettingRow } from "@/components/preferences/SettingRow";
import {
  SettingsCardFooter,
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
import { NumericInput } from "@/components/ui/numeric-input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import { api } from "@/lib/api";
import { formatBytes, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { bucketDisplayName } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { ConnectionInfo, QuickUploadConfig, QuickUploadItem } from "@/types";

const DEFAULT_QUICK_UPLOAD: QuickUploadConfig = {
  enabled: true,
  connectionId: "",
  bucket: "",
  prefix: "",
  pathTemplate: "",
  fileNameTemplate: "{name}.{ext}",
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
  const historyHeightRef = useAnimatedHeight<HTMLDivElement>(260);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [manualCode, setManualCode] = useState("");

  async function changePairing(revoke: boolean) {
    setPairing(true);
    setManualCode("");
    try {
      if (revoke) {
        await api.revokeCapture();
        notify(t("已撤销插件配对"), "success");
        return;
      }
      const { code } = await api.pairCapture();
      try {
        await navigator.clipboard.writeText(code);
        notify(t("配对码已复制，请粘贴到 LinkR2 插件"), "success");
      } catch {
        setManualCode(code);
      }
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setPairing(false);
    }
  }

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
    const legacy = form.pathTemplate.trim().length > 0;
    const tpl = (legacy ? form.pathTemplate : form.fileNameTemplate || "{name}.{ext}")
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
  }, [form.pathTemplate, form.fileNameTemplate, form.prefix, form.outputFormat]);

  function update(patch: Partial<QuickUploadConfig>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  async function save() {
    if (saving) return;
    if (
      !form.pathTemplate.trim() &&
      (form.fileNameTemplate.includes("/") || form.fileNameTemplate.includes("\\"))
    ) {
      notify(t("文件名规则不能包含 /。"), "error");
      return;
    }
    setSaving(true);
    try {
      const payload: QuickUploadConfig = {
        ...form,
        connectionId: form.connectionId || selectedConnection?.id || "",
        bucket: selectedConnection?.bucket || form.bucket.trim(),
      };
      const res = await api.updateQuickUploadConfig(payload);
      setManualCode("");
      setForm(res.config);
      notify(t("快捷图床设置已保存"), "success");
    } catch (cause) {
      notify(messageOf(cause), "error");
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
      notify(
        res.result.items.length === 1
          ? t("已上传 {key} 并复制链接", { key: res.result.items[0]!.key })
          : t("已上传 {count} 个文件并复制链接", { count: res.result.items.length }), "success"
      );
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setUploading(false);
    }
  }

  async function copyLink(item: QuickUploadItem) {
    try {
      const text = item.isPresigned
        ? (await api.quickUploadHistoryLink(item.id)).link
        : item.formattedLink;
      await navigator.clipboard.writeText(text);
      notify(t("已复制链接"), "success");
    } catch (cause) {
      notify(messageOf(cause), "error");
    }
  }

  const isJpeg = form.outputFormat === "jpeg";
  const legacyTemplate = form.pathTemplate.trim().length > 0;

  return (
    <SettingsSectionList>
      <SettingsSection
        title={t("快捷图床与剪贴板上传")}
        description={t("通过全局快捷键或菜单栏图标一键上传剪贴板截图/文件，自动写入外链。")}
      >
        <div className="divide-y divide-border/60 dark:divide-white/[0.06]">
          <SettingRow
            title={t("启用快捷图床")}
            description={t("控制菜单栏、快捷键和插件的快捷上传。关闭后仍可在本地空间手动上传、发布和归档。")}
            control={
              <Switch
                aria-label={t("启用快捷图床")}
                checked={form.enabled}
                onCheckedChange={(v) => update({ enabled: v })}
              />
            }
          />
          <SettingRow
            title={t("Chrome 图片采集插件")}
            description={t("锁定时暂停采集，解锁后自动恢复。保存设置保留配对。重新配对、撤销、更改主密码或恢复备份后，旧配对码失效。")}
            control={
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pairing || saving || !loaded || !form.enabled}
                  onClick={() => void changePairing(false)}
                >
                  {t("复制新配对码")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pairing || saving}
                  onClick={() => void changePairing(true)}
                >
                  {t("撤销配对")}
                </Button>
              </>
            }
          >
            {manualCode ? (
              <Field>
                <FieldLabel htmlFor="capture-code">
                  {t("请手动复制配对码，不要分享给他人")}
                </FieldLabel>
                <Input
                  id="capture-code"
                  readOnly
                  value={manualCode}
                  onFocus={(event) => event.target.select()}
                />
              </Field>
            ) : null}
          </SettingRow>
          <SettingRow
            title={t("上传前抹除照片 EXIF / GPS 元数据")}
            description={t("自动剥离拍摄设备、时间与地理位置等敏感元数据。")}
            control={
              <Switch
                aria-label={t("上传前抹除照片 EXIF / GPS 元数据")}
                checked={form.stripExif}
                onCheckedChange={(v) => update({ stripExif: v })}
              />
            }
          />
          <SettingRow
            title={t("启用全局快捷键")}
            description={t("在任意应用中按下快捷键即可直接上传当前剪贴板内容。")}
            control={
              <div className="flex items-center gap-3">
                <Select
                  value={form.shortcut}
                  onValueChange={(value) => update({ shortcut: value })}
                  disabled={!form.shortcutEnabled}
                >
                  <SelectTrigger
                    size="sm"
                    className={cn(
                      "h-8 w-36 rounded-lg font-mono text-xs transition-opacity",
                      !form.shortcutEnabled && "opacity-45",
                    )}
                    aria-label={t("全局快捷键")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SHORTCUT_OPTIONS.map((combo) => (
                      <SelectItem key={combo} value={combo} className="font-mono text-xs">
                        {combo}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Switch
                  aria-label={t("启用全局快捷键")}
                  checked={form.shortcutEnabled}
                  onCheckedChange={(v) => update({ shortcutEnabled: v })}
                />
              </div>
            }
          />
        </div>

        <SettingsCardFooter>
          <span className="text-xs text-muted-foreground">
            {t("可直接测试当前剪贴板内容上传并复制链接。")}
          </span>
          <AsyncButton
            type="button"
            variant="outline"
            size="sm"
            className="btn-toolbar-secondary h-8 gap-1.5 rounded-lg px-3 text-xs font-medium"
            onClick={() => void runClipboardUpload()}
            busy={uploading}
            disabled={!loaded || !form.enabled || connections.length === 0}
            icon={<Clipboard className="size-3.5" />}
          >
            {t("立即上传剪贴板")}
          </AsyncButton>
        </SettingsCardFooter>
      </SettingsSection>

      <SettingsSection
        title={t("目标与路径")}
        description={t("配置快捷上传的默认连接、存储桶、默认目录与文件名规则。")}
      >
        <div className="p-5">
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
                <SelectTrigger className="w-full rounded-lg">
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
                <Input
                  value={bucketDisplayName(selectedConnection, selectedConnection.bucket)}
                  disabled
                  className="rounded-lg"
                />
              ) : bucketOptions.length > 0 ? (
                <Select
                  value={form.bucket}
                  onValueChange={(value) => update({ bucket: value })}
                >
                  <SelectTrigger className="w-full rounded-lg">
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
                  className="rounded-lg"
                />
              )}
            </Field>

            <Field className={legacyTemplate ? "sm:col-span-2" : undefined}>
              <FieldLabel htmlFor="qu-prefix">{t("默认目录")}</FieldLabel>
              <Input
                id="qu-prefix"
                value={form.prefix}
                onChange={(event) => update({ prefix: event.target.value })}
                placeholder="uploads/"
                className="rounded-lg"
              />
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {t("留空表示根目录。托盘中的「上传到」可为单次上传临时切换这里。")}
              </p>
            </Field>

            {legacyTemplate ? (
              <Field className="sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="qu-legacy-template">
                    {t("旧版路径模板（按日期建文件夹）")}
                  </FieldLabel>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={saving}
                    onClick={() => {
                      const nextPayload: QuickUploadConfig = {
                        ...form,
                        pathTemplate: "",
                        connectionId: form.connectionId || selectedConnection?.id || "",
                        bucket: selectedConnection?.bucket || form.bucket.trim(),
                      };
                      setForm(nextPayload);
                      setSaving(true);
                      void api
                        .updateQuickUploadConfig(nextPayload)
                        .then((res) => {
                          setForm(res.config);
                          notify(t("已关闭按日期建文件夹，后续将直接平铺上传"), "success");
                        })
                        .catch((cause) => notify(messageOf(cause), "error"))
                        .finally(() => setSaving(false));
                    }}
                  >
                    {t("关闭按日期建文件夹")}
                  </Button>
                </div>
                <Input
                  id="qu-legacy-template"
                  value={form.pathTemplate}
                  onChange={(event) => update({ pathTemplate: event.target.value })}
                  placeholder="{yyyy}/{mm}/{hash8}.{ext}"
                  className="rounded-lg font-mono text-xs"
                />
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {t(
                    "旧版模板会在每次上传时按日期新建子目录。点击右上角按钮清空后，将直接上传到目标目录且不再自动建日期文件夹。",
                  )}
                </p>
              </Field>
            ) : null}

            <Field className={legacyTemplate ? "sm:col-span-2" : undefined}>
              <FieldLabel htmlFor="qu-template">
                {legacyTemplate
                  ? t("文件名规则（清空旧版模板后生效）")
                  : t("文件名规则")}
              </FieldLabel>
              <Input
                id="qu-template"
                value={form.fileNameTemplate}
                onChange={(event) => update({ fileNameTemplate: event.target.value })}
                placeholder="{name}.{ext}"
                className="rounded-lg font-mono text-xs"
              />
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {t("只写文件名，目录由上方默认目录或托盘「上传到」决定。")}
              </p>
            </Field>
          </FieldGroup>
        </div>

        <SettingsCardFooter className="py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2 text-xs">
            <span className="shrink-0 text-muted-foreground">{t("路径预览")}</span>
            <code className="min-w-0 truncate rounded-md border border-border/60 bg-background/70 px-2 py-0.5 font-mono text-[11.5px] text-foreground dark:border-white/[0.08]">
              {previewPath}
            </code>
          </div>
        </SettingsCardFooter>
      </SettingsSection>

      <SettingsSection
        title={t("图片处理与外链")}
        description={t("控制转码格式、压缩质量、尺寸缩放及自动复制到剪贴板的链接格式。")}
      >
        <div className="@container/formats p-5">
          <FieldGroup className="grid gap-4 @[480px]/formats:grid-cols-2">
            <Field>
              <FieldLabel>{t("图片输出格式")}</FieldLabel>
              <Select
                value={form.outputFormat}
                onValueChange={(value) =>
                  update({ outputFormat: value as QuickUploadConfig["outputFormat"] })
                }
              >
                <SelectTrigger className="w-full rounded-lg">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="whitespace-nowrap">
                  <SelectItem value="original">{t("保持原格式")}</SelectItem>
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
                <SelectTrigger className="w-full rounded-lg">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="whitespace-nowrap">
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
                className="rounded-lg tabular-nums"
              />
            </Field>

            <Field className={cn("transition-opacity duration-150", !isJpeg && "opacity-45")}>
              <FieldLabel htmlFor="qu-quality">{t("JPEG 压缩质量（50–95）")}</FieldLabel>
              <NumericInput
                id="qu-quality"
                min={50}
                max={95}
                fallback={82}
                value={form.quality}
                disabled={!isJpeg}
                onValueChange={(next) => update({ quality: next })}
                className="rounded-lg tabular-nums"
              />
            </Field>
          </FieldGroup>
        </div>

        <SettingsCardFooter>
          <p className="text-xs text-muted-foreground">
            {t("保存后立即同步全局快捷键与默认上传目标。")}
          </p>
          <AsyncButton
            type="button"
            size="sm"
            className="btn-toolbar-primary h-8 gap-1.5 rounded-lg px-3.5 text-xs font-medium"
            onClick={() => void save()}
            busy={saving}
            disabled={!loaded}
            icon={<Save className="size-3.5" />}
          >
            {t("保存图床配置")}
          </AsyncButton>
        </SettingsCardFooter>
      </SettingsSection>

      <div
        ref={historyHeightRef}
        className={history.length > 0 ? "pt-7" : "border-t-0!"}
      >
        {history.length > 0 ? (
          <SettingsSection
            title={t("最近快捷上传")}
            description={t("本次会话最近快捷上传（最多保留 20 条）")}
            className="py-0"
          >
            <ScrollArea
              className="max-h-60"
              viewportClassName="app-scroll divide-y divide-border/55 pr-1 dark:divide-white/[0.06]"
            >
              {history.slice(0, 8).map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-5 py-2.5 text-xs transition-colors hover:bg-muted/35"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <ImagePlus className="size-3.5 shrink-0 text-muted-foreground" />
                    <MiddleTruncate
                      text={item.key}
                      className="text-[13px] font-medium text-foreground"
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
                    <span className="tabular-nums text-muted-foreground">
                      {formatBytes(item.size)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-6 shrink-0 gap-1 rounded-md px-2"
                      onClick={() => void copyLink(item)}
                    >
                      <Copy className="size-3" />
                      {t("复制")}
                    </Button>
                  </div>
                </div>
              ))}
            </ScrollArea>
          </SettingsSection>
        ) : null}
      </div>
    </SettingsSectionList>
  );
}
