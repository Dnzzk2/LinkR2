import { useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";

import { api, setActiveConnection } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { ONBOARDING_KEY, readSavedLocation } from "@/lib/location";
import { prefersReducedMotion, supportsViewTransition } from "@/lib/motion";
import { notify } from "@/lib/notify";
import { clearPreviewCache } from "@/lib/previewCache";
import { clearBucketUsageCache } from "@/components/BucketUsageStrip";
import { clearThumbnailCache } from "@/components/ObjectsGrid";
import { clearOverviewCache, prewarmOverview } from "@/components/OverviewPage";
import type {
  AppView,
  ConnectionHealth,
  ConnectionInfo,
  FileEntry,
  QuotaPolicy,
  VaultStatus,
} from "@/types";

type VaultSessionInput = {
  activateConnection: (
    connection: ConnectionInfo,
    selectBucket?: boolean,
    initialBucket?: string,
    initialPrefix?: string,
  ) => Promise<void>;
  setConnections: (connections: ConnectionInfo[]) => void;
  setConnectionHealth: (next: Record<string, ConnectionHealth>) => void;
  setPreferences: (policy: QuotaPolicy) => void;
  setView: (view: AppView) => void;
  resetListingState: () => void;
  resetUploads: () => void;
  resetUsage: () => void;
  setUsageSettings: (connection: null) => void;
  setActiveConnectionId: (id: string) => void;
  setSelected: (next: Set<string>) => void;
  setPreview: (file: FileEntry | null) => void;
  setPendingDelete: (file: FileEntry | null) => void;
  syncResumableCount: () => void;
};

/**
 * Vault lifecycle: first boot, unlock hand-off, lock, and the onboarding gate.
 * Every path that enters or leaves the workspace resets feature state here, so
 * App does not have to know which hooks own which slice.
 */
export function useVaultSession({
  activateConnection,
  setConnections,
  setConnectionHealth,
  setPreferences,
  setView,
  resetListingState,
  resetUploads,
  resetUsage,
  setUsageSettings,
  setActiveConnectionId,
  setSelected,
  setPreview,
  setPendingDelete,
  syncResumableCount,
}: VaultSessionInput) {
  const [vault, setVault] = useState<VaultStatus | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [locking, setLocking] = useState(false);
  const [onboardingActive, setOnboardingActive] = useState(false);
  const [autoPromptBiometrics, setAutoPromptBiometrics] = useState(true);

  const bootstrap = useCallback(async () => {
    setBooting(true);
    setBootError(null);

    try {
      const auth = await api.authStatus();
      const status = auth.vault ?? {
        initialized: auth.required,
        unlocked: auth.authenticated,
      };
      setVault(auth.authenticated ? status : { ...status, unlocked: false });
      if (!status.initialized || !auth.authenticated) {
        setAutoPromptBiometrics(true);
        syncResumableCount();
        setConnections([]);
        resetListingState();
        return;
      }
      syncResumableCount();

      try {
        const prefs = await api.preferences();
        setPreferences(prefs.preferences);
      } catch {
        // Preferences are optional for boot; defaults are safe.
      }

      const result = await api.connections();
      setConnections(result.connections);
      setConnectionHealth({});
      if (result.connections.length === 0) {
        if (!localStorage.getItem(ONBOARDING_KEY)) setOnboardingActive(true);
        resetListingState();
        return;
      }

      const saved = readSavedLocation();
      // Restore the page first: a connection that cannot list buckets makes
      // activateConnection throw, and the page must not fall back to Overview.
      if (saved?.view) setView(saved.view);
      const initial =
        result.connections.find((item) => item.id === saved?.connectionId) ??
        result.connections[0];
      try {
        await activateConnection(
          initial,
          true,
          saved?.bucket,
          saved?.prefix ?? "",
        );
      } catch {
        // activateConnection records the failure inline; startup stays quiet.
      }
    } catch (cause) {
      setBootError(messageOf(cause));
    } finally {
      setBooting(false);
    }
  }, [activateConnection]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);


  async function logout() {
    if (locking) return;
    setLocking(true);
    try {
      await api.lockVault();
    } catch (cause) {
      setLocking(false);
      notify(messageOf(cause), "error");
      return;
    }

    const applyLock = () => {
      resetUploads();
      setActiveConnection("");

      setAutoPromptBiometrics(false);
      setVault((current) => (current ? { ...current, unlocked: false } : current));
      setConnections([]);
      setConnectionHealth({});
      setActiveConnectionId("");
      resetListingState();
      setPreview(null);
      setPendingDelete(null);
      setSelected(new Set());
      resetUsage();
      setUsageSettings(null);
      clearPreviewCache();
      clearBucketUsageCache();
      clearThumbnailCache();
      clearOverviewCache();
      setView("objects");
    };

    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => {
        finished: Promise<unknown>;
      };
    };
    if (supportsViewTransition && !prefersReducedMotion) {
      document.documentElement.classList.add("auth-transition");
      try {
        const transition = doc.startViewTransition?.(() => {
          flushSync(applyLock);
        });
        if (!transition) applyLock();
        transition?.finished.finally(() => {
          document.documentElement.classList.remove("auth-transition");
        });
      } catch {
        document.documentElement.classList.remove("auth-transition");
        applyLock();
      }
    } else {
      applyLock();
    }
    setLocking(false);
  }

  async function enterApp(result: {
    vault: VaultStatus;
    connections: ConnectionInfo[];
  }) {
    setConnections(result.connections);
    setConnectionHealth({});
    setBootError(null);
    const willOnboard =
      result.connections.length === 0 && !localStorage.getItem(ONBOARDING_KEY);
    if (willOnboard) {
      setOnboardingActive(true);
    }

    try {
      const prefs = await api.preferences();
      setPreferences(prefs.preferences);
    } catch {
      // Preferences are optional; defaults are safe.
    }

    const saved = readSavedLocation();
    if (saved?.view) setView(saved.view);
    const initial =
      result.connections.find((item) => item.id === saved?.connectionId) ??
      result.connections[0];
    if (initial) {
      try {
        await Promise.all([
          activateConnection(
            initial,
            true,
            saved?.bucket,
            saved?.prefix ?? "",
          ),
          // Pre-warm Overview in parallel (capped at 450ms) so entering Overview
          // after login never flashes a skeleton or empty frame.
          Promise.race([
            prewarmOverview(),
            new Promise<void>((resolve) => window.setTimeout(resolve, 450)),
          ]),
        ]);
      } catch (cause) {
        notify(messageOf(cause), "error");
      }
    }

    const applyUnlock = () => {
      flushSync(() => {
        setAutoPromptBiometrics(true);
        setVault(result.vault);
        setBooting(false);
        setBootError(null);
      });
    };

    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => {
        finished: Promise<unknown>;
      };
    };
    // Vault setup -> Onboarding shares the persistent GateSplitLayout canvas,
    // so skip full-document ViewTransition to avoid cross-fading the video.
    if (!willOnboard && supportsViewTransition && !prefersReducedMotion) {
      document.documentElement.classList.add("auth-transition");
      try {
        const transition = doc.startViewTransition?.(applyUnlock);
        if (!transition) applyUnlock();
        transition?.finished.finally(() => {
          document.documentElement.classList.remove("auth-transition");
        });
      } catch {
        document.documentElement.classList.remove("auth-transition");
        applyUnlock();
      }
    } else {
      applyUnlock();
    }
  }

  async function finishOnboarding() {
    localStorage.setItem(ONBOARDING_KEY, "1");
    try {
      const result = await api.connections();
      setConnections(result.connections);
      const first = result.connections[0];
      if (first) await activateConnection(first);
    } catch {
      // The main screen will retry on next boot.
    }
    setOnboardingActive(false);
  }

  return {
    vault,
    setVault,
    booting,
    bootError,
    locking,
    onboardingActive,
    setOnboardingActive,
    autoPromptBiometrics,
    bootstrap,
    logout,
    enterApp,
    finishOnboarding,
  };
}

export type UseVaultSessionApi = ReturnType<typeof useVaultSession>;
