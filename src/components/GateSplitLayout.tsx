import type { ReactNode } from "react";
import { Languages } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { ASCII_SETTINGS, ButterflyEffect } from "./ButterflyEffect";

const BUTTERFLY_VIDEO = "/media/meadow-loop.mp4";
const BUTTERFLY_POSTER = "/media/meadow.jpg";

/**
 * Persistent editorial split shell shared by VaultGate (setup / unlock) and
 * Onboarding. Keeping a single mounted left canvas ensures the animated meadow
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
      <div className="glass-stage relative grid min-h-[calc(100dvh-1.25rem-var(--gate-inset,0px))] overflow-hidden rounded-[20px] p-2.5 sm:min-h-[calc(100dvh-1.5rem-var(--gate-inset,0px))] md:grid-cols-[1.02fr_0.98fr] md:gap-4">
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

        <div className="relative isolate h-64 overflow-hidden rounded-[14px] bg-black [clip-path:inset(0_round_14px)] md:h-auto">
          <ButterflyEffect
            src={BUTTERFLY_VIDEO}
            poster={BUTTERFLY_POSTER}
            settings={ASCII_SETTINGS}
            playbackRate={0.75}
            className="absolute inset-0"
          />
          <div className="pointer-events-none absolute -inset-px bg-gradient-to-t from-black/75 via-black/15 to-transparent" />
          {heroTop ? (
            <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/25 to-transparent" />
          ) : null}
          <div className="pointer-events-none absolute inset-0 rounded-[14px] ring-1 ring-inset ring-black/20 dark:ring-white/[0.08]" />

          {heroTop ? (
            <div className="absolute inset-x-0 top-0 flex items-center justify-between p-5 text-white/80 md:p-8">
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
