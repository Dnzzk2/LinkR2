import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { api, setActiveConnection } from "@/lib/api";
import { clearMediaGrants } from "@/lib/media";
import { errorCodeOf, messageOf } from "@/lib/format";
import { ONBOARDING_KEY, readSavedLocation, type SavedLocation } from "@/lib/location";
import { prefersReducedMotion, supportsViewTransition } from "@/lib/motion";
import { clearNotifications, notify } from "@/lib/notify";
import { clearPreviewCache } from "@/lib/previewCache";
import { receiptChecks } from "@/lib/localReceiptChecks";
import { clearBucketUsageCache } from "@/lib/bucketUsageCache";
import { bumpThumbnailCacheEpoch as clearThumbnailCache } from "@/lib/thumbnailCache";
import { clearOverviewCache, prewarmOverview } from "@/lib/overviewCache";
import type {
  AppView,
  ConnectionHealth,
  ConnectionInfo,
  FileEntry,
  QuotaPolicy,
  VaultStatus,
} from "@/types";

type VaultSessionInput = {
  restoreLocal: (saved: SavedLocation | null) => Promise<boolean>;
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
  restoreLocal,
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
  const [accessRequired, setAccessRequired] = useState(false);
  const [locking, setLocking] = useState(false);
  const [onboardingActive, setOnboardingActive] = useState(false);
  const [workspaceEntering, setWorkspaceEntering] = useState(false);
  const vaultUnlockedRef = useRef(false);
  const syncingVaultRef = useRef(false);
  const enteringRef = useRef(false);
  const enteringTimerRef = useRef<number | null>(null);
  vaultUnlockedRef.current = Boolean(vault?.unlocked);

  const runWorkspaceEntrance = useCallback((apply: () => void) => {
    const playFallbackMotion = () => {
      if (prefersReducedMotion()) return;
      if (enteringTimerRef.current !== null) {
        window.clearTimeout(enteringTimerRef.current);
      }
      setWorkspaceEntering(true);
      enteringTimerRef.current = window.setTimeout(() => {
        enteringTimerRef.current = null;
        setWorkspaceEntering(false);
      }, 620);
    };

    const triggerFallback = () => {
      apply();
      playFallbackMotion();
    };

    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => {
        ready?: Promise<unknown>;
        finished: Promise<unknown>;
      };
    };

    if (supportsViewTransition && !prefersReducedMotion() && doc.startViewTransition) {
      const root = document.documentElement;
      root.classList.remove("folder-nav-in", "folder-nav-out", "view-mode-swap");
      root.classList.add("auth-transition");
      try {
        const transition = doc.startViewTransition(apply);
        let fellBack = false;
        transition.ready?.catch(() => {
          fellBack = true;
          root.classList.remove("auth-transition");
          playFallbackMotion();
        });
        transition.finished
          .catch(() => {})
          .finally(() => {
            if (!fellBack) {
              root.classList.remove("auth-transition");
            }
          });
      } catch {
        root.classList.remove("auth-transition");
        triggerFallback();
      }
    } else {
      triggerFallback();
    }
  }, []);

  const bootstrap = useCallback(async () => {
    setBooting(true);
    setBootError(null);

    try {
      const auth = await api.authStatus();
      setAccessRequired(false);
      let status = auth.vault ?? {
        initialized: auth.required,
        unlocked: auth.authenticated,
      };
      let authenticated = auth.authenticated;
      if (status.initialized && status.unlocked && !authenticated) {
        try {
          const synced = await api.syncDesktopSession();
          status = synced.vault;
          authenticated = Boolean(synced.vault.unlocked);
        } catch {
          // Fall through to the locked state if the other window just locked.
        }
      }
      setVault(authenticated ? status : { ...status, unlocked: false });
      syncResumableCount();

      if (!status.initialized || !authenticated) {
        setConnections([]);
        resetListingState();
        return;
      }

      // A webview reload keeps the Rust process alive. Drop its snapshots so
      // first paint reflects cloud state rather than a previous 5-minute read.
      clearOverviewCache();
      try {
        await api.revalidateWorkspace();
      } catch {
        // Best-effort; the normal requests below still handle auth and errors.
      }

      try {
        const prefs = await api.preferences();
        setPreferences(prefs.preferences);
      } catch {
        // Preferences are optional for boot; defaults are safe.
      }

      const saved = readSavedLocation();
      const [result, hasLocal] = await Promise.all([api.connections(), restoreLocal(saved)]);
      setConnections(result.connections);
      setConnectionHealth({});
      const restoreView = saved?.view === "local" && !hasLocal ? "objects" : saved?.view;
      setView(restoreView ?? "objects");
      if (result.connections.length === 0) {
        if (!hasLocal && !localStorage.getItem(ONBOARDING_KEY)) setOnboardingActive(true);
        resetListingState();
        return;
      }

      // Restore the page first: a connection that cannot list buckets makes
      // activateConnection throw, and the page must not fall back to Overview.
      const initial =
        result.connections.find((item) => item.id === saved?.connectionId) ??
        result.connections[0];
      if (restoreView === "local") {
        // Leave slow or offline bucket discovery in the sidebar. Selecting
        // the previous cloud prefix would also issue an invisible object LIST.
        void activateConnection(initial, false).catch(() => {});
        return;
      }
      try {
        await activateConnection(
          initial,
          true,
          initial.id === saved?.connectionId ? saved.bucket : undefined,
          initial.id === saved?.connectionId ? saved.prefix : "",
        );
      } catch {
        // activateConnection records the failure inline; startup stays quiet.
      }
    } catch (cause) {
      setAccessRequired(errorCodeOf(cause) === "DESKTOP_AUTH_REQUIRED");
      setBootError(messageOf(cause));
    } finally {
      setBooting(false);
    }
  }, [activateConnection, restoreLocal]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);


  const applyLockLocal = useCallback(() => {
    clearNotifications();
    resetUploads();
    setActiveConnection("");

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
    clearMediaGrants();
    clearBucketUsageCache();
    receiptChecks.clear();
    clearThumbnailCache();
    clearOverviewCache();
    setView("objects");
  }, [
    resetListingState,
    resetUploads,
    resetUsage,
    setActiveConnectionId,
    setConnectionHealth,
    setConnections,
    setPendingDelete,
    setPreview,
    setSelected,
    setUsageSettings,
    setView,
  ]);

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

    applyLockLocal();
    setLocking(false);
  }

  async function enterApp(result: {
    vault: VaultStatus;
    connections: ConnectionInfo[];
  }) {
    if (enteringRef.current) return;
    enteringRef.current = true;
    try {
      setBootError(null);
      const saved = readSavedLocation();
      const hasLocal = await restoreLocal(saved);
      const willOnboard =
        result.connections.length === 0 && !hasLocal && !localStorage.getItem(ONBOARDING_KEY);
      if (willOnboard) {
        setOnboardingActive(true);
      }

      try {
        const prefs = await api.preferences();
        setPreferences(prefs.preferences);
      } catch {
        // Preferences are optional; defaults are safe.
      }

      const restoreView = saved?.view === "local" && !hasLocal ? "objects" : saved?.view ?? "objects";
      setView(restoreView);
      setConnections(result.connections);
      setConnectionHealth({});
      const initial =
        result.connections.find((item) => item.id === saved?.connectionId) ??
        result.connections[0];
      if (initial && restoreView === "local") {
        void activateConnection(initial, false).catch(() => {});
      } else if (initial) {
        try {
          await Promise.all([
            activateConnection(
              initial,
              true,
              initial.id === saved?.connectionId ? saved.bucket : undefined,
              initial.id === saved?.connectionId ? saved.prefix : "",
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
          setVault(result.vault);
          setBooting(false);
          setBootError(null);
        });
      };

      // Vault setup -> Onboarding shares the persistent GateSplitLayout canvas,
      // so skip full-document ViewTransition to avoid cross-fading the video.
      if (!willOnboard) {
        runWorkspaceEntrance(applyUnlock);
      } else {
        applyUnlock();
      }
    } finally {
      enteringRef.current = false;
    }
  }

  const enterAppRef = useRef(enterApp);
  enterAppRef.current = enterApp;
  const applyLockRef = useRef(applyLockLocal);
  applyLockRef.current = applyLockLocal;

  useEffect(() => {
    const onVaultState = (event: Event) => {
      const detail = (event as CustomEvent<{ unlocked?: boolean }>).detail;
      if (!detail || typeof detail.unlocked !== "boolean") return;

      if (!detail.unlocked) {
        if (vaultUnlockedRef.current) {
          applyLockRef.current();
        }
        return;
      }

      if (vaultUnlockedRef.current || syncingVaultRef.current || enteringRef.current) return;
      syncingVaultRef.current = true;
      void api
        .syncDesktopSession()
        .then((synced) => {
          if (synced.vault.unlocked && !vaultUnlockedRef.current) {
            return enterAppRef.current({
              vault: synced.vault,
              connections: synced.connections,
            });
          }
          return undefined;
        })
        .catch(() => {})
        .finally(() => {
          syncingVaultRef.current = false;
        });
    };

    window.addEventListener("linkr2:vault-state", onVaultState);
    return () => window.removeEventListener("linkr2:vault-state", onVaultState);
  }, []);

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
    runWorkspaceEntrance(() => {
      flushSync(() => {
        setOnboardingActive(false);
      });
    });
  }

  return {
    vault,
    setVault,
    booting,
    bootError,
    accessRequired,
    locking,
    onboardingActive,
    setOnboardingActive,
    workspaceEntering,
    bootstrap,
    logout,
    enterApp,
    finishOnboarding,
  };
}

export type UseVaultSessionApi = ReturnType<typeof useVaultSession>;
