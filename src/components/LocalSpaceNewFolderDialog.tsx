import { KeyDialog } from "@/components/KeyDialog";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";

type LocalSpaceNewFolderDialogProps = {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  subpath: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  error: string | null;
  setError: (error: string | null) => void;
  reload: (silent?: boolean) => Promise<void>;
};

export function LocalSpaceNewFolderDialog({
  open,
  onClose,
  spaceId,
  subpath,
  busy,
  setBusy,
  error,
  setError,
  reload,
}: LocalSpaceNewFolderDialogProps) {
  return (
    <KeyDialog
      open={open}
      title="新建子文件夹"
      label="文件夹名称"
      initialValue=""
      submitLabel="创建"
      busy={busy}
      error={error}
      onSubmit={(value) => {
        void (async () => {
          setBusy(true);
          setError(null);
          try {
            await api.createLocalFolder(spaceId, subpath, value);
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
