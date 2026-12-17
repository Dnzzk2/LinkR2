import { useEffect, useRef, useState } from "react";
import { Plus, Shield, Sparkles, Trash2 } from "lucide-react";
import { notify } from "@/lib/notify";

import { AsyncButton } from "@/components/AsyncButton";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { ScrollArea, ScrollOverlay } from "@/components/ui/scroll-area";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import { api, type CorsRule } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ConnectionInfo } from "@/types";
import { Dialog } from "./Dialog";

type RuleRow = CorsRule & { _uid: string };

function withUids(list: CorsRule[]): RuleRow[] {
  return list.map((rule) => ({ ...rule, _uid: crypto.randomUUID() }));
}

function stripUids(list: RuleRow[]): CorsRule[] {
  return list.map(({ _uid: _, ...rule }) => rule);
}

const HTTP_METHODS = ["GET", "PUT", "POST", "DELETE", "HEAD"] as const;

type BucketCorsDialogProps = {
  open: boolean;
  connection: ConnectionInfo | null;
  bucket: string;
  onClose: () => void;
};

function parseLines(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function emptyRule(): CorsRule {
  return {
    allowedOrigins: [window.location.origin],
    allowedMethods: ["GET", "PUT", "HEAD"],
    allowedHeaders: ["*"],
    exposeHeaders: ["ETag"],
    maxAgeSeconds: 3600,
  };
}

/** Accept standard camelCase, S3 PascalCase, or Cloudflare Dashboard JSON. */
function normalizeImportedRules(raw: unknown): CorsRule[] {
  if (!Array.isArray(raw)) {
    throw new Error("JSON 顶层必须是规则数组（[...]）。");
  }
  return raw.map((item) => {
    const obj = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const allowed = (obj.Allowed && typeof obj.Allowed === "object"
      ? obj.Allowed
      : {}) as Record<string, unknown>;
    const listOf = (...candidates: unknown[]): string[] => {
      for (const candidate of candidates) {
        if (Array.isArray(candidate)) {
          return candidate.map((v) => String(v).trim()).filter(Boolean);
        }
      }
      return [];
    };
    const rawAge = obj.maxAgeSeconds ?? obj.MaxAgeSeconds;
    const maxAgeSeconds =
      typeof rawAge === "number" && Number.isFinite(rawAge) && rawAge >= 0
        ? Math.floor(rawAge)
        : undefined;
    const id =
      typeof obj.id === "string"
        ? obj.id
        : typeof obj.ID === "string"
          ? obj.ID
          : undefined;

    return {
      ...(id ? { id } : {}),
      allowedOrigins: listOf(obj.allowedOrigins, obj.AllowedOrigins, allowed.Origins),
      allowedMethods: listOf(obj.allowedMethods, obj.AllowedMethods, allowed.Methods).map((m) =>
        m.toUpperCase(),
      ),
      allowedHeaders: listOf(obj.allowedHeaders, obj.AllowedHeaders, allowed.Headers),
      exposeHeaders: listOf(obj.exposeHeaders, obj.ExposeHeaders),
      ...(maxAgeSeconds !== undefined ? { maxAgeSeconds } : {}),
    };
  });
}

export function BucketCorsDialog({
  open,
  connection,
  bucket,
  onClose,
}: BucketCorsDialogProps) {
  const { t } = useI18n();
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [exitingIds, setExitingIds] = useState<Set<string>>(() => new Set());
  const [mode, setMode] = useState<"visual" | "json">("visual");
  const [jsonText, setJsonText] = useState("[]");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyHeightRef = useAnimatedHeight<HTMLDivElement>(260);
  const jsonTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open || !connection || !bucket) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setExitingIds(new Set());
    setMode("visual");
    void api
      .getBucketCors(bucket, connection.id)
      .then(({ rules: loaded }) => {
        if (cancelled) return;
        setRules(withUids(loaded));
        setJsonText(JSON.stringify(loaded, null, 2));
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, connection, bucket]);

  function switchMode(next: "visual" | "json") {
    if (next === mode) return;
    setError(null);
    if (next === "json") {
      setJsonText(JSON.stringify(stripUids(rules), null, 2));
      setMode("json");
      return;
    }
    try {
      const parsed = normalizeImportedRules(JSON.parse(jsonText));
      setRules(withUids(parsed));
      setMode("visual");
    } catch (cause) {
      setError(t("JSON 语法错误：{error}", { error: messageOf(cause) }));
    }
  }

  function applyLinkR2Preset() {
    const origins = Array.from(
      new Set([window.location.origin, "http://127.0.0.1:8788", "http://127.0.0.1:5173"]),
    );
    const preset: RuleRow = {
      _uid: crypto.randomUUID(),
      id: "linkr2-local",
      allowedOrigins: origins,
      allowedMethods: ["GET", "PUT", "HEAD", "DELETE"],
      allowedHeaders: ["*"],
      exposeHeaders: ["ETag"],
      maxAgeSeconds: 3600,
    };
    const next = [...rules.filter((r) => r.id !== "linkr2-local"), preset];
    setRules(next);
    setJsonText(JSON.stringify(stripUids(next), null, 2));
    setError(null);
  }

  function applyPublicReadPreset() {
    const preset: RuleRow = {
      _uid: crypto.randomUUID(),
      id: "public-read",
      allowedOrigins: ["*"],
      allowedMethods: ["GET", "HEAD"],
      allowedHeaders: [],
      exposeHeaders: ["ETag"],
      maxAgeSeconds: 86400,
    };
    const next = [...rules.filter((r) => r.id !== "public-read"), preset];
    setRules(next);
    setJsonText(JSON.stringify(stripUids(next), null, 2));
    setError(null);
  }

  function updateRule(index: number, patch: Partial<CorsRule>) {
    setRules((current) => {
      const next = current.map((rule, i) => (i === index ? { ...rule, ...patch } : rule));
      return next;
    });
    setError(null);
  }

  function toggleMethod(index: number, method: string) {
    setRules((current) =>
      current.map((rule, i) => {
        if (i !== index) return rule;
        const has = rule.allowedMethods.includes(method);
        const allowedMethods = has
          ? rule.allowedMethods.filter((m) => m !== method)
          : [...rule.allowedMethods, method];
        return { ...rule, allowedMethods };
      }),
    );
    setError(null);
  }

  function removeRule(uid: string) {
    setError(null);
    setExitingIds((current) => {
      const next = new Set(current);
      next.add(uid);
      return next;
    });
    window.setTimeout(() => {
      setRules((current) => current.filter((item) => item._uid !== uid));
      setExitingIds((current) => {
        const next = new Set(current);
        next.delete(uid);
        return next;
      });
    }, 220);
  }

  function addRule() {
    setRules((current) => [...current, { ...emptyRule(), _uid: crypto.randomUUID() }]);
    setError(null);
  }

  async function save() {
    if (!connection || !bucket || saving) return;
    setError(null);
    let payload: CorsRule[];
    if (mode === "json") {
      try {
        payload = normalizeImportedRules(JSON.parse(jsonText));
      } catch (cause) {
        setError(t("JSON 语法错误：{error}", { error: messageOf(cause) }));
        return;
      }
    } else {
      payload = stripUids(rules);
    }

    setSaving(true);
    try {
      const result = await api.putBucketCors(bucket, payload, connection.id);
      setRules(withUids(result.rules));
      setJsonText(JSON.stringify(result.rules, null, 2));
      notify(t("已保存 CORS 策略"), "success");
      onClose();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  }

  async function clearAll() {
    if (!connection || !bucket || saving) return;
    setSaving(true);
    setError(null);
    try {
      await api.deleteBucketCors(bucket, connection.id);
      setRules([]);
      setJsonText("[]");
      notify(t("已清空 CORS 策略"), "success");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      title={t("CORS 策略 · {bucket}", { bucket })}
      initialFocus={false}
      onClose={onClose}
      className="sm:max-w-2xl"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-destructive"
            disabled={loading || saving || rules.length === 0}
            onClick={() => void clearAll()}
          >
            {t("清空策略")}
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={saving}>
              {t("取消")}
            </Button>
            <AsyncButton
              type="button"
              size="sm"
              busy={saving}
              disabled={loading}
              onClick={() => void save()}
            >
              {t("保存")}
            </AsyncButton>
          </div>
        </div>
      }
    >
      <div ref={bodyHeightRef} className="space-y-4">
        {loading ? (
          <div className="space-y-4" aria-label={t("读取中…")}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex gap-1.5">
                <div className="h-7 w-36 animate-pulse rounded-md bg-muted-foreground/15" />
                <div className="h-7 w-18 animate-pulse rounded-md bg-muted-foreground/15" />
              </div>
              <div className="h-7 w-24 animate-pulse rounded-md bg-muted-foreground/15" />
            </div>
            <div className="space-y-3 rounded-lg border border-border/70 bg-muted/10 p-3">
              <div className="flex items-center justify-between">
                <div className="h-3.5 w-20 animate-pulse rounded bg-muted-foreground/15" />
                <div className="size-5 animate-pulse rounded bg-muted-foreground/12" />
              </div>
              <div className="space-y-1.5">
                <div className="h-3 w-36 animate-pulse rounded bg-muted-foreground/12" />
                <div className="h-8 w-full animate-pulse rounded-md bg-muted-foreground/10" />
              </div>
              <div className="space-y-1.5">
                <div className="h-3 w-24 animate-pulse rounded bg-muted-foreground/12" />
                <div className="flex gap-1.5">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-6 w-12 animate-pulse rounded-md bg-muted-foreground/14" />
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="space-y-1.5">
                    <div className="h-3 w-20 animate-pulse rounded bg-muted-foreground/12" />
                    <div className="h-8 w-full animate-pulse rounded-md bg-muted-foreground/10" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4 animate-in fade-in-0 duration-200">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="gap-1 text-xs"
                  onClick={applyLinkR2Preset}
                >
                  <Sparkles className="size-3" />
                  {t("允许 LinkR2 本地直传")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="text-xs"
                  onClick={applyPublicReadPreset}
                >
                  {t("公开只读")}
                </Button>
              </div>
              <SegmentedControl
                value={mode}
                options={[
                  { value: "visual", label: t("可视化") },
                  { value: "json", label: "JSON" },
                ]}
                onChange={switchMode}
              />
            </div>

            <div
              className={cn(
                "grid transition-[grid-template-rows,opacity] duration-[var(--duration-sm)] ease-[var(--ease-out-strong)] motion-reduce:transition-none",
                error ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
              )}
            >
              <div className="overflow-hidden">
                {error ? <InlineError>{error}</InlineError> : null}
              </div>
            </div>

            {mode === "json" ? (
              <div className="space-y-1.5">
                <div className="sb-root relative rounded-lg border border-border bg-background">
                  <textarea
                    ref={jsonTextareaRef}
                    value={jsonText}
                    onChange={(event) => {
                      setJsonText(event.target.value);
                      if (error) setError(null);
                    }}
                    spellCheck={false}
                    aria-label="CORS JSON"
                    className="sb-viewport block h-72 w-full resize-y rounded-lg bg-transparent p-3 pr-5 font-mono text-xs leading-relaxed outline-none"
                  />
                  <ScrollOverlay viewportRef={jsonTextareaRef} axis="y" />
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {t("支持直接粘贴 Cloudflare R2 控制台的 CORS JSON 数组。")}
                </p>
              </div>
            ) : (
              <ScrollArea
                className="max-h-[55vh]"
                viewportClassName="app-scroll space-y-3 pr-4"
              >
                {rules.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border py-8 text-center">
                    <Shield className="size-5 text-muted-foreground" />
                    <p className="text-xs text-muted-foreground">
                      {t("当前桶还没有配置 CORS 策略。")}
                    </p>
                    <Button type="button" variant="outline" size="xs" onClick={addRule}>
                      <Plus className="size-3" /> {t("添加规则")}
                    </Button>
                  </div>
                ) : (
                  <>
                    {rules.map((rule, index) => {
                      const exiting = exitingIds.has(rule._uid);
                      return (
                        <div
                          key={rule._uid}
                          className={cn(
                            "grid transition-[grid-template-rows,opacity,transform] duration-200 ease-[var(--ease-out)] motion-reduce:transition-none",
                            exiting
                              ? "grid-rows-[0fr] -translate-x-2 scale-[0.98] opacity-0 pointer-events-none"
                              : "grid-rows-[1fr] translate-x-0 scale-100 opacity-100",
                          )}
                        >
                          <div className="min-h-0 overflow-hidden">
                            <div className="space-y-3 rounded-lg border border-border/80 bg-muted/15 p-3">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium text-muted-foreground">
                                  {t("规则 #{index}", { index: index + 1 })}
                                  {rule.id ? ` · ${rule.id}` : ""}
                                </span>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label={t("删除规则")}
                                  onClick={() => removeRule(rule._uid)}
                                >
                                  <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                                </Button>
                              </div>

                              <div className="space-y-1">
                                <label
                                  htmlFor={`cors-origins-${rule._uid}`}
                                  className="text-[11px] text-muted-foreground"
                                >
                                  AllowedOrigins（{t("逗号或换行分隔")}）
                                </label>
                                <Input
                                  id={`cors-origins-${rule._uid}`}
                                  value={rule.allowedOrigins.join(", ")}
                                  onChange={(e) =>
                                    updateRule(index, { allowedOrigins: parseLines(e.target.value) })
                                  }
                                  placeholder="http://127.0.0.1:8788, https://example.com"
                                  className="h-8 font-mono text-xs"
                                />
                              </div>

                              <div className="space-y-1">
                                <p className="text-[11px] text-muted-foreground">
                                  AllowedMethods
                                </p>
                                <div className="flex flex-wrap gap-1.5">
                                  {HTTP_METHODS.map((method) => {
                                    const active = rule.allowedMethods.includes(method);
                                    return (
                                      <button
                                        key={method}
                                        type="button"
                                        aria-pressed={active}
                                        onClick={() => toggleMethod(index, method)}
                                        className={
                                          "rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors " +
                                          (active
                                            ? "border-foreground/40 bg-foreground text-background"
                                            : "border-border bg-background text-muted-foreground hover:text-foreground")
                                        }
                                      >
                                        {method}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                                <div className="space-y-1">
                                  <label
                                    htmlFor={`cors-headers-${rule._uid}`}
                                    className="text-[11px] text-muted-foreground"
                                  >
                                    AllowedHeaders
                                  </label>
                                  <Input
                                    id={`cors-headers-${rule._uid}`}
                                    value={rule.allowedHeaders.join(", ")}
                                    onChange={(e) =>
                                      updateRule(index, { allowedHeaders: parseLines(e.target.value) })
                                    }
                                    placeholder="*"
                                    className="h-8 font-mono text-xs"
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label
                                    htmlFor={`cors-expose-${rule._uid}`}
                                    className="text-[11px] text-muted-foreground"
                                  >
                                    ExposeHeaders
                                  </label>
                                  <Input
                                    id={`cors-expose-${rule._uid}`}
                                    value={rule.exposeHeaders.join(", ")}
                                    onChange={(e) =>
                                      updateRule(index, { exposeHeaders: parseLines(e.target.value) })
                                    }
                                    placeholder="ETag"
                                    className="h-8 font-mono text-xs"
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label
                                    htmlFor={`cors-maxage-${rule._uid}`}
                                    className="text-[11px] text-muted-foreground"
                                  >
                                    MaxAgeSeconds
                                  </label>
                                  <Input
                                    id={`cors-maxage-${rule._uid}`}
                                    type="number"
                                    min={0}
                                    value={rule.maxAgeSeconds ?? ""}
                                    onChange={(e) => {
                                      const v = e.target.value.trim();
                                      updateRule(index, {
                                        maxAgeSeconds: v === "" ? undefined : Math.max(0, Number(v)),
                                      });
                                    }}
                                    placeholder="3600"
                                    className="h-8 font-mono text-xs tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                  />
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    <Button type="button" variant="outline" size="xs" onClick={addRule}>
                      <Plus className="size-3" /> {t("添加规则")}
                    </Button>
                  </>
                )}
              </ScrollArea>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
