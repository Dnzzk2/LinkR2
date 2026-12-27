import { FolderPlus, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { FolderIcon } from "./Icons";

export function BucketEmptyState({
  hasPrefix,
  onUploadClick,
  onCreateFolderClick,
}: {
  hasPrefix: boolean;
  onUploadClick?: () => void;
  onCreateFolderClick?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="data-empty-in flex min-h-[320px] flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
      <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <FolderIcon size={18} aria-hidden="true" />
      </span>
      <p className="text-sm font-medium text-foreground">
        {t(hasPrefix ? "这里没有文件" : "这个桶是空的")}
      </p>
      <p className="max-w-72 text-xs leading-relaxed text-muted-foreground">
        {t("拖入文件、按 ⌘V 粘贴上传，或点右上角上传。")}
      </p>
      {onUploadClick || onCreateFolderClick ? (
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {onUploadClick ? (
            <Button type="button" size="sm" onClick={onUploadClick}>
              <Upload className="size-3.5" />
              {t("上传文件")}
            </Button>
          ) : null}
          {onCreateFolderClick ? (
            <Button type="button" variant="outline" size="sm" onClick={onCreateFolderClick}>
              <FolderPlus className="size-3.5" />
              {t("新建文件夹")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}