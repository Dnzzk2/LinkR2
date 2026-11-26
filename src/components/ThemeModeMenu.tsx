import { Check, Monitor, Moon, Sun } from "lucide-react";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useI18n } from "@/lib/i18n";
import type { ThemeMode } from "@/hooks/useTheme";

export const THEME_MODES: readonly ThemeMode[] = ["light", "dark", "system"];

/** Chinese source strings, translated by the i18n dictionary. */
export const THEME_MODE_LABEL: Record<ThemeMode, string> = {
  light: "浅色",
  dark: "深色",
  system: "跟随系统",
};

export function ThemeModeIcon({ mode }: { mode: ThemeMode }) {
  if (mode === "light") return <Sun />;
  if (mode === "dark") return <Moon />;
  return <Monitor />;
}

/** The three theme entries for a dropdown; the current one carries a check. */
export function ThemeModeItems({
  mode,
  onSelect,
}: {
  mode: ThemeMode;
  onSelect: (mode: ThemeMode) => void;
}) {
  const { t } = useI18n();

  return (
    <>
      {THEME_MODES.map((value) => (
        <DropdownMenuItem key={value} onSelect={() => onSelect(value)}>
          <ThemeModeIcon mode={value} />
          <span className="flex-1">{t(THEME_MODE_LABEL[value])}</span>
          {mode === value ? <Check className="ml-auto opacity-60" /> : null}
        </DropdownMenuItem>
      ))}
    </>
  );
}
