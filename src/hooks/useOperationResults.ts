import { useCallback, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { sanitizeErrorDetail } from "@/lib/errorFeedback";
import { notify } from "@/lib/notify";
import type { ReportResult, ResultEntry } from "@/lib/operationResults";

const MAX_RESULTS = 10;

/** Names, paths and retry plans stay in this unlocked workspace only. */
export function useOperationResults() {
  const { t } = useI18n();
  const [entries, setEntries] = useState<ResultEntry[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [session, setSession] = useState(0);
  const epoch = useRef(0);
  const sequence = useRef(0);
  const clear = useCallback(() => {
    setSession(++epoch.current);
    setEntries([]);
    setActive(null);
  }, []);
  const report = useCallback<ReportResult>(batch => {
    if (session !== epoch.current || !batch.rows.length) return;
    const id = ++sequence.current;
    const rows = batch.rows.map(row => row.message ? { ...row, message: sanitizeErrorDetail(row.message) } : row);
    const entry = { ...batch, rows, id, at: Date.now() };
    setEntries(previous => [entry, ...previous].slice(0, MAX_RESULTS));
    return {
      label: t("查看结果"),
      onClick: () => {
        if (session !== epoch.current) return;
        if (sequence.current - id >= MAX_RESULTS) {
          notify(t("这批结果已过期，请核对目标位置。"), "info");
          return;
        }
        setActive(id);
      },
    };
  }, [session, t]);

  function consumeRetry(id: number) {
    setEntries(previous => previous.map(entry => entry.id === id ? { ...entry, retry: undefined } : entry));
  }

  return {
    entries, active, setActive, report, clear, consumeRetry,
    show: entries.length === 0 ? undefined : () => setActive(entries[0].id),
  };
}

export type OperationResults = ReturnType<typeof useOperationResults>;
