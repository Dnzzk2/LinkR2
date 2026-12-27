import type { ReactNode } from "react";
import { Activity, CalendarDays, ChevronDown } from "lucide-react";
import { Popover } from "radix-ui";

import { PageMeta } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { billingDates, billingRangeLabel, formatGBMonths } from "@/lib/usage";
import type { Usage } from "@/types";

const issueText: Record<NonNullable<Usage["periodIssue"]>, string> = {
  noToken: "没有可用的 Cloudflare API Token。",
  accessDenied: "Cloudflare 拒绝了账期查询，请检查该账号的 Billing Read 权限。",
  timeout: "订阅查询超时，请重新同步。",
  unavailable: "暂时无法读取 Cloudflare 订阅，请重新同步。",
  noR2: "该账号返回的订阅中未找到 R2。",
  noCurrentPeriod: "R2 订阅未提供有效的当前账期。",
  conflictingPeriods: "该账号有多个不同的 R2 账期，无法确定当前账期。",
};

const sourceText = {
  subscription: "R2 订阅",
  billable: "R2 账单",
  anchor: "账号账单日",
  manual: "手动账单日",
  unknown: "账期",
} satisfies Record<NonNullable<Usage["periodSource"]>, string>;

type BillingSetup = {
  onToken: () => void;
  onDay: () => void;
  disabled: boolean;
};

const issueLabel = {
  noToken: "账期待确认",
  accessDenied: "账期读取被拒绝",
  timeout: "账期同步超时",
  unavailable: "暂时无法同步账期",
  noR2: "未找到 R2 订阅",
  noCurrentPeriod: "未获取到当前账期",
  conflictingPeriods: "账期信息冲突",
} satisfies Record<NonNullable<Usage["periodIssue"]>, string>;

/** In settings both remedies are on this page. Jump straight to the relevant field. */
function SetupRow({ usage, setup }: { usage: Usage; setup: BillingSetup }) {
  const { t } = useI18n();
  const issue = usage.periodIssue;
  const offerToken = !issue || issue === "noToken" || issue === "accessDenied";
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
        <CalendarDays aria-hidden className="size-3.5 text-muted-foreground" />
        {t(issue ? issueLabel[issue] : "账期待确认")}
      </span>
      <div className="flex flex-wrap items-center gap-x-2">
        {offerToken ? (
          <>
            <Button
              type="button" variant="link" size="xs" className="px-0"
              disabled={setup.disabled} aria-controls="analytics-token" onClick={setup.onToken}
            >
              {t("配置 Billing Read")}
            </Button>
            <span>{t("或")}</span>
          </>
        ) : null}
        <Button
          type="button" variant="link" size="xs" className="px-0"
          disabled={setup.disabled} aria-controls="quota-anchor" onClick={setup.onDay}
        >
          {t("填写账单日")}
        </Button>
      </div>
    </div>
  );
}

/** The sync summary and calendar share one toolbar surface. */
export function UsageMeta({ status, children }: { status: string; children?: ReactNode }) {
  if (!status && !children) return null;
  return (
    <PageMeta className={children ? "h-8 gap-0 px-0" : "h-8"}>
      {status && (
        <span className={children
          ? "hidden min-w-0 items-center gap-1.5 border-r border-border px-2.5 @[500px]/toolbar:flex"
          : "flex min-w-0 items-center gap-1.5"}>
          <Activity aria-hidden className="size-3.5 shrink-0 text-muted-foreground/75" />
          <span className="truncate">{status}</span>
        </span>
      )}
      {children}
    </PageMeta>
  );
}

type PeriodProps = { usage: Usage; now?: number };

function usePeriodInfo(usage: Usage, now: number) {
  const { t, locale } = useI18n();
  const dates = billingDates(usage, now);
  const issue = usage.periodIssue && issueText[usage.periodIssue];
  const source = usage.periodSource && Object.hasOwn(sourceText, usage.periodSource)
    ? usage.periodSource : "unknown";
  const cached = issue && source !== "manual" && source !== "unknown";
  const remaining = dates && (dates.daysLeft > 0
    ? t(dates.daysLeft === 1 ? "剩 1 天" : "剩 {days} 天", { days: dates.daysLeft })
    : t("账期已结束，请同步"));

  return {
    dates, issue, source, remaining,
    sourceLabel: t(cached ? "上次同步" : sourceText[source]),
    range: dates && billingRangeLabel(usage, locale),
  };
}

export function BillingDetails({ usage, now = Date.now(), inSettings = false }: PeriodProps & {
  inSettings?: boolean;
}) {
  const { t } = useI18n();
  const { dates, issue, source, remaining, sourceLabel, range } = usePeriodInfo(usage, now);
  return (
    <div className="space-y-2 text-xs text-muted-foreground">
      {!inSettings && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <h3 className="text-[13px] font-semibold text-foreground">
              {range || t("账期待确认")}
            </h3>
            {remaining && <span>{remaining}</span>}
          </div>
          {dates && (
            <p className="tabular-nums">
              {sourceLabel}
              {usage.estimatedGBMonths != null && (
                <> · {t("累计约 {amount}", { amount: formatGBMonths(usage.estimatedGBMonths) })}</>
              )}
            </p>
          )}
        </div>
      )}
      <div className="space-y-1 leading-relaxed">
        {dates ? (
          <p className="tabular-nums">
            {dates.start} UTC · {t("下次续期")} {dates.end} UTC
          </p>
        ) : null}
        {issue ? <p>{t(issue)}</p> : null}
        {!dates && usage.periodIssue !== "accessDenied" ? (
          <p>{t("请填写备用账单日或同步具有 Billing Read 权限的 Token。")}</p>
        ) : null}
        {source === "anchor" ? <p>{t("按 Cloudflare 账号的订阅账单日逐月推算。")}</p> : null}
        {dates ? (
          <p>
            <span className={inSettings ? "min-[441px]:hidden" : undefined}>
              {usage.source === "cloudflare" ? "Cloudflare Analytics" : t("本地扫描 + 账本")}
              {" · "}
            </span>
            {usage.sampleDays
              ? t(usage.sampleDays === 1 ? "已采样 1 天" : "已采样 {days} 天", { days: usage.sampleDays })
              : t("暂无存储样本")}
          </p>
        ) : null}
        {usage.source === "local" ? <p>{t("本地账本只记录 LinkR2 观察到的用量，其他客户端及部分失败请求可能未计入。")}</p> : null}
      </div>
      {!inSettings && <BillingWarnings usage={usage} />}
    </div>
  );
}

function BillingWarnings({ usage }: { usage: Usage }) {
  const { t } = useI18n();
  return (
    <>
      {usage.legacyOverlap ? <p>{t("旧账本只有整月总数，跨账期的操作数可能偏高。")}</p> : null}
      {usage.truncated ? <p>{t("Analytics 已达查询上限，数据可能不全。")}</p> : null}
    </>
  );
}

export function BillingPeriod({ usage, now = Date.now(), placement = "toolbar", onSettings }: PeriodProps & {
  placement?: "toolbar" | "account" | "table";
  onSettings?: () => void;
}) {
  const { t } = useI18n();
  const { dates, range, remaining } = usePeriodInfo(usage, now);
  const inTable = placement === "table";
  const label = range ? `${t("账期")} ${range}` : t("账期待确认");
  const attention = !dates || dates.daysLeft <= 0 || (usage.periodIssue && usage.periodSource !== "manual")
    || usage.truncated || usage.legacyOverlap;

  return (
    <Popover.Root>
      <Popover.Trigger
        type="button"
        aria-label={label}
        className={`group/period inline-flex max-w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-md text-xs text-muted-foreground tabular-nums transition-colors outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-foreground/5 data-[state=open]:text-foreground ${inTable ? "-ml-1.5 h-7 w-fit px-1.5" : "h-[30px] px-2.5"}`}
      >
        {!inTable && (
          <span className="relative shrink-0" aria-hidden>
            <CalendarDays className="size-3.5" />
            {attention && <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-amber-500 ring-1 ring-background" />}
          </span>
        )}
        {inTable && attention && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-amber-500" />}
        <span className="truncate">
          {range || t(inTable ? "未确认" : "账期")}
          {placement === "account" && remaining && (
            <span className="hidden @[730px]/toolbar:inline"> · {remaining}</span>
          )}
        </span>
        <ChevronDown aria-hidden className="size-3 shrink-0 transition-transform group-data-[state=open]/period:rotate-180 motion-reduce:transition-none" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={label}
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-border/70 bg-popover p-3.5 text-popover-foreground shadow-lg outline-none"
        >
          <BillingDetails usage={usage} now={now} />
          {onSettings && (
            <Popover.Close asChild>
              <Button variant="link" type="button" size="xs" className="mt-2 px-0" onClick={onSettings}>
                {t("账期设置")}
              </Button>
            </Popover.Close>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function BillingPeriodSetup({ usage, setup }: { usage: Usage; setup: BillingSetup }) {
  const { t } = useI18n();
  const now = Date.now();
  const { dates, remaining, sourceLabel, range } = usePeriodInfo(usage, now);
  return (
    <div className="min-w-0 space-y-1 text-xs text-muted-foreground">
      {!dates ? (
        <SetupRow usage={usage} setup={setup} />
      ) : (
        <details className="group/period">
          <summary className="flex min-h-6 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 rounded-md tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium text-foreground">
              <CalendarDays aria-hidden className="size-3.5 text-muted-foreground" />
              {t("账期")} {range}
            </span>
            <span className="whitespace-nowrap">{remaining}</span>
            <span className="ml-auto inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-md bg-foreground/[0.055] px-1.5 font-medium text-foreground/85 transition-colors group-hover/period:bg-foreground/10">
              {sourceLabel}
              <ChevronDown aria-hidden className="size-3 shrink-0 transition-transform group-open/period:rotate-180 motion-reduce:transition-none" />
            </span>
          </summary>
          <div className="mt-1.5">
            <BillingDetails usage={usage} now={now} inSettings />
          </div>
        </details>
      )}
      <BillingWarnings usage={usage} />
    </div>
  );
}
