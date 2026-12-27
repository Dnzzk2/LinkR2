import { useState } from "react";
import { CheckCircle2, ChevronDown, CircleAlert, CircleHelp, Copy, FolderSearch, RotateCcw } from "lucide-react";
import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { OperationResults } from "@/hooks/useOperationResults";
import { api } from "@/lib/api";
import { formatBytes, formatDate, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import type { ResultEntry, ResultRow, RetryPlan } from "@/lib/operationResults";
import { cn } from "@/lib/utils";

const TITLES = { download: "下载", delete: "云端删除", trash: "移入废纸篓", upload: "上传" };
const PAGE = 50;

function ResultList({ entry }: { entry: ResultEntry }) {
  const { t } = useI18n();
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const issues = entry.rows.filter(row => row.status !== "ok");
  const unknown = issues.filter(row => row.status === "unknown").length;
  const rows = onlyIssues ? issues : entry.rows;
  const explanation = (row: ResultRow) => row.message ? t(row.message) : t("未确认");
  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify(label, "success");
    } catch {
      notify(t("未能写入剪贴板"), "error");
    }
  }

  return (
    <div className="min-w-0">
      <p className="break-all text-xs text-muted-foreground">{entry.location}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs tabular-nums">
        <span className="font-medium">{t("{count} 项完成", { count: entry.rows.length - issues.length })}</span>
        {issues.length > unknown ? (
          <span className="text-destructive">{t("{count} 项失败", { count: issues.length - unknown })}</span>
        ) : null}
        {unknown > 0 ? <span>{t("{count} 项待核对", { count: unknown })}</span> : null}
        {issues.length ? (
          <>
            <Button
              type="button" variant="ghost" size="xs" className="ml-auto"
              onClick={() => { setOnlyIssues(value => !value); setLimit(PAGE); }}
              aria-pressed={onlyIssues}
            >
              {t(onlyIssues ? "显示全部项目" : "仅看异常")}
            </Button>
            <Button
              type="button" variant="secondary" size="xs"
              onClick={() => void copy(issues.map(row =>
                [row.key, row.code, explanation(row)].filter(Boolean).join(" · ")
              ).join("\n"), t("已复制错误信息"))}
            >
              <Copy />{t("复制错误信息")}
            </Button>
          </>
        ) : null}
      </div>
      {unknown ? (
        <p className="mt-2 text-xs text-muted-foreground">{t("结果未确认，请核对目标位置后再操作。")}</p>
      ) : null}
      <ul className="mt-3 divide-y divide-border/60 border-y border-border/60">
        {rows.slice(0, limit).map((row, index) => (
          <li key={index} className="flex min-w-0 items-start gap-2.5 py-3 text-xs">
            {row.status === "ok" ? <CheckCircle2 aria-label={t("完成")} className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              : row.status === "unknown" ? <CircleHelp aria-label={t("未确认")} className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              : <CircleAlert aria-label={t("失败")} className="mt-0.5 size-4 shrink-0 text-destructive" />}
            <div className="min-w-0 flex-1 select-text">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <bdi className="break-all font-medium leading-5">{row.name || row.key}</bdi>
                {row.renamed && <span className="rounded bg-[var(--brand-soft)] px-1.5 py-0.5 text-[10px] text-[var(--brand)]">{t("已重命名")}</span>}
                {typeof row.size === "number" ? (
                  <span className="whitespace-nowrap text-[11px] tabular-nums text-muted-foreground">{formatBytes(row.size)}</span>
                ) : null}
              </div>
              {row.renamed ? <p className="mt-1 break-all text-[11px] text-muted-foreground">{t("原对象 {key}", { key: row.key })}</p> : null}
              {row.path ? <p className="mt-1 break-all text-[11px] leading-4 text-muted-foreground">{row.path}</p> : null}
              {row.status !== "ok" ? (
                <p className="mt-1 break-all leading-5 text-muted-foreground">
                  {row.code ? <code className="mr-2 font-mono text-[11px]">{row.code}</code> : null}
                  {explanation(row)}
                </p>
              ) : null}
            </div>
            {row.path && (
              <div className="flex shrink-0 items-center">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={t("复制路径")}
                      onClick={() => void copy(row.path!, t("已复制路径"))}><Copy /></Button>
                  </TooltipTrigger>
                  <TooltipContent className="z-[60]">{t("复制路径")}</TooltipContent>
                </Tooltip>
                {row.revealId && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button type="button" size="icon-sm" variant="ghost" aria-label={t("在 Finder 中显示")}
                        onClick={() => void api.revealDownload(row.revealId!).catch(cause => notify(messageOf(cause), "error"))}>
                        <FolderSearch />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent className="z-[60]">{t("在 Finder 中显示")}</TooltipContent>
                  </Tooltip>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {rows.length > limit ? (
        <Button type="button" variant="ghost" size="sm" className="mt-2 w-full"
          onClick={() => setLimit(value => value + PAGE)}>{t("加载更多")}</Button>
      ) : null}
    </div>
  );
}

export function OperationResultsDialog({ results, onActivity, onRetry, canRetry }: {
  results: OperationResults;
  onActivity: () => void;
  onRetry: (plan: RetryPlan, onConfirmed: () => void) => boolean;
  canRetry: (plan: RetryPlan) => boolean;
}) {
  const { t } = useI18n();
  const entry = results.entries.find(item => item.id === results.active);
  if (!entry) return null;
  const when = (item: ResultEntry) => formatDate(new Date(item.at).toISOString());
  const retry = entry.retry;
  const count = retry?.kind === "download" ? retry.plan.files.length
    : retry ? Object.keys(retry.versions).length : 0;
  const close = () => results.setActive(null);
  return (
    <Dialog
      open title={t("操作结果")} onClose={close} initialFocus={false}
      className="bg-card dark:bg-card sm:max-w-[620px]"
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          {entry.kind !== "trash" ? (
            <Button type="button" size="sm" variant="ghost" className="mr-auto"
              onClick={() => { close(); onActivity(); }}>{t("操作记录")}</Button>
          ) : null}
          <Button type="button" size="sm" variant="secondary" onClick={close}>{t("关闭")}</Button>
          {retry && (
            <Button type="button" size="sm" disabled={!canRetry(retry)} onClick={() => {
              if (onRetry(retry, () => results.consumeRetry(entry.id))) close();
            }}>
              <RotateCcw />
              {retry.kind === "download" ? t("仅重试 {count} 个失败项", { count }) : t("重新确认删除 {count} 项", { count })}
            </Button>
          )}
        </div>
      }
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{t(TITLES[entry.kind])}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" aria-label={t("最近操作结果")}>
              {when(entry)} <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-64 w-72 max-w-[calc(100vw-1.5rem)] overflow-y-auto whitespace-nowrap">
            {results.entries.map(item => (
              <DropdownMenuItem
                key={item.id} onSelect={() => results.setActive(item.id)}
                className={cn("gap-2 text-xs", item.id === entry.id && "text-[var(--brand)]")}
              >
                <span className="shrink-0">{t(TITLES[item.kind])} · {item.rows.length}</span>
                <span className="min-w-0 flex-1 truncate">{item.location}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{when(item)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <ResultList key={entry.id} entry={entry} />
      {retry && !canRetry(retry) ? (
        <p className="mt-2 text-xs text-muted-foreground">{t("请返回原连接和文件夹，核对后重试。")}</p>
      ) : null}
    </Dialog>
  );
}
