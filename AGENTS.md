# LinkR2 Workspace Rules

These rules apply to all UI, desktop shell, and styling changes in this repository.

## Tooltips & Native `title` Attributes

- **Do not use native HTML `title="..."` attributes** for hover tooltips on buttons, icons, links, or text labels (OS-default yellow/white tooltip popups clash with the app UI).
- Always provide accessible names with `aria-label` on icon-only controls.
- Use `@/components/ui/tooltip` (`<Tooltip>`, `<TooltipTrigger asChild>`, `<TooltipContent>`) only when a visual hover hint or keyboard shortcut is genuinely useful. Keep `<TooltipContent>` above dialogs (`z-[60]`).

## Unified Frosted-Glass Shell & macOS Traffic-Light Alignment

- Every full-window screen or overlay (main workspace, gate/onboarding, full-window previewers) must sit inside `.app-shell` (`md:p-2.5`, 10px outer bezel) wrapping a floating `.glass-stage` (`md:rounded-2xl`) sheet, with an `h-12` (`48px`) `bg-transparent border-b border-border/60` header bar (`data-window-drag`).
- Full-window overlays rendered over an already-mounted workspace (such as full-window previewers inside `Dialog bare`) must **not** render a second `.app-shell` wrapper; instead, position the floating `.glass-stage` (`md:rounded-2xl`) at `inset-0 md:inset-2.5` with a transparent overlay so the underlying `.app-shell` bezel stays single and authentic. Full-window image previews (`ImageViewer`) portal directly inside `main.app-main` via `StagePreviewContext` (synchronized sidebar collapse + Hero FLIP transition) instead of mounting a second `.app-shell` or `.glass-stage`.
- This exact `10px + 1px border + h-12` geometry aligns vertically 1:1 with `src-tauri/tauri.conf.json`'s `trafficLightPosition: { x: 32, y: 37 }`. Do not invent a full-bleed `y=0` `h-16` title bar.
- In Tauri desktop mode, when no sidebar occupies the left column, clear the native macOS traffic lights with `padding-left: calc(var(--traffic-lights-width, 60px) + 42px)` under `html[data-tauri]`, matching `AppHeader`'s collapsed full-bleed rule.
- Reuse LinkR2's established chrome primitives instead of introducing parallel visual styles:
  - Header title/breadcrumb/actions: `.glass-pill` (`h-8` / `size-8 rounded-lg`), active toggle state tinted with `text-[var(--brand)]`.
  - Footer bars: `h-12 border-t border-border/60 bg-transparent`.
  - Side inspectors: `border-l border-border/60 bg-transparent`, reusing `GLASS_INSET`, `PRIMARY_ACTION_BTN`, `DOCK_BAR_CLASS`, `DOCK_ITEM_CLASS`, and typographic `InfoRow` from `@/components/inspector/inspectorShared` (no nested boxed metadata cards).
  - Keyboard shortcut hints: `rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10`.

## Light + Dark Theme Parity

- Never hardcode dark-only surfaces or force `colorScheme: "dark"` on application views or media viewers.
- Build on semantic CSS tokens (`text-foreground`, `text-muted-foreground`, `border-border/*`, `bg-card`, etc.) and `.glass-*` / `.btn-toolbar-*` classes so both light frosted-glass mode and dark obsidian mode stay cohesive.

## Typography

- Default UI font: `SF Pro` (`sf-pro`) via macOS system aliases, with system fallbacks.
- Default monospace font: system monospace (`system`), using the native macOS stack.
- Keep self-hosted IBM Plex fonts available as optional presets.
- Keep font presets, defaults, and sanitization in sync across:
  - `src/lib/fonts.ts`, `src/styles.css`, `index.html`
  - `src-tauri/src/vault.rs`
  - `extension/lib/fonts.js`, `extension/manifest.json`, `extension/popup/popup.css`, `extension/content/content.js`
