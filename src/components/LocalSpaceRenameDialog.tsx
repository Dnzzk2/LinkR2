import { KeyDialog } from "@/components/KeyDialog";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { LocalSpaceRenameTarget } from "@/hooks/useLocalSpaceRename";

type LocalSpaceRenameDialogProps = {
  target: LocalSpaceRenameTarget | null;
  onClose: () => void;
  spaceId: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  error: string | null;
  setError: (error: string | null) => void;
  reload: (silent?: boolean) => Promise<void>;
};

export function LocalSpaceRenameDialog({
  target,
  onClose,
  spaceId,
  busy,
  setBusy,
  error,
  setError,
  reload,
}: LocalSpaceRenameDialogProps) {
  return (
    <KeyDialog
      open={target !== null}
      title="重命名"
      label="新名称"
      initialValue={target?.name ?? ""}
      submitLabel="保存"
      busy={busy}
      error={error}
      onSubmit={(value) => {
        if (!target) return;
        void (async () => {
          setBusy(true);
          setError(null);
          try {
            await api.renameLocalEntry(spaceId, target.relativePath, value);
            onClose();
            void reload(true);
          } catch (cause) {
            setError(messageOf(cause));
          } finally {
            setBusy(false);
          }
        })();
      }}
      onClose={() => {
        if (!busy) onClose();
      }}
    />
  );
}
