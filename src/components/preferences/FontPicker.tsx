import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Popover } from "radix-ui";

import { ScrollArea } from "@/components/ui/scroll-area";
import { useFonts } from "@/hooks/useFonts";
import { useVirtualRows } from "@/hooks/useVirtualRows";
import {
  filterFontOptions,
  fontIndexById,
  fontIndexIsMounted,
  nextActiveIndex,
  prepareSystemFontOptions,
  scrollTopToReveal,
  type FontPickerOption,
} from "@/lib/fontPickerModel";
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

const FONT_ROW_HEIGHT = 36;
const FONT_OVERSCAN = 4;
const FONT_INITIAL_ROWS = 12;

function FontOptionRow({
  option,
  globalIndex,
  totalMatches,
  listId,
  role,
  selected,
  active,
  showSamples,
  onHover,
  onChoose,
}: {
  option: FontPickerOption;
  globalIndex: number;
  totalMatches: number;
  listId: string;
  role: FontRole;
  selected: boolean;
  active: boolean;
  showSamples: boolean;
  onHover: (index: number) => void;
  onChoose: (id: string) => void;
}) {
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-posinset={globalIndex + 1}
      aria-setsize={totalMatches}
      id={`${listId}-${globalIndex}`}
      data-active={active}
      onClick={() => onChoose(option.id)}
      onMouseMove={() => onHover(globalIndex)}
      className="font-option flex h-9 cursor-pointer items-center gap-2 rounded-lg px-2 text-[13px] data-[active=true]:bg-accent"
    >
      <span className="truncate">{option.name}</span>
      {option.alias && (
        <span className="truncate text-[11px] text-muted-foreground">{option.alias}</span>
      )}
      <span className="ml-auto w-4 shrink-0">
        {selected && <Check className="size-3.5" />}
      </span>
      <span
        aria-hidden
        className="inline-flex w-10 shrink-0 items-center text-base"
        style={showSamples ? { fontFamily: fontFamily(role, option.id) } : undefined}
      >
        {showSamples ? (role === "mono" ? "Il01" : "Aa云") : null}
      </span>
    </div>
  );
}

function SystemFontOptions({
  options,
  builtinCount,
  totalMatches,
  listId,
  role,
  value,
  activeIndex,
  showSamples,
  listRef,
  onHover,
  onChoose,
  onWindowChange,
}: {
  options: FontPickerOption[];
  builtinCount: number;
  totalMatches: number;
  listId: string;
  role: FontRole;
  value: string;
  activeIndex: number;
  showSamples: boolean;
  listRef: RefObject<HTMLDivElement | null>;
  onHover: (index: number) => void;
  onChoose: (id: string) => void;
  onWindowChange: (start: number, end: number) => void;
}) {
  const virtual = useVirtualRows<HTMLDivElement>({
    count: options.length,
    rowHeight: FONT_ROW_HEIGHT,
    overscan: FONT_OVERSCAN,
    initialCount: FONT_INITIAL_ROWS,
    deferInitialMeasure: true,
  });

  const setContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      virtual.ref.current = node;
      listRef.current = node;
    },
    [listRef, virtual.ref],
  );

  useEffect(() => {
    onWindowChange(virtual.start, virtual.end);
  }, [onWindowChange, virtual.end, virtual.start]);

  return (
    <div
      ref={setContainerRef}
      style={{
        paddingTop: virtual.paddingTop,
        paddingBottom: virtual.paddingBottom,
      }}
    >
      {options.slice(virtual.start, virtual.end).map((option, offset) => {
        const localIndex = virtual.start + offset;
        const globalIndex = builtinCount + localIndex;
        return (
          <FontOptionRow
            key={option.id}
            option={option}
            globalIndex={globalIndex}
            totalMatches={totalMatches}
            listId={listId}
            role={role}
            selected={value === option.id}
            active={globalIndex === activeIndex}
            showSamples={showSamples}
            onHover={onHover}
            onChoose={onChoose}
          />
        );
      })}
    </div>
  );
}

export function FontPicker({ role }: { role: FontRole }) {
  const { fonts, setFonts } = useFonts();
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [systemFonts, setSystemFonts] = useState<SystemFont[]>(
    () => peekSystemFonts() ?? [],
  );
  const [status, setStatus] = useState<"loading" | "ready" | "failed">(
    () => (peekSystemFonts() ? "ready" : "loading"),
  );
  const [retry, setRetry] = useState(0);
  const [virtualRange, setVirtualRange] = useState({ start: 0, end: 0 });
  const listId = useId();
  const viewportRef = useRef<HTMLDivElement>(null);
  const systemListRef = useRef<HTMLDivElement>(null);
  const pendingRevealRef = useRef(false);
  const interactedRef = useRef(false);
  const deferSamplesRef = useRef(false);
  const sampleSettleTimerRef = useRef<number | null>(null);
  const [deferSamples, setDeferSamples] = useState(false);
  const label = t(role === "ui" ? "界面字体" : "等宽字体");
  const value = fonts[role];

  useEffect(() => {
    // Warm the shared list as soon as the settings card mounts, so the first
    // open does not wait for the native CoreText scan.
    let cancelled = false;
    const cached = peekSystemFonts();
    if (cached) {
      setSystemFonts(cached);
      setStatus("ready");
      return;
    }
    void loadSystemFonts()
      .then((items) => {
        if (cancelled) return;
        setSystemFonts(items);
        setStatus("ready");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const cached = peekSystemFonts();
    if (cached) {
      setSystemFonts(cached);
      setStatus("ready");
      return () => {
        cancelled = true;
      };
    }
    setStatus("loading");
    void loadSystemFonts()
      .then((items) => {
        if (cancelled) return;
        setSystemFonts(items);
        setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [open, retry]);

  const builtinOptions = useMemo<FontPickerOption[]>(() => {
    const table = role === "ui" ? UI_FONTS : MONO_FONTS;
    return Object.entries(table).map(([id, option]) => {
      const name = t(option.name);
      return { id, name, alias: "", searchText: name.toLowerCase() };
    });
  }, [role, t]);

  const systemOptions = useMemo(
    () => prepareSystemFontOptions(systemFonts, role, locale),
    [locale, role, systemFonts],
  );
  const builtinMatches = useMemo(
    () => filterFontOptions(builtinOptions, query),
    [builtinOptions, query],
  );
  const systemMatches = useMemo(
    () => filterFontOptions(systemOptions.options, query),
    [query, systemOptions],
  );
  const totalMatches = builtinMatches.length + systemMatches.length;
  const allIndex = useMemo(
    () => fontIndexById(builtinOptions, systemOptions.options),
    [builtinOptions, systemOptions],
  );
  const currentIndex = allIndex.get(value);
  const current =
    currentIndex === undefined
      ? undefined
      : currentIndex < builtinOptions.length
        ? builtinOptions[currentIndex]
        : systemOptions.options[currentIndex - builtinOptions.length];
  const activeIndex =
    totalMatches === 0 ? -1 : Math.min(Math.max(0, active), totalMatches - 1);

  const optionAtIndex = useCallback(
    (index: number): FontPickerOption | undefined =>
      index < builtinMatches.length
        ? builtinMatches[index]
        : systemMatches[index - builtinMatches.length],
    [builtinMatches, systemMatches],
  );

  const scrollIndexToView = useCallback(
    (index: number) => {
      const viewport = viewportRef.current;
      if (!viewport || index < 0 || index >= totalMatches) return;
      let itemTop: number;
      if (index < builtinMatches.length) {
        // Built-in rows are only a handful and always mounted; the focused
        // virtual system row is located numerically below.
        const element = document.getElementById(`${listId}-${index}`);
        if (!element) return;
        const rect = element.getBoundingClientRect();
        itemTop = rect.top - viewport.getBoundingClientRect().top + viewport.scrollTop;
      } else {
        const list = systemListRef.current;
        if (!list) return;
        const listTop =
          list.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top +
          viewport.scrollTop;
        itemTop = listTop + (index - builtinMatches.length) * FONT_ROW_HEIGHT;
      }
      const nextScrollTop = scrollTopToReveal({
        itemTop,
        rowHeight: FONT_ROW_HEIGHT,
        scrollTop: viewport.scrollTop,
        viewportHeight: viewport.clientHeight,
      });
      if (nextScrollTop !== null) viewport.scrollTop = nextScrollTop;
    },
    [builtinMatches.length, listId, totalMatches],
  );

  const selectedMatchIndex = (): number => {
    const index = allIndex.get(value);
    return index === undefined ? 0 : index;
  };

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      pendingRevealRef.current = false;
      interactedRef.current = false;
      return;
    }
    setQuery("");
    setActive(selectedMatchIndex());
    setVirtualRange({ start: 0, end: 0 });
    pendingRevealRef.current = true;
    interactedRef.current = false;
  }

  useEffect(() => {
    if (!open || !pendingRevealRef.current) return;
    if (interactedRef.current) {
      pendingRevealRef.current = false;
      return;
    }
    const selectedIndex = allIndex.get(value);
    if (selectedIndex === undefined) {
      if (status !== "loading") pendingRevealRef.current = false;
      return;
    }
    // Radix portals the popover content after the open render. Keep the
    // pending reveal until the real ScrollArea and the virtual container have
    // committed their refs; the window-state update below re-runs this effect.
    if (!viewportRef.current) return;
    if (selectedIndex >= builtinMatches.length && !systemListRef.current) return;
    // Radix also settles the available-height CSS variable one frame after
    // mounting the portal. Wait for that layout before measuring the target
    // row; otherwise a temporarily tall viewport thinks everything is visible.
    const frame = window.requestAnimationFrame(() => {
      if (!pendingRevealRef.current || interactedRef.current || !open) return;
      const index = allIndex.get(value);
      if (index === undefined || !viewportRef.current) return;
      if (index >= builtinMatches.length && !systemListRef.current) return;
      pendingRevealRef.current = false;
      setActive(index);
      scrollIndexToView(index);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    allIndex,
    builtinMatches.length,
    open,
    scrollIndexToView,
    status,
    value,
    virtualRange.end,
    virtualRange.start,
  ]);

  const handleHover = useCallback((index: number) => {
    interactedRef.current = true;
    pendingRevealRef.current = false;
    setActive(index);
  }, []);

  const handleWindowChange = useCallback((start: number, end: number) => {
    setVirtualRange((current) =>
      current.start === start && current.end === end ? current : { start, end },
    );
  }, []);

  const handleViewportScroll = useCallback(() => {
    if (pendingRevealRef.current) {
      interactedRef.current = true;
      pendingRevealRef.current = false;
    }
    if (!deferSamplesRef.current) {
      deferSamplesRef.current = true;
      setDeferSamples(true);
    }
    if (sampleSettleTimerRef.current !== null) {
      window.clearTimeout(sampleSettleTimerRef.current);
    }
    sampleSettleTimerRef.current = window.setTimeout(() => {
      sampleSettleTimerRef.current = null;
      deferSamplesRef.current = false;
      setDeferSamples(false);
    }, 120);
  }, []);

  useEffect(() => {
    return () => {
      if (sampleSettleTimerRef.current !== null) {
        window.clearTimeout(sampleSettleTimerRef.current);
      }
    };
  }, []);

  function changeQuery(next: string) {
    setQuery(next);
    setActive(0);
    setVirtualRange({ start: 0, end: 0 });
    interactedRef.current = true;
    pendingRevealRef.current = false;
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }

  function choose(id: string) {
    setFonts({ ...fonts, [role]: id });
    pendingRevealRef.current = false;
    interactedRef.current = false;
    setOpen(false);
  }

  const activeMounted =
    activeIndex >= 0 &&
    fontIndexIsMounted({
      index: activeIndex,
      total: totalMatches,
      builtinCount: builtinMatches.length,
      windowStart: virtualRange.start,
      windowEnd: virtualRange.end,
    });
  const activeDescendant = activeMounted ? `${listId}-${activeIndex}` : undefined;

  return (
    <div className="min-w-0 space-y-2">
      <p className="text-[13.5px] font-medium">{label}</p>
      <Popover.Root
        open={open}
        onOpenChange={handleOpenChange}
      >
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
                aria-activedescendant={activeDescendant}
                placeholder={t("搜索字体")}
                className="h-10 min-w-0 flex-1 bg-transparent text-[13px] outline-none"
                value={query}
                onChange={(event) => changeQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                    return;
                  }
                  if (!totalMatches) return;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const next = nextActiveIndex(
                      activeIndex,
                      event.key === "ArrowDown" ? 1 : -1,
                      totalMatches,
                    );
                    interactedRef.current = true;
                    pendingRevealRef.current = false;
                    setActive(next);
                    scrollIndexToView(next);
                  } else if (event.key === "Enter") {
                    event.preventDefault();
                    const selected = optionAtIndex(activeIndex);
                    if (selected) choose(selected.id);
                  }
                }}
              />
            </div>
            <ScrollArea
              variant="menu"
              className="min-h-0 flex-1"
              viewportRef={viewportRef}
              viewportClassName="overscroll-contain p-1"
              viewportProps={{
                id: listId,
                role: "listbox",
                "aria-label": label,
                onScroll: handleViewportScroll,
              }}
            >
              {builtinMatches.length > 0 && (
                <>
                  <p
                    role="presentation"
                    className="px-2 pt-2 pb-1 text-[11px] text-muted-foreground"
                  >
                    {t("内置字体")}
                  </p>
                  {builtinMatches.map((option, index) => (
                    <FontOptionRow
                      key={option.id}
                      option={option}
                      globalIndex={index}
                      totalMatches={totalMatches}
                      listId={listId}
                      role={role}
                        selected={value === option.id}
                        active={index === activeIndex}
                        showSamples={!deferSamples}
                        onHover={handleHover}
                      onChoose={choose}
                    />
                  ))}
                </>
              )}
              {systemMatches.length > 0 && (
                <>
                  <p
                    role="presentation"
                    className="px-2 pt-2 pb-1 text-[11px] text-muted-foreground"
                  >
                    {t("系统字体")}
                  </p>
                  <SystemFontOptions
                    key={query}
                    options={systemMatches}
                    builtinCount={builtinMatches.length}
                    totalMatches={totalMatches}
                    listId={listId}
                    role={role}
                    value={value}
                    activeIndex={activeIndex}
                    showSamples={!deferSamples}
                    listRef={systemListRef}
                    onHover={handleHover}
                    onChoose={choose}
                    onWindowChange={handleWindowChange}
                  />
                </>
              )}
            </ScrollArea>
            {status !== "ready" || !totalMatches || !systemOptions.options.length ? (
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
                ) : !systemOptions.options.length ? t("暂无可用的系统字体") : t("没有匹配的字体")}
              </div>
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
