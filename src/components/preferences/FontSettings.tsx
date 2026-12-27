import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FontPicker } from "./FontPicker";
import { useFonts } from "@/hooks/useFonts";
import { pickerFontId } from "@/lib/fontPickerModel";
import { DEFAULT_FONTS } from "@/lib/fonts";
import { useI18n } from "@/lib/i18n";
import { SettingsCardFooter, SettingsSection } from "./SettingsSection";

export function FontSettings() {
  const { fonts, setFonts } = useFonts();
  const { t } = useI18n();
  return (
    <SettingsSection
      title={t("字体")}
      description={t("菜单和文件名使用界面字体，链接、对象键和代码使用等宽字体。")}
      cardClassName="@container"
    >
      <div className="grid gap-3 px-5 py-4 @[504px]:grid-cols-2">
        <FontPicker role="ui" />
        <FontPicker role="mono" />
      </div>
      <SettingsCardFooter>
        <div role="group" aria-label={t("字体预览")} className="flex min-w-0 items-center gap-3">
          <img src="/media/clouds.jpg" alt="" className="size-10 shrink-0 rounded-lg object-cover" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{t("云海 Cloudscape 01.jpg")}</p>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              <span className="font-mono">studio/photos/2026/</span>
              <span className="mx-2">·</span>
              <span className="tabular-nums">2.48 MB</span>
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-mr-2 gap-1.5 text-xs text-muted-foreground"
          disabled={pickerFontId("ui", fonts.ui) === DEFAULT_FONTS.ui && fonts.mono === DEFAULT_FONTS.mono}
          onClick={() => setFonts(DEFAULT_FONTS)}
        >
          <RotateCcw className="size-3.5" />
          {t("恢复默认字体")}
        </Button>
      </SettingsCardFooter>
    </SettingsSection>
  );
}
