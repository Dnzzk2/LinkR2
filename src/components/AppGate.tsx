import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { ConnectionDialog } from "@/components/ConnectionDialog";
import { Brand } from "@/components/Brand";
import { GateSplitLayout } from "@/components/GateSplitLayout";
import { Onboarding } from "@/components/Onboarding";
import { ONBOARDING_STEPS, type OnboardingStep } from "@/lib/onboardingSteps";
import { VaultGate } from "@/components/VaultGate";
import { WindowDragStrip } from "@/components/WindowDragStrip";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { UseVaultSessionApi } from "@/hooks/useVaultSession";
import type { Theme } from "@/hooks/useTheme";
import type { ConnectionInfo } from "@/types";

type AppGateProps = {
  session: UseVaultSessionApi;
  connections: ConnectionInfo[];
  connectionOpen: boolean;
  editingConnection: ConnectionInfo | null;
  setConnectionOpen: (open: boolean) => void;
  setEditingConnection: (connection: ConnectionInfo | null) => void;
  onConnectionSaved: (connection: ConnectionInfo) => void;
  theme: Theme;
  children: ReactNode;
};

/**
 * Everything that stands between a cold start and the workspace: boot, boot
 * failure, vault setup/unlock, onboarding, and the empty-connection state.
 * Renders `children` once the app is usable.
 */
export function AppGate({
  session,
  connections,
  connectionOpen,
  editingConnection,
  setConnectionOpen,
  setEditingConnection,
  onConnectionSaved,
  theme,
  children,
}: AppGateProps) {
  const { locale, t } = useI18n();
  const {
    vault,
    booting,
    bootError,
    bootstrap,
    enterApp,
    onboardingActive,
    finishOnboarding,
  } = session;
  const [onboardingStep, setOnboardingStep] = useState<OnboardingStep>("welcome");

  const frame = (content: ReactNode) => (
    <>
      <WindowDragStrip />
      {content}
    </>
  );

  if (booting) {
    return frame(
      <div className="app-gate flex min-h-dvh flex-col items-center justify-center gap-4 bg-background">
        <Brand />
        <span className="text-sm text-muted-foreground">{t("加载中…")}</span>
      </div>,
    );
  }

  if (bootError) {
    return frame(
      <div className="app-gate flex min-h-dvh items-center justify-center bg-muted p-6">
        <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6">
          <h1 className="text-base font-medium">{t("连接失败")}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{bootError}</p>
          <Button className="mt-4 w-full" onClick={() => void bootstrap()}>
            {t("重试")}
          </Button>
        </div>
      </div>,
    );
  }

  if (!vault) {
    return frame(
      <div className="app-gate flex min-h-dvh items-center justify-center bg-background text-sm text-muted-foreground">
        {t("加载中…")}
      </div>,
    );
  }

  const inVaultGate = !vault.initialized || !vault.unlocked;
  if (inVaultGate || onboardingActive) {
    const currentIdx = ONBOARDING_STEPS.indexOf(onboardingStep);
    const canJumpTo = (target: OnboardingStep) => {
      const idx = ONBOARDING_STEPS.indexOf(target);
      if (idx === currentIdx) return false;
      if (idx < currentIdx) return true;
      if (target === "connection") return true;
      if (target === "quota") return connections.length > 0;
      return false;
    };

    const hero = inVaultGate ? (
      <>
        <p className="font-display max-w-[460px] text-4xl leading-[0.94] tracking-tight md:text-6xl">
          Your <span className="text-[#bfd5f4]">files</span>,
          <br />
          <em className="italic text-white/70">at your </em>
          <em className="italic text-[#bfd5f4]">command.</em>
        </p>
        <p className="mt-3 hidden text-sm text-white/70 md:block">
          {locale === "en" ? (
            <>
              A <span className="text-[#bfd5f4]">local-first</span> Cloudflare R2 console
            </>
          ) : (
            <>
              <span className="text-[#bfd5f4]">本地优先</span>的 Cloudflare R2 控制台
            </>
          )}
        </p>
      </>
    ) : onboardingStep === "welcome" ? (
      <>
        <p className="font-display max-w-[460px] text-4xl leading-[0.94] tracking-tight md:text-6xl">
          Your <span className="text-[#bfd5f4]">R2</span>,
          <br />
          <em className="italic text-white/70">locally </em>
          <em className="italic text-[#bfd5f4]">owned.</em>
        </p>
        <p className="mt-3 hidden text-sm text-white/70 md:block">
          {locale === "en" ? (
            <>
              Zero cloud relay — <span className="text-[#bfd5f4]">AES-GCM</span> encrypted on this Mac
            </>
          ) : (
            <>
              零云端中转，<span className="text-[#bfd5f4]">AES-GCM</span> 加密仅存于本机
            </>
          )}
        </p>
      </>
    ) : onboardingStep === "connection" ? (
      <>
        <p className="font-display max-w-[460px] text-4xl leading-[0.94] tracking-tight md:text-6xl">
          Connect <span className="text-[#bfd5f4]">once</span>,
          <br />
          <em className="italic text-white/70">manage </em>
          <em className="italic text-[#bfd5f4]">every bucket.</em>
        </p>
        <p className="mt-3 hidden text-sm text-white/70 md:block">
          {locale === "en" ? (
            <>
              Direct <span className="text-[#bfd5f4]">S3 &amp; Cloudflare API</span> calls from your device
            </>
          ) : (
            <>
              由本机直连 <span className="text-[#bfd5f4]">S3 与 Cloudflare API</span>
            </>
          )}
        </p>
      </>
    ) : (
      <>
        <p className="font-display max-w-[460px] text-4xl leading-[0.94] tracking-tight md:text-6xl">
          Guard <span className="text-[#bfd5f4]">every</span>
          <br />
          <em className="italic text-white/70">request &amp; </em>
          <em className="italic text-[#bfd5f4]">byte.</em>
        </p>
        <p className="mt-3 hidden text-sm text-white/70 md:block">
          {locale === "en" ? (
            <>
              Stay effortlessly within <span className="text-[#bfd5f4]">Cloudflare&apos;s free tier</span>
            </>
          ) : (
            <>
              轻松守住 <span className="text-[#bfd5f4]">Cloudflare 免费额度</span>边界
            </>
          )}
        </p>
      </>
    );

    const heroTop = inVaultGate ? undefined : (
      <>
        <div className="flex items-center gap-2">
          {ONBOARDING_STEPS.map((id, idx) => {
            const isActive = id === onboardingStep;
            const isDone =
              idx < currentIdx ||
              (id === "connection" && connections.length > 0 && !isActive);
            const clickable = canJumpTo(id);
            return (
              <button
                key={id}
                type="button"
                disabled={!clickable}
                onClick={() => {
                  if (clickable) setOnboardingStep(id);
                }}
                aria-label={id}
                className={cn(
                  "h-1.5 rounded-full transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  isActive
                    ? "w-9 bg-[#bfd5f4]"
                    : isDone
                      ? "w-4 bg-white/75 hover:bg-white"
                      : "w-4 bg-white/25",
                  clickable ? "cursor-pointer" : "cursor-default",
                )}
              />
            );
          })}
        </div>
        <span className="text-xs tabular-nums text-white/60">
          {currentIdx + 1} / {ONBOARDING_STEPS.length}
        </span>
      </>
    );

    const topRight = inVaultGate ? undefined : (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="text-muted-foreground hover:bg-transparent hover:text-foreground"
        onClick={() => void finishOnboarding()}
      >
        {t("跳过引导")}
      </Button>
    );

    return (
      <>
        <GateSplitLayout
          topRight={topRight}
          heroTop={heroTop}
          heroKey={inVaultGate ? "vault" : `onboarding-${onboardingStep}`}
          hero={hero}
        >
          {inVaultGate ? (
            <VaultGate
              status={vault}
              onUnlocked={(result) => enterApp(result)}
            />
          ) : (
            <Onboarding
              step={onboardingStep}
              onStepChange={setOnboardingStep}
              connections={connections}
              onAddConnection={() => {
                setEditingConnection(null);
                setConnectionOpen(true);
              }}
              onComplete={() => void finishOnboarding()}
            />
          )}
        </GateSplitLayout>
        {onboardingActive ? (
          <>
            <ConnectionDialog
              open={connectionOpen}
              connection={editingConnection}
              onClose={() => {
                setConnectionOpen(false);
                setEditingConnection(null);
              }}
              onSaved={(connection) => void onConnectionSaved(connection)}
            />
            <Toaster
              theme={theme}
              position="top-center"
              offset={{ top: 20, bottom: 20 }}
            />
          </>
        ) : null}
      </>
    );
  }

  if (connections.length === 0) {
    return frame(
      <div className="app-gate flex min-h-dvh items-center justify-center bg-muted p-6">
        <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6">
          <h1 className="text-base font-medium">{t("连接 R2")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("添加第一个连接。")}</p>
          <Button
            className="mt-4 w-full"
            onClick={() => {
              setEditingConnection(null);
              setConnectionOpen(true);
            }}
          >
            {t("添加连接")}
          </Button>
        </div>
        <ConnectionDialog
          open={connectionOpen}
          connection={editingConnection}
          onClose={() => {
            setConnectionOpen(false);
            setEditingConnection(null);
          }}
          onSaved={(connection) => void onConnectionSaved(connection)}
        />
        <Toaster
          theme={theme}
          position="top-center"
          offset={{ top: 20, bottom: 20 }}
        />
      </div>,
    );
  }

  return <>{children}</>;
}
