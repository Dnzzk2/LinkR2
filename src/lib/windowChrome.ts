/**
 * Desktop window chrome: dragging and an animated double-click zoom.
 *
 * Tauri's built-in drag region is replaced by `data-window-drag` so we can
 * drive the zoom ourselves: AppKit's native zoom animates a snapshot and the
 * webview only reflows at the end, while resizing the window frame per frame
 * makes the content follow along.
 */

type Internals = {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
};

type Size = { width: number; height: number };
type Point = { x: number; y: number };
type Monitor = {
  size: Size;
  position: Point;
  scaleFactor: number;
  workArea?: { position: Point; size: Size };
};

const DRAG_SELECTOR = "[data-window-drag]";
const CONTROL_SELECTOR =
  "button, a, input, select, textarea, [role='button'], [role='combobox'], [role='tab']";
/** Matches the initial window in tauri.conf.json, in logical pixels. */
const DEFAULT_SIZE = { width: 1280, height: 860 } as const;
const MIN_SIZE = { width: 1080, height: 680 } as const;
/** Long enough to read as a resize, short enough to stay out of the way. */
const ZOOM_DURATION_MS = 380;

/** Evaluated lazily: main.tsx sets the data attribute after this module loads. */
export function isDesktopShell(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.tauri === "true";
}

function internals(): Internals | undefined {
  return (window as unknown as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__;
}

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  const tauri = internals();
  if (!tauri) throw new Error("desktop shell only");
  return (await tauri.invoke(`plugin:window|${command}`, { label: "main", ...args })) as T;
}

type Rect = { x: number; y: number; width: number; height: number };

let restoreRect: Rect | null = null;
let zoomed = false;
let animating = false;

function easeOut(t: number) {
  return 1 - (1 - t) ** 3;
}

/** Full-size means "within a title-bar's worth of the work area". */
function isAtWorkArea(current: Rect, work: Rect): boolean {
  return (
    current.width >= work.width - 32 &&
    current.height >= work.height - 32 &&
    Math.abs(current.x - work.x) <= 16 &&
    Math.abs(current.y - work.y) <= 16
  );
}


/** The initial window size, centered in the monitor's usable area. */
function centeredDefaultRect(work: { position: Point; size: Size }, scaleFactor: number): Rect {
  const width = Math.min(
    work.size.width,
    Math.max(MIN_SIZE.width, DEFAULT_SIZE.width) * scaleFactor,
  );
  const height = Math.min(
    work.size.height,
    Math.max(MIN_SIZE.height, DEFAULT_SIZE.height) * scaleFactor,
  );
  return {
    x: Math.round(work.position.x + (work.size.width - width) / 2),
    y: Math.round(work.position.y + (work.size.height - height) / 2),
    width: Math.round(width),
    height: Math.round(height),
  };
}

async function animateTo(target: Rect) {
  const [inner, outer, position] = await Promise.all([
    call<Size>("inner_size"),
    call<Size>("outer_size"),
    call<Point>("outer_position"),
  ]);
  const frameWidth = outer.width - inner.width;
  const frameHeight = outer.height - inner.height;
  const from: Rect = {
    x: position.x,
    y: position.y,
    width: outer.width,
    height: outer.height,
  };

  animating = true;
  const startedAt = performance.now();
  try {
    for (;;) {
      const elapsed = performance.now() - startedAt;
      const progress = Math.min(1, elapsed / ZOOM_DURATION_MS);
      const t = easeOut(progress);
      const width = Math.round(from.width + (target.width - from.width) * t);
      const height = Math.round(from.height + (target.height - from.height) * t);
      const x = Math.round(from.x + (target.x - from.x) * t);
      const y = Math.round(from.y + (target.y - from.y) * t);
      await Promise.all([
        call("set_size", {
          value: { Physical: { width: width - frameWidth, height: height - frameHeight } },
        }),
        call("set_position", { value: { Physical: { x, y } } }),
      ]);
      if (progress >= 1) break;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  } finally {
    animating = false;
  }
}

/** Double-click behaviour on the window's drag areas. */
export async function toggleZoomAnimated() {
  if (!isDesktopShell() || animating) return;
  try {
    const monitor = await call<Monitor | null>("current_monitor");
    const work = monitor?.workArea;
    if (!work) return;

    const [outer, position] = await Promise.all([
      call<Size>("outer_size"),
      call<Point>("outer_position"),
    ]);
    const current: Rect = {
      x: position.x,
      y: position.y,
      width: outer.width,
      height: outer.height,
    };
    const fullscreen: Rect = {
      x: work.position.x,
      y: work.position.y,
      width: work.size.width,
      height: work.size.height,
    };

    if (!zoomed) {
      // A window opened (or restored) full-size is already at the zoom target,
      // so a double-click would otherwise do nothing. Shrink it to the saved
      // normal rect, or the default centred size when there is none.
      if (isAtWorkArea(current, fullscreen)) {
        const target =
          restoreRect && !isAtWorkArea(restoreRect, fullscreen)
            ? restoreRect
            : centeredDefaultRect(work, monitor?.scaleFactor ?? 1);
        await animateTo(target);
        zoomed = false;
        return;
      }

      restoreRect = current;
      await animateTo(fullscreen);
      zoomed = true;
    } else {
      const target =
        restoreRect && !isAtWorkArea(restoreRect, fullscreen)
          ? restoreRect
          : centeredDefaultRect(work, monitor?.scaleFactor ?? 1);
      await animateTo(target);
      zoomed = false;
    }
  } catch {
    // Fall back to the native behaviour if the window API is unavailable.
    void call("toggle_maximize", { label: "main" }).catch(() => undefined);
  }
}

/** Starts a window drag, unless the pointer is over a control or a dblclick. */
function startDrag(event: MouseEvent) {
  if (event.button !== 0 || event.detail === 2) return;
  const target = event.target as Element | null;
  const region = target?.closest?.(DRAG_SELECTOR);
  if (!region) return;
  const control = target?.closest?.(CONTROL_SELECTOR);
  if (control && region.contains(control)) return;
  void call("start_dragging").catch(() => undefined);
}

function handleDoubleClick(event: MouseEvent) {
  const region = (event.target as Element | null)?.closest?.(DRAG_SELECTOR);
  if (!region) return;
  void toggleZoomAnimated();
}

let installed = false;

export function installWindowChrome() {
  if (!isDesktopShell() || installed) return;
  installed = true;
  document.addEventListener("mousedown", startDrag, true);
  document.addEventListener("dblclick", handleDoubleClick, true);
  // A manual resize means the saved zoom rect no longer applies.
  window.addEventListener("resize", () => {
    if (!animating) zoomed = false;
  });
}
