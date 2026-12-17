import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/lib/i18n";

const MAX_ROWS = 500;
const MAX_COLUMNS = 40;

type Sheet = {
  name: string;
  rows: string[][];
  truncated: boolean;
};

export function XlsxPreview({ buffer }: { buffer: ArrayBuffer }) {
  const { t } = useI18n();
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    import("xlsx")
      .then((XLSX) => {
        if (cancelled) return;
        const workbook = XLSX.read(new Uint8Array(buffer), { type: "array" });
        const parsed = workbook.SheetNames.map((name) => {
          const sheet = workbook.Sheets[name];
          const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
            header: 1,
            defval: "",
            raw: false,
          });
          return {
            name,
            truncated: rows.length > MAX_ROWS,
            rows: rows.slice(0, MAX_ROWS).map((row) =>
              row.slice(0, MAX_COLUMNS).map((cell) => String(cell ?? "")),
            ),
          };
        });
        setSheets(parsed);
        setActive(0);
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : t("Excel 解析失败。"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [buffer, t]);

  if (loading) {
    return (
      <div className="flex h-[65vh] items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">{t("解析表格…")}</p>
      </div>
    );
  }
  if (error) {
    return (
      <ErrorState compact title={t("无法解析表格")} detail={error} className="h-[65vh]" />
    );
  }
  if (sheets.length === 0) {
    return (
      <div className="flex h-[65vh] items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">{t("没有工作表。")}</p>
      </div>
    );
  }

  const sheet = sheets[active];
  const header = sheet.rows[0] ?? [];
  const body = sheet.rows.slice(1);

  return (
    <div className="flex h-full flex-col">
      {sheets.length > 1 ? (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-3 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {sheets.map((item, index) => (
            <Button
              key={item.name}
              type="button"
              variant={index === active ? "secondary" : "ghost"}
              size="xs"
              className={index === active ? undefined : "border border-transparent"}
              onClick={() => setActive(index)}
            >
              {item.name}
            </Button>
          ))}
        </div>
      ) : null}
      <ScrollArea axis="both" className="min-h-0 flex-1" viewportClassName="pb-4">
        <table className="preview-table">
          <thead>
            <tr>
              {header.map((cell, index) => (
                <th key={index}>{cell || " "}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {header.map((_, cellIndex) => (
                  <td key={cellIndex}>{row[cellIndex] ?? ""}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {sheet.truncated ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {t("仅显示前 {count} 行。", { count: MAX_ROWS })}
          </p>
        ) : null}
      </ScrollArea>
    </div>
  );
}
