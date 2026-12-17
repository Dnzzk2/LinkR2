import type { ReactNode } from "react";
import { Languages } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { ASCII_SETTINGS, ButterflyEffect } from "./ButterflyEffect";

const BUTTERFLY_VIDEO = "/media/clouds-loop.mp4";
const BUTTERFLY_POSTER = "/media/clouds.jpg";

/**
 * Persistent editorial split shell shared by VaultGate (setup / unlock) and
 * Onboarding. Keeping a single mounted left canvas ensures the ASCII cloud
 * video never unmounts, flashes black, or restarts when moving from master
 * password setup into onboarding.
 */
export function GateSplitLayout({
  topRight,
  heroTop,
  heroKey,
  hero,
  children,
}: {
  topRight?: ReactNode;
  heroTop?: ReactNode;
  heroKey: string;
  hero: ReactNode;
  children: ReactNode;
}) {
  const { locale, toggleLocale } = useI18n();

  return (
    <div className="app-gate app-shell relative min-h-dvh p-2.5 sm:p-3">
      {/* Thin outer-bezel drag strip above the glass sheet; keeps controls unobstructed */}
      <div aria-hidden data-window-drag className="absolute inset-x-0 top-0 h-3" />
      <div className="glass-stage relative grid min-h-[calc(100dvh-1.25rem-var(--gate-inset,0px))] overflow-hidden rounded-[20px] p-2.5 sm:min-h-[calc(100dvh-1.5rem-var(--gate-inset,0px))] md:grid-cols-[1.02fr_0.98fr] md:gap-4">
        {/* In-sheet drag strip sitting in the same stacking context BELOW top-left (z-20) and top-right (z-30) controls */}
        <div aria-hidden data-window-drag className="absolute inset-x-0 top-0 z-10 h-12" />
        <div className="absolute top-4 right-4 z-30 flex items-center gap-1">
          {topRight}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-w-16 justify-center gap-1.5 rounded-full text-muted-foreground hover:text-foreground"
            onClick={toggleLocale}
            aria-label={locale === "zh" ? "Switch to English" : "切换到中文"}
          >
            <Languages />
            {locale === "zh" ? "EN" : "中文"}
          </Button>
        </div>

        {/* Desktop: this panel starts below the native macOS traffic lights
            (see `html[data-tauri] .gate-media` in styles.css). */}
        <div className="gate-media relative isolate z-20 h-64 overflow-hidden rounded-[14px] bg-black [clip-path:inset(0_round_14px)] md:h-auto">
          <ButterflyEffect
            src={BUTTERFLY_VIDEO}
            poster={BUTTERFLY_POSTER}
            settings={ASCII_SETTINGS}
            playbackRate={0.6}
            className="absolute -inset-px"
          />
          <div className="pointer-events-none absolute -inset-px bg-gradient-to-t from-black/80 via-black/20 to-black/25" />
          <div aria-hidden data-window-drag className="absolute inset-x-0 top-0 z-10 h-12" />

          {heroTop ? (
            <div className="absolute inset-x-0 top-0 z-20 flex items-center justify-between p-5 text-white/80 md:p-8">
              {heroTop}
            </div>
          ) : null}

          <div
            key={heroKey}
            className="onboarding-hero-reveal absolute inset-x-0 bottom-0 p-5 text-white md:p-10"
          >
            {hero}
          </div>
        </div>

        <main className="flex flex-col justify-center px-4 py-8 sm:px-6 md:px-10 lg:px-14">
          <div className="mx-auto w-full max-w-md">{children}</div>
        </main>
      </div>
    </div>
  );
}
