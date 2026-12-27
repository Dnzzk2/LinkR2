import { useEffect, useState } from "react";

import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/lib/i18n";

const MAX_ROWS = 500;
const MAX_COLUMNS = 40;

export function CsvPreview({
  text,
  delimiter,
}: {
  text: string;
  delimiter: "," | "\t";
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<string[][]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Parsed on demand: a CSV preview is rare enough that it should not pull
    // papaparse into the preview chunk for every other file type.
    void import("papaparse")
      .then(({ default: Papa }) => {
        if (cancelled) return;
        const parsed = Papa.parse<string[]>(text, {
          delimiter,
          skipEmptyLines: true,
        });
        const data = (parsed.data ?? []).map((row) =>
          row.slice(0, MAX_COLUMNS).map((cell) => String(cell ?? "")),
        );
        setTruncated(data.length > MAX_ROWS);
        setRows(data.slice(0, MAX_ROWS));
      })
      .catch(() => {
        if (!cancelled) {
          setTruncated(false);
          setRows([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [text, delimiter]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">{t("解析表格…")}</p>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">{t("没有可展示的数据。")}</p>
      </div>
    );
  }

  const [header, ...body] = rows;
  const columns = Array.from({ length: Math.max(...rows.map(row => row.length)) },
    (_, index) => header[index] || String(index + 1));

  return (
    <ScrollArea axis="y" className="h-full" viewportClassName="pb-4">
      <table className="preview-table text-data-table">
        <thead>
          <tr>
            {columns.map((cell, index) => (
              <th key={index}>{cell || " "}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {columns.map((_, cellIndex) => (
                <td key={cellIndex} data-label={columns[cellIndex]}>{row[cellIndex] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {truncated ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          {t("仅显示前 {count} 行。", { count: MAX_ROWS })}
        </p>
      ) : null}
    </ScrollArea>
  );
}
