import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, LoaderCircle, Search } from "lucide-react";
import { Popover } from "radix-ui";

import { ScrollArea } from "@/components/ui/scroll-area";
import { useFonts } from "@/hooks/useFonts";
import {
  filterFontOptions, nextActiveIndex, prepareSystemFontOptions, scrollTopToReveal,
  type FontPickerOption,
} from "@/lib/fontPickerModel";
import { fontSample, prepareFontPreviews, type FontPreviews } from "@/lib/fontPreviews";
import {
  fontFamily, isLocalFont, MONO_FONTS, UI_FONTS,
  type FontRole, type SystemFont,
} from "@/lib/fonts";
import { useI18n } from "@/lib/i18n";
import { loadSystemFonts, peekSystemFonts } from "@/lib/systemFonts";

function usePickerFonts(role: FontRole) {
  const [fonts, setFonts] = useState(peekSystemFonts);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [requested, setRequested] = useState(false);
  const [samples, setSamples] = useState<FontPreviews | null>(null);

  useEffect(() => {
    if (fonts) return;
    let cancelled = false;
    loadSystemFonts().then(
      (items) => {
        if (cancelled) return;
        setFonts(items);
        setFailed(false);
      },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => { cancelled = true; };
  }, [attempt, fonts]);

  useEffect(() => {
    if (!requested || !fonts || samples) return;
    let cancelled = false;
    void prepareFontPreviews(fonts, role).then((result) => {
      if (cancelled) return;
      setSamples(result);
    });
    return () => { cancelled = true; };
  }, [fonts, requested, samples, role]);

  return {
    fonts,
    failed,
    samples,
    loading: !failed && !samples,
    prepare: () => setRequested(true),
    retry: () => {
      setFailed(false);
      setAttempt((n) => n + 1);
    },
  };
}

// Mount with the portal, after its rows exist. Moving the highlight only
// touches two nodes and leaves the memoized options and native scroll alone.
function ActiveFont({ id, onReveal }: { id: string; onReveal?: () => void }) {
  useLayoutEffect(() => {
    const row = document.getElementById(id);
    if (!row) return;
    row.dataset.active = "true";
    return () => { delete row.dataset.active; };
  }, [id]);

  useLayoutEffect(() => {
    if (!onReveal) return;
    onReveal();
    // Radix may constrain the viewport again after positioning the popover.
    const frame = requestAnimationFrame(onReveal);
    return () => cancelAnimationFrame(frame);
  }, [onReveal]);
  return null;
}

const emptyFonts: SystemFont[] = [];

export function FontPicker({ role }: { role: FontRole }) {
  const { fonts, setFonts } = useFonts();
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<number | null>(null);
  const listId = useId();
  const viewportRef = useRef<HTMLDivElement>(null);
  const label = t(role === "ui" ? "界面字体" : "等宽字体");
  const value = fonts[role];
  const { fonts: installed, failed, samples, loading, prepare, retry } = usePickerFonts(role);

  const builtins = useMemo<FontPickerOption[]>(() => {
    const table = role === "ui" ? UI_FONTS : MONO_FONTS;
    return Object.entries(table).map(([id, option]) => {
      const name = t(option.name);
      return { id, name, alias: "", searchText: name.toLowerCase() };
    });
  }, [role, t]);
  const system = prepareSystemFontOptions(installed ?? emptyFonts, role, locale);
  const selected = system.indexById.get(value);
  const current = selected === undefined
    ? builtins.find((item) => item.id === value)
    : system.options[selected];
  const options = useMemo(() => [...builtins, ...system.options], [builtins, system]);
  const matches = useMemo(() => filterFontOptions(options, query), [options, query]);

  const selectedIndex = selected === undefined
    ? Math.max(0, builtins.findIndex((item) => item.id === value))
    : builtins.length + selected;
  const index = loading ? -1 : Math.min(active ?? selectedIndex, matches.length - 1);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      prepare();
      setQuery("");
      setActive(null);
    }
  }

  const choose = useCallback((id: string) => {
    setFonts({ ...fonts, [role]: id });
    setOpen(false);
  }, [fonts, role, setFonts]);

  const reveal = useCallback((position: number) => {
    const viewport = viewportRef.current;
    const row = document.getElementById(`${listId}-${position}`);
    if (!viewport || !row) return;
    const rect = row.getBoundingClientRect();
    const top = scrollTopToReveal({
      itemTop: rect.top - viewport.getBoundingClientRect().top + viewport.scrollTop,
      rowHeight: rect.height,
      scrollTop: viewport.scrollTop,
      viewportHeight: viewport.clientHeight,
    });
    if (top !== null) viewport.scrollTop = top;
  }, [listId]);

  const revealSelected = useCallback(() => reveal(selectedIndex), [reveal, selectedIndex]);
  const activeId = index < 0 ? undefined : `${listId}-${index}`;

  const rows = useMemo(() => {
    if (!open || loading) return null;
    const result = [];
    let group = "";
    for (const [i, option] of matches.entries()) {
      const title = isLocalFont(option.id) ? t("系统字体") : t("内置字体");
      if (title !== group) {
        group = title;
        result.push(
          <p key={title} role="presentation" className="px-2 pt-2 pb-1 text-[11px] text-muted-foreground">
            {title}
          </p>,
        );
      }
      const preview = samples?.get(option.id);
      result.push(
        <div
          key={option.id}
          role="option"
          aria-selected={value === option.id}
          id={`${listId}-${i}`}
          onClick={() => choose(option.id)}
          onMouseMove={() => setActive(i)}
          className="flex h-9 cursor-pointer items-center gap-2 rounded-lg px-2 text-[13px] data-[active=true]:bg-accent"
        >
          <span className="truncate">{option.name}</span>
          {option.alias && <span className="truncate text-[11px] text-muted-foreground">{option.alias}</span>}
          <span className="ml-auto w-4 shrink-0">
            {value === option.id && <Check className="size-3.5" />}
          </span>
          {preview ? (
            <span
              aria-hidden
              className="h-6 w-12 shrink-0 bg-current"
              style={{ maskImage: preview, maskSize: "contain" }}
            />
          ) : (
            <span
              aria-hidden
              className="w-12 shrink-0 text-base"
              style={{ fontFamily: fontFamily(role, option.id) }}
            >
              {fontSample[role]}
            </span>
          )}
        </div>,
      );
    }
    return result;
  }, [samples, choose, listId, loading, matches, open, role, t, value]);

  return (
    <div className="min-w-0 space-y-2">
      <p className="text-[13.5px] font-medium">{label}</p>
      <Popover.Root open={open} onOpenChange={handleOpenChange}>
        <Popover.Trigger
          onPointerEnter={prepare}
          onFocus={prepare}
          aria-label={label}
          data-optical-pill="fixed"
          data-optical-font={role === "mono" ? "mono" : undefined}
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
            data-optical-font="system"
            className="z-50 flex max-h-[min(350px,var(--radix-popover-content-available-height,350px))] w-[var(--radix-popover-trigger-width)] min-w-[min(264px,90vw)] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg backdrop-blur-xl [font-family:var(--system-ui-font)]"
          >
            <div className="flex shrink-0 items-center gap-2 border-b px-3">
              <Search className="size-3.5 text-muted-foreground" />
              <input
                role="combobox"
                aria-label={t("搜索字体")}
                aria-controls={listId}
                aria-expanded
                aria-autocomplete="list"
                aria-activedescendant={activeId}
                placeholder={t("搜索字体")}
                className="h-10 min-w-0 flex-1 bg-transparent text-[13px] outline-none"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                  if (viewportRef.current) viewportRef.current.scrollTop = 0;
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                    return;
                  }
                  if (index < 0) return;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const next = nextActiveIndex(
                      index,
                      event.key === "ArrowDown" ? 1 : -1,
                      matches.length,
                    );
                    setActive(next);
                    reveal(next);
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
              viewportRef={viewportRef}
              viewportClassName="overscroll-contain p-1"
              viewportProps={{ id: listId, role: "listbox", "aria-label": label, "aria-busy": loading }}
            >
              {rows}
              {activeId && (
                <ActiveFont
                  key={matches[index].id}
                  id={activeId}
                  onReveal={active === null ? revealSelected : undefined}
                />
              )}
            </ScrollArea>
            {loading ? (
              <div role="status" className="flex h-[300px] min-h-0 items-center justify-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />
                {installed ? t("正在准备字体预览…") : t("加载中…")}
              </div>
            ) : failed || !matches.length || !system.options.length ? (
              <div role="status" className="px-3 py-3 text-center text-xs text-muted-foreground">
                {failed ? (
                  <>
                    {t("无法读取系统字体。")}
                    <button type="button" className="ml-2 underline" onClick={retry}>
                      {t("重试")}
                    </button>
                  </>
                ) : !system.options.length ? t("暂无可用的系统字体") : t("没有匹配的字体")}
              </div>
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
