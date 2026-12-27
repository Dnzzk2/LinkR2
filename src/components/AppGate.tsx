import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { ConnectionDialog } from "@/components/ConnectionDialog";
import { Brand } from "@/components/Brand";
import { GateSplitLayout } from "@/components/GateSplitLayout";
import { Onboarding } from "@/components/Onboarding";
import { ONBOARDING_STEPS, type OnboardingStep } from "@/lib/onboardingSteps";
import { VaultGate } from "@/components/VaultGate";
import { Input } from "@/components/ui/input";
import { setStandaloneToken } from "@/lib/desktopAccess";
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
 * failure, vault setup/unlock, and onboarding.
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

  const [accessAttempted, setAccessAttempted] = useState(false);

  if (booting || bootError || !vault) {
    const browserAccess = session.accessRequired && !("__TAURI_INTERNALS__" in window);
    return (
      <div className="app-gate app-shell flex min-h-dvh md:p-2.5">
        <div className="glass-stage flex min-w-0 flex-1 flex-col overflow-hidden md:rounded-2xl">
          <header data-window-drag className="gate-header flex h-12 shrink-0 items-center border-b border-border/60 bg-transparent px-4">
            <Brand className="[&_img]:size-6" />
          </header>
          <main className="grid flex-1 place-items-center p-6">
            {booting || !bootError ? (
              <span role="status" className="text-sm text-muted-foreground">{t("加载中…")}</span>
            ) : browserAccess ? (
              <form
                className="w-full max-w-sm space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  const input = event.currentTarget.elements.namedItem("access") as HTMLInputElement;
                  setStandaloneToken(input.value);
                  input.value = "";
                  setAccessAttempted(true);
                  void bootstrap();
                }}
              >
                <h1 className="text-xl font-semibold tracking-tight">{t("连接本机 LinkR2")}</h1>
                <p className="text-sm leading-relaxed text-muted-foreground" id="access-help">
                  {t("请粘贴启动 LinkR2 的终端里显示的浏览器访问码。刷新页面后需要重新输入。")}
                </p>
                <label className="grid gap-2 text-sm font-medium">
                  {t("浏览器访问码")}
                  <Input
                    name="access" type="password" required autoFocus autoComplete="off"
                    spellCheck={false} aria-describedby="access-help" aria-invalid={accessAttempted}
                  />
                </label>
                {accessAttempted ? (
                  <p role="alert" className="text-sm text-destructive">{t("访问码不匹配，请使用本次启动时的访问码。")}</p>
                ) : null}
                <Button className="w-full" type="submit">{t("连接本机服务")}</Button>
              </form>
            ) : (
              <div className="w-full max-w-sm">
                <h1 className="text-base font-medium">{t("连接失败")}</h1>
                <p role="alert" className="mt-2 text-sm text-muted-foreground">
                  {session.accessRequired ? t("桌面会话已断开，请重启 LinkR2。") : bootError}
                </p>
                <Button className="mt-4 w-full" onClick={() => void bootstrap()}>{t("重试")}</Button>
              </div>
            )}
          </main>
        </div>
      </div>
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
          Start <span className="text-[#bfd5f4]">local.</span>
          <br />
          <em className="italic text-white/70">Share </em>
          <em className="italic text-[#bfd5f4]">when ready.</em>
        </p>
        <p className="mt-3 hidden text-sm text-white/70 md:block">
          {locale === "en" ? (
            <>
              Connect <span className="text-[#bfd5f4]">Cloudflare R2</span> whenever you need it
            </>
          ) : (
            <>
              需要发布时，随时连接 <span className="text-[#bfd5f4]">Cloudflare R2</span>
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
              Set limits on <span className="text-[#bfd5f4]">LinkR2</span> requests
            </>
          ) : (
            <>
              为 <span className="text-[#bfd5f4]">LinkR2</span> 发起的请求设置限额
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
                aria-label={t(id === "welcome" ? "了解 LinkR2" : id === "connection" ? "连接 R2 账号" : "额度保护")}
                aria-current={isActive ? "step" : undefined}
                className={cn(
                  "h-1.5 rounded-full transition-[width,background-color] duration-[var(--duration-sm)] ease-[var(--ease-out-strong)] motion-reduce:transition-none",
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

    const topRight = inVaultGate || (onboardingStep === "welcome" && !connections.length) ? undefined : (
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

  return <>{children}</>;
}
