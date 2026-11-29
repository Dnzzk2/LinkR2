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
    <div className="app-gate relative min-h-dvh bg-background p-3 sm:p-4 md:p-6">
      <div className="absolute top-4 right-4 z-30 flex items-center gap-1">
        {topRight}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="gap-1.5 text-muted-foreground hover:bg-transparent hover:text-foreground"
          onClick={toggleLocale}
          aria-label={locale === "zh" ? "Switch to English" : "切换到中文"}
        >
          <Languages />
          {locale === "zh" ? "EN" : "中文"}
        </Button>
      </div>

      <div className="grid gap-4 md:min-h-[calc(100dvh-3rem-var(--gate-inset,0px))] md:grid-cols-[1.02fr_0.98fr] md:gap-8">
        <div className="relative h-64 overflow-hidden rounded-[24px] bg-black md:h-auto">
          <ButterflyEffect
            src={BUTTERFLY_VIDEO}
            poster={BUTTERFLY_POSTER}
            settings={ASCII_SETTINGS}
            playbackRate={0.6}
            className="absolute inset-0"
          />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-black/25" />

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

        <main className="flex flex-col justify-center px-2 py-6 sm:px-4 md:px-8 lg:px-16">
          <div className="mx-auto w-full max-w-md">{children}</div>
        </main>
      </div>
    </div>
  );
}
