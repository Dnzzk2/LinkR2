import { ArrowRight, KeyRound, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import type { ConnectionFixMode, ConnectionInfo, ConnectionIssue } from "@/types";

type ConnectionIssueCardProps = {
  connection: ConnectionInfo;
  issue: ConnectionIssue;
  onFix: (mode: ConnectionFixMode) => void;
};

/**
 * Landing-screen explanation for a connection that still needs one setting.
 *
 * A token scoped to a single bucket cannot call ListBuckets, which is a missing
 * configuration rather than a failure. The card says what happened, what it
 * costs the user (nothing yet), and offers the shortest way out.
 */
export function ConnectionIssueCard({ connection, issue, onFix }: ConnectionIssueCardProps) {
  const { t } = useI18n();
  const bucketScoped = issue.code === "list_buckets_denied";

  return (
    <section
      aria-live="polite"
      className="animate-list-enter mb-4 overflow-hidden rounded-xl border border-amber-500/25 bg-amber-500/[0.04] p-4 dark:border-amber-400/20 dark:bg-amber-400/[0.06]"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400">
          <TriangleAlert className="size-4" />
        </span>

        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-medium">
            {bucketScoped ? t("这个连接还差一步") : t("这个连接需要处理")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground text-pretty">
            {bucketScoped
              ? t(
                  "{name} 的 Token 只被授权访问某个桶，所以 R2 拒绝了列桶请求。填上桶名就能继续，不需要重建 Token。",
                  { name: connection.name },
                )
              : issue.message}
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => onFix(bucketScoped ? "bucket" : "token")}
              className="gap-1.5"
            >
              {bucketScoped ? <KeyRound /> : null}
              {bucketScoped ? t("填写桶名") : t("查看怎么修复")}
              <ArrowRight className="opacity-60" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-muted-foreground"
              onClick={() => onFix("token")}
            >
              {bucketScoped ? t("改用有权限的 Token") : t("连接设置")}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
