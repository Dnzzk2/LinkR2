import { FolderPlus, Link2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";

type AppLocalFirstWelcomeProps = {
  onCreateSpace: () => void;
  onLinkSpace: () => void;
};

export function AppLocalFirstWelcome({
  onCreateSpace,
  onLinkSpace,
}: AppLocalFirstWelcomeProps) {
  const { t } = useI18n();

  return (
    <div className="flex min-h-[55vh] flex-1 items-center justify-center py-10">
      <div className="w-full max-w-lg rounded-2xl border border-border/70 bg-card/70 p-7 shadow-sm backdrop-blur-sm md:p-9">
        <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
          {t("本地优先工作区")}
        </p>
        <h1 className="mt-3 font-display text-3xl tracking-tight md:text-4xl">
          {t("从本地文件夹开始")}
        </h1>
        <p className="mt-3 max-w-md text-sm leading-6 text-muted-foreground">
          {t("无需配置 R2，即可采集、整理、预览和搜索本地素材。之后也可以随时添加云端连接。")}
        </p>
        <div className="mt-6 flex flex-wrap gap-2.5">
          <Button type="button" className="gap-2" onClick={onCreateSpace}>
            <FolderPlus className="size-4" />
            {t("新建灵感文件夹")}
          </Button>
          <Button type="button" variant="outline" className="gap-2" onClick={onLinkSpace}>
            <Link2 className="size-4" />
            {t("关联已有文件夹")}
          </Button>
        </div>
      </div>
    </div>
  );
}
