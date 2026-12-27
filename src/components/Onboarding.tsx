import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Database,
  ExternalLink,
  HardDrive,
  KeyRound,
  LockKeyhole,
  Plus,
  ShieldCheck,
} from "lucide-react";

import { AsyncButton } from "./AsyncButton";
import { Brand } from "./Brand";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import { DEFAULT_ACCOUNT_QUOTA, DEFAULT_QUOTA_POLICY } from "@/lib/quotaPolicy";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { CF_API_TOKEN_TEMPLATE_URL, openExternalUrl } from "@/lib/platform";
import { ONBOARDING_STEPS, type OnboardingStep } from "@/lib/onboardingSteps";
import { cn } from "@/lib/utils";
import type { ConnectionInfo } from "@/types";

export function Onboarding({
  step,
  onStepChange,
  connections,
  onAddConnection,
  onComplete,
}: {
  step: OnboardingStep;
  onStepChange: (next: OnboardingStep) => void;
  connections: ConnectionInfo[];
  onAddConnection: () => void;
  onComplete: () => void;
}) {
  const { locale, t } = useI18n();
  const [direction, setDirection] = useState<1 | -1>(1);
  const [storageGB, setStorageGB] = useState(String(connections[0]?.quota.storageGB ?? DEFAULT_ACCOUNT_QUOTA.storageGB));
  const [classAWan, setClassAWan] = useState(String((connections[0]?.quota.classA ?? DEFAULT_ACCOUNT_QUOTA.classA) / 10_000));
  const [classBWan, setClassBWan] = useState(String((connections[0]?.quota.classB ?? DEFAULT_ACCOUNT_QUOTA.classB) / 10_000));
  const [earlyBlock, setEarlyBlock] = useState(DEFAULT_QUOTA_POLICY.hardPercent < 100);
  const [hardPercent, setHardPercent] = useState(String(DEFAULT_QUOTA_POLICY.hardPercent));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stageRef = useAnimatedHeight<HTMLDivElement>(300);
  const navRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Partial<Record<OnboardingStep, HTMLButtonElement | null>>>({});
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);

  function goToStep(next: OnboardingStep) {
    if (next === step) return;
    const prevIdx = ONBOARDING_STEPS.indexOf(step);
    const nextIdx = ONBOARDING_STEPS.indexOf(next);
    setDirection(nextIdx >= prevIdx ? 1 : -1);
    onStepChange(next);
  }

  const prevConnectionCount = useRef(connections.length);

  useEffect(() => {
    const prev = prevConnectionCount.current;
    prevConnectionCount.current = connections.length;
    if (step === "connection" && prev === 0 && connections.length > 0) {
      setDirection(1);
      onStepChange("quota");
    }
  }, [connections.length, step, onStepChange]);

  // Measure active step tab for the shared-element sliding pill indicator.
  useLayoutEffect(() => {
    const activeEl = tabRefs.current[step];
    if (!activeEl) return;
    const measure = () => {
      setPill({ left: activeEl.offsetLeft, width: activeEl.offsetWidth });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [step, locale, connections.length]);

  const currentIdx = ONBOARDING_STEPS.indexOf(step);
  const effectiveHardPercent = earlyBlock
    ? Math.max(80, Math.min(100, Number(hardPercent) || 90))
    : 100;

  const steps: { id: OnboardingStep; label: string }[] = [
    { id: "welcome", label: t("了解 LinkR2") },
    { id: "connection", label: t("连接 R2 账号") },
    { id: "quota", label: t("额度保护") },
  ];

  function canJumpTo(target: OnboardingStep) {
    const idx = ONBOARDING_STEPS.indexOf(target);
    if (idx === currentIdx) return false;
    if (idx < currentIdx) return true;
    if (target === "connection") return true;
    if (target === "quota") return connections.length > 0;
    return false;
  }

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
        hardPercent: effectiveHardPercent,
      });
      onComplete();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  }

  function handleBack() {
    if (step === "connection") goToStep("welcome");
    else if (step === "quota") goToStep("connection");
  }

  function handlePrimary() {
    if (step === "welcome") {
      goToStep("connection");
    } else if (step === "connection") {
      if (connections.length === 0) onAddConnection();
      else goToStep("quota");
    } else {
      void save();
    }
  }

  const primaryCtaKey =
    step === "welcome"
      ? "start"
      : step === "connection"
        ? connections.length === 0
          ? "add"
          : "continue"
        : saving
          ? "saving"
          : "finish";

  const headingClass = cn(
    "text-3xl font-medium tracking-tight text-foreground",
    locale === "en" && "font-display text-4xl font-normal",
  );

  const stepAnimClass =
    direction === 1 ? "onboarding-step-forward" : "onboarding-step-backward";

  return (
    <div className="onboarding-step-forward">
      {/* Anchored header: Brand + shared-element sliding step pill */}
      <div className="mb-7 flex flex-wrap items-center justify-between gap-3 [@media(max-height:720px)]:mb-4">
        <Brand className="max-lg:[&>span]:hidden" />
        <nav
          ref={navRef}
          aria-label={t("设置步骤")}
          className="relative flex max-w-full items-center gap-0.5 text-xs"
        >
          {pill ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 rounded-full bg-foreground/[0.07] transition-[transform,width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] dark:bg-foreground/12"
              style={{
                transform: `translateX(${pill.left}px)`,
                width: `${pill.width}px`,
              }}
            />
          ) : null}
          {steps.map((item, idx) => {
            const isActive = item.id === step;
            const isDone =
              idx < currentIdx ||
              (item.id === "connection" && connections.length > 0 && !isActive);
            const clickable = canJumpTo(item.id);
            return (
              <button
                key={item.id}
                ref={(el) => {
                  tabRefs.current[item.id] = el;
                }}
                type="button"
                aria-current={isActive ? "step" : undefined}
                disabled={!clickable}
                onClick={() => {
                  if (clickable) goToStep(item.id);
                }}
                className={cn(
                    "relative z-10 inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-medium transition-colors duration-200 max-lg:px-1.5",
                  isActive
                    ? "text-foreground"
                    : isDone
                      ? "text-foreground/65 hover:text-foreground"
                      : "text-muted-foreground/60",
                  clickable ? "cursor-pointer" : "cursor-default",
                )}
              >
                <Check
                  className={cn(
                    "size-3 shrink-0 transition-opacity duration-200 max-lg:hidden",
                    isDone ? "opacity-100" : "opacity-0",
                  )}
                  aria-hidden={!isDone}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Smoothly height-interpolated stage with consistent min-height so footer never jumps */}
      <div ref={stageRef} className="min-h-[348px] [@media(max-height:720px)]:min-h-0">
        <div key={step} className={stepAnimClass}>
          {step === "welcome" ? (
            <div>
              <h1 className={headingClass}>{t("欢迎使用 LinkR2")}</h1>
              <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
                {t(
                  "从本地文件夹开始，或连接 R2 管理云端文件。之后随时可以添加连接。",
                )}
              </p>

              <ul className="mt-8 divide-y divide-border/60 border-y border-border/60 [@media(max-height:720px)]:mt-4">
                {[
                  {
                    Icon: HardDrive,
                    title: t("整理本地素材"),
                    body: t("新建或关联文件夹，直接预览和筛选文件。关联不会自动上传。"),
                  },
                  {
                    Icon: Database,
                    title: t("按需发布到 R2"),
                    body: t("选择要上传的文件，可保留原件或发布 WebP。云端更改不会自动写回本地。"),
                  },
                  {
                    Icon: LockKeyhole,
                    title: t("凭据保护"),
                    body: t("连接凭据在本机加密。本地文件、采集来源和上传记录不受主密码加密保护。"),
                  },
                ].map(({ Icon, title, body }, idx) => (
                  <li
                    key={title}
                    className="onboarding-stagger flex items-start gap-3.5 py-4 [@media(max-height:720px)]:py-2.5"
                    style={{ animationDelay: `${idx * 45}ms` }}
                  >
                    <Icon className="mt-0.5 size-4 shrink-0 text-foreground/70" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{title}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                        {body}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {step === "connection" ? (
            <div>
              <h1 className={headingClass}>{t("添加第一个连接")}</h1>
              <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
                {t("连接你的 R2 账号，之后可以继续添加更多连接。")}
              </p>

              {connections.length === 0 ? (
                <div className="mt-8 divide-y divide-border/60 border-y border-border/60">
                  <div
                    className="onboarding-stagger flex items-start gap-3.5 py-4"
                    style={{ animationDelay: "0ms" }}
                  >
                    <ShieldCheck className="mt-0.5 size-4 shrink-0 text-foreground/70" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium text-foreground">
                            {t("Account ID 与单个 Cloudflare API Token")}
                          </p>
                          <span className="rounded-full bg-foreground/8 px-2 py-0.5 text-[11px] text-foreground/75">
                            {t("推荐")}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void openExternalUrl(CF_API_TOKEN_TEMPLATE_URL)}
                          className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--brand)] hover:underline"
                        >
                          {t("前往 Cloudflare 创建")}
                          <ExternalLink className="size-3" />
                        </button>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {t(
                          "选择目标账号。模板已预选 Workers R2 Storage Edit、Account Analytics Read 和 Billing Read，用于管理文件、查看用量和同步账期。",
                        )}
                      </p>
                    </div>
                  </div>

                  <div
                    className="onboarding-stagger flex items-start gap-3.5 py-4"
                    style={{ animationDelay: "50ms" }}
                  >
                    <KeyRound className="mt-0.5 size-4 shrink-0 text-foreground/70" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium text-foreground">
                          {t("兼容传统 R2 S3 密钥")}
                        </p>
                        <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                          {t("可选")}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {t(
                          "如果已有独立的 Access Key ID 与 Secret，添加连接时也可随时切换到「手动 S3 密钥」模式。",
                        )}
                      </p>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="onboarding-stagger mt-8 flex items-center justify-between gap-4 border-y border-border/60 py-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <span data-slot="status-dot" className="size-2 shrink-0 rounded-full bg-emerald-500" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {connections[0].name}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {t("连接已添加，继续设置额度。")}
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onAddConnection}
                  >
                    <Plus className="size-3.5" />
                    {t("添加更多")}
                  </Button>
                </div>
              )}
            </div>
          ) : null}

          {step === "quota" ? (
            <div>
              <h1 className={headingClass}>{t("设置额度保护")}</h1>
              <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
                {t(
                  "为其他客户端预留余量。以下限额只保护 LinkR2 发起的请求。",
                )}
              </p>

              <FieldGroup
                className="onboarding-stagger mt-7 grid gap-3.5 sm:grid-cols-3"
                style={{ animationDelay: "0ms" }}
              >
                <Field>
                  <FieldLabel htmlFor="onboarding-storage">
                    {t("当前存储上限")}
                  </FieldLabel>
                  <div className="relative">
                    <Input
                      id="onboarding-storage"
                      type="number"
                      min="0"
                      max="10"
                      value={storageGB}
                      onChange={(event) => setStorageGB(event.target.value)}
                      className="h-11 pr-10 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                    />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">
                      GB
                    </span>
                  </div>
                </Field>
                <Field>
                  <FieldLabel htmlFor="onboarding-class-a">Class A</FieldLabel>
                  <div className="relative">
                    <Input
                      id="onboarding-class-a"
                      type="number"
                      min="0"
                      max="100"
                      value={classAWan}
                      onChange={(event) => setClassAWan(event.target.value)}
                      className="h-11 pr-11 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                    />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">
                      {t("万次")}
                    </span>
                  </div>
                </Field>
                <Field>
                  <FieldLabel htmlFor="onboarding-class-b">Class B</FieldLabel>
                  <div className="relative">
                    <Input
                      id="onboarding-class-b"
                      type="number"
                      min="0"
                      max="1000"
                      value={classBWan}
                      onChange={(event) => setClassBWan(event.target.value)}
                      className="h-11 pr-11 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                    />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">
                      {t("万次")}
                    </span>
                  </div>
                </Field>
              </FieldGroup>

              <div
                className="onboarding-stagger mt-7 border-y border-border/60 py-5"
                style={{ animationDelay: "50ms" }}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    {t("保护规则")}
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    80% {t("预警")} · {effectiveHardPercent}% {t("阻止")}
                  </span>
                </div>

                <div
                  aria-hidden="true"
                  className="mt-3 flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="h-full bg-foreground/20"
                    style={{ width: "80%" }}
                  />
                  <div
                    className="h-full bg-amber-500/80 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                    style={{
                      width: `${Math.max(0, effectiveHardPercent - 80)}%`,
                    }}
                  />
                  <div
                    className="h-full bg-destructive/80 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                    style={{
                      width: `${Math.max(0, 100 - effectiveHardPercent)}%`,
                    }}
                  />
                </div>

                <div className="mt-5 flex min-h-8 items-center justify-between gap-4">
                  <label
                    htmlFor="onboarding-early-block"
                    className="inline-flex cursor-pointer items-center gap-2.5 select-none"
                  >
                    <Checkbox
                      id="onboarding-early-block"
                      checked={earlyBlock}
                      onCheckedChange={(checked) => setEarlyBlock(checked === true)}
                    />
                    <span className="text-sm font-medium leading-none text-foreground">
                      {t("提前阻止")}
                    </span>
                  </label>

                  <div
                    className={cn(
                      "flex items-center gap-2 transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                      earlyBlock
                        ? "translate-x-0 opacity-100"
                        : "pointer-events-none translate-x-2 opacity-0",
                    )}
                  >
                    <span className="text-xs text-muted-foreground">
                      {t("阻止于")}
                    </span>
                    <div className="relative w-20">
                      <Input
                        type="number"
                        min="80"
                        max="100"
                        value={hardPercent}
                        onChange={(event) => setHardPercent(event.target.value)}
                        disabled={!earlyBlock}
                        className="h-8 pr-6 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                      <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">
                        %
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <p
                role={error ? "alert" : undefined}
                aria-live="polite"
                className="mt-3 min-h-5 text-sm leading-5 text-destructive"
              >
                {error}
              </p>
            </div>
          ) : null}
        </div>
      </div>

      {/* Anchored footer — spatially stable across all steps */}
      <div className="mt-7 flex flex-wrap items-center justify-between gap-3 [@media(max-height:720px)]:mt-4">
        {step === "welcome" && connections.length === 0 ? (
          <>
            <Button type="button" className="h-11 flex-1 px-4" onClick={onComplete}>
              <HardDrive className="size-4" />
              {t("从本地开始")}
            </Button>
            <Button type="button" variant="outline" className="h-11 flex-1 px-4" onClick={handlePrimary}>
              {t("连接 R2 账号")}
              <ArrowRight className="size-4" />
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={handleBack}
              disabled={step === "welcome"}
              aria-hidden={step === "welcome"}
              tabIndex={step === "welcome" ? -1 : 0}
              className={cn(
                "h-11 px-3 text-muted-foreground transition-[opacity,transform,color] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] hover:text-foreground",
                step === "welcome"
                  ? "pointer-events-none -translate-x-2 opacity-0"
                  : "translate-x-0 opacity-100",
              )}
            >
              <ArrowLeft className="size-4" />
              {t("上一步")}
            </Button>

            <AsyncButton
              type="button"
              className="h-11 min-w-[144px] px-6 transition-transform duration-150 active:scale-[0.98]"
              busy={saving}
              onClick={handlePrimary}
            >
              <span
                key={primaryCtaKey}
                className="onboarding-cta-swap inline-flex items-center gap-2"
              >
                {step === "welcome" ? (
                  <>
                    {t("开始设置")}
                    <ArrowRight className="size-4" />
                  </>
                ) : step === "connection" ? (
                  connections.length === 0 ? (
                    <>
                      <Plus className="size-4" />
                      {t("添加连接")}
                    </>
                  ) : (
                    <>
                      {t("继续")}
                      <ArrowRight className="size-4" />
                    </>
                  )
                ) : (
                  <>
                    <Check className="size-4" />
                    {t("完成设置")}
                  </>
                )}
              </span>
            </AsyncButton>
          </>
        )}
      </div>
    </div>
  );
}
