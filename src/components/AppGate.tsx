import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { ConnectionDialog } from "@/components/ConnectionDialog";
import { Brand } from "@/components/Brand";
import { Onboarding } from "@/components/Onboarding";
import { VaultGate } from "@/components/VaultGate";
import { WindowDragStrip } from "@/components/WindowDragStrip";
import { useI18n } from "@/lib/i18n";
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
  const { t } = useI18n();
  const { vault, booting, bootError, bootstrap, enterApp, onboardingActive, finishOnboarding } =
    session;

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

  if (!vault.initialized || !vault.unlocked) {
    return frame(<VaultGate status={vault} onUnlocked={(result) => enterApp(result)} />);
  }

  if (onboardingActive) {
    return frame(
      <div>
        <Onboarding
          connections={connections}
          onAddConnection={() => {
            setEditingConnection(null);
            setConnectionOpen(true);
          }}
          onComplete={() => void finishOnboarding()}
        />
        <ConnectionDialog
          open={connectionOpen}
          connection={editingConnection}
          onClose={() => {
            setConnectionOpen(false);
            setEditingConnection(null);
          }}
          onSaved={(connection) => void onConnectionSaved(connection)}
        />
        <Toaster theme={theme} position="bottom-right" />
      </div>,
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
        <Toaster theme={theme} position="bottom-right" />
      </div>,
    );
  }

  return <>{children}</>;
}
