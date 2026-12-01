import { useEffect, useState } from "react";
import {
  Check,
  Gauge,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  UploadCloud,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { AsyncButton } from "./AsyncButton";
import { PageHeader } from "./PageHeader";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ThemeMode } from "@/hooks/useTheme";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { formatBytes, messageOf } from "@/lib/format";
import { bumpThumbnailCacheEpoch } from "@/lib/thumbnailCache";
import { settleSpinner } from "@/lib/timing";
import { cn } from "@/lib/utils";
import { GeneralSettingsCard } from "./preferences/GeneralSettingsCard";
import { QuickUploadCard } from "./preferences/QuickUploadCard";
import { VaultSecurityCard } from "./preferences/VaultSecurityCard";
import type {
  ConnectionInfo,
  QuickUploadItem,
  QuotaPolicy,
  ThumbnailCacheStats,
  VaultStatus,
} from "@/types";

export type PreferencesTab = "general" | "quick-upload" | "quota" | "security";

const PREFS_TAB_KEY = "linkr2:prefs-tab";

function readInitialTab(): PreferencesTab {
  try {
    const saved = localStorage.getItem(PREFS_TAB_KEY);
    if (
      saved === "general" ||
      saved === "quick-upload" ||
      saved === "quota" ||
      saved === "security"
    ) {
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  return "general";
}

const DEFAULT_POLICY: QuotaPolicy = {
  blockUploads: true,
  blockCopies: true,
  blockDownloads: false,
  blockLists: false,
  blockOnStorage: true,
  blockOnClassA: true,
  blockOnClassB: true,
  warningPercent: 80,
  hardPercent: 100,
  unknownUsage: "allow",
};

export const DEFAULT_QUOTA_POLICY: QuotaPolicy = DEFAULT_POLICY;

const PRESETS: Record<"observe" | "balanced" | "strict", QuotaPolicy> = {
  observe: {
    ...DEFAULT_POLICY,
    blockUploads: false,
    blockCopies: false,
    blockDownloads: false,
    blockLists: false,
    unknownUsage: "allow",
  },
  balanced: DEFAULT_POLICY,
  strict: {
    ...DEFAULT_POLICY,
    blockDownloads: true,
    blockLists: true,
    unknownUsage: "block",
  },
};

type PresetName = keyof typeof PRESETS;

function samePolicy(left: QuotaPolicy, right: QuotaPolicy): boolean {
  return (
    left.blockUploads === right.blockUploads &&
    left.blockCopies === right.blockCopies &&
    left.blockDownloads === right.blockDownloads &&
    left.blockLists === right.blockLists &&
    left.blockOnStorage === right.blockOnStorage &&
    left.blockOnClassA === right.blockOnClassA &&
    left.blockOnClassB === right.blockOnClassB &&
    left.warningPercent === right.warningPercent &&
    left.hardPercent === right.hardPercent &&
    left.unknownUsage === right.unknownUsage
  );
}

function CheckField({
  id,
  label,
  description,
  checked,
  onCheckedChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start gap-3 rounded-lg border border-border/75 p-3 transition-colors hover:bg-muted/35"
    >
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
        className="mt-0.5"
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium leading-5">{label}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
          {description}
        </span>
      </span>
    </label>
  );
}

export function PreferencesPanel({
  policy,
  onSaved,
  onManageQuotas,
  connections = [],
  bucketsByConnection = {},
  vaultStatus = null,
  onVaultStatusChange = () => {},
  onReloadWorkspace = () => {},
  onQuickUploaded,
  themeMode = "system",
  onThemeModeChange = () => {},
  requestedTab = null,
}: {
  policy: QuotaPolicy;
  onSaved: (policy: QuotaPolicy) => void;
  onManageQuotas: () => void;
  connections?: ConnectionInfo[];
  bucketsByConnection?: Record<string, string[]>;
  vaultStatus?: VaultStatus | null;
  onVaultStatusChange?: (next: VaultStatus) => void;
  onReloadWorkspace?: () => Promise<void> | void;
  onQuickUploaded?: (items: QuickUploadItem[]) => void;
  themeMode?: ThemeMode;
  onThemeModeChange?: (mode: ThemeMode) => void;
  requestedTab?: { tab: PreferencesTab; nonce: number } | null;
}) {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<PreferencesTab>(
    () => requestedTab?.tab ?? readInitialTab(),
  );
  const [form, setForm] = useState<QuotaPolicy>(policy);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thumbStats, setThumbStats] = useState<ThumbnailCacheStats | null>(null);
  const [clearingThumbs, setClearingThumbs] = useState(false);

  useEffect(() => {
    if (requestedTab) {
      setActiveTab(requestedTab.tab);
      try {
        localStorage.setItem(PREFS_TAB_KEY, requestedTab.tab);
      } catch {
        // Ignore storage errors
      }
    }
  }, [requestedTab]);

  function selectTab(next: PreferencesTab) {
    setActiveTab(next);
    try {
      localStorage.setItem(PREFS_TAB_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }

  useEffect(() => {
    setForm(policy);
  }, [policy]);

  useEffect(() => {
    let active = true;
    api
      .thumbnailCacheStats()
      .then((data) => {
        if (active) setThumbStats(data);
      })
      .catch(() => {
        // Cache stats are optional when API sidecar is unavailable.
      });
    return () => {
      active = false;
    };
  }, []);

  async function clearThumbCache() {
    if (clearingThumbs) return;
    setClearingThumbs(true);
    try {
      const result = await api.clearThumbnailCache();
      bumpThumbnailCacheEpoch();
      const fresh = await api.thumbnailCacheStats().catch(() => null);
      setThumbStats(
        fresh ?? {
          count: 0,
          bytes: 0,
          maxBytes: thumbStats?.maxBytes ?? 50 * 1024 * 1024,
          maxEntries: thumbStats?.maxEntries ?? 1000,
          maxAgeDays: thumbStats?.maxAgeDays ?? 14,
        },
      );
      toast.success(
        result.removedCount > 0
          ? t("已清理 {count} 张缩略图缓存（释放 {size}）", {
              count: result.removedCount,
              size: formatBytes(result.freedBytes),
            })
          : t("缩略图缓存已是空的"),
      );
    } catch (cause) {
      toast.error(messageOf(cause));
    } finally {
      setClearingThumbs(false);
    }
  }

  function update(patch: Partial<QuotaPolicy>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  function applyPreset(name: PresetName) {
    setForm({ ...PRESETS[name] });
  }

  const activePreset = (Object.keys(PRESETS) as PresetName[]).find((name) =>
    samePolicy(form, PRESETS[name]),
  );

  async function save() {
    if (saving) return;
    const startedAt = performance.now();
    setSaving(true);
    setError(null);
    const next = {
      ...form,
      warningPercent: Math.min(100, Math.max(1, Math.round(form.warningPercent) || 80)),
      hardPercent: Math.min(100, Math.max(1, Math.round(form.hardPercent) || 100)),
    };
    next.hardPercent = Math.max(next.warningPercent, next.hardPercent);

    try {
      const result = await api.updatePreferences(next);
      setForm(result.preferences);
      onSaved(result.preferences);
      toast.success(t("偏好已保存"));
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt, 1000);
      setError(message);
    } finally {
      setSaving(false);
    }
  }

  const tabs: Array<{
    id: PreferencesTab;
    label: string;
    icon: typeof SlidersHorizontal;
  }> = [
    { id: "general", label: t("通用与存储"), icon: SlidersHorizontal },
    { id: "quick-upload", label: t("快捷图床"), icon: UploadCloud },
    { id: "quota", label: t("额度与策略"), icon: Gauge },
    { id: "security", label: t("保险库与安全"), icon: ShieldCheck },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("偏好设置")}
        description={t("按模块配置桌面端外观、快捷图床、额度拦截策略与保险库安全。")}
      />

      <div
        role="tablist"
        aria-label={t("偏好分类")}
        className="flex items-center gap-1 overflow-x-auto border-b border-border/70 pb-px [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => selectTab(tab.id)}
              className={cn(
                "relative -mb-px flex shrink-0 cursor-pointer items-center gap-2 border-b-2 px-3.5 py-2.5 text-sm transition-colors outline-none focus-visible:rounded-t-md focus-visible:bg-muted/50",
                active
                  ? "border-foreground font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
              )}
            >
              <Icon className="size-4 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="min-w-0">
          {activeTab === "general" ? (
            <GeneralSettingsCard
              themeMode={themeMode}
              onThemeModeChange={onThemeModeChange}
              thumbStats={thumbStats}
              clearingThumbs={clearingThumbs}
              onClearThumbCache={() => void clearThumbCache()}
            />
          ) : activeTab === "quick-upload" ? (
            <QuickUploadCard
              connections={connections}
              bucketsByConnection={bucketsByConnection}
              onUploaded={onQuickUploaded}
            />
          ) : activeTab === "security" ? (
            <VaultSecurityCard
              vaultStatus={vaultStatus}
              onVaultStatusChange={onVaultStatusChange}
              onReloadWorkspace={onReloadWorkspace}
            />
          ) : (
            <div className="space-y-6">
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <CardTitle>{t("额度策略")}</CardTitle>
                      <CardDescription className="mt-1">
                        {t("先选一个预设，再按需微调。预设只影响“达到阈值时”的行为，不会改变账号额度。")}
                      </CardDescription>
                    </div>
                    <Button type="button" variant="outline" size="sm" onClick={onManageQuotas}>
                      {t("管理账号额度")}
                    </Button>
                  </div>
                </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-2.5 sm:grid-cols-3">
            {(
              [
                ["observe", "只观察", "不阻止任何操作，只显示警告。"],
                ["balanced", "均衡", "阻止上传和复制；浏览、下载、删除保持可用。"],
                ["strict", "严格", "达到上限后阻止上传、复制、下载和浏览；删除仍可用。"],
              ] as const
            ).map(([name, title, description]) => {
              const isActive = activePreset === name;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => applyPreset(name)}
                  className={cn(
                    "relative cursor-pointer rounded-xl border p-3.5 text-left transition-[border-color,background-color,box-shadow,transform] duration-150 active:scale-[0.99]",
                    isActive
                      ? "border-foreground/30 bg-muted/50 shadow-xs"
                      : "border-border/75 hover:border-border hover:bg-muted/30",
                  )}
                >
                  <span className="flex items-center justify-between gap-2 text-sm font-medium">
                    <span>{t(title)}</span>
                    {isActive ? <Check className="size-3.5 text-foreground" /> : null}
                  </span>
                  <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                    {t(description)}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-medium">{t("达到硬上限时阻止")}</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <CheckField
                id="block-uploads"
                label={t("上传与新建文件")}
                description={t("单文件上传、multipart、新建文件夹。")}
                checked={form.blockUploads}
                onCheckedChange={(checked) => update({ blockUploads: checked })}
              />
              <CheckField
                id="block-copies"
                label={t("复制与移动")}
                description={t("复制对象和移动/重命名。")}
                checked={form.blockCopies}
                onCheckedChange={(checked) => update({ blockCopies: checked })}
              />
              <CheckField
                id="block-downloads"
                label={t("下载")}
                description={t("阻止签发新的下载 URL；已签发的 URL 在到期前仍可用。")}
                checked={form.blockDownloads}
                onCheckedChange={(checked) => update({ blockDownloads: checked })}
              />
              <CheckField
                id="block-lists"
                label={t("浏览与列表")}
                description={t("阻止列桶、列目录等 Class A 浏览操作。")}
                checked={form.blockLists}
                onCheckedChange={(checked) => update({ blockLists: checked })}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {t("删除对象和文件夹始终允许，避免额度锁死数据。")}
            </p>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-medium">{t("按哪些指标判断")}</h3>
            <div className="grid gap-2 sm:grid-cols-3">
              <CheckField
                id="metric-storage"
                label={t("存储")}
                description={t("当前账号总存储量。")}
                checked={form.blockOnStorage}
                onCheckedChange={(checked) => update({ blockOnStorage: checked })}
              />
              <CheckField
                id="metric-a"
                label="Class A"
                description={t("写入、列表等操作。")}
                checked={form.blockOnClassA}
                onCheckedChange={(checked) => update({ blockOnClassA: checked })}
              />
              <CheckField
                id="metric-b"
                label="Class B"
                description={t("读取、下载等操作。")}
                checked={form.blockOnClassB}
                onCheckedChange={(checked) => update({ blockOnClassB: checked })}
              />
            </div>
          </div>

          <div className="space-y-4 border-y border-border/60 py-5">
            {(() => {
              const warnPct = Math.min(100, Math.max(1, Number(form.warningPercent) || 80));
              const hardPct = Math.min(100, Math.max(warnPct, Number(form.hardPercent) || 100));
              const earlyEnabled = hardPct < 100;
              return (
                <>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-foreground">{t("保护规则")}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {warnPct}% {t("预警")} · {hardPct}% {t("阻止")}
                      </span>
                    </div>
                    <div
                      aria-hidden="true"
                      className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
                    >
                      <div
                        className="h-full bg-foreground/20 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                        style={{ width: `${warnPct}%` }}
                      />
                      <div
                        className="h-full bg-amber-500/80 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                        style={{ width: `${Math.max(0, hardPct - warnPct)}%` }}
                      />
                      <div
                        className="h-full bg-destructive/80 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                        style={{ width: `${Math.max(0, 100 - hardPct)}%` }}
                      />
                    </div>
                  </div>

                  <FieldGroup className="grid gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="warning-percent">{t("警告阈值（%）")}</FieldLabel>
                      <div className="relative">
                        <Input
                          id="warning-percent"
                          type="number"
                          min={1}
                          max={100}
                          value={form.warningPercent}
                          onChange={(event) =>
                            update({ warningPercent: Number(event.target.value) || 1 })
                          }
                          className="pr-8 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                        />
                        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">
                          %
                        </span>
                      </div>
                      <FieldDescription>
                        {t("达到这个比例后在用量中心显示注意；基于账号额度，例如 10 GB 的 80% 是 8 GB。")}
                      </FieldDescription>
                    </Field>
                    <Field>
                      <div className="flex items-center justify-between gap-3">
                        <label
                          htmlFor="early-block"
                          className="cursor-pointer text-sm font-medium select-none"
                        >
                          {t("提前阻止")}
                        </label>
                        <Checkbox
                          id="early-block"
                          checked={earlyEnabled}
                          onCheckedChange={(checked) =>
                            update({ hardPercent: checked ? 90 : 100 })
                          }
                        />
                      </div>
                      <FieldDescription>
                        {t("默认关闭：达到额度 100% 才阻止。开启后可提前止损。")}
                      </FieldDescription>
                      <div
                        className={cn(
                          "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
                          earlyEnabled
                            ? "grid-rows-[1fr] opacity-100"
                            : "grid-rows-[0fr] opacity-0",
                        )}
                      >
                        <div className="overflow-hidden">
                          <div className="mt-2 flex items-center gap-2">
                            <span className="text-xs text-muted-foreground">{t("阻止于")}</span>
                            <div className="relative w-24">
                              <Input
                                type="number"
                                min={form.warningPercent}
                                max={100}
                                value={form.hardPercent}
                                disabled={!earlyEnabled}
                                onChange={(event) =>
                                  update({
                                    hardPercent: Math.max(
                                      form.warningPercent,
                                      Math.min(100, Number(event.target.value) || 100),
                                    ),
                                  })
                                }
                                className="h-8 pr-7 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                              />
                              <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">
                                %
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </Field>
                  </FieldGroup>
                </>
              );
            })()}
          </div>

          <Field>
            <FieldLabel>{t("无法确认用量时")}</FieldLabel>
            <Select
              value={form.unknownUsage}
              onValueChange={(value) =>
                update({ unknownUsage: value as QuotaPolicy["unknownUsage"] })
              }
            >
              <SelectTrigger className="w-full sm:w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="allow">{t("允许操作，只提示")}</SelectItem>
                <SelectItem value="block">{t("阻止可能产生费用的操作")}</SelectItem>
              </SelectContent>
            </Select>
            <FieldDescription>
              {t("Analytics 不可用、本地扫描失败时使用。均衡预设默认允许，严格预设默认阻止。")}
            </FieldDescription>
          </Field>

          {error ? <p className="text-sm text-destructive">{error}</p> : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
            <p className="text-xs text-muted-foreground">
              {t("Cloudflare 不提供 R2 硬性 spend cap；这些规则只约束本应用发起的请求。")}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setForm({ ...DEFAULT_POLICY })}
                disabled={saving}
              >
                <RotateCcw /> {t("恢复均衡默认")}
              </Button>
              <AsyncButton
                type="button"
                size="sm"
                onClick={() => void save()}
                busy={saving}
                icon={<Save />}
              >
                {t("保存偏好")}
              </AsyncButton>
            </div>
          </div>
        </CardContent>
      </Card>

      <section className="rounded-xl border border-border/60 bg-muted/20 px-5 py-4">
        <h2 className="text-sm font-medium text-foreground">{t("Cloudflare 侧边界")}</h2>
        <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-muted-foreground">
          <li>{t("R2 免费额度按 Cloudflare 账号统计：10 GB 存储、100 万 Class A、1000 万 Class B / 月。")}</li>
          <li>{t("下载会产生 Class B；删除和恢复数据优先，不参与阻止规则。")}</li>
          <li>{t("其他 S3 客户端、Cloudflare 控制台和已签发的 presigned URL 不受这些偏好约束。")}</li>
        </ul>
      </section>
            </div>
          )}
      </div>
    </div>
  );
}
