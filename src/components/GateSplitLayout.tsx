import { useSyncExternalStore, type ReactNode } from "react";
import { Languages } from "lucide-react";

import { Button } from "@/components/ui/button";
import { prefersReducedMotion, subscribeMotion } from "@/lib/motion";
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
  const reduced = useSyncExternalStore(subscribeMotion, prefersReducedMotion, () => true);

  return (
    <div className="app-gate app-shell flex h-dvh md:p-2.5">
      <div className="glass-stage relative flex min-w-0 flex-1 flex-col overflow-hidden md:rounded-2xl">
        <header data-window-drag className="gate-header flex h-12 shrink-0 items-center justify-end gap-1 border-b border-border/60 bg-transparent px-4">
          {topRight}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="glass-pill h-8 min-w-16 justify-center gap-1.5 rounded-lg text-muted-foreground hover:text-foreground"
            onClick={toggleLocale}
            aria-label={locale === "zh" ? "Switch to English" : "切换到中文"}
          >
            <Languages />
            {locale === "zh" ? "EN" : "中文"}
          </Button>
        </header>
        <div className="app-scroll grid min-h-0 flex-1 overflow-y-auto p-2.5 md:grid-cols-[minmax(0,1.02fr)_minmax(0,0.98fr)] md:grid-rows-[minmax(0,1fr)] md:gap-4 md:overflow-hidden">
        <div className="gate-media relative isolate h-64 overflow-hidden rounded-[14px] bg-muted [clip-path:inset(0_round_14px)] md:h-auto">
          {reduced ? (
            <img src={BUTTERFLY_POSTER} alt="" className="absolute inset-0 size-full object-cover" />
          ) : (
          <ButterflyEffect
            src={BUTTERFLY_VIDEO}
            poster={BUTTERFLY_POSTER}
            settings={ASCII_SETTINGS}
            playbackRate={0.6}
            className="absolute -inset-px"
          />
          )}
          <div className="pointer-events-none absolute -inset-px bg-gradient-to-t from-black/80 via-black/20 to-black/25" />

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

        <main className="app-scroll flex min-w-0 flex-col px-4 py-6 sm:px-6 md:min-h-0 md:overflow-y-auto lg:px-12 [@media(max-height:720px)]:py-3">
          <div className="m-auto w-full max-w-md shrink-0">{children}</div>
        </main>
        </div>
      </div>
    </div>
  );
}
