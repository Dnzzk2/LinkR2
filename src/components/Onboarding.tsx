import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Database,
  HardDrive,
  KeyRound,
  Languages,
  LockKeyhole,
  Plus,
  ShieldCheck,
} from "lucide-react";

import { AsyncButton } from "./AsyncButton";
import { Brand } from "./Brand";
import { ASCII_SETTINGS, ButterflyEffect } from "./ButterflyEffect";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ConnectionInfo } from "@/types";

const BUTTERFLY_VIDEO = "/media/clouds-loop.mp4";
const BUTTERFLY_POSTER = "/media/clouds.jpg";

type Step = "welcome" | "connection" | "quota";

const STEP_ORDER: Step[] = ["welcome", "connection", "quota"];

export function Onboarding({
  connections,
  onAddConnection,
  onComplete,
}: {
  connections: ConnectionInfo[];
  onAddConnection: () => void;
  onComplete: () => void;
}) {
  const { locale, t, toggleLocale } = useI18n();
  const [step, setStep] = useState<Step>("welcome");
  const [direction, setDirection] = useState<1 | -1>(1);
  const [storageGB, setStorageGB] = useState("10");
  const [classAWan, setClassAWan] = useState("100");
  const [classBWan, setClassBWan] = useState("1000");
  const [earlyBlock, setEarlyBlock] = useState(false);
  const [hardPercent, setHardPercent] = useState("90");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stageRef = useAnimatedHeight<HTMLDivElement>(300);
  const navRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Partial<Record<Step, HTMLButtonElement | null>>>({});
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);

  function goToStep(next: Step) {
    if (next === step) return;
    const prevIdx = STEP_ORDER.indexOf(step);
    const nextIdx = STEP_ORDER.indexOf(next);
    setDirection(nextIdx >= prevIdx ? 1 : -1);
    setStep(next);
  }

  useEffect(() => {
    if (step === "connection" && connections.length > 0) {
      setDirection(1);
      setStep("quota");
    }
  }, [connections.length, step]);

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

  const currentIdx = STEP_ORDER.indexOf(step);
  const effectiveHardPercent = earlyBlock
    ? Math.max(80, Math.min(100, Number(hardPercent) || 90))
    : 100;

  const steps: { id: Step; label: string }[] = [
    { id: "welcome", label: t("了解 LinkR2") },
    { id: "connection", label: t("连接 R2 账号") },
    { id: "quota", label: t("额度保护") },
  ];

  function canJumpTo(target: Step) {
    const idx = STEP_ORDER.indexOf(target);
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
    <div className="app-gate relative min-h-dvh bg-background p-3 sm:p-4 md:p-6">
      {/* Quiet top-right utility bar: Skip + Language */}
      <div className="absolute top-4 right-4 z-30 flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:bg-transparent hover:text-foreground"
          onClick={onComplete}
        >
          {t("跳过引导")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="gap-1.5 text-muted-foreground hover:bg-transparent hover:text-foreground"
          onClick={toggleLocale}
          aria-label={locale === "zh" ? "Switch to English" : "切换到中文"}
        >
          <Languages />
          {locale === "zh" ? "EN" : "中文"}
        </Button>
      </div>

      <div className="grid gap-4 md:min-h-[calc(100dvh-3rem-var(--gate-inset,0px))] md:grid-cols-[1.02fr_0.98fr] md:gap-8">
        {/* Left atmospheric editorial canvas — seamless continuation of VaultGate */}
        <div className="relative h-64 overflow-hidden rounded-[24px] bg-black md:h-auto">
          <ButterflyEffect
            src={BUTTERFLY_VIDEO}
            poster={BUTTERFLY_POSTER}
            settings={ASCII_SETTINGS}
            playbackRate={0.6}
            className="absolute inset-0"
          />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-black/30" />

          {/* Top progress bars on the atmospheric canvas */}
          <div className="absolute inset-x-0 top-0 flex items-center justify-between p-5 text-white/80 md:p-8">
            <div className="flex items-center gap-2">
              {steps.map((item, idx) => {
                const isActive = item.id === step;
                const isDone =
                  idx < currentIdx ||
                  (item.id === "connection" && connections.length > 0 && !isActive);
                const clickable = canJumpTo(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={!clickable}
                    onClick={() => {
                      if (clickable) goToStep(item.id);
                    }}
                    aria-label={item.label}
                    className={cn(
                      "h-1.5 rounded-full transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
                      isActive
                        ? "w-9 bg-[#bfd5f4]"
                        : isDone
                          ? "w-4 bg-white/75 hover:bg-white"
                          : "w-4 bg-white/25",
                      clickable ? "cursor-pointer" : "cursor-default",
                    )}
                  />
                );
              })}
            </div>
            <span className="text-xs tabular-nums text-white/60">
              {currentIdx + 1} / {steps.length}
            </span>
          </div>

          {/* Grand display headline that reveals smoothly per step */}
          <div
            key={step}
            className="onboarding-hero-reveal absolute inset-x-0 bottom-0 p-5 text-white md:p-10"
          >
            {step === "welcome" ? (
              <>
                <p className="font-display max-w-[460px] text-4xl leading-[0.94] tracking-tight md:text-6xl">
                  Your <span className="text-[#bfd5f4]">R2</span>,
                  <br />
                  <em className="italic text-white/70">locally </em>
                  <em className="italic text-[#bfd5f4]">owned.</em>
                </p>
                <p className="mt-3 hidden text-sm text-white/70 md:block">
                  {locale === "en" ? (
                    <>
                      Zero cloud relay — <span className="text-[#bfd5f4]">AES-GCM</span> encrypted on this Mac
                    </>
                  ) : (
                    <>
                      零云端中转，<span className="text-[#bfd5f4]">AES-GCM</span> 加密仅存于本机
                    </>
                  )}
                </p>
              </>
            ) : step === "connection" ? (
              <>
                <p className="font-display max-w-[460px] text-4xl leading-[0.94] tracking-tight md:text-6xl">
                  Connect <span className="text-[#bfd5f4]">once</span>,
                  <br />
                  <em className="italic text-white/70">manage </em>
                  <em className="italic text-[#bfd5f4]">every bucket.</em>
                </p>
                <p className="mt-3 hidden text-sm text-white/70 md:block">
                  {locale === "en" ? (
                    <>
                      Direct <span className="text-[#bfd5f4]">S3 &amp; Cloudflare API</span> calls from your device
                    </>
                  ) : (
                    <>
                      由本机直连 <span className="text-[#bfd5f4]">S3 与 Cloudflare API</span>
                    </>
                  )}
                </p>
              </>
            ) : (
              <>
                <p className="font-display max-w-[460px] text-4xl leading-[0.94] tracking-tight md:text-6xl">
                  Guard <span className="text-[#bfd5f4]">every</span>
                  <br />
                  <em className="italic text-white/70">request &amp; </em>
                  <em className="italic text-[#bfd5f4]">byte.</em>
                </p>
                <p className="mt-3 hidden text-sm text-white/70 md:block">
                  {locale === "en" ? (
                    <>
                      Stay effortlessly within <span className="text-[#bfd5f4]">Cloudflare&apos;s free tier</span>
                    </>
                  ) : (
                    <>
                      轻松守住 <span className="text-[#bfd5f4]">Cloudflare 免费额度</span>边界
                    </>
                  )}
                </p>
              </>
            )}
          </div>
        </div>

        {/* Right open editorial stage — anchored header & footer, fluid directional middle */}
        <main className="flex flex-col justify-center px-2 py-6 sm:px-4 md:px-8 lg:px-16">
          <div className="mx-auto w-full max-w-md">
            {/* Anchored header: Brand + shared-element sliding step pill */}
            <div className="mb-9 flex items-center justify-between gap-4">
              <Brand />
              <nav
                ref={navRef}
                aria-label={t("设置步骤")}
                className="relative flex items-center gap-0.5 text-xs"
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
                      disabled={!clickable}
                      onClick={() => {
                        if (clickable) goToStep(item.id);
                      }}
                      className={cn(
                        "relative z-10 inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors duration-200",
                        isActive
                          ? "font-medium text-foreground"
                          : isDone
                            ? "text-foreground/65 hover:text-foreground"
                            : "text-muted-foreground/60",
                        clickable ? "cursor-pointer" : "cursor-default",
                      )}
                    >
                      {isDone ? <Check className="size-3" /> : null}
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Smoothly height-interpolated stage with consistent min-height so footer never jumps */}
            <div ref={stageRef} className="min-h-[348px]">
              <div key={step} className={stepAnimClass}>
                {step === "welcome" ? (
                  <div>
                    <h1 className={headingClass}>{t("欢迎使用 LinkR2")}</h1>
                    <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
                      {t(
                        "本地优先的 Cloudflare R2 控制台。你的密钥和主密码只保存在这台设备。",
                      )}
                    </p>

                    <ul className="mt-8 divide-y divide-border/60 border-y border-border/60">
                      {[
                        {
                          Icon: LockKeyhole,
                          title: t("本地加密"),
                          body: t("主密码和密钥不离开本机。"),
                        },
                        {
                          Icon: Database,
                          title: t("按账号管理"),
                          body: t("多个连接可以共享同一个 Cloudflare 账号额度。"),
                        },
                        {
                          Icon: HardDrive,
                          title: t("用量保护"),
                          body: t("预警线、额度上限和提前阻止都在本地设置。"),
                        },
                      ].map(({ Icon, title, body }, idx) => (
                        <li
                          key={title}
                          className="onboarding-stagger flex items-start gap-3.5 py-4"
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
                          <KeyRound className="mt-0.5 size-4 shrink-0 text-foreground/70" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="text-sm font-medium text-foreground">
                                {t("Account ID 与 R2 S3 密钥")}
                              </p>
                              <span className="rounded-full bg-foreground/8 px-2 py-0.5 text-[11px] text-foreground/75">
                                {t("必需")}
                              </span>
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                              {t(
                                "推荐使用 Admin Read & Write 权限，支持建桶、列桶与文件管理。",
                              )}
                            </p>
                          </div>
                        </div>

                        <div
                          className="onboarding-stagger flex items-start gap-3.5 py-4"
                          style={{ animationDelay: "50ms" }}
                        >
                          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-foreground/70" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="text-sm font-medium text-foreground">
                                {t("统一 Cloudflare API Token")}
                              </p>
                              <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                                {t("可选")}
                              </span>
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                              {t(
                                "一个令牌同时解锁用量分析、公开访问域名与 CORS 规则管理。",
                              )}
                            </p>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="onboarding-stagger mt-8 flex items-center justify-between gap-4 border-y border-border/60 py-4">
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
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
                        "默认使用 Cloudflare 免费额度。额度规则只保护本应用发起的请求。",
                      )}
                    </p>

                    <FieldGroup
                      className="onboarding-stagger mt-7 grid gap-3.5 sm:grid-cols-3"
                      style={{ animationDelay: "0ms" }}
                    >
                      <Field>
                        <FieldLabel htmlFor="onboarding-storage">
                          {t("存储额度")}
                        </FieldLabel>
                        <div className="relative">
                          <Input
                            id="onboarding-storage"
                            type="number"
                            min="0"
                            max="10"
                            value={storageGB}
                            onChange={(event) => setStorageGB(event.target.value)}
                            className="h-11 pr-11 tabular-nums"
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
                            className="h-11 pr-12 tabular-nums"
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
                            className="h-11 pr-12 tabular-nums"
                          />
                          <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">
                            {t("万次")}
                          </span>
                        </div>
                      </Field>
                    </FieldGroup>
                    <FieldDescription className="mt-2">
                      {t(
                        "默认使用 Cloudflare 免费额度：10 GB、100 万 Class A、1000 万 Class B。",
                      )}
                    </FieldDescription>

                    <div
                      className="onboarding-stagger mt-6 border-y border-border/60 py-5"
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

                      <div className="mt-5 flex items-start gap-3">
                        <Checkbox
                          id="onboarding-early-block"
                          checked={earlyBlock}
                          onCheckedChange={(checked) => setEarlyBlock(checked === true)}
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <label
                            htmlFor="onboarding-early-block"
                            className="cursor-pointer text-sm font-medium text-foreground"
                          >
                            {t("提前阻止")}
                          </label>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            {t(
                              "额度用完前停止可能产生费用的操作。默认关闭，100% 才阻止。",
                            )}
                          </p>

                          <div
                            className={cn(
                              "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
                              earlyBlock
                                ? "grid-rows-[1fr] opacity-100"
                                : "grid-rows-[0fr] opacity-0",
                            )}
                          >
                            <div className="overflow-hidden">
                              <div className="mt-3 flex items-center gap-2.5">
                                <span className="text-xs text-muted-foreground">
                                  {t("阻止于")}
                                </span>
                                <div className="relative w-24">
                                  <Input
                                    type="number"
                                    min="80"
                                    max="100"
                                    value={hardPercent}
                                    onChange={(event) =>
                                      setHardPercent(event.target.value)
                                    }
                                    disabled={!earlyBlock}
                                    className="h-8 pr-7 tabular-nums"
                                  />
                                  <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">
                                    %
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
                      {t(
                        "这些规则只作用于 LinkR2 发起的请求，不会阻止 Cloudflare 计费或其他客户端。",
                      )}
                    </p>

                    {error ? (
                      <p className="mt-3 text-sm text-destructive">{error}</p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>

            {/* Anchored footer — spatially stable across all steps */}
            <div className="mt-8 flex items-center justify-between gap-4">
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
                      {t(saving ? "保存中…" : "完成设置")}
                    </>
                  )}
                </span>
              </AsyncButton>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
