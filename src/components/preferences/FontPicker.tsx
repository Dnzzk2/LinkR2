import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronsUpDown, LoaderCircle, Search, X } from "lucide-react";
import { Popover } from "radix-ui";

import { ScrollArea } from "@/components/ui/scroll-area";
import { useFonts } from "@/hooks/useFonts";
import {
  builtinFontOptions, filterFontOptions, nextActiveIndex, pickerFontId,
  prepareSystemFontOptions, scrollTopToReveal,
} from "@/lib/fontPickerModel";
import { fontSample, prepareFontPreviews, type FontPreviews } from "@/lib/fontPreviews";
import {
  fontFamily, isLocalFont,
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
  const searchRef = useRef<HTMLInputElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const label = t(role === "ui" ? "界面字体" : "等宽字体");
  const value = pickerFontId(role, fonts[role]);
  const { fonts: installed, failed, samples, loading, prepare, retry } = usePickerFonts(role);

  const builtins = useMemo(() => builtinFontOptions(role, t), [role, t]);
  const system = prepareSystemFontOptions(installed ?? emptyFonts, role, locale);
  const selected = system.indexById.get(value);
  const current = selected === undefined
    ? builtins.find((item) => item.id === value)
    : system.options[selected];
  const currentName = current?.name ?? (isLocalFont(value) ? value.slice(6) : t("系统默认"));
  const displayName = current?.alias && !isLocalFont(value) ? `${currentName} · ${current.alias}` : currentName;
  const options = useMemo(
    () => loading ? builtins : [...builtins, ...system.options],
    [builtins, loading, system],
  );
  const matches = useMemo(() => filterFontOptions(options, query), [options, query]);

  const selectedIndex = selected === undefined
    ? Math.max(0, builtins.findIndex((item) => item.id === value))
    : builtins.length + selected;
  const index = loading && isLocalFont(value) && active === null
    ? -1 : Math.min(active ?? selectedIndex, matches.length - 1);

  function search(next: string) {
    setQuery(next);
    setActive(next.trim() ? 0 : null);
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }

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
    if (!open) return null;
    const result = [];
    let group = "";
    for (const [i, option] of matches.entries()) {
      const title = isLocalFont(option.id) ? t("系统字体") : t("内置字体");
      if (title !== group) {
        group = title;
        result.push(
          <p key={title} role="presentation" className="mx-2 mt-1.5 border-t border-border/60 pt-2 pb-1 pl-5 text-xs leading-4 text-muted-foreground first:mt-0 first:border-0 first:pt-1">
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
          className="grid h-9 cursor-pointer grid-cols-[14px_minmax(0,1fr)_48px] items-center gap-1.5 rounded-lg px-2 text-[13px] leading-5 select-none data-[active=true]:bg-accent aria-selected:bg-[var(--brand-soft)] aria-selected:text-[var(--brand)] aria-selected:data-[active=true]:bg-[var(--brand-soft)]"
        >
          <span aria-hidden className="grid place-items-center">
            {value === option.id && <Check className="size-3.5" strokeWidth={2.25} />}
          </span>
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate">{option.name}</span>
            {option.alias && (
              <span className="max-w-[48%] truncate text-xs text-muted-foreground">
                {isLocalFont(option.id) ? option.alias : `· ${option.alias}`}
              </span>
            )}
          </span>
          {preview ? (
            <span
              aria-hidden
              className="h-6 w-12 bg-current opacity-80"
              style={{ maskImage: preview, maskSize: "contain", maskRepeat: "no-repeat" }}
            />
          ) : (
            <span
              aria-hidden
              className="h-6 w-12 overflow-hidden text-base leading-6 whitespace-nowrap opacity-80"
              style={{ fontFamily: fontFamily(role, option.id) }}
            >
              {fontSample[role]}
            </span>
          )}
        </div>,
      );
    }
    return result;
  }, [samples, choose, listId, matches, open, role, t, value]);

  return (
    <div className="min-w-0 space-y-1.5">
      <p className="text-xs leading-4 font-medium text-muted-foreground">{label}</p>
      <Popover.Root open={open} onOpenChange={handleOpenChange}>
        <Popover.Trigger
          onPointerEnter={prepare}
          onFocus={prepare}
          aria-label={`${label} · ${displayName}`}
          data-optical-font="system"
          className="glass-pill group flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-[13px] outline-none [font-family:var(--system-ui-font)] focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:outline data-[state=open]:outline-[var(--brand)]"
        >
          <span
            aria-hidden
            className="w-8 shrink-0 overflow-hidden border-r border-border/80 pr-1.5 text-center text-[15px] leading-5 whitespace-nowrap text-muted-foreground"
            style={{ fontFamily: fontFamily(role, value) }}
          >
            {role === "ui" ? "Aa" : "01"}
          </span>
          <span className="min-w-0 flex-1 truncate text-left">{displayName}</span>
          <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-data-[state=open]:text-[var(--brand)]" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            aria-label={label}
            align={role === "ui" ? "start" : "end"}
            sideOffset={6}
            collisionPadding={10}
            data-optical-font="system"
            className="z-50 flex max-h-[min(368px,var(--radix-popover-content-available-height,368px))] w-[clamp(300px,var(--radix-popover-trigger-width),400px)] max-w-[calc(100vw-20px)] flex-col overflow-hidden rounded-xl border border-border/70 bg-popover text-popover-foreground shadow-lg outline-none backdrop-blur-xl [font-family:var(--system-ui-font)]"
          >
            <div className="mx-2 mt-2 mb-1 flex h-8 shrink-0 items-center gap-2 rounded-lg bg-muted/70 px-2.5 ring-1 ring-inset ring-border/50 focus-within:ring-border">
              <Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                ref={searchRef}
                role="combobox"
                aria-label={t("搜索字体")}
                aria-controls={listId}
                aria-expanded
                aria-autocomplete="list"
                aria-activedescendant={activeId}
                placeholder={t("搜索字体")}
                className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
                value={query}
                onChange={(event) => search(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                    return;
                  }
                  if (!matches.length) return;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const down = event.key === "ArrowDown";
                    const next = index < 0
                      ? (down ? 0 : matches.length - 1)
                      : nextActiveIndex(index, down ? 1 : -1, matches.length);
                    setActive(next);
                    reveal(next);
                  } else if (event.key === "Enter" && index >= 0) {
                    event.preventDefault();
                    choose(matches[index].id);
                  }
                }}
              />
              {query && (
                <button
                  type="button"
                  aria-label={t("清空搜索")}
                  onClick={() => {
                    search("");
                    searchRef.current?.focus();
                  }}
                  className="-mr-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              )}
            </div>
            <ScrollArea
              variant="menu"
              className="min-h-0 flex-1"
              viewportRef={viewportRef}
              viewportClassName="overscroll-contain px-1.5 pb-1.5"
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
              <div role="status" className="flex h-12 shrink-0 items-center justify-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />
                {installed ? t("正在准备字体预览…") : t("加载中…")}
              </div>
            ) : failed || !matches.length || !system.options.length ? (
              <div role="status" className="shrink-0 px-3 py-4 text-center text-xs text-muted-foreground">
                {failed ? (
                  <>
                    {t("无法读取系统字体。")}
                    <button type="button" className="ml-2 underline" onClick={retry}>
                      {t("重试")}
                    </button>
                  </>
                ) : !matches.length ? t("没有匹配的字体") : t("暂无可用的系统字体")}
              </div>
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
