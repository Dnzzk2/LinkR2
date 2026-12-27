import { useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { LocalViewMode } from "@/lib/localSort";
import { notify } from "@/lib/notify";

type LocalSpaceRenameOptions = {
  spaceId: string;
  viewMode: LocalViewMode;
  reload: (silent?: boolean) => Promise<void>;
  setActionError: (error: string | null) => void;
};

export type LocalSpaceRenameTarget = {
  relativePath: string;
  name: string;
};

/**
 * Rename flow: inline editing in list view and a dialog elsewhere.
 */
export function useLocalSpaceRename({
  spaceId,
  viewMode,
  reload,
  setActionError,
}: LocalSpaceRenameOptions) {
  const [inlineRenamePath, setInlineRenamePath] = useState<string | null>(null);
  const [inlineRenameDraft, setInlineRenameDraft] = useState("");
  const [inlineRenameBusy, setInlineRenameBusy] = useState(false);
  const inlineRenameInputRef = useRef<HTMLInputElement | null>(null);
  const [renameTarget, setRenameTarget] = useState<LocalSpaceRenameTarget | null>(null);

  // Focus inline rename input cleanly
  useEffect(() => {
    if (!inlineRenamePath) return;
    const frame = requestAnimationFrame(() => {
      const input = inlineRenameInputRef.current;
      if (!input) return;
      input.focus();
      const dot = input.value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [inlineRenamePath]);

  const openRename = (relativePath: string, name: string) => {
    if (viewMode === "list") {
      setInlineRenamePath(relativePath);
      setInlineRenameDraft(name);
      return;
    }
    setActionError(null);
    setRenameTarget({ relativePath, name });
  };

  const commitInlineRename = async (relativePath: string, originalName: string) => {
    const trimmed = inlineRenameDraft.trim();
    if (!trimmed || trimmed === originalName) {
      setInlineRenamePath(null);
      return;
    }
    setInlineRenameBusy(true);
    try {
      await api.renameLocalEntry(spaceId, relativePath, trimmed);
      setInlineRenamePath(null);
      void reload(true);
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setInlineRenameBusy(false);
    }
  };

  return {
    renameTarget,
    setRenameTarget,
    inlineRenamePath,
    setInlineRenamePath,
    inlineRenameDraft,
    setInlineRenameDraft,
    inlineRenameBusy,
    inlineRenameInputRef,
    openRename,
    commitInlineRename,
  };
}
