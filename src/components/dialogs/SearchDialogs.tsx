import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useI18n } from "@/lib/i18n";
import type { UseGlobalSearchApi } from "@/hooks/useGlobalSearch";

type SearchDialogsProps = {
  search: UseGlobalSearchApi;
  bucket: string;
  query: string;
};

const SEARCH_NUMBER_FORMATS = {
  zh: new Intl.NumberFormat("zh-CN"),
  en: new Intl.NumberFormat("en"),
};

/** Cost confirmation before a recursive whole-bucket scan. */
export function SearchDialogs({ search, bucket, query }: SearchDialogsProps) {
  const { locale, t } = useI18n();
  const {
    confirmOpen: globalSearchConfirm,
    setConfirmOpen: setGlobalSearchConfirm,
    startGlobalSearch,
    maxPages: searchMaxPages,
    updateMaxPages: updateSearchMaxPages,
  } = search;

  return (
    <>
  <Dialog
    open={globalSearchConfirm}
    title={t("扫描整个桶")}
    onClose={() => setGlobalSearchConfirm(false)}
    footer={
      <div className="flex w-full flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => setGlobalSearchConfirm(false)}
        >
          {t("取消")}
        </Button>
        <Button type="button" onClick={() => void startGlobalSearch()}>
          {t("开始扫描")}
        </Button>
      </div>
    }
  >
    <div className="space-y-3 text-sm">
      <p>
        {t("将对整个桶")}{" "}
        <span className="font-medium break-all">{bucket}</span>{" "}
        {t("递归扫描，查找 key 包含“{query}”的对象。", { query: query.trim() })}
      </p>
      <div className="flex items-center justify-between gap-3 rounded-md border border-border/70 px-3 py-2">
        <span className="text-xs text-muted-foreground">{t("扫描上限")}</span>
        <Select
          value={String(searchMaxPages)}
          onValueChange={(value) => updateSearchMaxPages(Number(value))}
        >
          <SelectTrigger size="sm" className="h-8 w-32 py-0 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[10, 30, 100].map((pages) => (
              <SelectItem key={pages} value={String(pages)}>
                {t("{count} 页", { count: pages })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
        {t(
          "每页最多 1000 个对象，消耗 1 次 Class A。本次最多扫描 {pages} 页，约 {objects} 个对象，可随时停止，结果缓存 60 秒。",
          {
            pages: searchMaxPages,
            objects: (locale === "zh" ? SEARCH_NUMBER_FORMATS.zh : SEARCH_NUMBER_FORMATS.en).format(
              searchMaxPages * 1000,
            ),
          },
        )}
      </p>
    </div>
  </Dialog>
    </>
  );
}
