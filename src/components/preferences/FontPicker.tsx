import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Popover } from "radix-ui";

import { ScrollArea } from "@/components/ui/scroll-area";
import { useFonts } from "@/hooks/useFonts";
import {
  fontFamily, isLocalFont, MONO_FONTS, UI_FONTS,
  type FontRole, type SystemFont,
} from "@/lib/fonts";
import { useI18n } from "@/lib/i18n";
import {
  invalidateSystemFonts,
  loadSystemFonts,
  peekSystemFonts,
} from "@/lib/systemFonts";

export function FontPicker({ role }: { role: FontRole }) {
  const { fonts, setFonts } = useFonts();
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [installed, setInstalled] = useState<SystemFont[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [retry, setRetry] = useState(0);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const label = t(role === "ui" ? "界面字体" : "等宽字体");
  const value = fonts[role];

  useEffect(() => {
    // Warm the shared list as soon as the settings card mounts, so the first
    // open does not wait for the native CoreText scan.
    void loadSystemFonts().catch(() => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const apply = (items: SystemFont[]) => {
      const visible = items.filter((item) => role === "ui" || item.mono);
      visible.sort((a, b) => a.label.localeCompare(b.label, locale));
      setInstalled(visible);
      setStatus("ready");
    };
    const cached = peekSystemFonts();
    if (cached) {
      apply(cached);
      return () => {
        cancelled = true;
      };
    }
    setStatus("loading");
    loadSystemFonts().then((items) => {
      if (!cancelled) apply(items);
    }).catch(() => {
      if (!cancelled) setStatus("failed");
    });
    return () => { cancelled = true; };
  }, [open, retry, role, locale]);

  const builtins = role === "ui" ? UI_FONTS : MONO_FONTS;
  const all = [
    ...Object.entries(builtins).map(([id, option]) => ({
      id, name: t(option.name), alias: "", group: t("内置字体"),
    })),
    ...installed.map(({ family, label }) => ({
      id: `local:${family}`, name: label, alias: label === family ? "" : family, group: t("系统字体"),
    })),
  ];
  const current = all.find((item) => item.id === value);
  const term = query.trim().toLowerCase();
  const matches = all.filter(({ name, alias }) => (name + " " + alias).toLowerCase().includes(term));
  const index = Math.min(active, matches.length - 1);

  useEffect(() => {
    if (open) list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, index, query]);

  function choose(id: string) {
    setFonts({ ...fonts, [role]: id });
    setOpen(false);
  }

  return (
    <div className="min-w-0 space-y-2">
      <p className="text-[13.5px] font-medium">{label}</p>
      <Popover.Root open={open} onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
        setActive(Math.max(0, all.findIndex((item) => item.id === value)));
      }}>
        <Popover.Trigger
          aria-label={label}
          className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-input px-3 text-[13px] shadow-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <span className="truncate" style={{ fontFamily: fontFamily(role, value) }}>
            {current?.name ?? (isLocalFont(value) ? value.slice(6) : t("系统默认"))}
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            aria-label={label}
            align="start"
            sideOffset={6}
            collisionPadding={10}
            className="z-50 flex max-h-[min(350px,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] min-w-[min(264px,90vw)] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg backdrop-blur-xl [font-family:var(--system-ui-font)]"
          >
            <div className="flex shrink-0 items-center gap-2 border-b px-3">
              <Search className="size-3.5 text-muted-foreground" />
              <input
                role="combobox"
                aria-label={t("搜索字体")}
                aria-controls={listId}
                aria-expanded
                aria-autocomplete="list"
                aria-activedescendant={index >= 0 ? `${listId}-${index}` : undefined}
                placeholder={t("搜索字体")}
                className="h-10 min-w-0 flex-1 bg-transparent text-[13px] outline-none"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || !matches.length) return;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    setActive((index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
                  } else if (event.key === "Enter") {
                    event.preventDefault();
                    choose(matches[index].id);
                  }
                }}
              />
            </div>
            <ScrollArea
              variant="menu"
              className="min-h-0 flex-1"
              viewportRef={list}
              viewportClassName="overscroll-contain p-1"
              viewportProps={{ id: listId, role: "listbox", "aria-label": label }}
            >
              {matches.map(({ id, name, alias, group }, i) => (
                <div key={id} role="presentation">
                  {matches[i - 1]?.group !== group && (
                    <p role="presentation" className="px-2 pt-2 pb-1 text-[11px] text-muted-foreground">{group}</p>
                  )}
                  <div
                    role="option"
                    aria-selected={value === id}
                    id={`${listId}-${i}`}
                    data-active={i === index}
                    onClick={() => choose(id)}
                    onMouseMove={() => setActive(i)}
                    className="font-option flex h-9 cursor-pointer items-center gap-2 rounded-lg px-2 text-[13px] data-[active=true]:bg-accent"
                  >
                    <span className="truncate">{name}</span>
                    {alias && <span className="truncate text-[11px] text-muted-foreground">{alias}</span>}
                    <span className="ml-auto w-4 shrink-0">
                      {value === id && <Check className="size-3.5" />}
                    </span>
                    <span aria-hidden className="shrink-0 text-base" style={{ fontFamily: fontFamily(role, id) }}>
                      {role === "mono" ? "Il01" : "Aa云"}
                    </span>
                  </div>
                </div>
              ))}
            </ScrollArea>
            {status !== "ready" || !matches.length || !installed.length ? (
              <div role="status" className="px-3 py-3 text-center text-xs text-muted-foreground">
                {status === "loading" ? t("加载中…") : status === "failed" ? (
                  <>
                    {t("无法读取系统字体。")}
                    <button
                      type="button"
                      className="ml-2 underline"
                      onClick={() => {
                        invalidateSystemFonts();
                        setRetry(retry + 1);
                      }}
                    >
                      {t("重试")}
                    </button>
                  </>
                ) : !installed.length ? t("暂无可用的系统字体") : t("没有匹配的字体")}
              </div>
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
