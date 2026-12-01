import { useState } from "react";
import { ExternalLink, Trash2 } from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { GitHubIcon } from "@/components/Icons";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
  const [defaultView, setDefaultView] = useState<"list" | "grid">(() => {
    try {
      return localStorage.getItem("linkr2:file-view") === "grid" ? "grid" : "list";
    } catch {
      return "list";
    }
  });

  function updateDefaultView(next: "list" | "grid") {
    setDefaultView(next);
    try {
      localStorage.setItem("linkr2:file-view", next);
    } catch {
      // Ignore storage errors
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("外观与默认视图")}</CardTitle>
          <CardDescription>
            {t("配置应用主题、界面语言以及进入存储桶时的默认展示方式。")}
          </CardDescription>
        </CardHeader>
        <CardContent className="divide-y divide-border/60">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0 last:pb-0">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{t("主题")}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("跟随系统或手动切换浅色、深色外观。")}
              </p>
            </div>
            <SegmentedControl
              className="shrink-0"
              value={themeMode}
              onChange={onThemeModeChange}
              ariaLabel={t("主题")}
              options={[
                { value: "light", label: t("浅色") },
                { value: "dark", label: t("深色") },
                { value: "system", label: t("系统") },
              ]}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0 last:pb-0">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{t("语言")}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("切换界面显示语言，立即生效。")}
              </p>
            </div>
            <SegmentedControl
              className="shrink-0"
              value={locale}
              onChange={(next) => setLocale(next as Locale)}
              ariaLabel={t("语言")}
              options={[
                { value: "zh", label: "中文" },
                { value: "en", label: "English" },
              ]}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0 last:pb-0">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{t("默认文件视图")}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("打开存储桶时默认使用的文件展示模式。")}
              </p>
            </div>
            <SegmentedControl
              className="shrink-0"
              value={defaultView}
              onChange={updateDefaultView}
              ariaLabel={t("视图切换")}
              options={[
                { value: "list", label: t("列表") },
                { value: "grid", label: t("网格") },
              ]}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>{t("本地缩略图缓存")}</CardTitle>
              <CardDescription className="mt-1">
                {t(
                  "网格图片会先压缩为最大 256px 缩略图并使用主密码密钥加密落盘；删除、覆盖、移动或远端失效时自动清理，超过 {days} 天或 {limit} 自动淘汰。",
                  {
                    days: thumbStats?.maxAgeDays ?? 14,
                    limit: formatBytes(thumbStats?.maxBytes ?? 50 * 1024 * 1024),
                  },
                )}
              </CardDescription>
            </div>
            <AsyncButton
              type="button"
              variant="outline"
              size="sm"
              onClick={onClearThumbCache}
              busy={clearingThumbs}
              disabled={!thumbStats || thumbStats.count === 0}
              icon={<Trash2 />}
            >
              {t("清理缓存")}
            </AsyncButton>
          </div>
        </CardHeader>
        <CardContent className="space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-foreground">
              {thumbStats
                ? t("{count} 张缩略图 · {used} / {max}", {
                    count: thumbStats.count,
                    used: formatBytes(thumbStats.bytes),
                    max: formatBytes(thumbStats.maxBytes),
                  })
                : t("读取中…")}
            </span>
            {thumbStats ? (
              <span className="tabular-nums text-muted-foreground">
                {t("上限 {entries} 张", { entries: thumbStats.maxEntries })}
              </span>
            ) : null}
          </div>
          <div
            aria-hidden="true"
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-foreground/70 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
              style={{
                width: `${
                  thumbStats && thumbStats.maxBytes > 0
                    ? Math.min(100, (thumbStats.bytes / thumbStats.maxBytes) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>{t("关于 LinkR2")}</CardTitle>
              <CardDescription className="mt-1">
                {t("本地优先的 Cloudflare R2 桌面控制台 · 版本 v0.1.0 · 单 Rust 后端")}
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => void openExternalUrl(GITHUB_REPO_URL)}
            >
              <GitHubIcon />
              {t("GitHub 仓库")}
              <ExternalLink className="size-3.5 text-muted-foreground" />
            </Button>
          </div>
        </CardHeader>
      </Card>
    </div>
  );
}
