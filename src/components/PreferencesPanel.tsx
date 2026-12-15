import { useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Check,
  RotateCcw,
  Save,
} from "lucide-react";
import { toast } from "sonner";

import { AsyncButton } from "./AsyncButton";
import { SegmentedControl } from "./SegmentedControl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { NumericInput } from "@/components/ui/numeric-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { ThemeMode } from "@/hooks/useTheme";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { formatBytes, messageOf } from "@/lib/format";
import { DEFAULT_QUOTA_POLICY } from "@/lib/quotaPolicy";
import { bumpThumbnailCacheEpoch } from "@/lib/thumbnailCache";
import { settleSpinner } from "@/lib/timing";
import { cn } from "@/lib/utils";
import { GeneralSettingsCard } from "./preferences/GeneralSettingsCard";
import { QuickUploadCard } from "./preferences/QuickUploadCard";
import { SettingRow } from "./preferences/SettingRow";
import {
  SettingsCardFooter,
  SettingsSection,
  SettingsSectionList,
} from "./preferences/SettingsSection";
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

const DEFAULT_POLICY: QuotaPolicy = DEFAULT_QUOTA_POLICY;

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

function CheckCell({
  id,
  label,
  description,
  checked,
  onCheckedChange,
  className,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  className?: string;
}) {
  return (
    <label
      htmlFor={id}
      className={cn(
        "flex cursor-pointer items-start gap-3 px-5 py-3.5 transition-colors hover:bg-muted/30 dark:hover:bg-white/[0.025]",
        checked && "bg-muted/35 dark:bg-white/[0.03]",
        className,
      )}
    >
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
        className="mt-0.5"
      />
      <span className="min-w-0">
        <span className="block text-[13px] font-medium leading-5 text-foreground">
          {label}
        </span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
          {description}
        </span>
      </span>
    </label>
  );
}

const EMPTY_CONNECTIONS: ConnectionInfo[] = [];
const EMPTY_BUCKETS_BY_CONNECTION: Record<string, string[]> = {};

export function PreferencesPanel({
  policy,
  onSaved,
  onManageQuotas,
  connections = EMPTY_CONNECTIONS,
  bucketsByConnection = EMPTY_BUCKETS_BY_CONNECTION,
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

  const [prevPolicy, setPrevPolicy] = useState(policy);
  if (policy !== prevPolicy) {
    setPrevPolicy(policy);
    setForm(policy);
  }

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

  const tabOptions = useMemo(
    () => [
      { value: "general" as const, label: t("通用与存储") },
      { value: "quick-upload" as const, label: t("快捷图床") },
      { value: "quota" as const, label: t("额度与策略") },
      { value: "security" as const, label: t("安全与备份") },
    ],
    [t],
  );

  const warnPct = Math.min(100, Math.max(1, Number(form.warningPercent) || 80));
  const hardPct = Math.min(100, Math.max(warnPct, Number(form.hardPercent) || 100));
  const earlyEnabled = hardPct < 100;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3 overflow-x-auto border-b border-border/55 pb-4 [scrollbar-width:none] dark:border-white/[0.07] [&::-webkit-scrollbar]:hidden">
        <SegmentedControl
          value={activeTab}
          options={tabOptions}
          onChange={selectTab}
          ariaLabel={t("偏好分类")}
        />
      </div>

      <div key={activeTab} className="view-enter min-w-0">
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
          <SettingsSectionList>
            <SettingsSection
              title={t("额度策略")}
              description={t("先选一个预设，再按需微调。预设只影响“达到阈值时”的行为，不会改变账号额度。")}
            >
              <div className="grid grid-cols-1 divide-y divide-border/60 sm:grid-cols-3 sm:divide-x sm:divide-y-0 dark:divide-white/[0.06]">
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
                        "relative flex cursor-pointer flex-col items-stretch justify-start p-5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60",
                        isActive
                          ? "bg-[radial-gradient(ellipse_75%_60%_at_50%_0%,rgba(15,23,42,0.045),transparent_75%)] dark:bg-[radial-gradient(ellipse_75%_60%_at_50%_0%,rgba(255,255,255,0.06),transparent_75%)]"
                          : "hover:bg-muted/25 dark:hover:bg-white/[0.02]",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "pointer-events-none absolute inset-x-0 top-0 h-[1.5px] bg-gradient-to-r from-transparent via-foreground/75 to-transparent transition-opacity duration-200",
                          isActive ? "opacity-100" : "opacity-0",
                        )}
                      />
                      <span className="flex w-full items-center justify-between gap-2 text-[13.5px] font-medium text-foreground">
                        <span>{t(title)}</span>
                        <span
                          aria-hidden
                          className={cn(
                            "flex size-4 shrink-0 items-center justify-center rounded-full transition-opacity duration-150",
                            isActive
                              ? "bg-foreground text-background opacity-100"
                              : "opacity-0",
                          )}
                        >
                          <Check className="size-2.5 stroke-[2.5]" />
                        </span>
                      </span>
                      <span className="mt-1.5 block text-xs leading-relaxed text-muted-foreground">
                        {t(description)}
                      </span>
                    </button>
                  );
                })}
              </div>

              <SettingsCardFooter>
                <span className="text-xs text-muted-foreground">
                  {t("每个账号的具体免费额度与告警线可在用量中心单独配置。")}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="btn-toolbar-secondary h-8 gap-1.5 rounded-lg px-3 text-xs font-medium"
                  onClick={onManageQuotas}
                >
                  {t("管理账号额度")}
                  <ArrowUpRight className="size-3.5 text-muted-foreground" />
                </Button>
              </SettingsCardFooter>
            </SettingsSection>

            <SettingsSection
              title={t("拦截范围与触发指标")}
              description={t("决定触发硬上限后要拦截的操作类型，以及纳入统计的用量维度。")}
            >
              <div>
                <div className="border-b border-border/60 bg-muted/30 px-5 py-2 text-[11px] font-medium text-muted-foreground select-none dark:border-white/[0.07] dark:bg-white/[0.03]">
                  {t("达到硬上限时阻止")}
                </div>
                <div className="grid grid-cols-1 divide-y divide-border/55 sm:grid-cols-2 sm:divide-y-0 dark:divide-white/[0.06]">
                  <CheckCell
                    id="block-uploads"
                    label={t("上传与新建文件")}
                    description={t("单文件上传、multipart、新建文件夹。")}
                    checked={form.blockUploads}
                    onCheckedChange={(checked) => update({ blockUploads: checked })}
                    className="sm:border-r sm:border-b sm:border-border/55 dark:sm:border-white/[0.06]"
                  />
                  <CheckCell
                    id="block-copies"
                    label={t("复制与移动")}
                    description={t("复制对象和移动/重命名。")}
                    checked={form.blockCopies}
                    onCheckedChange={(checked) => update({ blockCopies: checked })}
                    className="sm:border-b sm:border-border/55 dark:sm:border-white/[0.06]"
                  />
                  <CheckCell
                    id="block-downloads"
                    label={t("下载")}
                    description={t("阻止签发新的下载 URL；已签发的 URL 在到期前仍可用。")}
                    checked={form.blockDownloads}
                    onCheckedChange={(checked) => update({ blockDownloads: checked })}
                    className="sm:border-r sm:border-border/55 dark:sm:border-white/[0.06]"
                  />
                  <CheckCell
                    id="block-lists"
                    label={t("浏览与列表")}
                    description={t("阻止列桶、列目录等 Class A 浏览操作。")}
                    checked={form.blockLists}
                    onCheckedChange={(checked) => update({ blockLists: checked })}
                  />
                </div>

                <div className="border-y border-border/60 bg-muted/30 px-5 py-2 text-[11px] font-medium text-muted-foreground select-none dark:border-white/[0.07] dark:bg-white/[0.03]">
                  {t("按哪些指标判断")}
                </div>
                <div className="grid grid-cols-1 divide-y divide-border/55 sm:grid-cols-3 sm:divide-x sm:divide-y-0 dark:divide-white/[0.06]">
                  <CheckCell
                    id="metric-storage"
                    label={t("存储")}
                    description={t("当前账号总存储量。")}
                    checked={form.blockOnStorage}
                    onCheckedChange={(checked) => update({ blockOnStorage: checked })}
                  />
                  <CheckCell
                    id="metric-a"
                    label="Class A"
                    description={t("写入、列表等操作。")}
                    checked={form.blockOnClassA}
                    onCheckedChange={(checked) => update({ blockOnClassA: checked })}
                  />
                  <CheckCell
                    id="metric-b"
                    label="Class B"
                    description={t("读取、下载等操作。")}
                    checked={form.blockOnClassB}
                    onCheckedChange={(checked) => update({ blockOnClassB: checked })}
                  />
                </div>
              </div>

              <SettingsCardFooter className="py-2.5">
                <span className="text-xs text-muted-foreground">
                  {t("删除对象和文件夹始终允许，避免额度锁死数据。")}
                </span>
              </SettingsCardFooter>
            </SettingsSection>

            <SettingsSection
              title={t("保护规则与兜底")}
              description={t("调整预警线、提前止损比例，以及用量数据不可用时的默认行为。")}
            >
              <div className="divide-y divide-border/60 dark:divide-white/[0.06]">
                <div className="space-y-5 p-5">
                  <div className="space-y-2 rounded-lg border border-border/60 bg-muted/35 p-3.5 dark:border-white/[0.06] dark:bg-black/25">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-foreground">{t("保护规则")}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {warnPct}% {t("预警")} · {hardPct}% {t("阻止")}
                      </span>
                    </div>
                    <div
                      aria-hidden="true"
                      className="flex h-1.5 w-full overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.08]"
                    >
                      <div
                        className="h-full bg-foreground/25 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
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
                        <NumericInput
                          id="warning-percent"
                          min={1}
                          max={100}
                          fallback={80}
                          value={form.warningPercent}
                          onValueChange={(next) =>
                            update({
                              warningPercent: next,
                              ...(earlyEnabled && next > form.hardPercent
                                ? { hardPercent: next }
                                : {}),
                            })
                          }
                          className="rounded-lg pr-8 tabular-nums"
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
                        <FieldLabel htmlFor="early-block">{t("提前阻止")}</FieldLabel>
                        <Switch
                          id="early-block"
                          checked={earlyEnabled}
                          onCheckedChange={(checked) =>
                            update({ hardPercent: checked ? 90 : 100 })
                          }
                        />
                      </div>
                      <div
                        className={cn(
                          "relative transition-opacity duration-150",
                          !earlyEnabled && "opacity-45",
                        )}
                      >
                        <NumericInput
                          min={form.warningPercent}
                          max={100}
                          fallback={Math.max(form.warningPercent, 90)}
                          value={form.hardPercent}
                          disabled={!earlyEnabled}
                          onValueChange={(next) => update({ hardPercent: next })}
                          className="rounded-lg pr-8 tabular-nums"
                        />
                        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">
                          %
                        </span>
                      </div>
                      <FieldDescription>
                        {t("默认关闭：达到额度 100% 才阻止。开启后可提前止损。")}
                      </FieldDescription>
                    </Field>
                  </FieldGroup>
                </div>

                <SettingRow
                  title={t("无法确认用量时")}
                  description={t("Analytics 不可用、本地扫描失败时使用。均衡预设默认允许，严格预设默认阻止。")}
                  control={
                    <Select
                      value={form.unknownUsage}
                      onValueChange={(value) =>
                        update({ unknownUsage: value as QuotaPolicy["unknownUsage"] })
                      }
                    >
                      <SelectTrigger className="w-56 rounded-lg">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="allow">{t("允许操作，只提示")}</SelectItem>
                        <SelectItem value="block">{t("阻止可能产生费用的操作")}</SelectItem>
                      </SelectContent>
                    </Select>
                  }
                />
              </div>

              {error ? (
                <div
                  role="alert"
                  aria-live="polite"
                  className="border-t border-destructive/20 bg-destructive/[0.06] px-5 py-2.5 text-xs text-destructive"
                >
                  {error}
                </div>
              ) : null}

              <SettingsCardFooter>
                <p className="text-xs text-muted-foreground">
                  {t("Cloudflare 不提供 R2 硬性 spend cap；这些规则只约束本应用发起的请求。")}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="btn-toolbar-secondary h-8 gap-1.5 rounded-lg px-3 text-xs font-medium"
                    onClick={() => setForm({ ...DEFAULT_POLICY })}
                    disabled={saving}
                  >
                    <RotateCcw className="size-3.5" />
                    {t("恢复均衡默认")}
                  </Button>
                  <AsyncButton
                    type="button"
                    size="sm"
                    className="btn-toolbar-primary h-8 gap-1.5 rounded-lg px-3.5 text-xs font-medium"
                    onClick={() => void save()}
                    busy={saving}
                    icon={<Save className="size-3.5" />}
                  >
                    {t("保存偏好")}
                  </AsyncButton>
                </div>
              </SettingsCardFooter>
            </SettingsSection>

            <SettingsSection
              title={t("Cloudflare 侧边界")}
              description={t("以下为 R2 平台侧计费与规则边界说明。")}
            >
              <ul className="space-y-2 px-5 py-4 text-xs leading-relaxed text-muted-foreground">
                <li className="flex items-start gap-2">
                  <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
                  <span>{t("R2 免费额度按 Cloudflare 账号统计：10 GB 存储、100 万 Class A、1000 万 Class B / 月。")}</span>
                </li>
                <li className="flex items-start gap-2">
                  <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
                  <span>{t("下载会产生 Class B；删除和恢复数据优先，不参与阻止规则。")}</span>
                </li>
                <li className="flex items-start gap-2">
                  <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
                  <span>{t("其他 S3 客户端、Cloudflare 控制台和已签发的 presigned URL 不受这些偏好约束。")}</span>
                </li>
              </ul>
            </SettingsSection>
          </SettingsSectionList>
        )}
      </div>
    </div>
  );
}
