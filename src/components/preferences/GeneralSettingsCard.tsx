import { ExternalLink, Trash2 } from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { Brand } from "@/components/Brand";
import { GitHubIcon } from "@/components/Icons";
import { SegmentedControl } from "@/components/SegmentedControl";
import { FontSettings } from "@/components/preferences/FontSettings";
import { SettingRow } from "@/components/preferences/SettingRow";
import {
  SettingsCardFooter,
  SettingsSection,
  SettingsSectionList,
} from "@/components/preferences/SettingsSection";
import { Button } from "@/components/ui/button";
import type { ThemeMode } from "@/hooks/useTheme";
import { formatBytes } from "@/lib/format";
import { useI18n, type Locale } from "@/lib/i18n";
import { GITHUB_REPO_URL, openExternalUrl } from "@/lib/platform";
import type { ThumbnailCacheStats } from "@/types";

type GeneralSettingsCardProps = {
  themeMode: ThemeMode;
  onThemeModeChange: (mode: ThemeMode) => void;
  thumbStats: ThumbnailCacheStats | null;
  clearingThumbs: boolean;
  onClearThumbCache: () => void;
};

export function GeneralSettingsCard({
  themeMode,
  onThemeModeChange,
  thumbStats,
  clearingThumbs,
  onClearThumbCache,
}: GeneralSettingsCardProps) {
  const { locale, setLocale, t } = useI18n();

  const usedPercent =
    thumbStats && thumbStats.maxBytes > 0
      ? Math.min(100, (thumbStats.bytes / thumbStats.maxBytes) * 100)
      : 0;

  return (
    <SettingsSectionList>
      <SettingsSection
        title={t("外观与语言")}
        description={t("配置应用主题与界面显示语言，切换后立即生效。")}
      >
        <div className="divide-y divide-border/60 dark:divide-white/[0.06]">
          <SettingRow
            title={t("主题")}
            description={t("跟随系统或手动切换浅色、深色外观。")}
            control={
              <SegmentedControl
                value={themeMode}
                onChange={onThemeModeChange}
                ariaLabel={t("主题")}
                options={[
                  { value: "light", label: t("浅色") },
                  { value: "dark", label: t("深色") },
                  { value: "system", label: t("系统") },
                ]}
              />
            }
          />

          <SettingRow
            title={t("语言")}
            description={t("切换界面显示语言，立即生效。")}
            control={
              <SegmentedControl
                value={locale}
                onChange={(next) => setLocale(next as Locale)}
                ariaLabel={t("语言")}
                options={[
                  { value: "zh", label: "中文" },
                  { value: "en", label: "English" },
                ]}
              />
            }
          />
        </div>
      </SettingsSection>

      <FontSettings />

      <SettingsSection
        title={t("缓存与清理")}
        description={t("清理本地缓存不会影响 R2 云端文件，下次浏览网格视图时按需重新生成。")}
      >
        <SettingRow
          title={t("本地缩略图缓存")}
          description={t(
            "网格图片会先压缩为最大 256px 缩略图并使用主密码密钥加密落盘；删除、覆盖、移动或远端失效时自动清理，超过 {days} 天或 {limit} 自动淘汰。",
            {
              days: thumbStats?.maxAgeDays ?? 14,
              limit: formatBytes(thumbStats?.maxBytes ?? 50 * 1024 * 1024),
            },
          )}
        >
          <div className="mt-4 space-y-2 rounded-lg border border-border/60 bg-muted/35 p-3.5 dark:border-white/[0.06] dark:bg-black/25">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-foreground tabular-nums">
                {thumbStats
                  ? t("{count} 张缩略图 · {used} / {max}", {
                      count: thumbStats.count,
                      used: formatBytes(thumbStats.bytes),
                      max: formatBytes(thumbStats.maxBytes),
                    })
                  : t("读取中…")}
              </span>
              <span className="tabular-nums text-muted-foreground">
                {thumbStats
                  ? t("上限 {entries} 张", { entries: thumbStats.maxEntries })
                  : "—"}
              </span>
            </div>
            <div
              aria-hidden="true"
              className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.08]"
            >
              <div
                className="h-full rounded-full bg-foreground/70 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                style={{ width: `${usedPercent}%` }}
              />
            </div>
          </div>
        </SettingRow>

        <SettingsCardFooter>
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("加密落盘 · 自动保留 {days} 天", {
              days: thumbStats?.maxAgeDays ?? 14,
            })}
          </span>
          <AsyncButton
            type="button"
            variant="outline"
            size="sm"
            className="btn-toolbar-secondary h-8 gap-1.5 rounded-lg px-3 text-xs font-medium"
            onClick={onClearThumbCache}
            busy={clearingThumbs}
            disabled={!thumbStats || thumbStats.count === 0}
            icon={<Trash2 className="size-3.5" />}
          >
            {t("清理缓存")}
          </AsyncButton>
        </SettingsCardFooter>
      </SettingsSection>

      <SettingsSection
        title={t("关于 LinkR2")}
        description={t("本地优先的 Cloudflare R2 桌面控制台，所有密钥仅在设备本地加密存储。")}
      >
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <Brand iconOnly />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-foreground">LinkR2</span>
                <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                  v0.1.0
                </span>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("单 Rust 后端 · 本地加密保险库")}
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="btn-toolbar-secondary h-8 gap-1.5 rounded-lg px-3 text-xs font-medium"
            onClick={() => void openExternalUrl(GITHUB_REPO_URL)}
          >
            <GitHubIcon />
            {t("GitHub 仓库")}
            <ExternalLink className="size-3 text-muted-foreground" />
          </Button>
        </div>
      </SettingsSection>
    </SettingsSectionList>
  );
}
