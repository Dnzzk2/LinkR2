import { useEffect, useState } from "react";
import { ArrowRight, Check, Database, HardDrive, LockKeyhole } from "lucide-react";

import { Brand } from "./Brand";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { ConnectionInfo } from "@/types";

type Step = "welcome" | "connection" | "quota";

export function Onboarding({
  connections,
  onAddConnection,
  onComplete,
}: {
  connections: ConnectionInfo[];
  onAddConnection: () => void;
  onComplete: () => void;
}) {
  const { t } = useI18n();
  const [step, setStep] = useState<Step>("welcome");
  const [storageGB, setStorageGB] = useState("10");
  const [classAWan, setClassAWan] = useState("100");
  const [classBWan, setClassBWan] = useState("1000");
  const [earlyBlock, setEarlyBlock] = useState(false);
  const [hardPercent, setHardPercent] = useState("90");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (step === "connection" && connections.length > 0) {
      setStep("quota");
    }
  }, [connections.length, step]);

  async function save() {
    const connection = connections[0];
    if (!connection) return;
    setSaving(true);
    setError(null);
    try {
      await api.updateConnection(connection.id, {
        quota: {
          storageGB: Math.max(0, Number(storageGB) || 0),
          classA: Math.max(0, Number(classAWan) || 0) * 10_000,
          classB: Math.max(0, Number(classBWan) || 0) * 10_000,
        },
      });
      await api.updatePreferences({
        warningPercent: 80,
        hardPercent: earlyBlock
          ? Math.max(80, Math.min(100, Number(hardPercent) || 90))
          : 100,
      });
      onComplete();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-col bg-muted/20 p-4 sm:p-6">
      <Brand className="mx-auto w-full max-w-3xl px-1 py-2" />
      <div className="flex flex-1 items-center justify-center py-6">
        <Card className="w-full max-w-2xl">
          <CardHeader>
            <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
              <span className={step === "welcome" ? "text-foreground" : ""}>1</span>
              <span className="h-px w-6 bg-border" />
              <span className={step === "connection" ? "text-foreground" : ""}>2</span>
              <span className="h-px w-6 bg-border" />
              <span className={step === "quota" ? "text-foreground" : ""}>3</span>
            </div>
            <CardTitle>
              {step === "welcome"
                ? t("欢迎使用 LinkR2")
                : step === "connection"
                  ? t("添加第一个连接")
                  : t("设置额度保护")}
            </CardTitle>
            <CardDescription>
              {step === "welcome"
                ? t("本地优先的 Cloudflare R2 控制台。你的密钥和主密码只保存在这台设备。")
                : step === "connection"
                  ? t("连接你的 R2 账号，之后可以继续添加更多连接。")
                  : t("默认使用 Cloudflare 免费额度。额度规则只保护本应用发起的请求。")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {step === "welcome" ? (
              <div className="space-y-4">
                <div className="grid gap-2 sm:grid-cols-3">
                  {[
                    { Icon: LockKeyhole, title: t("本地加密"), body: t("主密码和密钥不离开本机。") },
                    { Icon: Database, title: t("按账号管理"), body: t("多个连接可以共享同一个 Cloudflare 账号额度。") },
                    { Icon: HardDrive, title: t("用量保护"), body: t("预警线、额度上限和提前阻止都在本地设置。") },
                  ].map(({ Icon, title, body }) => (
                    <div key={title} className="rounded-lg border border-border/70 p-3">
                      <Icon className="size-4 text-muted-foreground" />
                      <p className="mt-2 text-sm font-medium">{title}</p>
                      <p className="mt-1 text-xs text-muted-foreground">{body}</p>
                    </div>
                  ))}
                </div>
                <div className="flex justify-between gap-2">
                  <Button type="button" variant="ghost" onClick={onComplete}>
                    {t("以后再说")}
                  </Button>
                  <Button type="button" onClick={() => setStep("connection")}>
                    {t("开始设置")} <ArrowRight />
                  </Button>
                </div>
              </div>
            ) : null}

            {step === "connection" ? (
              <div className="space-y-4">
                {connections.length === 0 ? (
                  <div className="rounded-lg border border-border/70 bg-muted/30 p-4 text-sm">
                    <p className="font-medium">{t("还没有连接")}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("需要 Account ID 和 R2 S3 密钥（推荐 Admin Read & Write）；可选填 1 个统一 Cloudflare API Token 解锁用量与域名管理。")}
                    </p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button type="button" onClick={onAddConnection}>
                        {t("添加连接")}
                      </Button>
                      <Button type="button" variant="ghost" onClick={onComplete}>
                        {t("以后再说")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {t("连接已添加，继续设置额度。")}
                  </p>
                )}
              </div>
            ) : null}

            {step === "quota" ? (
              <div className="space-y-5">
                <FieldGroup className="grid gap-4 sm:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor="onboarding-storage">{t("存储额度（GB）")}</FieldLabel>
                    <Input
                      id="onboarding-storage"
                      type="number"
                      min="0"
                      max="10"
                      value={storageGB}
                      onChange={(event) => setStorageGB(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="onboarding-class-a">{t("Class A（万次）")}</FieldLabel>
                    <Input
                      id="onboarding-class-a"
                      type="number"
                      min="0"
                      max="100"
                      value={classAWan}
                      onChange={(event) => setClassAWan(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="onboarding-class-b">{t("Class B（万次）")}</FieldLabel>
                    <Input
                      id="onboarding-class-b"
                      type="number"
                      min="0"
                      max="1000"
                      value={classBWan}
                      onChange={(event) => setClassBWan(event.target.value)}
                    />
                  </Field>
                </FieldGroup>
                <FieldDescription>
                  {t("默认使用 Cloudflare 免费额度：10 GB、100 万 Class A、1000 万 Class B。")}
                </FieldDescription>

                <div className="rounded-lg border border-border/70 p-4">
                  <p className="text-sm font-medium">{t("保护规则")}</p>
                  <div className="mt-3 space-y-2 text-xs text-muted-foreground">
                    <p className="flex items-center gap-2">
                      <span className="size-1.5 rounded-full bg-amber-500" />
                      {t("80% 时显示预警")}
                    </p>
                    <p className="flex items-center gap-2">
                      <span className="size-1.5 rounded-full bg-destructive" />
                      {t("100% 时阻止新请求")}
                    </p>
                  </div>
                  <label className="mt-4 flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={earlyBlock}
                      onChange={(event) => setEarlyBlock(event.target.checked)}
                    />
                    <span>
                      {t("提前阻止")}
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {t("额度用完前停止可能产生费用的操作。默认关闭，100% 才阻止。")}
                      </span>
                    </span>
                  </label>
                  {earlyBlock ? (
                    <div className="mt-3 flex items-baseline gap-2">
                      <span className="text-xs text-muted-foreground">{t("阻止于")}</span>
                      <Input
                        type="number"
                        min="80"
                        max="100"
                        value={hardPercent}
                        onChange={(event) => setHardPercent(event.target.value)}
                        className="h-8 w-24"
                      />
                      <span className="text-xs text-muted-foreground">%</span>
                    </div>
                  ) : null}
                </div>

                <p className="text-xs text-muted-foreground">
                  {t("这些规则只作用于 LinkR2 发起的请求，不会阻止 Cloudflare 计费或其他客户端。")}
                </p>

                {error ? <p className="text-sm text-destructive">{error}</p> : null}

                <div className="flex flex-wrap justify-between gap-2">
                  <Button type="button" variant="ghost" onClick={onComplete}>
                    {t("以后再说")}
                  </Button>
                  <Button type="button" onClick={() => void save()} disabled={saving}>
                    <Check /> {t(saving ? "保存中…" : "完成设置")}
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
