(async () => {
  if (window.top !== window) return;

  // On paused sites, leave the DOM and page listeners untouched.
  const bootstrap = Symbol();
  globalThis.__linkr2Bootstrap = bootstrap;
  let initialState;
  try {
    initialState = await chrome.runtime.sendMessage({ type: "GET_CAPTURE_STATE" });
  } catch {
    return;
  }
  if (globalThis.__linkr2Bootstrap !== bootstrap || !initialState || initialState.disabled) return;

  // Tear down any previous instance in the same world AND supersede any orphaned
  // isolated world left behind after reloading the unpacked extension.
  if (typeof globalThis.__linkr2Teardown === "function") {
    try {
      globalThis.__linkr2Teardown();
    } catch {
      // Ignore stale teardown errors.
    }
  }
  const INSTANCE_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  document.documentElement.dataset.linkr2Instance = INSTANCE_ID;
  for (const stale of document.querySelectorAll(
    "#linkr2-capture-root, [data-linkr2-bar-btn]",
  )) {
    stale.remove();
  }
  document.dispatchEvent(new Event("linkr2:supersede"));

  const life = new AbortController();
  const sig = life.signal;
  let tornDown = false;

  const MIN_SIZE = 96;
  const REDUCED_MOTION_QUERY = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  );

  // The content script runs without module imports. Keep these in sync with lib/fonts.js.
  const DEFAULT_UI_FONT =
    '-apple-system, BlinkMacSystemFont, "SF Pro", "SF Pro Text", "SF Pro Display", system-ui, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  const SYSTEM_UI_FONT =
    '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  const PLEX_UI_FONT = `"LinkR2 IBM Plex Sans", "LinkR2 UI SC", ${SYSTEM_UI_FONT}`;
  const DEFAULT_MONO_FONT =
    'ui-monospace, "SF Mono", Menlo, Monaco, Consolas, "PingFang SC", monospace';
  const PLEX_MONO_FONT = `"LinkR2 IBM Plex Mono", ${DEFAULT_MONO_FONT}`;

  // Styling mirrors LinkR2's desktop Toast Island & Tray dropzone tokens
  // (src/styles.css: --ease-out-strong, --ease-spring, --tray-upload-ink/tint).
  const STYLE = `
    @font-face {
      font-family: "LinkR2 IBM Plex Sans";
      src: url("${chrome.runtime.getURL("assets/fonts/ibm-plex-sans-latin-wght-normal.woff2")}") format("woff2");
      font-weight: 100 700;
      font-style: normal;
      font-display: swap;
      unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
    }
    @font-face {
      /* UI-only subset of IBM Plex Sans SC; other glyphs fall back to system CJK. */
      font-family: "LinkR2 UI SC";
      src: url("${chrome.runtime.getURL("assets/fonts/linkr2-ui-sc-400.woff2")}") format("woff2");
      font-weight: 400;
      font-style: normal;
      font-display: swap;
      line-gap-override: 0%;
    }
    @font-face {
      font-family: "LinkR2 UI SC";
      src: url("${chrome.runtime.getURL("assets/fonts/linkr2-ui-sc-500.woff2")}") format("woff2");
      font-weight: 500;
      font-style: normal;
      font-display: swap;
      line-gap-override: 0%;
    }
    @font-face {
      font-family: "LinkR2 UI SC";
      src: url("${chrome.runtime.getURL("assets/fonts/linkr2-ui-sc-600.woff2")}") format("woff2");
      font-weight: 600;
      font-style: normal;
      font-display: swap;
      line-gap-override: 0%;
    }
    @font-face {
      font-family: "LinkR2 IBM Plex Mono";
      src: url("${chrome.runtime.getURL("assets/fonts/ibm-plex-mono-latin-400-normal.woff2")}") format("woff2");
      font-weight: 400;
      font-style: normal;
      font-display: swap;
      unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
    }
    @font-face {
      font-family: "LinkR2 IBM Plex Mono";
      src: url("${chrome.runtime.getURL("assets/fonts/ibm-plex-mono-latin-500-normal.woff2")}") format("woff2");
      font-weight: 500;
      font-style: normal;
      font-display: swap;
      unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
    }
    :host {
      all: initial;
      --l2-ease: cubic-bezier(0.22, 1, 0.36, 1);
      --l2-spring: linear(0, 0.32, 0.78, 1.04, 1.09, 1.06, 1.02, 1, 0.99, 0.99, 1);
      --l2-font: var(--l2-sync-ui-font, ${DEFAULT_UI_FONT});
      --l2-mono: var(--l2-sync-mono-font, ${DEFAULT_MONO_FONT});
      --l2-ink: #16181d;
      --l2-muted: #646b78;
      --l2-tray-ink: #185ab7;
      --l2-tray-tint: rgba(36, 119, 230, 0.08);
      --l2-tray-tint-active: rgba(36, 119, 230, 0.16);
      --l2-tray-border: rgba(24, 90, 183, 0.28);
      --l2-tray-glow: rgba(37, 124, 245, 0.18);
      --l2-local-ink: #0f766e;
      --l2-r2-ring: #257cf5;
      --l2-island-bg: rgba(10, 10, 13, 0.95);
      --l2-island-text: #f5f5f7;
      --l2-island-muted: rgba(235, 235, 245, 0.58);
      --l2-island-line: rgba(255, 255, 255, 0.12);
      --l2-island-highlight: rgba(255, 255, 255, 0.08);
      --l2-island-chip: rgba(255, 255, 255, 0.07);
      --l2-island-chip-hover: rgba(255, 255, 255, 0.15);
      --l2-island-accent: #0a84ff;
      --l2-island-success: #30d158;
      --l2-island-danger: #ff453a;
      --l2-icon-optical-y: 0em;
      --l2-pill-pad-t: 0em;
      --l2-pill-pad-b: 0em;
    }

    /* Crisp macOS/Figma concentric focus frame shown ONLY while holding Option/Alt */
    .l2-reticle {
      position: fixed;
      left: -9999px;
      top: -9999px;
      width: 0;
      height: 0;
      z-index: 2147483646;
      box-sizing: border-box;
      pointer-events: none;
      border: 2px solid var(--l2-r2-ring);
      border-radius: 6px;
      background: rgba(37, 124, 245, 0.035);
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.48),
        0 1px 4px rgba(15, 23, 42, 0.1);
      opacity: 0;
      visibility: hidden;
      scale: 0.985;
      transition:
        opacity 120ms ease,
        visibility 120ms ease,
        border-color 140ms ease,
        background-color 140ms ease;
    }
    @media (prefers-reduced-motion: no-preference) {
      .l2-reticle {
        transition:
          opacity 120ms ease,
          visibility 120ms ease,
          scale 200ms var(--l2-spring),
          left 190ms var(--l2-ease),
          top 190ms var(--l2-ease),
          width 190ms var(--l2-ease),
          height 190ms var(--l2-ease),
          border-radius 190ms var(--l2-ease),
          border-color 140ms ease,
          background-color 140ms ease;
      }
      .l2-reticle[data-snap="true"] {
        transition:
          opacity 120ms ease,
          visibility 120ms ease,
          scale 200ms var(--l2-spring),
          border-color 140ms ease,
          background-color 140ms ease;
      }
    }
    .l2-reticle[data-kind="local"] {
      border-color: var(--l2-local-ink);
      background: rgba(15, 118, 110, 0.04);
    }
    .l2-reticle[data-show="true"] {
      opacity: 1;
      visibility: visible;
      scale: 1;
    }

    /* Compact frosted cursor capsule shown alongside focus frame while holding Option/Alt */
    .l2-cursor-tag {
      position: fixed;
      left: 0;
      top: 0;
      z-index: 2147483647;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 24px;
      max-width: 210px;
      padding: var(--l2-pill-pad-t) 9px var(--l2-pill-pad-b) 5px;
      border-radius: 999px;
      pointer-events: none;
      user-select: none;
      color: var(--l2-island-text);
      background: var(--l2-island-bg);
      box-shadow:
        0 8px 24px rgba(0, 0, 0, 0.26),
        inset 0 0 0 0.5px var(--l2-island-line),
        inset 0 1px 0 var(--l2-island-highlight);
      backdrop-filter: blur(22px) saturate(180%);
      -webkit-backdrop-filter: blur(22px) saturate(180%);
      font: 590 11px/1 var(--l2-font);
      letter-spacing: -0.012em;
      -webkit-font-smoothing: antialiased;
      white-space: nowrap;
      opacity: 0;
      visibility: hidden;
      scale: 0.92;
      transform-origin: left top;
      will-change: transform, opacity;
      transition:
        opacity 110ms ease,
        visibility 110ms ease;
    }
    @media (prefers-reduced-motion: no-preference) {
      .l2-cursor-tag {
        transition:
          opacity 110ms ease,
          visibility 110ms ease,
          scale 190ms var(--l2-spring);
      }
    }
    .l2-cursor-tag[data-show="true"] {
      opacity: 1;
      visibility: visible;
      scale: 1;
    }
    .l2-tag-logo {
      display: block;
      width: 14px;
      height: 14px;
      flex: none;
      border-radius: 3.5px;
      translate: 0 var(--l2-icon-optical-y);
    }
    .l2-tag-action {
      flex: none;
      font-weight: 600;
    }
    .l2-tag-sep {
      flex: none;
      color: var(--l2-island-muted);
      opacity: 0.65;
    }
    .l2-tag-dest {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      font-weight: 600;
      color: #64a8ff;
    }
    .l2-cursor-tag[data-kind="local"] .l2-tag-dest {
      color: var(--l2-island-success);
    }

    /* Crisp glass shutter glint & right-click ripple on Option + Right-Click capture */
    .l2-glint {
      position: fixed;
      z-index: 2147483647;
      pointer-events: none;
      overflow: hidden;
      box-sizing: border-box;
      border: 1.5px solid var(--l2-r2-ring);
      will-change: opacity;
    }
    .l2-glint[data-kind="local"] {
      border-color: var(--l2-local-ink);
    }
    .l2-glint-beam {
      position: absolute;
      inset: -10% -65%;
      background: linear-gradient(
        108deg,
        transparent 34%,
        rgba(255, 255, 255, 0.56) 50%,
        transparent 66%
      );
      will-change: transform, opacity;
    }
    .l2-ripple {
      position: fixed;
      z-index: 2147483647;
      width: 12px;
      height: 12px;
      margin-left: -6px;
      margin-top: -6px;
      border-radius: 999px;
      border: 1.5px solid var(--l2-r2-ring);
      pointer-events: none;
      will-change: transform, opacity;
    }
    .l2-ripple[data-kind="local"] {
      border-color: var(--l2-local-ink);
    }

    /* Detached mini photo droplet that arcs from the image into LinkR2 Toast Island */
    .l2-fly {
      position: fixed;
      left: 0;
      top: 0;
      z-index: 2147483647;
      width: 28px;
      height: 28px;
      border-radius: 7px;
      object-fit: cover;
      pointer-events: none;
      border: 1.5px solid rgba(255, 255, 255, 0.92);
      box-shadow: 0 8px 20px rgba(15, 23, 42, 0.24);
      will-change: transform, opacity;
    }

    /* Unified Top Island: morphs cleanly between Drop Dock and Toast Island */
    .l2-toast {
      position: fixed;
      top: 16px;
      left: 50%;
      z-index: 2147483647;
      isolation: isolate;
      display: inline-flex;
      align-items: center;
      max-width: min(720px, calc(100vw - 28px));
      height: 40px;
      padding: var(--l2-pill-pad-t) 12px var(--l2-pill-pad-b) 10px;
      border: 0;
      border-radius: 999px;
      color: var(--l2-island-text);
      background: var(--l2-island-bg);
      box-shadow:
        0 12px 34px rgba(0, 0, 0, 0.28),
        0 1px 2px rgba(0, 0, 0, 0.18),
        inset 0 0 0 0.5px var(--l2-island-line),
        inset 0 1px 0 var(--l2-island-highlight);
      backdrop-filter: blur(24px) saturate(180%);
      -webkit-backdrop-filter: blur(24px) saturate(180%);
      font: 590 12.5px/1 var(--l2-font);
      letter-spacing: -0.015em;
      -webkit-font-smoothing: antialiased;
      user-select: none;
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      translate: -50% -18px;
      scale: 0.93;
      transform-origin: center top;
      transition:
        opacity 240ms ease,
        background-color 240ms ease,
        box-shadow 320ms ease,
        visibility 240ms ease;
    }
    @media (prefers-reduced-motion: no-preference) {
      .l2-toast {
        transition:
          opacity 240ms ease,
          translate 460ms var(--l2-ease),
          scale 540ms var(--l2-spring),
          background-color 240ms ease,
          box-shadow 320ms ease,
          visibility 240ms ease;
      }
    }
    .l2-toast[data-show="true"] {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      translate: -50% 0;
      scale: 1;
    }
    .l2-toast[data-mode="drop"] {
      top: 14px;
      height: auto;
      min-height: 0;
      max-width: min(800px, calc(100vw - 24px));
      padding: 6px;
      border-radius: 20px;
      background: rgba(24, 24, 27, 0.94);
      box-shadow:
        0 0 0 0.5px rgba(0, 0, 0, 0.5),
        inset 0 0 0 0.5px rgba(255, 255, 255, 0.09),
        inset 0 0.5px 0 rgba(255, 255, 255, 0.14),
        0 2px 6px rgba(0, 0, 0, 0.12),
        0 22px 50px -10px rgba(0, 0, 0, 0.45);
    }
    .l2-toast[data-mode="drop"]::before {
      content: "";
      position: absolute;
      inset: -12px -8px -6px -8px;
      z-index: -1;
      border-radius: 20px;
      pointer-events: auto;
    }
    .l2-toast[data-mode="drop"][data-armed="true"] {
      box-shadow:
        0 0 0 0.5px rgba(0, 0, 0, 0.5),
        inset 0 0 0 0.5px rgba(255, 255, 255, 0.14),
        inset 0 0.5px 0 rgba(255, 255, 255, 0.18),
        0 2px 6px rgba(0, 0, 0, 0.14),
        0 26px 56px -10px rgba(0, 0, 0, 0.5);
    }
    @media (prefers-reduced-motion: no-preference) {
      .l2-toast[data-show="true"][data-mode="drop"][data-armed="true"] {
        scale: 1.012;
      }
      .l2-toast.is-landed {
        animation: l2-island-land 420ms var(--l2-spring);
      }
      .l2-toast.is-caught::after {
        content: "";
        position: absolute;
        inset: -1px;
        border-radius: inherit;
        border: 1.5px solid rgba(255, 255, 255, 0.34);
        pointer-events: none;
        animation: l2-catch-ring 600ms var(--l2-ease) forwards;
      }
    }

    .l2-toast-view {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
    }
    .l2-toast.is-resizing {
      overflow: hidden;
    }
    .l2-toast.is-resizing .l2-toast-view {
      min-width: max-content;
    }
    .l2-toast.is-resizing .l2-toast-text {
      overflow: visible;
      text-overflow: clip;
    }
    .l2-toast-outgoing {
      position: absolute;
      inset: 0;
      z-index: 1;
      display: flex;
      align-items: center;
      box-sizing: border-box;
      padding: var(--l2-pill-pad-t) 12px var(--l2-pill-pad-b) 10px;
      pointer-events: none;
      white-space: nowrap;
    }
    .l2-toast-view[hidden],
    .l2-drop-view[hidden] {
      display: none;
    }

    .l2-toast-thumb {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      object-fit: cover;
      flex: none;
      border: 0.5px solid rgba(255, 255, 255, 0.16);
      background: rgba(255, 255, 255, 0.08);
      translate: 0 var(--l2-icon-optical-y);
    }
    .l2-toast-thumb[hidden] {
      display: none;
    }

    .l2-toast-icon {
      display: grid;
      place-items: center;
      width: 16px;
      height: 16px;
      flex: none;
      translate: 0 var(--l2-icon-optical-y);
    }
    .l2-toast-spin {
      width: 14px;
      height: 14px;
      border: 1.8px solid rgba(255, 255, 255, 0.22);
      border-top-color: var(--l2-island-text);
      border-radius: 50%;
      animation: l2-spin 720ms linear infinite;
    }
    @media (prefers-reduced-motion: reduce) {
      .l2-toast-spin {
        animation-duration: 2s;
      }
    }
    .l2-toast-svg {
      width: 16px;
      height: 16px;
      display: block;
    }
    .l2-toast[data-tone="ok"] .l2-toast-icon {
      color: var(--l2-island-success);
    }
    .l2-toast[data-tone="error"] .l2-toast-icon {
      color: var(--l2-island-danger);
    }

    .l2-toast-text {
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .l2-toast-copy {
      flex: none;
      height: 26px;
      padding: var(--l2-pill-pad-t) 10px var(--l2-pill-pad-b);
      margin-left: 2px;
      border: 0;
      border-radius: 999px;
      color: var(--l2-island-text);
      background: rgba(255, 255, 255, 0.16);
      font: 590 11.5px/1 var(--l2-font);
      cursor: pointer;
      transition:
        background-color 150ms ease,
        color 150ms ease,
        opacity 150ms ease;
    }
    .l2-toast-copy:hover {
      background: rgba(255, 255, 255, 0.24);
    }
    .l2-toast-copy[data-copied="true"] {
      color: #08130b;
      background: var(--l2-island-success);
    }
    .l2-toast-copy[hidden] {
      display: none;
    }

    /* Drop Island interior
       Concentric geometry: shell radius 20 = padding 6 + inner radius 14. */
    .l2-drop-view {
      --l2-drop-r: 14px;
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }

    .l2-drag-preview {
      position: relative;
      width: 38px;
      height: 38px;
      flex: none;
      pointer-events: none;
      rotate: -3deg;
      transition: rotate 300ms var(--l2-ease), scale 360ms var(--l2-spring);
    }
    @media (prefers-reduced-motion: no-preference) {
      .l2-toast[data-armed="true"] .l2-drag-preview {
        rotate: -6deg;
        scale: 1.04;
      }
    }
    .l2-drag-thumb {
      display: block;
      width: 38px;
      height: 38px;
      border-radius: var(--l2-drop-r);
      object-fit: cover;
      background: rgba(255, 255, 255, 0.08);
      box-shadow:
        0 6px 16px rgba(0, 0, 0, 0.36),
        inset 0 0 0 1px rgba(255, 255, 255, 0.18);
      outline: 1px solid rgba(255, 255, 255, 0.16);
      outline-offset: -1px;
    }
    .l2-drag-brand {
      position: absolute;
      right: -3px;
      bottom: -3px;
      width: 14px;
      height: 14px;
      border-radius: 4.5px;
      box-shadow:
        0 2px 6px rgba(0, 0, 0, 0.36),
        0 0 0 2px rgb(24, 24, 27);
    }

    .l2-drop-body {
      display: flex;
      flex: 1;
      align-items: center;
      min-width: 0;
    }

    /* Hover hint stays for screen readers; the lit tile already says where it goes. */
    .l2-drop-eyebrow {
      position: absolute;
      width: 1px;
      height: 1px;
      margin: -1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
    }

    .l2-drop-slots {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }

    .l2-drop-slot {
      position: relative;
      display: flex;
      flex: 0 1 auto;
      flex-direction: row;
      align-items: center;
      justify-content: flex-start;
      gap: 6px;
      box-sizing: border-box;
      min-width: 96px;
      max-width: 300px;
      height: 34px;
      padding: 0 9px;
      border-radius: var(--l2-drop-r);
      background: rgba(255, 255, 255, 0.06);
      box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.07);
      color: var(--l2-island-text);
      cursor: copy;
      transition:
        background-color 220ms ease,
        color 220ms ease,
        opacity 220ms ease,
        box-shadow 260ms ease;
    }
    .l2-drop-slot > * {
      pointer-events: none;
    }
    .l2-drop-slot[data-single="true"] {
      flex: none;
      flex-direction: row;
      align-items: center;
      justify-content: flex-start;
      gap: 9px;
      width: auto;
      min-width: 208px;
      max-width: 400px;
      height: 38px;
      padding: 0 11px;
    }
    @media (prefers-reduced-motion: no-preference) {
      .l2-drop-slot {
        transition:
          background-color 220ms ease,
          color 220ms ease,
          opacity 220ms ease,
          scale 340ms var(--l2-spring),
          box-shadow 260ms ease;
      }
      .l2-toast[data-show="true"][data-mode="drop"] .l2-drop-slot {
        animation: l2-slot-in 360ms var(--l2-ease) backwards;
        animation-delay: calc(var(--slot-i, 0) * 34ms);
      }
    }

    .l2-drop-slot-top {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      flex: none;
    }

    .l2-drop-slot-icon {
      display: grid;
      place-items: center;
      width: 20px;
      height: 20px;
      flex: none;
      border-radius: 6px;
      color: #4ea4ff;
      background: rgba(10, 132, 255, 0.18);
      transition:
        translate 220ms var(--l2-spring),
        background-color 150ms ease;
    }
    .l2-drop-slot-icon svg {
      width: 12px;
      height: 12px;
      display: block;
      stroke-width: 2.1;
    }
    .l2-drop-slot[data-single="true"] .l2-drop-slot-icon {
      width: 28px;
      height: 28px;
      border-radius: 9px;
    }
    .l2-drop-slot[data-single="true"] .l2-drop-slot-icon svg {
      width: 15px;
      height: 15px;
      stroke-width: 2;
    }

    .l2-drop-slot-text {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    .l2-drop-slot[data-single="true"] .l2-drop-slot-text {
      gap: 2px;
    }

    .l2-drop-slot-name {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font: 600 11.5px/13.5px var(--l2-font);
      letter-spacing: -0.01em;
    }
    .l2-drop-slot[data-single="true"] .l2-drop-slot-name {
      font-size: 12.5px;
      line-height: 15px;
    }

    .l2-drop-slot-sub {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--l2-island-muted);
      font: 500 9.5px/11.5px var(--l2-font);
      transition: color 150ms ease;
    }
    .l2-drop-slot[data-single="true"] .l2-drop-slot-sub {
      font-size: 10.5px;
      line-height: 12.5px;
    }

    .l2-drop-slot-dot {
      position: absolute;
      top: -2px;
      right: -2px;
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: rgba(255, 255, 255, 0.32);
    }

    .l2-drop-divider {
      align-self: center;
      width: 1px;
      flex: none;
      height: 18px;
      margin: 0 1px;
      background: rgba(255, 255, 255, 0.1);
    }

    .l2-drop-slot[data-kind="local"] .l2-drop-slot-icon {
      color: var(--l2-island-success);
      background: rgba(48, 209, 88, 0.16);
    }

    /* Hover: the target tile lights up, everything else steps back. */
    .l2-drop-slots[data-has-over="true"] .l2-drop-slot:not([data-over="true"]) {
      opacity: 0.42;
    }
    .l2-drop-slot[data-over="true"] {
      color: #111113;
      background: #f5f5f7;
      box-shadow: 0 8px 22px rgba(0, 0, 0, 0.34);
    }
    .l2-drop-slot[data-over="true"] .l2-drop-slot-sub {
      color: rgba(17, 17, 19, 0.55);
    }
    .l2-drop-slot[data-over="true"] .l2-drop-slot-dot {
      background: rgba(17, 17, 19, 0.28);
    }
    .l2-drop-slot[data-over="true"] .l2-drop-slot-icon {
      color: #0a72e8;
      background: rgba(10, 132, 255, 0.14);
    }
    .l2-drop-slot[data-kind="local"][data-over="true"] .l2-drop-slot-icon {
      color: #1a9a3e;
      background: rgba(48, 209, 88, 0.18);
    }
    @media (prefers-reduced-motion: no-preference) {
      .l2-drop-slots[data-has-over="true"] .l2-drop-slot:not([data-over="true"]) {
        scale: 0.97;
      }
      .l2-drop-slot[data-over="true"] {
        scale: 1.03;
      }
      .l2-drop-slot[data-over="true"] .l2-drop-slot-icon {
        translate: 0 -1px;
      }
    }

    /* Area screenshot overlay */
    .l2-shot-layer {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      cursor: crosshair;
      user-select: none;
      pointer-events: auto;
      background: rgba(10, 12, 18, 0.34);
      font-family: var(--l2-font);
    }
    .l2-shot-layer[hidden] {
      display: none;
    }
    .l2-shot-layer[data-has-rect="true"] {
      background: transparent;
    }

    .l2-shot-hint {
      position: fixed;
      top: 16px;
      left: 50%;
      translate: -50% 0;
      z-index: 3;
      display: inline-flex;
      align-items: center;
      gap: 10px;
      height: 38px;
      padding: var(--l2-pill-pad-t) 8px var(--l2-pill-pad-b) 14px;
      border-radius: 999px;
      color: var(--l2-ink);
      background: rgba(255, 255, 255, 0.94);
      box-shadow:
        0 10px 30px rgba(15, 23, 42, 0.18),
        0 0 0 0.5px rgba(15, 23, 42, 0.08);
      backdrop-filter: blur(20px) saturate(165%);
      -webkit-backdrop-filter: blur(20px) saturate(165%);
      font: 500 12px/1 var(--l2-font);
      cursor: default;
    }
    .l2-shot-hint-btn {
      height: 26px;
      padding: var(--l2-pill-pad-t) 10px var(--l2-pill-pad-b);
      border: 0;
      border-radius: 999px;
      background: var(--l2-tray-tint);
      color: var(--l2-tray-ink);
      font: 600 11.5px/1 var(--l2-font);
      cursor: pointer;
      transition: background-color 140ms ease;
    }
    .l2-shot-hint-btn:hover {
      background: var(--l2-tray-tint-active);
    }

    .l2-shot-box {
      position: fixed;
      z-index: 1;
      pointer-events: none;
      border: 1.5px solid rgba(255, 255, 255, 0.95);
      border-radius: 4px;
      box-shadow:
        0 0 0 9999px rgba(10, 12, 18, 0.44),
        0 0 0 1px rgba(37, 124, 245, 0.55);
    }
    .l2-shot-box[hidden] {
      display: none;
    }

    .l2-shot-size {
      position: absolute;
      left: 0;
      top: -26px;
      padding: 3px 7px;
      border-radius: 6px;
      background: rgba(22, 24, 29, 0.86);
      color: #ffffff;
      font: 500 11px/1.2 var(--l2-mono);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .l2-shot-bar {
      position: fixed;
      z-index: 4;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 6px;
      border-radius: 12px;
      color: var(--l2-ink);
      background: rgba(255, 255, 255, 0.95);
      box-shadow:
        0 10px 28px rgba(15, 23, 42, 0.2),
        0 0 0 0.5px rgba(15, 23, 42, 0.08);
      backdrop-filter: blur(20px) saturate(165%);
      -webkit-backdrop-filter: blur(20px) saturate(165%);
      cursor: default;
    }
    .l2-shot-bar[hidden] {
      display: none;
    }
    @media (prefers-reduced-motion: no-preference) {
      .l2-shot-bar:not([hidden]) {
        animation: l2-slot-in 180ms var(--l2-ease);
      }
    }

    .l2-shot-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 28px;
      padding: var(--l2-pill-pad-t) 10px var(--l2-pill-pad-b);
      border: 0;
      border-radius: 8px;
      background: rgba(15, 23, 42, 0.06);
      color: var(--l2-ink);
      font: 600 11.5px/1 var(--l2-font);
      white-space: nowrap;
      cursor: pointer;
      transition: background-color 140ms ease, opacity 140ms ease;
    }
    .l2-shot-pill:hover {
      background: rgba(15, 23, 42, 0.11);
    }
    .l2-shot-pill[data-primary="true"] {
      color: #ffffff;
      background: #16181d;
    }
    .l2-shot-pill[data-primary="true"]:hover {
      opacity: 0.88;
    }
    .l2-shot-pill svg {
      width: 12px;
      height: 12px;
      flex: none;
      translate: 0 var(--l2-icon-optical-y);
    }
    .l2-shot-pill[data-kind="local"]:not([data-primary="true"]) svg {
      color: #0f766e;
    }
    .l2-shot-divider {
      width: 1px;
      height: 16px;
      flex: none;
      background: rgba(15, 23, 42, 0.14);
    }
    .l2-shot-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      padding: 0;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--l2-muted);
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease;
    }
    .l2-shot-icon-btn:hover {
      background: rgba(128, 128, 128, 0.14);
      color: var(--l2-ink);
    }

    .l2-shutter {
      position: fixed;
      z-index: 2147483647;
      pointer-events: none;
      border-radius: 6px;
      background: #ffffff;
      box-shadow: 0 0 0 1.5px rgba(37, 124, 245, 0.55);
      will-change: opacity, transform;
    }

    @media (prefers-color-scheme: dark) {
      :host {
        --l2-ink: #f7f8f8;
        --l2-muted: #8a8f98;
        --l2-tray-ink: #9ac5ff;
        --l2-tray-tint: rgba(105, 168, 255, 0.11);
        --l2-tray-tint-active: rgba(105, 168, 255, 0.22);
        --l2-tray-border: rgba(154, 197, 255, 0.34);
        --l2-tray-glow: rgba(96, 165, 250, 0.24);
        --l2-local-ink: #2dd4bf;
        --l2-r2-ring: #3b82f6;
      }
      .l2-reticle {
        background: rgba(59, 130, 246, 0.045);
        box-shadow:
          inset 0 0 0 1px rgba(255, 255, 255, 0.28),
          0 1px 6px rgba(0, 0, 0, 0.22);
      }
      .l2-reticle[data-kind="local"] {
        background: rgba(45, 212, 191, 0.05);
      }
      .l2-shot-hint,
      .l2-shot-bar {
        color: #f7f8f8;
        background: rgba(22, 24, 29, 0.94);
        box-shadow:
          0 12px 34px rgba(0, 0, 0, 0.5),
          0 0 0 0.5px rgba(255, 255, 255, 0.12);
      }
      .l2-shot-pill {
        background: rgba(255, 255, 255, 0.08);
        color: #f7f8f8;
      }
      .l2-shot-pill:hover {
        background: rgba(255, 255, 255, 0.14);
      }
      .l2-shot-pill[data-primary="true"] {
        color: #111318;
        background: #f2f3f5;
      }
      .l2-shot-pill[data-primary="true"]:hover {
        background: #ffffff;
      }
      .l2-shot-divider {
        background: rgba(255, 255, 255, 0.16);
      }
      .l2-shot-pill[data-kind="local"]:not([data-primary="true"]) svg {
        color: #5eead4;
      }
    }

    @keyframes l2-spin {
      to { transform: rotate(360deg); }
    }
    @keyframes l2-island-land {
      0% { scale: 1; }
      45% { scale: 1.045; }
      100% { scale: 1; }
    }
    @keyframes l2-slot-in {
      from {
        opacity: 0;
        translate: 0 -6px;
      }
      to {
        opacity: 1;
        translate: 0 0;
      }
    }
    @keyframes l2-catch-ring {
      0% {
        opacity: 0.58;
        scale: 1;
      }
      100% {
        opacity: 0;
        scale: 1.09 1.24;
      }
    }
  `;

  /* -------------------------------------------------------------------------
   * 1. Video Control-Bar Adapter Registry (Mainstream + Generic)
   * ------------------------------------------------------------------------- */
  // Site-specific bottom control-bar adapters (only active when hostname matches).
  const HOST_VIDEO_BAR_ADAPTERS = [
    {
      name: "bilibili",
      hostRe: /(?:^|\.)bilibili\.com$/i,
      barSelector:
        ".bpx-player-control-bottom-right, .bilibili-player-video-control-bottom-right",
      beforeSelector:
        ".bpx-player-ctrl-quality, .bilibili-player-video-btn-quality",
      playerSelector:
        ".bpx-player-container, .bilibili-player-area, #bilibili-player",
      videoSelector: "video",
      hostClass: "bpx-player-ctrl-btn",
      width: "36px",
      height: "100%",
      iconSize: 17,
      marginRight: "4px",
    },
    {
      name: "youtube",
      hostRe: /(?:^|\.)youtube(?:-nocookie)?\.com$/i,
      barSelector: ".ytp-right-controls",
      beforeSelector: null,
      playerSelector: ".html5-video-player",
      videoSelector: "video.html5-main-video, video",
      hostClass: "ytp-button",
      width: "44px",
      height: "100%",
      iconSize: 17,
    },
    {
      name: "x",
      hostRe: /(?:^|\.)(?:x|twitter)\.com$/i,
      playerSelector: '[data-testid="videoPlayer"]',
      videoSelector: "video",
      width: "36px",
      height: "36px",
      iconSize: 16,
      resolveMount(player) {
        const pr = player.getBoundingClientRect();
        if (pr.width < 120 || pr.height < 90) return null;
        const candidates = Array.from(
          player.querySelectorAll('button, [role="button"]'),
        ).filter((btn) => {
          const r = btn.getBoundingClientRect();
          return (
            r.width >= 18 &&
            r.width <= 48 &&
            r.height >= 18 &&
            r.height <= 48 &&
            r.bottom >= pr.bottom - 56
          );
        });
        // Pick a right-side control button (Mute, Settings, PiP, Full screen)
        const rightAnchor =
          candidates.find((b) =>
            /(?:mute|unmute|settings|picture-in-picture|full\s*screen|静音|设置|画中画|全屏)/i.test(
              b.getAttribute("aria-label") || "",
            ),
          ) ||
          candidates.find((b) => {
            const r = b.getBoundingClientRect();
            return r.left > pr.left + pr.width * 0.45;
          });
        if (!rightAnchor) return null;
        // Walk up 1..2 levels to the horizontal flex row holding the right controls
        let child = rightAnchor;
        let row = rightAnchor.parentElement;
        for (let depth = 0; row && row !== player && depth < 3; depth += 1) {
          const st = getComputedStyle(row);
          const rr = row.getBoundingClientRect();
          if (
            st.display.includes("flex") &&
            st.flexDirection !== "column" &&
            row.children.length >= 3 &&
            rr.height <= 52
          ) {
            return { bar: row, before: child };
          }
          child = row;
          row = row.parentElement;
        }
        return null;
      },
    },
    {
      name: "douyin",
      hostRe: /(?:^|\.)douyin\.com$/i,
      barSelector: ".xg-right-grid, .douyin-player-controls-right",
      beforeSelector:
        "[class*='xgplayer-playclarity'], .xgplayer-definition, .xgplayer-playback-setting, .xgplayer-pip, .xgplayer-volume",
      playerSelector:
        ".douyin-player, .xgplayer, [data-e2e='feed-active-video'], .video-player",
      videoSelector: "video",
      width: "32px",
      height: "28px",
      iconSize: 15,
    },
    {
      name: "xiaohongshu",
      hostRe: /(?:^|\.)xiaohongshu\.com$/i,
      barSelector: ".xg-right-grid, .player-controls-right, .video-controls-right",
      beforeSelector: null,
      playerSelector: ".xgplayer, .player-container, .video-player",
      videoSelector: "video",
      width: "32px",
      height: "28px",
      iconSize: 15,
    },
    {
      name: "tencent",
      hostRe: /(?:^|\.)v\.qq\.com$/i,
      barSelector: ".txp_right_controls",
      beforeSelector: ".txp_btn_definition, .txp_btn_fullscreen",
      playerSelector: ".txp_player, #player",
      videoSelector: "video",
      width: "36px",
      height: "36px",
      iconSize: 16,
    },
    {
      name: "iqiyi",
      hostRe: /(?:^|\.)iqiyi\.com$/i,
      barSelector: ".iqp-contrls-right, .ctrl-right",
      beforeSelector: null,
      playerSelector: ".iqp-player, #flashbox",
      videoSelector: "video",
      width: "36px",
      height: "32px",
      iconSize: 16,
    },
    {
      name: "youku",
      hostRe: /(?:^|\.)youku\.com$/i,
      barSelector: ".kui-dashboard-right, .spv-control-right",
      beforeSelector: null,
      playerSelector: ".youku-film-player, #player",
      videoSelector: "video",
      width: "36px",
      height: "32px",
      iconSize: 16,
    },
    {
      name: "weibo",
      hostRe: /(?:^|\.)weibo\.(?:com|cn)$/i,
      barSelector: ".wbpv-control-bar",
      beforeSelector: ".wbpv-fullscreen-control, .wbpv-volume-panel",
      playerSelector: ".wbpv-player, .woo-video-player",
      videoSelector: "video",
      width: "34px",
      height: "32px",
      iconSize: 15,
    },
    {
      name: "twitch",
      hostRe: /(?:^|\.)twitch\.tv$/i,
      barSelector: ".player-controls__right-control-group",
      beforeSelector: null,
      playerSelector: ".video-player__container, .video-player",
      videoSelector: "video",
      width: "32px",
      height: "30px",
      iconSize: 16,
    },
    {
      name: "vimeo",
      hostRe: /(?:^|\.)vimeo\.com$/i,
      barSelector: ".vp-controls .vp-controls-wrapper, .vp-controls",
      beforeSelector:
        'button[aria-label*="Settings"], button[aria-label*="Fullscreen"], .fullscreen',
      playerSelector: ".vp-player-inner, .player",
      videoSelector: "video",
      width: "32px",
      height: "28px",
      iconSize: 15,
    },
    {
      name: "tiktok",
      hostRe: /(?:^|\.)tiktok\.com$/i,
      barSelector: '[class*="DivControlBottomRight"], [class*="ControlBarRight"]',
      beforeSelector: null,
      playerSelector: '[class*="DivVideoWrapper"], [class*="DivPlayerContainer"]',
      videoSelector: "video",
      width: "34px",
      height: "30px",
      iconSize: 16,
    },
    {
      name: "kuaishou",
      hostRe: /(?:^|\.)kuaishou\.com$/i,
      barSelector: ".kwai-player-control-bar .right-controls, .player-controls-right",
      beforeSelector: null,
      playerSelector: ".kwai-player-container, .player-container",
      videoSelector: "video",
      width: "34px",
      height: "28px",
      iconSize: 15,
    },
  ];

  // Universal open-source HTML5 players (evaluated lazily only when a <video> exists).
  const GENERIC_VIDEO_BAR_ADAPTERS = [
    {
      name: "videojs",
      barSelector: ".vjs-control-bar",
      beforeSelector:
        ".vjs-picture-in-picture-control, .vjs-fullscreen-control",
      playerSelector: ".video-js",
      videoSelector: "video",
      hostClass: "vjs-control vjs-button",
      width: "34px",
      height: "100%",
      iconSize: 15,
    },
    {
      name: "artplayer",
      barSelector: ".art-controls-right",
      beforeSelector: null,
      playerSelector: ".art-video-player",
      videoSelector: "video",
      hostClass: "art-control",
      width: "34px",
      height: "100%",
      iconSize: 15,
    },
    {
      name: "dplayer",
      barSelector: ".dplayer-icons-right",
      beforeSelector: null,
      playerSelector: ".dplayer",
      videoSelector: "video",
      hostClass: "dplayer-icon",
      width: "34px",
      height: "100%",
      iconSize: 15,
    },
    {
      name: "plyr",
      barSelector: ".plyr__controls",
      beforeSelector: '[data-plyr="pip"], [data-plyr="fullscreen"]',
      playerSelector: ".plyr",
      videoSelector: "video",
      hostClass: "plyr__control",
      width: "32px",
      height: "32px",
      iconSize: 15,
    },
    {
      name: "xgplayer",
      barSelector: ".xg-right-grid",
      beforeSelector: ".xgplayer-fullscreen",
      playerSelector: ".xgplayer",
      videoSelector: "video",
      width: "34px",
      height: "30px",
      iconSize: 15,
    },
    {
      name: "jwplayer",
      barSelector: ".jw-button-container",
      beforeSelector: ".jw-icon-fullscreen",
      playerSelector: ".jwplayer",
      videoSelector: "video",
      width: "34px",
      height: "32px",
      iconSize: 15,
    },
    {
      name: "shaka",
      barSelector: ".shaka-controls-button-panel",
      beforeSelector: ".shaka-fullscreen-button",
      playerSelector: ".shaka-video-container",
      videoSelector: "video",
      width: "34px",
      height: "32px",
      iconSize: 15,
    },
  ];

  const HOST_VIDEO_ADAPTER =
    HOST_VIDEO_BAR_ADAPTERS.find((a) => a.hostRe.test(location.hostname)) || null;

  /* -------------------------------------------------------------------------
   * 2. State & Lifecycle Guard
   * ------------------------------------------------------------------------- */
  let paired = false;
  let dropSlots = [];
  let altKeyHeld = false;
  // Focused media while holding Option/Alt:
  // { kind: "img" | "bg" | "video", el: Element, url?: string, alt?: string }
  let reticleMedia = null;
  let reticleSnapRaf = 0;
  const videoBarMap = new WeakMap(); // video -> mounted bar button element
  let toastTimer = null;
  let toastSettleTimer = 0;
  let toastLoadingSince = 0;
  let hoveringToast = false;
  let toastLink = "";
  let pointerRaf = 0;
  let lastPointer = null;
  let lastClientPos = { x: 0, y: 0 };
  let barMountTimers = [];

  // Drag-to-capture state
  let dragContext = null; // { url, thumb, alt, candidates }
  let activeDropSlotEl = null;

  // Area screenshot state
  let shotActive = false;
  let shotDragging = false;
  let shotStart = null;
  let shotRect = null;

  // Synced desktop fonts state
  let syncedUiFontFamily = "";

  /* -------------------------------------------------------------------------
   * 3. Shadow DOM Host & UI Construction
   * ------------------------------------------------------------------------- */
  const host = document.createElement("div");
  host.id = "linkr2-capture-root";
  host.dataset.linkr2Instance = INSTANCE_ID;
  host.style.setProperty("all", "initial", "important");
  host.style.setProperty("position", "fixed", "important");
  host.style.setProperty("inset", "0", "important");
  host.style.setProperty("z-index", "2147483647", "important");
  host.style.setProperty("pointer-events", "none", "important");
  const root = host.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STYLE);
  root.adoptedStyleSheets = [sheet];

  const SVG_NS = "http://www.w3.org/2000/svg";
  function makeSvg(viewBox, paths, className = "") {
    const svg = document.createElementNS(SVG_NS, "svg");
    if (className) svg.setAttribute("class", className);
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const def of paths) {
      const node = document.createElementNS(SVG_NS, def.tag);
      for (const [k, v] of Object.entries(def.attrs)) {
        node.setAttribute(k, v);
      }
      svg.append(node);
    }
    return svg;
  }

  /* Option + Right-Click Concentric Focus Reticle & Compact Cursor Tag */
  const reticle = document.createElement("div");
  reticle.className = "l2-reticle";
  reticle.dataset.show = "false";
  reticle.dataset.kind = "r2";
  reticle.dataset.snap = "false";
  reticle.setAttribute("aria-hidden", "true");

  const cursorTag = document.createElement("div");
  cursorTag.className = "l2-cursor-tag";
  cursorTag.dataset.show = "false";
  cursorTag.dataset.kind = "r2";
  cursorTag.setAttribute("aria-hidden", "true");

  const tagLogo = document.createElement("img");
  tagLogo.className = "l2-tag-logo";
  tagLogo.src = chrome.runtime.getURL("assets/linkr2-icon.svg");
  tagLogo.alt = "";
  tagLogo.width = 14;
  tagLogo.height = 14;

  const tagAction = document.createElement("span");
  tagAction.className = "l2-tag-action";
  tagAction.textContent = "右键";

  const tagSep = document.createElement("span");
  tagSep.className = "l2-tag-sep";
  tagSep.textContent = "·";

  const tagDest = document.createElement("span");
  tagDest.className = "l2-tag-dest";
  tagDest.textContent = "LinkR2";

  cursorTag.append(tagLogo, tagAction, tagSep, tagDest);

  /* Unified Top Island (Toast + Drag Drop Dock) */
  const toast = document.createElement("div");
  toast.className = "l2-toast";
  toast.dataset.show = "false";
  toast.dataset.mode = "toast";
  toast.dataset.tone = "ok";
  toast.dataset.armed = "false";
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");

  const toastView = document.createElement("div");
  toastView.className = "l2-toast-view";

  const toastThumb = document.createElement("img");
  toastThumb.className = "l2-toast-thumb";
  toastThumb.alt = "";
  toastThumb.hidden = true;

  const toastIcon = document.createElement("span");
  toastIcon.className = "l2-toast-icon";
  toastIcon.setAttribute("aria-hidden", "true");

  const toastText = document.createElement("span");
  toastText.className = "l2-toast-text";

  const copyButton = document.createElement("button");
  copyButton.type = "button";
  copyButton.className = "l2-toast-copy";
  copyButton.textContent = "复制链接";
  copyButton.hidden = true;

  toastView.append(toastThumb, toastIcon, toastText, copyButton);

  const dropView = document.createElement("div");
  dropView.className = "l2-drop-view";
  dropView.hidden = true;

  const dragPreview = document.createElement("div");
  dragPreview.className = "l2-drag-preview";
  const dragThumb = document.createElement("img");
  dragThumb.className = "l2-drag-thumb";
  dragThumb.alt = "";
  const dragBrand = document.createElement("img");
  dragBrand.className = "l2-drag-brand";
  dragBrand.src = chrome.runtime.getURL("assets/linkr2-icon.svg");
  dragBrand.alt = "";
  dragPreview.append(dragThumb, dragBrand);

  const dropBody = document.createElement("div");
  dropBody.className = "l2-drop-body";
  const dropEyebrow = document.createElement("div");
  dropEyebrow.className = "l2-drop-eyebrow";
  dropEyebrow.textContent = "松手直投存储桶";
  const dropSlotsEl = document.createElement("div");
  dropSlotsEl.className = "l2-drop-slots";
  dropSlotsEl.dataset.hasOver = "false";
  dropBody.append(dropEyebrow, dropSlotsEl);
  dropView.append(dragPreview, dropBody);

  toast.append(toastView, dropView);

  /* Area screenshot selector */
  const shotLayer = document.createElement("div");
  shotLayer.className = "l2-shot-layer";
  shotLayer.hidden = true;
  shotLayer.dataset.hasRect = "false";

  const shotHint = document.createElement("div");
  shotHint.className = "l2-shot-hint";
  const shotHintText = document.createElement("span");
  shotHintText.textContent = "拖动框选截图区域 · Esc 取消";
  const shotVisibleBtn = document.createElement("button");
  shotVisibleBtn.type = "button";
  shotVisibleBtn.className = "l2-shot-hint-btn";
  shotVisibleBtn.textContent = "截取可见页";
  shotHint.append(shotHintText, shotVisibleBtn);

  const shotBox = document.createElement("div");
  shotBox.className = "l2-shot-box";
  shotBox.hidden = true;
  const shotSize = document.createElement("span");
  shotSize.className = "l2-shot-size";
  shotBox.append(shotSize);

  const shotBar = document.createElement("div");
  shotBar.className = "l2-shot-bar";
  shotBar.hidden = true;

  shotLayer.append(shotHint, shotBox, shotBar);

  /* 1×1 transparent drag image so the browser's native image ghost stays out of the way. */
  const nativeDragImage = document.createElement("canvas");
  nativeDragImage.width = 1;
  nativeDragImage.height = 1;
  nativeDragImage.setAttribute("aria-hidden", "true");
  nativeDragImage.style.cssText =
    "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;";

  root.append(reticle, cursorTag, toast, shotLayer, nativeDragImage);
  document.documentElement.append(host);

  function teardown() {
    if (tornDown) return;
    tornDown = true;
    if (chrome.runtime?.id) chrome.runtime.onMessage.removeListener(onCaptureMessage);
    if (document.documentElement.dataset.linkr2Instance === INSTANCE_ID) {
      delete document.documentElement.dataset.linkr2Instance;
    }
    life.abort();
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (toastSettleTimer) {
      clearTimeout(toastSettleTimer);
      toastSettleTimer = 0;
    }
    if (pointerRaf) {
      cancelAnimationFrame(pointerRaf);
      pointerRaf = 0;
    }
    if (reticleSnapRaf) {
      cancelAnimationFrame(reticleSnapRaf);
      reticleSnapRaf = 0;
    }
    clearBarMountTimers();
    reticleMedia = null;
    altKeyHeld = false;
    dragContext = null;
    shotActive = false;
    if (host.isConnected) host.remove();
    for (const node of document.querySelectorAll(
      `[data-linkr2-bar-btn][data-linkr2-instance="${INSTANCE_ID}"]`,
    )) {
      node.remove();
    }
    if (globalThis.__linkr2Teardown === teardown) {
      delete globalThis.__linkr2Teardown;
    }
  }
  globalThis.__linkr2Teardown = teardown;

  function isAlive() {
    if (tornDown) return false;
    if (
      document.documentElement.dataset.linkr2Instance !== INSTANCE_ID ||
      !chrome.runtime?.id
    ) {
      teardown();
      return false;
    }
    return true;
  }

  document.addEventListener(
    "linkr2:supersede",
    () => {
      if (document.documentElement.dataset.linkr2Instance !== INSTANCE_ID) {
        teardown();
      }
    },
    { signal: sig },
  );

  // Keep Toast Island visible inside fullscreen video players (Bilibili, YouTube, X, etc.).
  document.addEventListener(
    "fullscreenchange",
    () => {
      if (!isAlive()) return;
      const targetParent = document.fullscreenElement || document.documentElement;
      if (targetParent && host.parentElement !== targetParent) {
        targetParent.append(host);
      }
      if (reticleMedia && reticle.dataset.show === "true") {
        syncReticleGeometry({ snap: true });
      }
    },
    { signal: sig },
  );

  /* -------------------------------------------------------------------------
   * 4. Toast Island & Drop Dock Helpers
   * ------------------------------------------------------------------------- */
  function setToastIcon(tone) {
    if (tone === "loading") {
      const spin = document.createElement("span");
      spin.className = "l2-toast-spin";
      toastIcon.replaceChildren(spin);
      return;
    }
    if (tone === "error") {
      toastIcon.replaceChildren(
        makeSvg(
          "0 0 24 24",
          [
            { tag: "circle", attrs: { cx: "12", cy: "12", r: "9.5" } },
            { tag: "path", attrs: { d: "m15 9-6 6" } },
            { tag: "path", attrs: { d: "m9 9 6 6" } },
          ],
          "l2-toast-svg",
        ),
      );
      return;
    }
    toastIcon.replaceChildren(
      makeSvg(
        "0 0 24 24",
        [
          { tag: "circle", attrs: { cx: "12", cy: "12", r: "9.5" } },
          { tag: "path", attrs: { d: "m8.5 12.2 2.4 2.4 4.8-5" } },
        ],
        "l2-toast-svg",
      ),
    );
  }

  function scheduleToastHide(ms) {
    if (toastTimer) clearTimeout(toastTimer);
    if (!ms) return;
    toastTimer = setTimeout(() => {
      toastTimer = null;
      if (!hoveringToast && toast.dataset.mode === "toast") {
        toast.dataset.show = "false";
      }
    }, ms);
  }

  function revealToastContent(delay = 60) {
    if (REDUCED_MOTION_QUERY.matches) return;
    toastView.animate(
      [
        { opacity: 0, filter: "blur(4px)", transform: "translateY(3px) scale(0.97)" },
        { opacity: 1, filter: "blur(0px)", transform: "translateY(0) scale(1)" },
      ],
      {
        duration: 380,
        delay,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "backwards",
      },
    );
  }

  function snapshotToastContent() {
    const clone = toastView.cloneNode(true);
    clone.removeAttribute("hidden");
    const layer = document.createElement("div");
    layer.className = "l2-toast-outgoing";
    layer.setAttribute("aria-hidden", "true");
    layer.append(clone);
    return layer;
  }

  function animateToastSwap(beforeRect, afterRect, outgoing) {
    if (REDUCED_MOTION_QUERY.matches || !beforeRect || !afterRect) return;
    if (Math.abs(beforeRect.width - afterRect.width) > 1) {
      toast.classList.add("is-resizing");
      const animation = toast.animate(
        [{ width: `${beforeRect.width}px` }, { width: `${afterRect.width}px` }],
        { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      const cleanup = () => toast.classList.remove("is-resizing");
      animation.onfinish = cleanup;
      animation.oncancel = cleanup;
    }
    if (outgoing) {
      const fade = outgoing.animate(
        [
          { opacity: 1, filter: "blur(0px)", transform: "translateY(0) scale(1)" },
          { opacity: 0, filter: "blur(3px)", transform: "translateY(-2px) scale(0.98)" },
        ],
        {
          duration: 300,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "forwards",
        },
      );
      const remove = () => outgoing.remove();
      fade.onfinish = remove;
      fade.oncancel = remove;
    }
    revealToastContent(60);
  }

  function applyToast(
    text,
    { link = "", tone = "ok", thumbUrl = "", autoHideMs = 4500 } = {},
  ) {
    const wasVisible =
      toast.dataset.mode === "toast" && toast.dataset.show === "true";
    const beforeRect = wasVisible ? toast.getBoundingClientRect() : null;
    const outgoing =
      wasVisible && !REDUCED_MOTION_QUERY.matches
        ? snapshotToastContent()
        : null;
    toast.dataset.mode = "toast";
    toast.dataset.armed = "false";
    dropView.hidden = true;
    toastView.hidden = false;
    toastText.textContent = text;
    toastLink = link;
    toast.dataset.tone = tone;
    setToastIcon(tone);
    if (thumbUrl) {
      toastThumb.src = thumbUrl;
      toastThumb.hidden = false;
    } else {
      toastThumb.hidden = true;
    }
    copyButton.hidden = !link;
    copyButton.dataset.copied = "false";
    copyButton.textContent = "复制链接";
    toast.dataset.show = "true";
    if (!REDUCED_MOTION_QUERY.matches) {
      if (wasVisible && beforeRect) {
        const afterRect = toast.getBoundingClientRect();
        if (outgoing) toast.append(outgoing);
        animateToastSwap(beforeRect, afterRect, outgoing);
      } else {
        revealToastContent(80);
      }
    }
    scheduleToastHide(autoHideMs);
  }

  function showToast(text, options = {}) {
    const tone = options.tone || "ok";
    if (toastSettleTimer) {
      clearTimeout(toastSettleTimer);
      toastSettleTimer = 0;
    }
    const isLoadingToResult =
      toast.dataset.mode === "toast" &&
      toast.dataset.show === "true" &&
      toast.dataset.tone === "loading" &&
      tone !== "loading";
    if (isLoadingToResult && !REDUCED_MOTION_QUERY.matches) {
      const elapsed = performance.now() - toastLoadingSince;
      const minimum = 680;
      if (elapsed < minimum) {
        toastSettleTimer = window.setTimeout(() => {
          toastSettleTimer = 0;
          if (!isAlive()) return;
          applyToast(text, options);
        }, minimum - elapsed);
        return;
      }
    }
    applyToast(text, options);
    if (tone === "loading") toastLoadingSince = performance.now();
  }

  function isLocalSlot(slot) {
    return Boolean(
      slot && (slot.targetKind === "local" || (!slot.bucket && slot.spaceId)),
    );
  }

  function hasSlotTarget(slot) {
    if (!slot) return false;
    return isLocalSlot(slot) ? Boolean(slot.spaceId) : Boolean(slot.bucket);
  }

  function buildTargetOverride(slot) {
    if (!slot) return undefined;
    if (isLocalSlot(slot) && slot.spaceId) {
      return {
        targetKind: "local",
        spaceId: slot.spaceId,
        spaceName: slot.spaceName || slot.label || "",
        directory: slot.directory || "",
      };
    }
    if (slot.bucket) {
      return {
        targetKind: "r2",
        connectionId: slot.connectionId || "",
        bucket: slot.bucket,
        directory: slot.directory || "",
      };
    }
    return undefined;
  }

  function defaultSlotIsLocal() {
    const slots = effectiveDropSlots();
    const def = slots.find((s) => s.isDefault) || slots[0];
    return isLocalSlot(def);
  }

  function formatSlotDisplay(slot) {
    if (!slot) return "LinkR2";
    const cleanDir = String(slot.directory || "").replace(/^\/+|\/+$/g, "");
    if (isLocalSlot(slot)) {
      const base = slot.label || slot.spaceName || "本地空间";
      return cleanDir ? `${base} / ${cleanDir}` : base;
    }
    if (!slot.bucket) return "LinkR2";
    const base = slot.label || slot.bucket;
    return cleanDir ? `${base} / ${cleanDir}` : base;
  }

  function effectiveDropSlots() {
    if (Array.isArray(dropSlots) && dropSlots.length > 0) return dropSlots;
    return [
      {
        targetKind: "r2",
        spaceId: "",
        spaceName: "",
        connectionId: "",
        bucket: "",
        label: "LinkR2",
        directory: "",
        isDefault: true,
      },
    ];
  }

  function defaultDropEyebrow(slots) {
    const hasLocal = slots.some((s) => isLocalSlot(s));
    const hasR2 = slots.some((s) => !isLocalSlot(s) && s.bucket);
    if (hasLocal && hasR2) return "松手投递到本地或存储桶";
    if (hasLocal) return "松手存入本地灵感";
    return "松手直投存储桶";
  }

  function renderDropSlots() {
    const slots = effectiveDropSlots();
    const isSingle = slots.length === 1;
    dropEyebrow.hidden = isSingle;
    dropEyebrow.textContent = defaultDropEyebrow(slots);
    dropSlotsEl.dataset.hasOver = "false";
    activeDropSlotEl = null;

    const nodes = [];
    let prevKind = null;
    slots.forEach((slot, index) => {
      const local = isLocalSlot(slot);
      const kind = local ? "local" : "r2";
      if (!isSingle && prevKind && prevKind !== kind) {
        const divider = document.createElement("div");
        divider.className = "l2-drop-divider";
        divider.setAttribute("aria-hidden", "true");
        nodes.push(divider);
      }
      prevKind = kind;

      const el = document.createElement("div");
      el.className = "l2-drop-slot";
      el.dataset.slotIndex = String(index);
      el.dataset.kind = kind;
      el.dataset.spaceId = slot.spaceId || "";
      el.dataset.spaceName = slot.spaceName || "";
      el.dataset.bucket = slot.bucket || "";
      el.dataset.connectionId = slot.connectionId || "";
      el.dataset.directory = slot.directory || "";
      el.dataset.label = slot.label || slot.spaceName || slot.bucket || "LinkR2";
      el.dataset.default = slot.isDefault ? "true" : "false";
      el.dataset.single = isSingle ? "true" : "false";
      el.dataset.over = "false";
      el.setAttribute("aria-label", formatSlotDisplay(slot) + (slot.isDefault ? " · 默认" : ""));
      el.style.setProperty("--slot-i", String(index));

      const slotIcon = document.createElement("span");
      slotIcon.className = "l2-drop-slot-icon";
      slotIcon.append(
        local
          ? makeSvg("0 0 24 24", [
              {
                tag: "path",
                attrs: {
                  d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
                },
              },
            ])
          : isSingle
            ? makeSvg("0 0 24 24", [
                { tag: "path", attrs: { d: "M12 13v8" } },
                {
                  tag: "path",
                  attrs: {
                    d: "M4 14.9A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.24",
                  },
                },
                { tag: "path", attrs: { d: "m8 17 4-4 4 4" } },
              ])
            : makeSvg("0 0 24 24", [
                {
                  tag: "path",
                  attrs: {
                    d: "M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z",
                  },
                },
              ]),
      );

      const name = document.createElement("span");
      name.className = "l2-drop-slot-name";
      name.textContent = isSingle
        ? local
          ? "拖到此处存入本地"
          : "拖到此处采集"
        : slot.label || slot.spaceName || slot.bucket;

      const cleanDir = String(slot.directory || "").replace(/^\/+|\/+$/g, "");
      const sub = document.createElement("span");
      sub.className = "l2-drop-slot-sub";
      if (isSingle) {
        sub.textContent = hasSlotTarget(slot)
          ? cleanDir
            ? `${slot.label || slot.spaceName || slot.bucket} / ${cleanDir}`
            : slot.label || slot.spaceName || slot.bucket
          : "LinkR2";
      } else {
        sub.textContent = cleanDir
          ? `/${cleanDir}`
          : local
            ? "本地"
            : "根目录";
      }

      const text = document.createElement("span");
      text.className = "l2-drop-slot-text";
      text.append(name, sub);

      if (isSingle) {
        el.append(slotIcon, text);
      } else {
        const top = document.createElement("span");
        top.className = "l2-drop-slot-top";
        top.append(slotIcon);
        if (slot.isDefault) {
          const dot = document.createElement("span");
          dot.className = "l2-drop-slot-dot";
          dot.setAttribute("aria-hidden", "true");
          top.append(dot);
        }
        el.append(top, text);
      }
      nodes.push(el);
    });
    dropSlotsEl.replaceChildren(...nodes);
  }

  function slotDataFromElement(el) {
    if (!el) return null;
    const targetKind = el.dataset.kind === "local" ? "local" : "r2";
    return {
      targetKind,
      spaceId: el.dataset.spaceId || "",
      spaceName: el.dataset.spaceName || "",
      connectionId: el.dataset.connectionId || "",
      bucket: el.dataset.bucket || "",
      directory: el.dataset.directory || "",
      label:
        el.dataset.label ||
        el.dataset.spaceName ||
        el.dataset.bucket ||
        "LinkR2",
    };
  }

  function setHoveredSlot(slotEl) {
    if (activeDropSlotEl === slotEl) return;
    if (activeDropSlotEl) {
      activeDropSlotEl.dataset.over = "false";
      if (activeDropSlotEl.dataset.single === "true") {
        const nameNode = activeDropSlotEl.querySelector(".l2-drop-slot-name");
        if (nameNode) {
          nameNode.textContent =
            activeDropSlotEl.dataset.kind === "local"
              ? "拖到此处存入本地"
              : "拖到此处采集";
        }
      }
    }
    activeDropSlotEl = slotEl || null;
    if (activeDropSlotEl) {
      activeDropSlotEl.dataset.over = "true";
      dropSlotsEl.dataset.hasOver = "true";
      toast.dataset.armed = "true";
      const data = slotDataFromElement(activeDropSlotEl);
      if (activeDropSlotEl.dataset.single === "true") {
        const nameNode = activeDropSlotEl.querySelector(".l2-drop-slot-name");
        if (nameNode) {
          nameNode.textContent = isLocalSlot(data)
            ? "松手立即保存"
            : "松手立即上传";
        }
      } else {
        const display = formatSlotDisplay(data);
        dropEyebrow.textContent = isLocalSlot(data)
          ? `松手存入本地 · ${display}`
          : `松手上传到 ${display}`;
      }
    } else {
      dropSlotsEl.dataset.hasOver = "false";
      toast.dataset.armed = "false";
      dropEyebrow.textContent = defaultDropEyebrow(effectiveDropSlots());
    }
  }

  function findSlotForDragEvent(event) {
    const direct = event.target?.closest?.(".l2-drop-slot");
    if (direct) return direct;
    const slotEls = Array.from(dropSlotsEl.querySelectorAll(".l2-drop-slot"));
    if (slotEls.length === 0) return null;
    if (slotEls.length === 1) return slotEls[0];
    const x = event.clientX;
    if (!Number.isFinite(x) || (x === 0 && event.clientY === 0)) {
      return slotEls.find((el) => el.dataset.default === "true") || slotEls[0];
    }
    let best = slotEls[0];
    let bestDist = Infinity;
    for (const el of slotEls) {
      const rect = el.getBoundingClientRect();
      const dist = Math.abs(x - (rect.left + rect.width / 2));
      if (dist < bestDist) {
        bestDist = dist;
        best = el;
      }
    }
    return best;
  }

  function openDropIsland(context) {
    dragContext = context;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    hideReticle();
    dragThumb.src = context.thumb || context.url;
    renderDropSlots();
    toastView.hidden = true;
    dropView.hidden = false;
    toast.classList.remove("is-caught", "is-landed");
    toast.dataset.mode = "drop";
    toast.dataset.armed = "false";
    toast.dataset.show = "true";
  }

  function hideNativeDragImage(event) {
    const dataTransfer = event.dataTransfer;
    if (!dataTransfer || typeof dataTransfer.setDragImage !== "function") return;
    try {
      dataTransfer.setDragImage(nativeDragImage, 0, 0);
    } catch {
      // Ignore browsers that reject offscreen drag images.
    }
  }

  function closeDropIsland() {
    dragContext = null;
    setHoveredSlot(null);
    if (toast.dataset.mode === "drop") {
      toast.dataset.show = "false";
    }
  }

  function morphDropIslandToToast(text, options) {
    const beforeRect = toast.getBoundingClientRect();
    showToast(text, options);
    const afterRect = toast.getBoundingClientRect();
    if (REDUCED_MOTION_QUERY.matches || !beforeRect.width || !afterRect.width) {
      return;
    }
    const scaleX = Math.min(2.4, Math.max(0.55, beforeRect.width / afterRect.width));
    const scaleY = Math.min(2.2, Math.max(0.55, beforeRect.height / afterRect.height));
    const dy =
      beforeRect.top +
      beforeRect.height / 2 -
      (afterRect.top + afterRect.height / 2);

    toast.animate(
      [
        { transform: `translate3d(0, ${dy}px, 0) scale(${scaleX}, ${scaleY})` },
        { transform: "translate3d(0, 3px, 0) scale(0.95, 0.93)", offset: 0.46 },
        { transform: "translate3d(0, -2px, 0) scale(1.028, 1.04)", offset: 0.78 },
        { transform: "translate3d(0, 0, 0) scale(1, 1)" },
      ],
      { duration: 560, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );

    if (!toastThumb.hidden) {
      toastThumb.animate(
        [
          { transform: "scale(0.55) rotate(-8deg)", opacity: 0.4 },
          { transform: "scale(1.12) rotate(2deg)", opacity: 1, offset: 0.65 },
          { transform: "scale(1) rotate(0deg)", opacity: 1 },
        ],
        { duration: 460, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
    toast.classList.remove("is-caught");
    void toast.offsetWidth;
    toast.classList.add("is-caught");
  }

  function flySrcToIsland(src, fromRect = null) {
    if (REDUCED_MOTION_QUERY.matches || !src || !fromRect || !fromRect.width) {
      return;
    }
    const origin = fromRect;

    const startX = origin.left + origin.width / 2 - 14;
    const startY = origin.top + origin.height / 2 - 14;
    const endX = window.innerWidth / 2 - 58;
    const endY = 24;
    const midX = (startX + endX) / 2;
    const midY = Math.min(startY, endY) - 42;

    const droplet = document.createElement("img");
    droplet.className = "l2-fly";
    droplet.src = src;
    droplet.alt = "";
    root.append(droplet);

    const anim = droplet.animate(
      [
        { transform: `translate3d(${startX}px, ${startY}px, 0) scale(1.12)`, opacity: 0.96 },
        { transform: `translate3d(${midX}px, ${midY}px, 0) scale(0.92)`, opacity: 0.9, offset: 0.5 },
        { transform: `translate3d(${endX}px, ${endY}px, 0) scale(0.66)`, opacity: 0 },
      ],
      { duration: 580, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
    anim.onfinish = () => {
      droplet.remove();
      toast.classList.remove("is-landed");
      void toast.offsetWidth;
      toast.classList.add("is-landed");
    };
  }

  toast.addEventListener("pointerenter", () => {
    hoveringToast = true;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
  });

  toast.addEventListener("pointerleave", () => {
    hoveringToast = false;
    if (toast.dataset.mode === "toast" && toast.dataset.tone !== "loading") {
      scheduleToastHide(1800);
    }
  });

  toast.addEventListener("dragenter", (event) => {
    if (toast.dataset.mode !== "drop" || !dragContext) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    setHoveredSlot(findSlotForDragEvent(event));
  });

  toast.addEventListener("dragover", (event) => {
    if (toast.dataset.mode !== "drop" || !dragContext) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    setHoveredSlot(findSlotForDragEvent(event));
  });

  toast.addEventListener("dragleave", (event) => {
    if (toast.dataset.mode !== "drop" || !dragContext) return;
    const rect = toast.getBoundingClientRect();
    const insideApron =
      event.clientX >= rect.left - 10 &&
      event.clientX <= rect.right + 10 &&
      event.clientY >= 0 &&
      event.clientY <= rect.bottom + 8;
    if (!insideApron) setHoveredSlot(null);
  });

  toast.addEventListener("drop", (event) => {
    if (toast.dataset.mode !== "drop" || !dragContext) return;
    event.preventDefault();
    event.stopPropagation();
    const slotEl = activeDropSlotEl || findSlotForDragEvent(event);
    const slot = slotDataFromElement(slotEl);
    const payload = dragContext;
    dragContext = null;
    setHoveredSlot(null);

    const targetDisplay = formatSlotDisplay(slot);
    const localSlot = isLocalSlot(slot);
    morphDropIslandToToast(
      localSlot
        ? `正在保存到本地 · ${targetDisplay}…`
        : slot?.bucket
          ? `正在上传到 ${targetDisplay}…`
          : "正在上传到 LinkR2…",
      {
        tone: "loading",
        thumbUrl: payload.thumb || payload.url,
        autoHideMs: 0,
      },
    );

    const targetOverride = buildTargetOverride(slot);

    void (async () => {
      try {
        const response = await chrome.runtime.sendMessage({
          type: "CAPTURE_IMAGE",
          url: payload.url,
          candidates: payload.candidates || [],
          alt: payload.alt || "",
          pageUrl: location.href,
          pageTitle: document.title || "",
          target: targetOverride,
        });
        if (!response?.ok) {
          throw new Error(response?.error || "采集失败，请重试。");
        }
        const res = response.result || {};
        const link = res.savedLocal ? "" : res.formattedLink || "";
        const hdSuffix = res.upgradedHd ? " · 高清原图" : "";
        const doneText = res.savedLocal
          ? `已存入本地 · ${targetDisplay}${hdSuffix}`
          : slot?.bucket
            ? `已上传到 ${targetDisplay}${hdSuffix}`
            : `已上传到 LinkR2${hdSuffix}`;
        showToast(doneText, {
          link,
          tone: "ok",
          thumbUrl: payload.thumb || payload.url,
          autoHideMs: 5000,
        });
      } catch (cause) {
        showToast(cause?.message || "采集失败，请重试。", {
          tone: "error",
          thumbUrl: payload.thumb || payload.url,
          autoHideMs: 4000,
        });
      }
    })();
  });

  /* -------------------------------------------------------------------------
   * 5. Area Screenshot Overlay
   * ------------------------------------------------------------------------- */
  function playShutterAndFly(rect, thumbUrl) {
    if (REDUCED_MOTION_QUERY.matches) return;
    const targetRect =
      rect && rect.width > 0 && rect.height > 0
        ? rect
        : { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
    const shutter = document.createElement("div");
    shutter.className = "l2-shutter";
    shutter.style.left = `${targetRect.x}px`;
    shutter.style.top = `${targetRect.y}px`;
    shutter.style.width = `${targetRect.width}px`;
    shutter.style.height = `${targetRect.height}px`;
    root.append(shutter);
    const flash = shutter.animate([{ opacity: 0.52 }, { opacity: 0 }], {
      duration: 240,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      fill: "forwards",
    });
    flash.onfinish = () => shutter.remove();

    if (thumbUrl) {
      flySrcToIsland(thumbUrl, {
        left: targetRect.x,
        top: targetRect.y,
        width: targetRect.width,
        height: targetRect.height,
      });
    }
  }

  function closeAreaCapture() {
    shotActive = false;
    shotDragging = false;
    shotStart = null;
    shotRect = null;
    shotLayer.hidden = true;
    shotLayer.dataset.hasRect = "false";
    shotBox.hidden = true;
    shotBar.hidden = true;
  }

  function updateShotBox(rect) {
    shotRect = rect;
    shotLayer.dataset.hasRect = "true";
    shotBox.hidden = false;
    shotBox.style.left = `${rect.x}px`;
    shotBox.style.top = `${rect.y}px`;
    shotBox.style.width = `${rect.width}px`;
    shotBox.style.height = `${rect.height}px`;
    shotSize.textContent = `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
    shotSize.style.top = rect.y < 30 ? "6px" : "-26px";
    shotSize.style.left = rect.y < 30 ? "6px" : "0";
  }

  function commitShotCapture(slot = null) {
    const rect = shotRect ? { ...shotRect } : null;
    closeAreaCapture();
    hideReticle();
    toast.dataset.show = "false";
    const targetOverride = buildTargetOverride(slot) || null;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void (async () => {
          try {
            const response = await chrome.runtime.sendMessage(
              rect
                ? {
                    type: "CAPTURE_SCREENSHOT_RECT",
                    rect,
                    viewport: {
                      width: window.innerWidth,
                      height: window.innerHeight,
                    },
                    target: targetOverride,
                  }
                : { type: "CAPTURE_VISIBLE_TAB", target: targetOverride },
            );
            if (!response?.ok) {
              throw new Error(response?.error || "截图上传失败，请重试。");
            }
            const res = response.result || {};
            const display = hasSlotTarget(slot)
              ? formatSlotDisplay(slot)
              : res.targetDisplay || "LinkR2";
            showToast(
              res.savedLocal
                ? `截图已存入本地 · ${display}`
                : `截图已上传到 ${display}`,
              {
                link: res.savedLocal ? "" : res.formattedLink || "",
                tone: "ok",
                thumbUrl: res.thumbDataUrl || "",
                autoHideMs: 5000,
              },
            );
          } catch (cause) {
            showToast(cause?.message || "截图上传失败，请重试。", {
              tone: "error",
              autoHideMs: 4000,
            });
          }
        })();
      });
    });
  }

  function renderShotConfirmBar(rect) {
    const slots = effectiveDropSlots();
    const pills = [];
    if (slots.length <= 1) {
      const slot = slots[0];
      const local = isLocalSlot(slot);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "l2-shot-pill";
      btn.dataset.kind = local ? "local" : "r2";
      btn.dataset.primary = "true";
      btn.textContent = local
        ? `存入本地 · ${formatSlotDisplay(slot)}`
        : slot?.bucket
          ? `上传到 ${formatSlotDisplay(slot)}`
          : "上传截图";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        commitShotCapture(slot);
      });
      pills.push(btn);
    } else {
      let prevKind = null;
      for (const slot of slots) {
        const local = isLocalSlot(slot);
        const kind = local ? "local" : "r2";
        if (prevKind && prevKind !== kind) {
          const divider = document.createElement("div");
          divider.className = "l2-shot-divider";
          divider.setAttribute("aria-hidden", "true");
          pills.push(divider);
        }
        prevKind = kind;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "l2-shot-pill";
        btn.dataset.kind = kind;
        if (slot.spaceId) btn.dataset.spaceId = slot.spaceId;
        if (slot.bucket) btn.dataset.bucket = slot.bucket;
        if (slot.isDefault) btn.dataset.primary = "true";
        if (local) {
          btn.append(
            makeSvg("0 0 24 24", [
              {
                tag: "path",
                attrs: {
                  d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
                },
              },
            ]),
          );
        }
        btn.append(document.createTextNode(slot.label || slot.spaceName || slot.bucket));
        btn.setAttribute("aria-label", local
          ? `保存截图到本地 · ${formatSlotDisplay(slot)}`
          : `上传截图到 ${formatSlotDisplay(slot)}`);
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          commitShotCapture(slot);
        });
        pills.push(btn);
      }
    }

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "l2-shot-icon-btn";
    resetBtn.setAttribute("aria-label", "重新框选");
    resetBtn.append(
      makeSvg("0 0 24 24", [
        { tag: "path", attrs: { d: "M3 12a9 9 0 1 0 3-6.7L3 8" } },
        { tag: "path", attrs: { d: "M3 3v5h5" } },
      ]),
    );
    resetBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      shotRect = null;
      shotLayer.dataset.hasRect = "false";
      shotBox.hidden = true;
      shotBar.hidden = true;
    });

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "l2-shot-icon-btn";
    cancelBtn.setAttribute("aria-keyshortcuts", "Escape");
    cancelBtn.setAttribute("aria-label", "取消截图");
    cancelBtn.append(
      makeSvg("0 0 24 24", [
        { tag: "path", attrs: { d: "M18 6 6 18" } },
        { tag: "path", attrs: { d: "m6 6 12 12" } },
      ]),
    );
    cancelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeAreaCapture();
    });

    shotBar.replaceChildren(...pills, resetBtn, cancelBtn);
    shotBar.hidden = false;

    const barRect = shotBar.getBoundingClientRect();
    const left = Math.min(
      Math.max(10, rect.x + rect.width - barRect.width),
      window.innerWidth - barRect.width - 10,
    );
    let top = rect.y + rect.height + 10;
    if (top + barRect.height > window.innerHeight - 10) {
      top = Math.max(10, rect.y - barRect.height - 10);
    }
    shotBar.style.left = `${left}px`;
    shotBar.style.top = `${top}px`;
  }

  function startAreaCapture() {
    if (!paired) return;
    hideReticle();
    closeDropIsland();
    toast.dataset.show = "false";
    shotActive = true;
    shotDragging = false;
    shotStart = null;
    shotRect = null;
    shotLayer.dataset.hasRect = "false";
    shotBox.hidden = true;
    shotBar.hidden = true;
    shotLayer.hidden = false;
  }

  shotVisibleBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    shotRect = null;
    commitShotCapture(null);
  });

  shotLayer.addEventListener("pointerdown", (event) => {
    if (!shotActive || event.button !== 0) return;
    if (shotHint.contains(event.target) || shotBar.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    shotDragging = true;
    shotStart = { x: event.clientX, y: event.clientY };
    shotBar.hidden = true;
    try {
      shotLayer.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic events without an active pointer.
    }
    updateShotBox({ x: event.clientX, y: event.clientY, width: 0, height: 0 });
  });

  shotLayer.addEventListener("pointermove", (event) => {
    if (!shotActive || !shotDragging || !shotStart) return;
    event.preventDefault();
    const x1 = Math.max(0, Math.min(window.innerWidth, shotStart.x));
    const y1 = Math.max(0, Math.min(window.innerHeight, shotStart.y));
    const x2 = Math.max(0, Math.min(window.innerWidth, event.clientX));
    const y2 = Math.max(0, Math.min(window.innerHeight, event.clientY));
    updateShotBox({
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      width: Math.abs(x2 - x1),
      height: Math.abs(y2 - y1),
    });
  });

  shotLayer.addEventListener("pointerup", (event) => {
    if (!shotActive || !shotDragging) return;
    event.preventDefault();
    shotDragging = false;
    try {
      shotLayer.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic events without an active pointer.
    }
    if (!shotRect || shotRect.width < 12 || shotRect.height < 12) {
      shotRect = null;
      shotLayer.dataset.hasRect = "false";
      shotBox.hidden = true;
      shotBar.hidden = true;
      return;
    }
    renderShotConfirmBar(shotRect);
  });

  async function writeClipboard(text) {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  copyButton.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!toastLink) return;
    void (async () => {
      const copied = await writeClipboard(toastLink);
      if (copied) {
        copyButton.dataset.copied = "true";
        copyButton.textContent = "已复制 ✓";
        toastText.textContent = "链接已复制";
      } else {
        toastText.textContent = "复制失败，请打开 LinkR2 插件复制";
      }
      scheduleToastHide(1800);
    })();
  });

  /* -------------------------------------------------------------------------
   * 6. Unified Media Discovery Engine (Standard <img>, X opacity:0 twin, CSS bg, <video>)
   * ------------------------------------------------------------------------- */
  const HD_DATA_ATTRS = [
    "data-original",
    "data-orig",
    "data-full-src",
    "data-full",
    "data-large-file",
    "data-src-large",
    "data-highres",
    "data-raw-src",
    "data-zoom-src",
    "data-src",
  ];
  const IMAGE_LINK_RE = /\.(?:jpe?g|png|webp|gif|avif|bmp)(?:[?#]|$)/i;
  const BG_URL_RE = /^url\(\s*["']?(https?:\/\/[^"')]+)["']?\s*\)$/i;
  const SKIP_BG_TAGS = new Set([
    "HTML",
    "BODY",
    "MAIN",
    "HEADER",
    "FOOTER",
    "NAV",
    "SECTION",
    "ARTICLE",
  ]);

  function bestUrlFromSrcsetString(srcset) {
    if (!srcset) return "";
    let bestUrl = "";
    let bestScore = 0;
    for (const part of srcset.split(",")) {
      const tokens = part.trim().split(/\s+/);
      if (!tokens[0]) continue;
      const descriptor = tokens[1] || "1x";
      let score = 1;
      if (descriptor.endsWith("w")) score = parseFloat(descriptor) || 0;
      else if (descriptor.endsWith("x")) score = (parseFloat(descriptor) || 1) * 1000;
      if (score >= bestScore) {
        try {
          const resolved = new URL(tokens[0], location.href).href;
          if (/^https?:\/\//i.test(resolved) && !/\.svg(?:\?|#|$)/i.test(resolved)) {
            bestScore = score;
            bestUrl = resolved;
          }
        } catch {
          // Ignore invalid srcset entries.
        }
      }
    }
    return bestUrl;
  }

  function bestSrcsetUrl(img) {
    return bestUrlFromSrcsetString(img.getAttribute("srcset"));
  }

  function collectHighResCandidates(el, primaryUrl = "") {
    const out = [];
    const seen = new Set();
    const add = (raw) => {
      if (!raw || typeof raw !== "string") return;
      try {
        const resolved = new URL(raw.trim(), location.href).href;
        if (
          /^https?:\/\//i.test(resolved) &&
          !/\.svg(?:\?|#|$)/i.test(resolved) &&
          !seen.has(resolved)
        ) {
          seen.add(resolved);
          out.push(resolved);
        }
      } catch {
        // Ignore invalid URL.
      }
    };

    const anchor = el?.closest?.("a[href]");
    if (anchor) {
      const href = anchor.getAttribute("href") || "";
      try {
        const resolved = new URL(href, location.href).href;
        if (IMAGE_LINK_RE.test(resolved)) add(resolved);
      } catch {
        // Ignore invalid href.
      }
    }

    if (el instanceof Element) {
      for (const attr of HD_DATA_ATTRS) {
        const val = el.getAttribute(attr);
        if (val) add(val);
      }
    }

    if (el instanceof HTMLImageElement) {
      const picture = el.closest?.("picture");
      if (picture) {
        for (const source of picture.querySelectorAll("source[srcset]")) {
          const best = bestUrlFromSrcsetString(source.getAttribute("srcset"));
          if (best) add(best);
        }
      }
      const imgBest = bestSrcsetUrl(el);
      if (imgBest) add(imgBest);
    }

    if (primaryUrl) add(primaryUrl);
    return out;
  }

  function imageUrl(img) {
    return bestSrcsetUrl(img) || img.currentSrc || img.src || "";
  }

  function visibleMediaRect(el) {
    const raw = el.getBoundingClientRect();
    let left = raw.left;
    let top = raw.top;
    let right = raw.right;
    let bottom = raw.bottom;

    let parent = el.parentElement;
    while (parent && parent !== document.body && parent !== document.documentElement) {
      const style = getComputedStyle(parent);
      const clipsX = /(?:hidden|clip|auto|scroll)/.test(style.overflowX);
      const clipsY = /(?:hidden|clip|auto|scroll)/.test(style.overflowY);
      if (clipsX || clipsY) {
        const ar = parent.getBoundingClientRect();
        if (ar.width > 0 && ar.height > 0) {
          if (clipsX) {
            left = Math.max(left, ar.left);
            right = Math.min(right, ar.right);
          }
          if (clipsY) {
            top = Math.max(top, ar.top);
            bottom = Math.min(bottom, ar.bottom);
          }
        }
      }
      parent = parent.parentElement;
    }

    return {
      left,
      top,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    };
  }

  function extractSingleBgUrl(bgImage) {
    if (!bgImage || bgImage === "none") return "";
    const match = bgImage.trim().match(BG_URL_RE);
    if (!match) return "";
    const url = match[1];
    if (/\.svg(?:\?|#|$)/i.test(url)) return "";
    return url;
  }

  /**
   * React Native Web (notably X / Twitter feed photos AND lightbox photos) renders
   * the visible photo via CSS `background-image` on a sibling `<div>` while keeping
   * the `<img>` at `opacity: 0` for accessibility/context menu. Detect that visible
   * twin so X photos work seamlessly without letting genuinely hidden images through.
   */
  function hasVisibleBgTwin(img, imgRect) {
    let container = img.parentElement;
    for (let depth = 0; container && depth < 2; depth += 1) {
      if (container === document.body || container === document.documentElement) break;
      const cst = getComputedStyle(container);
      if (
        cst.display === "none" ||
        cst.visibility === "hidden" ||
        Number(cst.opacity) < 0.05
      ) {
        return false;
      }
      const candidates = [container, ...Array.from(container.children).slice(0, 8)];
      for (const node of candidates) {
        if (node === img || !(node instanceof Element)) continue;
        const st = getComputedStyle(node);
        if (
          st.display === "none" ||
          st.visibility === "hidden" ||
          Number(st.opacity) < 0.05
        ) {
          continue;
        }
        const bgUrl = extractSingleBgUrl(st.backgroundImage);
        if (!bgUrl) continue;
        const r = node.getBoundingClientRect();
        if (
          r.width >= MIN_SIZE &&
          r.height >= MIN_SIZE &&
          r.right > imgRect.left + 12 &&
          r.left < imgRect.right - 12 &&
          r.bottom > imgRect.top + 12 &&
          r.top < imgRect.bottom - 12
        ) {
          return true;
        }
      }
      container = container.parentElement;
    }
    return false;
  }

  function isDecorativeBlur(style) {
    const filter = style?.filter;
    if (!filter || filter === "none") return false;
    const match = filter.match(/blur\(\s*([\d.]+)px\s*\)/i);
    return Boolean(match && parseFloat(match[1]) >= 8);
  }

  function isInsideVisibleBarPlayer(el) {
    if (!(el instanceof Element)) return false;
    let cur = el.parentElement;
    for (let depth = 0; cur && depth < 7; depth += 1) {
      if (cur === document.body || cur === document.documentElement) break;
      const barBtn = cur.querySelector?.("[data-linkr2-bar-btn]");
      if (barBtn) {
        const br = barBtn.getBoundingClientRect();
        if (br.width > 0 && br.height > 0) {
          // Confirm this ancestor is actually a single-player container, not a huge page wrapper.
          const cr = cur.getBoundingClientRect();
          if (cr.width <= window.innerWidth * 1.15 && cr.height <= window.innerHeight * 1.15) {
            return true;
          }
        }
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isEligibleImg(img) {
    if (!(img instanceof HTMLImageElement) || !img.isConnected) return false;
    if (img.complete && img.naturalWidth === 0) return false;
    const url = imageUrl(img);
    if (!/^https?:\/\//i.test(url) || /\.svg(?:\?|#|$)/i.test(url)) return false;
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width < MIN_SIZE || height < MIN_SIZE) return false;
    const rect = visibleMediaRect(img);
    if (rect.width < MIN_SIZE || rect.height < MIN_SIZE) return false;
    if (
      rect.bottom <= 0 ||
      rect.right <= 0 ||
      rect.top >= window.innerHeight ||
      rect.left >= window.innerWidth
    ) {
      return false;
    }
    const style = getComputedStyle(img);
    if (style.display === "none" || style.visibility === "hidden") return false;
    if (isDecorativeBlur(style)) return false;
    if (isInsideVisibleBarPlayer(img)) return false;
    if (Number(style.opacity) === 0) {
      return hasVisibleBgTwin(img, rect);
    }
    return true;
  }

  function matchEligibleBgElement(el) {
    if (!(el instanceof Element) || !el.isConnected) return null;
    if (el === host || host.contains(el)) return null;
    if (SKIP_BG_TAGS.has(el.tagName)) return null;
    const st = getComputedStyle(el);
    if (
      st.display === "none" ||
      st.visibility === "hidden" ||
      Number(st.opacity) < 0.05 ||
      isDecorativeBlur(st)
    ) {
      return null;
    }
    if (isInsideVisibleBarPlayer(el)) return null;
    const url = extractSingleBgUrl(st.backgroundImage);
    if (!url) return null;
    if (st.backgroundRepeat === "repeat") return null;
    const rect = visibleMediaRect(el);
    if (rect.width < MIN_SIZE || rect.height < MIN_SIZE) return null;
    if (rect.height > window.innerHeight * 1.4) return null;
    if (
      rect.bottom <= 0 ||
      rect.right <= 0 ||
      rect.top >= window.innerHeight ||
      rect.left >= window.innerWidth
    ) {
      return null;
    }
    return {
      kind: "bg",
      el,
      url,
      alt: el.getAttribute("aria-label") || el.getAttribute("title") || "",
    };
  }

  function isAudioOnlyVideo(video) {
    if (!(video instanceof HTMLVideoElement)) return false;
    // Once metadata is loaded (readyState >= 1), 0x0 intrinsic video dimensions prove there is no video track
    // (e.g. Douyin 图文 photo carousels play BGM via an invisible/transparent audio-only <video> element).
    if (
      video.readyState >= 1 &&
      (video.videoWidth === 0 || video.videoHeight === 0)
    ) {
      return true;
    }
    const src = video.currentSrc || video.src || "";
    if (/\.(?:mp3|m4a|aac|ogg|wav|flac)(?:\?|#|$)/i.test(src)) return true;
    return false;
  }

  function isVisibleBarElement(bar, playerRoot) {
    if (!(bar instanceof Element) || !bar.isConnected) return false;
    const br = bar.getBoundingClientRect();
    if (br.width < 20 || br.height < 14) return false;
    let cur = bar;
    for (let depth = 0; cur && depth < 6; depth += 1) {
      const st = getComputedStyle(cur);
      if (st.display === "none" || st.visibility === "hidden") return false;
      if (cur === playerRoot || cur === document.body) break;
      cur = cur.parentElement;
    }
    return true;
  }

  function hasEmbeddedBarForVideo(video) {
    if (!video) return false;
    const mounted = videoBarMap.get(video);
    if (mounted && mounted.isConnected) {
      const mr = mounted.getBoundingClientRect();
      if (
        mr.width > 0 &&
        mr.height > 0 &&
        isVisibleBarElement(mounted.parentElement, null)
      ) {
        return true;
      }
    }
    const player = findVideoPlayerContainer(video);
    if (!player || player.querySelectorAll("video").length > 1) return false;
    const found = player.querySelector("[data-linkr2-bar-btn]");
    if (!found) return false;
    const fr = found.getBoundingClientRect();
    return fr.width > 0 && fr.height > 0 && isVisibleBarElement(found.parentElement, player);
  }

  function isEligibleFloatingVideo(video) {
    if (!(video instanceof HTMLVideoElement) || !video.isConnected) return false;
    // Try mounting a bottom control-bar button first; if a bar exists, NEVER show floating corner button!
    if (tryMountBarForVideo(video) || hasEmbeddedBarForVideo(video)) return false;
    if (!video.paused) return false;
    if (video.readyState < 2) return false;
    if (video.videoWidth < MIN_SIZE || video.videoHeight < MIN_SIZE) return false;
    const rect = visibleMediaRect(video);
    if (rect.width < MIN_SIZE || rect.height < MIN_SIZE) return false;
    if (
      rect.bottom <= 0 ||
      rect.right <= 0 ||
      rect.top >= window.innerHeight ||
      rect.left >= window.innerWidth
    ) {
      return false;
    }
    const style = getComputedStyle(video);
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number(style.opacity) !== 0
    );
  }

  function pointInsideRect(x, y, rect, pad = 0) {
    return (
      x >= rect.left - pad &&
      x <= rect.right + pad &&
      y >= rect.top - pad &&
      y <= rect.bottom + pad
    );
  }

  function mediaDescriptorForElement(el, includeVideo) {
    if (el instanceof HTMLImageElement && isEligibleImg(el)) {
      return { kind: "img", el, url: imageUrl(el), alt: el.alt || "" };
    }
    if (includeVideo && el instanceof HTMLVideoElement) {
      // Ensure bottom bar embedding runs immediately on hover even while playing!
      if (tryMountBarForVideo(el) || hasEmbeddedBarForVideo(el)) {
        return null;
      }
      if (isEligibleFloatingVideo(el)) {
        return { kind: "video", el, url: "", alt: "" };
      }
    }
    return null;
  }

  function parseBgAlpha(bg) {
    if (!bg || bg === "transparent") return 0;
    const rgba = bg.match(/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/i);
    if (rgba) return parseFloat(rgba[1]) || 0;
    if (/^rgb\(/i.test(bg)) return 1;
    const slash = bg.match(/\/\s*([\d.]+)(%?)\s*\)$/);
    if (slash) {
      const val = parseFloat(slash[1]) || 0;
      return slash[2] === "%" ? val / 100 : val;
    }
    return 1;
  }

  /**
   * Detects opaque floating UI panels (hover popovers, profile dropdowns, sticky
   * navbars, frosted glass headers, drawers, dialogs) that should NEVER be pierced
   * or overlaid by a background image's capture button.
   */
  function isOpaquePanelBarrier(el) {
    if (!(el instanceof Element) || el === host || host.contains(el)) return false;
    const tag = el.tagName;
    if (
      tag === "HTML" ||
      tag === "BODY" ||
      tag === "IMG" ||
      tag === "VIDEO" ||
      tag === "PICTURE" ||
      tag === "CANVAS"
    ) {
      return false;
    }
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden") return false;
    const opacity = Number(st.opacity);
    if (!Number.isFinite(opacity) || opacity < 0.15) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 36) return false;

    const alpha = parseBgAlpha(st.backgroundColor) * opacity;
    const blurVal = st.backdropFilter || st.webkitBackdropFilter || "";
    const hasBlur = Boolean(blurVal && blurVal !== "none" && /blur\(/i.test(blurVal));

    // Solid opaque panel (e.g. Douyin profile popover, dropdown menu, sticky header, drawer)
    if (alpha >= 0.82 && (r.width >= 120 || r.height >= 72)) return true;
    // Frosted glass header / popover (e.g. X sticky bar, macOS-style blur sheet)
    if (hasBlur && alpha >= 0.35 && (r.width >= 120 || r.height >= 44)) return true;
    // Semantic floating UI surfaces
    const role = el.getAttribute("role");
    if (
      (role === "dialog" ||
        role === "menu" ||
        role === "listbox" ||
        el.getAttribute("aria-modal") === "true" ||
        tag === "HEADER" ||
        tag === "NAV" ||
        tag === "ASIDE") &&
      (alpha >= 0.5 || hasBlur) &&
      (r.width >= 100 || r.height >= 40)
    ) {
      return true;
    }
    return false;
  }

  function isActiveVideoBarrier(video) {
    if (!(video instanceof HTMLVideoElement) || !video.isConnected) return false;
    if (isAudioOnlyVideo(video)) return false;
    const st = getComputedStyle(video);
    if (st.display === "none" || st.visibility === "hidden") return false;
    const opacity = Number(st.opacity);
    if (!Number.isFinite(opacity) || opacity < 0.1) return false;
    const r = video.getBoundingClientRect();
    if (r.width < MIN_SIZE || r.height < MIN_SIZE) return false;
    if (hasEmbeddedBarForVideo(video)) return true;
    // Any playing / auto-playing video (even while buffering readyState 0) or frame-rendered video
    // covers any buried poster/cover <img> beneath it!
    if (!video.paused) return true;
    if (video.readyState >= 2 && video.videoWidth >= MIN_SIZE) return true;
    return false;
  }

  function isPointOccludedByOpaquePanel(x, y, mediaEl) {
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) {
      return false;
    }
    const stack = document.elementsFromPoint(x, y);
    for (const el of stack) {
      if (el === host || host.contains(el)) continue;
      if (el === mediaEl || el.contains(mediaEl) || mediaEl.contains(el)) {
        return false;
      }
      if (el instanceof HTMLVideoElement && isActiveVideoBarrier(el)) return true;
      if (isOpaquePanelBarrier(el)) return true;
    }
    return false;
  }

  function findContainedMediaAt(container, x, y, includeVideo) {
    if (!(container instanceof Element)) return null;
    if (container === document.body || container === document.documentElement) {
      return null;
    }
    const box = container.getBoundingClientRect?.();
    if (
      !box ||
      box.width > window.innerWidth * 1.15 ||
      box.height > window.innerHeight * 1.45
    ) {
      return null;
    }
    const mediaEls = container.querySelectorAll?.(
      includeVideo ? "img, video" : "img",
    );
    if (!mediaEls || mediaEls.length === 0 || mediaEls.length > 80) return null;
    for (const item of mediaEls) {
      if (
        item instanceof HTMLVideoElement &&
        pointInsideRect(x, y, item.getBoundingClientRect()) &&
        isActiveVideoBarrier(item)
      ) {
        return null;
      }
    }
    let bestDesc = null;
    let bestArea = Infinity;
    for (const item of mediaEls) {
      const ir = item.getBoundingClientRect();
      if (!pointInsideRect(x, y, ir)) continue;
      const desc = mediaDescriptorForElement(item, includeVideo);
      if (!desc) continue;
      const area = ir.width * ir.height;
      if (area < bestArea) {
        bestArea = area;
        bestDesc = desc;
      }
    }
    return bestDesc;
  }

  function findEligibleMediaAt(x, y, fallbackTarget, { includeVideo = false } = {}) {
    if (Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0)) {
      const stack = document.elementsFromPoint(x, y);
      let firstBgCandidate = null;
      let hitOpaqueBarrier = false;

      for (let i = 0; i < stack.length; i += 1) {
        const el = stack[i];
        if (el === host || host.contains(el)) continue;
        const direct = mediaDescriptorForElement(el, includeVideo);
        if (direct) return direct;
        // An active/playing or bar-mounted <video> is a visual barrier: NEVER pierce
        // through it to grab a buried poster/cover <img> underneath (e.g. Douyin / Bilibili hover preview)!
        if (el instanceof HTMLVideoElement && isActiveVideoBarrier(el)) {
          hitOpaqueBarrier = true;
          break;
        }
        if (!firstBgCandidate) {
          firstBgCandidate = matchEligibleBgElement(el);
        }
        if (el.shadowRoot) {
          for (const shadowEl of el.shadowRoot.elementsFromPoint(x, y)) {
            const shadowMedia = mediaDescriptorForElement(shadowEl, includeVideo);
            if (shadowMedia) return shadowMedia;
          }
        }
        // Check contained pointer-events:none media inside the front-most layers BEFORE
        // stopping on this container's own opaque backdrop (e.g. Douyin 图文 carousel card).
        if (i < 6) {
          const contained = findContainedMediaAt(el, x, y, includeVideo);
          if (contained) return contained;
        }
        // Stop piercing once we hit an opaque UI panel (popover, dropdown, sticky navbar, modal)
        // so background images hidden behind it NEVER bleed through!
        if (isOpaquePanelBarrier(el)) {
          hitOpaqueBarrier = true;
          break;
        }
      }

      if (firstBgCandidate) return firstBgCandidate;

      // If we hit an opaque barrier over (x, y), do NOT fall back to fallbackTarget behind it.
      if (hitOpaqueBarrier) return null;
    }

    if (fallbackTarget) {
      const direct = mediaDescriptorForElement(fallbackTarget, includeVideo);
      if (direct) return direct;
      const bg = matchEligibleBgElement(fallbackTarget);
      if (bg) return bg;
    }
    return null;
  }

  function resolveDraggedMedia(event) {
    if (!paired) return null;
    const rawTarget = event.composedPath?.()[0] || event.target;
    if (!rawTarget || rawTarget.nodeType === Node.TEXT_NODE) return null;
    if (rawTarget === host || toast.contains(rawTarget)) {
      return null;
    }
    const selectionText = window.getSelection?.()?.toString().trim();
    if (selectionText && !(rawTarget instanceof HTMLImageElement)) return null;

    if (rawTarget instanceof HTMLImageElement && isEligibleImg(rawTarget)) {
      return { kind: "img", el: rawTarget, url: imageUrl(rawTarget), alt: rawTarget.alt || "" };
    }
    const atPoint = findEligibleMediaAt(event.clientX, event.clientY, rawTarget, {
      includeVideo: false,
    });
    if (atPoint) return atPoint;

    if (rawTarget instanceof Element) {
      const imgs = rawTarget.querySelectorAll("img");
      if (imgs.length > 0 && imgs.length <= 40) {
        for (const img of imgs) {
          if (
            isEligibleImg(img) &&
            ((event.clientX === 0 && event.clientY === 0) ||
              pointInsideRect(
                event.clientX,
                event.clientY,
                img.getBoundingClientRect(),
                12,
              ))
          ) {
            return { kind: "img", el: img, url: imageUrl(img), alt: img.alt || "" };
          }
        }
        if (imgs.length === 1 && isEligibleImg(imgs[0])) {
          return { kind: "img", el: imgs[0], url: imageUrl(imgs[0]), alt: imgs[0].alt || "" };
        }
      }
    }

    if (
      reticleMedia &&
      reticleMedia.kind !== "video" &&
      reticleMedia.el.isConnected &&
      ((event.clientX === 0 && event.clientY === 0) ||
        pointInsideRect(
          event.clientX,
          event.clientY,
          reticleMedia.el.getBoundingClientRect(),
          12,
        ))
    ) {
      return reticleMedia;
    }
    return null;
  }

  /* -------------------------------------------------------------------------
   * 7. Option + Right-Click Concentric Focus Reticle & Tactile Micro-Feedback
   * ------------------------------------------------------------------------- */
  function defaultDropSlot() {
    const slots = effectiveDropSlots();
    return slots.find((s) => s.isDefault) || slots[0] || null;
  }

  function parseCornerRadiusPx(raw, refSize) {
    if (!raw) return 0;
    const token = String(raw).trim().split(/\s+/)[0];
    if (!token) return 0;
    if (token.endsWith("%")) {
      const pct = parseFloat(token);
      return Number.isFinite(pct) && pct > 0
        ? Math.min(refSize / 2, (refSize * pct) / 100)
        : 0;
    }
    const px = parseFloat(token);
    return Number.isFinite(px) && px > 0 ? px : 0;
  }

  function readElementCornerRadii(el, refSize) {
    const st = getComputedStyle(el);
    return [
      parseCornerRadiusPx(st.borderTopLeftRadius, refSize),
      parseCornerRadiusPx(st.borderTopRightRadius, refSize),
      parseCornerRadiusPx(st.borderBottomRightRadius, refSize),
      parseCornerRadiusPx(st.borderBottomLeftRadius, refSize),
    ];
  }

  function resolveMediaRadii(el, rect) {
    const refSize = Math.min(rect.width, rect.height);
    let radii = readElementCornerRadii(el, refSize);
    if (Math.max(...radii) < 0.5) {
      let cur = el.parentElement;
      for (let depth = 0; cur && depth < 3; depth += 1) {
        if (cur === document.body || cur === document.documentElement) break;
        const st = getComputedStyle(cur);
        if (/(?:hidden|clip)/.test(st.overflowX) || /(?:hidden|clip)/.test(st.overflowY)) {
          const ar = cur.getBoundingClientRect();
          if (
            Math.abs(ar.left - rect.left) <= 8 &&
            Math.abs(ar.right - rect.right) <= 8 &&
            Math.abs(ar.top - rect.top) <= 8 &&
            Math.abs(ar.bottom - rect.bottom) <= 8
          ) {
            const parentRadii = readElementCornerRadii(cur, refSize);
            if (Math.max(...parentRadii) >= 0.5) {
              radii = parentRadii;
              break;
            }
          }
        }
        cur = cur.parentElement;
      }
    }
    const hasRadius = Math.max(...radii) >= 0.5;
    const maxR = Math.max(4, Math.floor(refSize / 2));
    const outer = hasRadius
      ? radii.map((r) => `${Math.round(Math.min(r > 0 ? r + 2 : 3, maxR + 2))}px`).join(" ")
      : "3px";
    const inner = hasRadius
      ? radii.map((r) => `${Math.round(Math.min(r, maxR))}px`).join(" ")
      : "0px";
    return { outer, inner };
  }

  function syncReticleTargetMeta(media = reticleMedia) {
    const slot = defaultDropSlot();
    const local = isLocalSlot(slot);
    const kind = local ? "local" : "r2";
    reticle.dataset.kind = kind;
    cursorTag.dataset.kind = kind;
    const destName = slot
      ? slot.label || slot.spaceName || slot.bucket || "LinkR2"
      : "LinkR2";
    tagAction.textContent = media?.kind === "video" ? "右键截帧" : "右键";
    tagDest.textContent = destName;
  }

  function positionCursorTag(clientX, clientY) {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    if (clientX === 0 && clientY === 0 && reticleMedia?.el?.isConnected) {
      const r = visibleMediaRect(reticleMedia.el);
      clientX = r.left + r.width / 2;
      clientY = r.top + r.height / 2;
    }
    const tagW = cursorTag.offsetWidth || 112;
    const tagH = cursorTag.offsetHeight || 24;
    const pad = 10;
    let x = clientX + 14;
    let y = clientY + 14;
    if (x + tagW > window.innerWidth - pad) {
      x = Math.max(pad, clientX - tagW - 12);
    }
    if (y + tagH > window.innerHeight - pad) {
      y = Math.max(pad, clientY - tagH - 12);
    }
    cursorTag.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }

  function syncReticleGeometry({ snap = false } = {}) {
    if (!reticleMedia || !reticleMedia.el.isConnected) {
      hideReticle();
      return false;
    }
    const el = reticleMedia.el;
    if (
      reticleMedia.kind === "video" &&
      el instanceof HTMLVideoElement &&
      (!el.paused || hasEmbeddedBarForVideo(el))
    ) {
      hideReticle();
      return false;
    }
    if (
      reticleMedia.kind === "img" &&
      el instanceof HTMLImageElement &&
      !isEligibleImg(el)
    ) {
      hideReticle();
      return false;
    }
    const rect = visibleMediaRect(el);
    if (
      rect.width < MIN_SIZE ||
      rect.height < MIN_SIZE ||
      rect.bottom <= 0 ||
      rect.right <= 0 ||
      rect.top >= window.innerHeight ||
      rect.left >= window.innerWidth
    ) {
      hideReticle();
      return false;
    }

    const left = Math.max(1, rect.left - 2);
    const top = Math.max(1, rect.top - 2);
    const right = Math.min(window.innerWidth - 1, rect.right + 2);
    const bottom = Math.min(window.innerHeight - 1, rect.bottom + 2);
    const width = Math.max(0, right - left);
    const height = Math.max(0, bottom - top);
    if (width < 24 || height < 24) {
      hideReticle();
      return false;
    }

    const { outer } = resolveMediaRadii(el, rect);
    if (snap) {
      reticle.dataset.snap = "true";
    }
    reticle.style.left = `${Math.round(left)}px`;
    reticle.style.top = `${Math.round(top)}px`;
    reticle.style.width = `${Math.round(width)}px`;
    reticle.style.height = `${Math.round(height)}px`;
    reticle.style.borderRadius = outer;
    if (snap) {
      void reticle.offsetWidth;
      if (reticleSnapRaf) cancelAnimationFrame(reticleSnapRaf);
      reticleSnapRaf = requestAnimationFrame(() => {
        reticleSnapRaf = 0;
        reticle.dataset.snap = "false";
      });
    }
    return true;
  }

  function showReticle(media, clientX, clientY) {
    if (!paired || dragContext || shotActive || !media?.el?.isConnected) return;
    const wasHidden = reticle.dataset.show !== "true";
    reticleMedia = media;
    reticle.dataset.mediaKind = media.kind;
    reticle.dataset.alt = media.alt || "";
    syncReticleTargetMeta(media);
    if (!syncReticleGeometry({ snap: wasHidden })) return;
    positionCursorTag(clientX, clientY);
    reticle.dataset.show = "true";
    cursorTag.dataset.show = "true";
  }

  function hideReticle() {
    reticleMedia = null;
    reticle.dataset.show = "false";
    reticle.dataset.mediaKind = "";
    reticle.dataset.alt = "";
    cursorTag.dataset.show = "false";
  }

  function updateReticleAt(clientX, clientY, fallbackTarget) {
    if (!paired || !altKeyHeld || dragContext || shotActive) {
      if (reticle.dataset.show === "true") hideReticle();
      return;
    }
    const media = findEligibleMediaAt(clientX, clientY, fallbackTarget, {
      includeVideo: true,
    });
    if (media) {
      showReticle(media, clientX, clientY);
    } else {
      hideReticle();
    }
  }

  function playCaptureGlint(rect, innerRadiusCss, isLocal) {
    if (REDUCED_MOTION_QUERY.matches || !rect || rect.width < 12 || rect.height < 12) {
      return;
    }
    const glint = document.createElement("div");
    glint.className = "l2-glint";
    glint.dataset.kind = isLocal ? "local" : "r2";
    glint.style.left = `${Math.round(rect.left)}px`;
    glint.style.top = `${Math.round(rect.top)}px`;
    glint.style.width = `${Math.round(rect.width)}px`;
    glint.style.height = `${Math.round(rect.height)}px`;
    glint.style.borderRadius = innerRadiusCss;

    const beam = document.createElement("div");
    beam.className = "l2-glint-beam";
    glint.append(beam);
    root.append(glint);

    beam.animate(
      [
        { transform: "translate3d(-55%, 0, 0)", opacity: 0.9 },
        { transform: "translate3d(65%, 0, 0)", opacity: 0.15 },
      ],
      { duration: 210, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
    const fade = glint.animate(
      [
        { opacity: 0.95 },
        { opacity: 0.85, offset: 0.45 },
        { opacity: 0 },
      ],
      { duration: 240, easing: "ease-out", fill: "forwards" },
    );
    fade.onfinish = () => glint.remove();
  }

  function playCaptureRipple(x, y, isLocal) {
    if (REDUCED_MOTION_QUERY.matches || !Number.isFinite(x) || !Number.isFinite(y)) {
      return;
    }
    if (x === 0 && y === 0) return;
    const ripple = document.createElement("div");
    ripple.className = "l2-ripple";
    ripple.dataset.kind = isLocal ? "local" : "r2";
    ripple.style.left = `${Math.round(x)}px`;
    ripple.style.top = `${Math.round(y)}px`;
    root.append(ripple);
    const anim = ripple.animate(
      [
        { transform: "scale(0.8)", opacity: 0.65 },
        { transform: "scale(3.1)", opacity: 0 },
      ],
      { duration: 230, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
    anim.onfinish = () => ripple.remove();
  }

  function captureImageMedia(media, { flyFromRect } = {}) {
    const url =
      media.kind === "img" && media.el instanceof HTMLImageElement
        ? imageUrl(media.el)
        : media.url;
    if (!url) return;
    const candidates = collectHighResCandidates(media.el, url);
    const thumb =
      media.el instanceof HTMLImageElement
        ? media.el.currentSrc || media.el.src || url
        : url;

    flySrcToIsland(thumb, flyFromRect);
    showToast(
      defaultSlotIsLocal() ? "正在保存到本地…" : "正在上传到 LinkR2…",
      {
        tone: "loading",
        thumbUrl: thumb,
        autoHideMs: 0,
      },
    );

    void (async () => {
      try {
        const response = await chrome.runtime.sendMessage({
          type: "CAPTURE_IMAGE",
          url,
          candidates,
          alt: media.alt || "",
          pageUrl: location.href,
          pageTitle: document.title || "",
        });
        if (!response?.ok) {
          throw new Error(response?.error || "采集失败，请重试。");
        }
        const res = response.result || {};
        const link = res.savedLocal ? "" : res.formattedLink || "";
        const hdSuffix = res.upgradedHd ? " · 高清原图" : "";
        showToast(
          res.savedLocal
            ? `已存入本地 · ${res.targetDisplay || res.spaceName || "本地空间"}${hdSuffix}`
            : `已上传到 LinkR2${hdSuffix}`,
          {
            link,
            tone: "ok",
            thumbUrl: thumb,
            autoHideMs: 5000,
          },
        );
      } catch (cause) {
        showToast(cause?.message || "采集失败，请重试。", {
          tone: "error",
          thumbUrl: thumb,
          autoHideMs: 4000,
        });
      }
    })();
  }

  /* -------------------------------------------------------------------------
   * 9. Video Frame Extraction + Universal Bottom Control-Bar Embedding
   * ------------------------------------------------------------------------- */
  function extractVideoFrameDataUrl(video) {
    try {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) return "";
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return "";
      ctx.drawImage(video, 0, 0, w, h);
      const isHuge = w * h > 2560 * 1440;
      return isHuge
        ? canvas.toDataURL("image/jpeg", 0.94)
        : canvas.toDataURL("image/png");
    } catch {
      return "";
    }
  }

  function captureVideoElement(video, { onState, flyFromRect } = {}) {
    if (!video || !video.isConnected) {
      showToast("未找到可采集的视频画面", { tone: "error", autoHideMs: 3000 });
      return;
    }
    const frameDataUrl = extractVideoFrameDataUrl(video);
    if (frameDataUrl) {
      const resLabel =
        video.videoWidth && video.videoHeight
          ? ` · ${video.videoWidth}×${video.videoHeight}`
          : "";
      flySrcToIsland(frameDataUrl, flyFromRect);
      onState?.("uploading");
      showToast(
        defaultSlotIsLocal() ? "正在保存视频帧到本地…" : "正在上传视频帧到 LinkR2…",
        {
          tone: "loading",
          thumbUrl: frameDataUrl,
          autoHideMs: 0,
        },
      );
      void (async () => {
        try {
          const response = await chrome.runtime.sendMessage({
            type: "CAPTURE_VIDEO_FRAME",
            dataUrl: frameDataUrl,
            currentTime: video.currentTime,
            pageUrl: location.href,
            pageTitle: document.title || "",
          });
          if (!response?.ok) {
            throw new Error(response?.error || "视频帧采集失败，请重试。");
          }
          const res = response.result || {};
          const link = res.savedLocal ? "" : res.formattedLink || "";
          onState?.("done", { link });
          showToast(
            res.savedLocal
              ? `视频帧已存入本地 · ${res.targetDisplay || res.spaceName || "本地空间"}${resLabel}`
              : `已上传视频帧${resLabel}`,
            {
              link,
              tone: "ok",
              thumbUrl: frameDataUrl,
              autoHideMs: 5000,
            },
          );
        } catch (cause) {
          onState?.("idle");
          showToast(cause?.message || "视频帧采集失败，请重试。", {
            tone: "error",
            thumbUrl: frameDataUrl,
            autoHideMs: 4000,
          });
        }
      })();
      return;
    }

    // Cross-origin tainted video fallback -> cropped captureVisibleTab.
    const vRect = visibleMediaRect(video);
    const cropRect = {
      x: Math.max(0, vRect.left),
      y: Math.max(0, vRect.top),
      width: Math.min(window.innerWidth, vRect.right) - Math.max(0, vRect.left),
      height: Math.min(window.innerHeight, vRect.bottom) - Math.max(0, vRect.top),
    };
    if (cropRect.width < 12 || cropRect.height < 12) return;
    hideReticle();
    toast.dataset.show = "false";
    onState?.("uploading");
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void (async () => {
          try {
            const response = await chrome.runtime.sendMessage({
              type: "CAPTURE_SCREENSHOT_RECT",
              rect: cropRect,
              viewport: {
                width: window.innerWidth,
                height: window.innerHeight,
              },
              isVideoFrame: true,
            });
            if (!response?.ok) {
              throw new Error(response?.error || "视频帧采集失败，请重试。");
            }
            const res = response.result || {};
            const link = res.savedLocal ? "" : res.formattedLink || "";
            onState?.("done", { link });
            showToast(
              res.savedLocal
                ? `视频帧已存入本地 · ${res.targetDisplay || res.spaceName || "本地空间"}`
                : `视频帧已上传到 ${res.targetDisplay || "LinkR2"}`,
              {
                link,
                tone: "ok",
                thumbUrl: res.thumbDataUrl || "",
                autoHideMs: 5000,
              },
            );
          } catch (cause) {
            onState?.("idle");
            showToast(cause?.message || "视频帧采集失败，请重试。", {
              tone: "error",
              autoHideMs: 4000,
            });
          }
        })();
      });
    });
  }

  const BAR_BTN_STYLE = `
    :host {
      box-sizing: border-box;
      position: relative;
      font-family: var(--l2-bar-font, ${DEFAULT_UI_FONT});
    }
    .l2-bar-btn {
      all: unset;
      box-sizing: border-box;
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 100%;
      translate: 0 var(--l2-align-y, 0px);
      color: rgba(255, 255, 255, 0.84);
      cursor: pointer;
      transition: color 140ms ease, transform 140ms ease;
    }
    .l2-bar-btn:hover {
      color: #ffffff;
    }
    .l2-bar-btn:active {
      transform: scale(0.92);
    }
    .l2-bar-btn:disabled {
      cursor: progress;
    }
    .l2-bar-logo {
      display: block;
      border-radius: 5px;
      pointer-events: none;
      opacity: 0.92;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28);
      transition: opacity 150ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .l2-bar-btn:hover .l2-bar-logo {
      opacity: 1;
      transform: scale(1.06);
    }
    .l2-bar-svg {
      display: block;
      transition: opacity 140ms ease, transform 180ms ease;
    }
    .l2-bar-btn[data-state="uploading"] .l2-bar-logo,
    .l2-bar-btn[data-state="done"] .l2-bar-logo {
      opacity: 0;
      transform: scale(0.6);
    }
    .l2-bar-spin {
      position: absolute;
      width: 13px;
      height: 13px;
      border: 1.6px solid rgba(255, 255, 255, 0.28);
      border-top-color: #60a5fa;
      border-radius: 50%;
      opacity: 0;
      pointer-events: none;
    }
    .l2-bar-btn[data-state="uploading"] .l2-bar-spin {
      opacity: 1;
      animation: l2-bar-spin 700ms linear infinite;
    }
    .l2-bar-ok {
      position: absolute;
      color: #34d399;
      opacity: 0;
      transform: scale(0.6);
      pointer-events: none;
      transition: opacity 150ms ease, transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .l2-bar-btn[data-state="done"] .l2-bar-ok {
      opacity: 1;
      transform: scale(1);
    }
    .l2-bar-tip {
      position: absolute;
      bottom: calc(100% + 12px);
      left: 50%;
      transform: translate(-50%, 4px);
      padding: 4px 8px;
      border-radius: 6px;
      background: rgba(20, 21, 25, 0.92);
      color: #ffffff;
      font-size: 11.5px;
      font-weight: 500;
      line-height: 1.3;
      white-space: nowrap;
      pointer-events: none;
      opacity: 0;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
      transition: opacity 140ms ease, transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .l2-bar-btn:hover .l2-bar-tip,
    .l2-bar-btn:focus-visible .l2-bar-tip {
      opacity: 1;
      transform: translate(-50%, 0);
    }
    @keyframes l2-bar-spin {
      to { transform: rotate(360deg); }
    }
  `;

  function buildPlayerBarButton(spec, playerRoot, boundVideo) {
    const wrapper = document.createElement("div");
    if (spec.hostClass) wrapper.className = spec.hostClass;
    wrapper.dataset.linkr2BarBtn = spec.name || "generic";
    wrapper.dataset.linkr2Instance = INSTANCE_ID;
    if (spec.width) wrapper.style.width = spec.width;
    if (spec.height) wrapper.style.height = spec.height;
    wrapper.style.display = "inline-flex";
    wrapper.style.alignItems = "center";
    wrapper.style.justifyContent = "center";
    wrapper.style.alignSelf = "center";
    wrapper.style.flex = "none";
    wrapper.style.verticalAlign = "middle";
    if (spec.marginRight) wrapper.style.marginRight = spec.marginRight;
    if (syncedUiFontFamily) {
      wrapper.style.setProperty("--l2-bar-font", syncedUiFontFamily);
    }

    const shadow = wrapper.attachShadow({ mode: "open" });
    const styleEl = document.createElement("style");
    styleEl.textContent = BAR_BTN_STYLE;
    shadow.append(styleEl);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "l2-bar-btn";
    btn.dataset.state = "idle";
    btn.setAttribute("aria-label", "采集当前画面到 LinkR2");

    const szNum = spec.iconSize || 16;
    const sz = String(szNum);
    const logoImg = document.createElement("img");
    logoImg.className = "l2-bar-logo";
    logoImg.src = chrome.runtime.getURL("assets/linkr2-icon.svg");
    logoImg.alt = "";
    logoImg.width = szNum;
    logoImg.height = szNum;

    const spin = document.createElement("span");
    spin.className = "l2-bar-spin";

    const okSvg = makeSvg(
      "0 0 24 24",
      [{ tag: "path", attrs: { d: "M5 13l4 4L19 7" } }],
      "l2-bar-svg l2-bar-ok",
    );
    okSvg.setAttribute("width", sz);
    okSvg.setAttribute("height", sz);

    const tip = document.createElement("span");
    tip.className = "l2-bar-tip";
    tip.textContent = "采集当前画面";

    btn.append(logoImg, spin, okSvg, tip);
    shadow.append(btn);

    let doneReset = null;
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!paired || btn.dataset.state === "uploading") return;
      const video =
        (boundVideo && boundVideo.isConnected ? boundVideo : null) ||
        (playerRoot &&
          playerRoot.querySelector?.(spec.videoSelector || "video")) ||
        document.querySelector("video");
      captureVideoElement(video, {
        flyFromRect: wrapper.getBoundingClientRect(),
        onState: (state) => {
          if (doneReset) {
            clearTimeout(doneReset);
            doneReset = null;
          }
          btn.dataset.state = state;
          btn.disabled = state === "uploading";
          if (state === "done") {
            tip.textContent = "已上传到 LinkR2";
            doneReset = setTimeout(() => {
              btn.dataset.state = "idle";
              tip.textContent = "采集当前画面";
              doneReset = null;
            }, 1800);
          } else if (state === "idle") {
            tip.textContent = "采集当前画面";
          }
        },
      });
    });

    return wrapper;
  }

  function findVideoPlayerContainer(video) {
    if (!video || !video.isConnected) return null;
    if (HOST_VIDEO_ADAPTER?.playerSelector) {
      const matched = video.closest?.(HOST_VIDEO_ADAPTER.playerSelector);
      if (matched) return matched;
    }
    for (const adapter of GENERIC_VIDEO_BAR_ADAPTERS) {
      const matched = video.closest?.(adapter.playerSelector);
      if (matched) return matched;
    }
    const vr = video.getBoundingClientRect();
    let best = null;
    let cur = video.parentElement;
    for (let depth = 0; cur && depth < 6; depth += 1) {
      if (cur === document.body || cur === document.documentElement) break;
      if (cur.querySelectorAll("video").length > 1) break;
      const cr = cur.getBoundingClientRect();
      if (
        vr.width > 0 &&
        cr.width <= vr.width * 1.35 + 40 &&
        cr.height <= vr.height * 1.35 + 80
      ) {
        best = cur;
      } else {
        break;
      }
      cur = cur.parentElement;
    }
    return best;
  }

  function alignBarButtonToSiblings(wrapper) {
    if (!(wrapper instanceof Element) || !wrapper.isConnected) return;
    const bar = wrapper.parentElement;
    if (!bar || !bar.isConnected) return;
    const logo = wrapper.shadowRoot?.querySelector(".l2-bar-logo");
    if (!logo) return;
    const lr = logo.getBoundingClientRect();
    if (lr.width < 8 || lr.height < 8) return;

    const barRect = bar.getBoundingClientRect();
    const centers = [];
    for (const sib of Array.from(bar.children)) {
      if (sib === wrapper || sib.hasAttribute?.("data-linkr2-bar-btn")) continue;
      const st = getComputedStyle(sib);
      if (
        st.display === "none" ||
        st.visibility === "hidden" ||
        Number(st.opacity) < 0.05
      ) {
        continue;
      }
      const sr = sib.getBoundingClientRect();
      if (sr.width < 10 || sr.height < 10) continue;

      // Prefer the rendered visual glyph (svg / icon / quality text) inside the sibling control
      // so wrappers with extra padding or hidden popups never skew vertical alignment.
      let visualRect = null;
      const glyphs = sib.querySelectorAll?.(
        'svg, img, [class*="btn-icon"], [class*="result"]',
      );
      if (glyphs) {
        for (const glyph of glyphs) {
          const gst = getComputedStyle(glyph);
          if (
            gst.display === "none" ||
            gst.visibility === "hidden" ||
            Number(gst.opacity) < 0.05
          ) {
            continue;
          }
          const gr = glyph.getBoundingClientRect();
          if (
            gr.width >= 10 &&
            gr.width <= 120 &&
            gr.height >= 10 &&
            gr.height <= 42 &&
            gr.top >= barRect.top - 10 &&
            gr.bottom <= barRect.bottom + 10
          ) {
            visualRect = gr;
            break;
          }
        }
      }
      if (!visualRect && sr.height >= 12 && sr.height <= 48) {
        visualRect = sr;
      }
      if (visualRect) {
        centers.push(visualRect.top + visualRect.height / 2);
        if (centers.length >= 6) break;
      }
    }
    if (centers.length === 0) return;

    centers.sort((a, b) => a - b);
    const targetCenterY = centers[Math.floor(centers.length / 2)];
    const currentShift =
      parseFloat(wrapper.style.getPropertyValue("--l2-align-y")) || 0;
    const unshiftedCenterY = lr.top + lr.height / 2 - currentShift;
    const delta = targetCenterY - unshiftedCenterY;
    if (Math.abs(delta) > 16) return;
    const nextShift = Math.abs(delta) >= 0.5 ? Math.round(delta * 2) / 2 : 0;
    wrapper.style.setProperty("--l2-align-y", `${nextShift}px`);
  }

  function realignAllBarButtons() {
    for (const node of document.querySelectorAll("[data-linkr2-bar-btn]")) {
      alignBarButtonToSiblings(node);
    }
  }

  function isVisibleVideoForBar(video) {
    if (!(video instanceof HTMLVideoElement) || !video.isConnected) return false;
    if (isAudioOnlyVideo(video)) return false;
    const st = getComputedStyle(video);
    if (st.display === "none" || st.visibility === "hidden") return false;
    const opacity = Number(st.opacity);
    if (!Number.isFinite(opacity) || opacity < 0.1) return false;
    const r = video.getBoundingClientRect();
    return r.width >= MIN_SIZE && r.height >= MIN_SIZE;
  }

  function insertBarButton(bar, beforeNode, spec, playerRoot, video) {
    if (!bar || !isVisibleBarElement(bar, playerRoot)) return null;
    const existing = bar.querySelector("[data-linkr2-bar-btn]");
    if (existing) {
      if (video) videoBarMap.set(video, existing);
      alignBarButtonToSiblings(existing);
      return existing;
    }
    const node = buildPlayerBarButton(spec, playerRoot, video);
    if (beforeNode && beforeNode.parentElement === bar) {
      bar.insertBefore(node, beforeNode);
    } else if (getComputedStyle(bar).flexDirection === "row-reverse") {
      bar.append(node);
    } else {
      bar.prepend(node);
    }
    if (video) videoBarMap.set(video, node);
    requestAnimationFrame(() => alignBarButtonToSiblings(node));
    setTimeout(() => alignBarButtonToSiblings(node), 260);
    setTimeout(() => alignBarButtonToSiblings(node), 800);
    bar.addEventListener(
      "pointerenter",
      () => {
        if (!isAlive()) return;
        alignBarButtonToSiblings(node);
      },
      { passive: true, signal: sig },
    );
    // Suppress focus reticle if it was locked inside this player.
    if (
      reticleMedia &&
      (reticleMedia.el === video ||
        (playerRoot instanceof Element && playerRoot.contains(reticleMedia.el)))
    ) {
      hideReticle();
    }
    return node;
  }

  function heuristicResolveBottomBar(playerRoot, video) {
    const vr = video.getBoundingClientRect();
    const pr = playerRoot.getBoundingClientRect();
    const refBottom = Math.max(vr.bottom, pr.bottom);
    const refLeft = Math.min(vr.left, pr.left);
    const refWidth = Math.max(vr.width, pr.width);
    if (refWidth < 140 || vr.height < 90) return null;

    const btns = Array.from(
      playerRoot.querySelectorAll('button, [role="button"]'),
    ).slice(0, 40);
    const bottomBtns = btns.filter((b) => {
      if (b.closest("[data-linkr2-bar-btn]")) return false;
      const r = b.getBoundingClientRect();
      return (
        r.width >= 16 &&
        r.width <= 110 &&
        r.height >= 16 &&
        r.height <= 56 &&
        r.top >= refBottom - 68 &&
        r.bottom <= refBottom + 10
      );
    });
    if (bottomBtns.length < 2) return null;

    const rowCounts = new Map();
    for (const b of bottomBtns) {
      let child = b;
      let parent = b.parentElement;
      for (let d = 0; parent && parent !== playerRoot && d < 3; d += 1) {
        const st = getComputedStyle(parent);
        const rr = parent.getBoundingClientRect();
        if (
          (st.display.includes("flex") || st.display.includes("grid")) &&
          st.flexDirection !== "column" &&
          rr.height <= 64 &&
          rr.width >= 60
        ) {
          const entry = rowCounts.get(parent) || { count: 0, rightChild: null };
          entry.count += 1;
          const cr = child.getBoundingClientRect();
          if (cr.left >= refLeft + refWidth * 0.45 && !entry.rightChild) {
            entry.rightChild = child;
          }
          rowCounts.set(parent, entry);
          break;
        }
        child = parent;
        parent = parent.parentElement;
      }
    }

    let bestBar = null;
    let bestInfo = null;
    for (const [bar, info] of rowCounts.entries()) {
      if (info.count >= 2 && (!bestInfo || info.count > bestInfo.count)) {
        bestBar = bar;
        bestInfo = info;
      }
    }
    if (!bestBar) return null;
    return { bar: bestBar, before: bestInfo.rightChild || bestBar.firstElementChild };
  }

  function tryMountBarForVideo(video) {
    if (!paired || !isVisibleVideoForBar(video)) {
      return false;
    }
    const existing = videoBarMap.get(video);
    if (existing && existing.isConnected) return true;

    const playerRoot = findVideoPlayerContainer(video);
    if (!playerRoot) return false;
    const existingInPlayer = playerRoot.querySelector("[data-linkr2-bar-btn]");
    if (existingInPlayer) {
      videoBarMap.set(video, existingInPlayer);
      return true;
    }

    // 1. Host-specific adapter
    if (HOST_VIDEO_ADAPTER) {
      if (typeof HOST_VIDEO_ADAPTER.resolveMount === "function") {
        const res = HOST_VIDEO_ADAPTER.resolveMount(playerRoot);
        if (res?.bar) {
          insertBarButton(res.bar, res.before, HOST_VIDEO_ADAPTER, playerRoot, video);
          return true;
        }
      } else if (HOST_VIDEO_ADAPTER.barSelector) {
        const bar = playerRoot.querySelector(HOST_VIDEO_ADAPTER.barSelector);
        if (bar) {
          const before = HOST_VIDEO_ADAPTER.beforeSelector
            ? bar.querySelector(HOST_VIDEO_ADAPTER.beforeSelector)
            : bar.firstElementChild;
          insertBarButton(bar, before, HOST_VIDEO_ADAPTER, playerRoot, video);
          return true;
        }
      }
    }

    // 2. Universal open-source HTML5 players (Video.js, Artplayer, DPlayer, Plyr, etc.)
    for (const adapter of GENERIC_VIDEO_BAR_ADAPTERS) {
      const bar = playerRoot.querySelector(adapter.barSelector);
      if (bar) {
        const before = adapter.beforeSelector
          ? bar.querySelector(adapter.beforeSelector)
          : bar.firstElementChild;
        insertBarButton(bar, before, adapter, playerRoot, video);
        return true;
      }
    }

    // 3. Universal heuristic bottom control-bar detector for custom players
    const heuristic = heuristicResolveBottomBar(playerRoot, video);
    if (heuristic?.bar) {
      insertBarButton(
        heuristic.bar,
        heuristic.before,
        { name: "heuristic", width: "32px", height: "28px", iconSize: 15 },
        playerRoot,
        video,
      );
      return true;
    }

    return false;
  }

  function tryMountKnownBarsInDocument() {
    if (!paired) return false;
    let mountedAny = false;

    if (HOST_VIDEO_ADAPTER) {
      if (typeof HOST_VIDEO_ADAPTER.resolveMount === "function") {
        for (const player of document.querySelectorAll(
          HOST_VIDEO_ADAPTER.playerSelector,
        )) {
          const video = player.querySelector(
            HOST_VIDEO_ADAPTER.videoSelector || "video",
          );
          if (video && tryMountBarForVideo(video)) mountedAny = true;
        }
      } else if (HOST_VIDEO_ADAPTER.barSelector) {
        for (const bar of document.querySelectorAll(
          HOST_VIDEO_ADAPTER.barSelector,
        )) {
          const player =
            bar.closest(HOST_VIDEO_ADAPTER.playerSelector) || document;
          const video = player.querySelector(
            HOST_VIDEO_ADAPTER.videoSelector || "video",
          );
          // Skip hidden 0x0 videos and audio-only photo carousels (e.g. Douyin 图文) that share xgplayer controls!
          if (!isVisibleVideoForBar(video)) continue;
          const before = HOST_VIDEO_ADAPTER.beforeSelector
            ? bar.querySelector(HOST_VIDEO_ADAPTER.beforeSelector)
            : bar.firstElementChild;
          if (insertBarButton(bar, before, HOST_VIDEO_ADAPTER, player, video)) {
            mountedAny = true;
          }
        }
      }
    }

    for (const video of document.querySelectorAll("video")) {
      if (tryMountBarForVideo(video)) mountedAny = true;
    }
    return mountedAny;
  }

  function clearBarMountTimers() {
    for (const id of barMountTimers) clearTimeout(id);
    barMountTimers = [];
  }

  function unmountPlayerBarButtons() {
    clearBarMountTimers();
    for (const node of document.querySelectorAll("[data-linkr2-bar-btn]")) {
      node.remove();
    }
  }

  function schedulePlayerBarMount() {
    if (!paired) return;
    clearBarMountTimers();
    if (tryMountKnownBarsInDocument()) return;
    // Only run bounded backoff when on a known video host or when a <video> exists.
    if (!HOST_VIDEO_ADAPTER && !document.querySelector("video")) return;
    for (const delay of [350, 900, 1800, 3200]) {
      const id = setTimeout(() => {
        if (tryMountKnownBarsInDocument()) clearBarMountTimers();
      }, delay);
      barMountTimers.push(id);
    }
  }

  // Event-driven video lifecycle hooks (ZERO global MutationObserver!).
  const onVideoLifecycle = (event) => {
    if (!isAlive() || !paired) return;
    if (event.target instanceof HTMLVideoElement) {
      if (isAudioOnlyVideo(event.target)) {
        if (altKeyHeld && (lastClientPos.x > 0 || lastClientPos.y > 0)) {
          updateReticleAt(lastClientPos.x, lastClientPos.y, null);
        }
        return;
      }
      void tryMountBarForVideo(event.target);
    }
  };
  document.addEventListener("loadedmetadata", onVideoLifecycle, {
    capture: true,
    passive: true,
    signal: sig,
  });
  document.addEventListener(
    "play",
    (event) => {
      if (!isAlive()) return;
      const target = event.target;
      if (target instanceof HTMLVideoElement && !isAudioOnlyVideo(target)) {
        if (target === reticleMedia?.el) {
          hideReticle();
        } else if (reticleMedia && reticleMedia.el.isConnected) {
          const vr = target.getBoundingClientRect();
          const ar = reticleMedia.el.getBoundingClientRect();
          const overlaps =
            vr.width >= MIN_SIZE &&
            vr.height >= MIN_SIZE &&
            vr.right > ar.left + 20 &&
            vr.left < ar.right - 20 &&
            vr.bottom > ar.top + 20 &&
            vr.top < ar.bottom - 20;
          if (overlaps) hideReticle();
        }
      }
      onVideoLifecycle(event);
    },
    { capture: true, signal: sig },
  );
  document.addEventListener("pause", onVideoLifecycle, {
    capture: true,
    passive: true,
    signal: sig,
  });
  document.addEventListener(
    "fullscreenchange",
    () => {
      if (!isAlive()) return;
      requestAnimationFrame(realignAllBarButtons);
      setTimeout(() => {
        if (isAlive()) realignAllBarButtons();
      }, 220);
    },
    { capture: true, signal: sig },
  );
  window.addEventListener(
    "popstate",
    () => {
      if (isAlive()) schedulePlayerBarMount();
    },
    { passive: true, signal: sig },
  );
  window.addEventListener(
    "yt-navigate-finish",
    () => {
      if (isAlive()) schedulePlayerBarMount();
    },
    { passive: true, signal: sig },
  );

  /* -------------------------------------------------------------------------
   * 10. Global Interaction Listeners (Zero-Intrusion + Option + Right-Click)
   * ------------------------------------------------------------------------- */
  document.addEventListener(
    "dragstart",
    (event) => {
      if (!isAlive() || shotActive) return;
      const media = resolveDraggedMedia(event);
      if (!media || !media.url) return;
      hideNativeDragImage(event);
      const thumb =
        media.el instanceof HTMLImageElement
          ? media.el.currentSrc || media.el.src || media.url
          : media.url;
      openDropIsland({
        url: media.url,
        candidates: collectHighResCandidates(media.el, media.url),
        thumb,
        alt: media.alt || "",
      });
    },
    { capture: true, signal: sig },
  );

  document.addEventListener(
    "dragend",
    () => {
      if (!isAlive()) return;
      if (dragContext) closeDropIsland();
    },
    { capture: true, signal: sig },
  );

  window.addEventListener(
    "drop",
    (event) => {
      if (!isAlive()) return;
      if (dragContext && !event.defaultPrevented) closeDropIsland();
    },
    { signal: sig },
  );

  // Signature quick capture: hold Option/Alt + Right-Click on any image or paused video!
  document.addEventListener(
    "contextmenu",
    (event) => {
      if (!isAlive() || !paired || !event.altKey || dragContext || shotActive) {
        return;
      }
      const path = event.composedPath?.() || [];
      if (path.includes(toast) || path.includes(shotLayer)) return;
      const x = event.clientX;
      const y = event.clientY;
      let media = findEligibleMediaAt(x, y, path[0] || event.target, {
        includeVideo: true,
      });
      if (!media && reticleMedia?.el?.isConnected) {
        const lockedRect = visibleMediaRect(reticleMedia.el);
        if ((x === 0 && y === 0) || pointInsideRect(x, y, lockedRect, 4)) {
          media = reticleMedia;
        }
      }
      if (!media) return;

      event.preventDefault();
      event.stopPropagation();

      const rect = visibleMediaRect(media.el);
      const { inner } = resolveMediaRadii(media.el, rect);
      const isLocal = defaultSlotIsLocal();
      hideReticle();
      playCaptureGlint(rect, inner, isLocal);
      playCaptureRipple(x, y, isLocal);

      if (media.kind === "video" && media.el instanceof HTMLVideoElement) {
        captureVideoElement(media.el, { flyFromRect: rect });
      } else {
        captureImageMedia(media, { flyFromRect: rect });
      }
    },
    { capture: true, signal: sig },
  );

  document.addEventListener(
    "keydown",
    (event) => {
      if (!isAlive()) return;
      if (event.key === "Alt") {
        if (!altKeyHeld) {
          altKeyHeld = true;
          if (
            paired &&
            !dragContext &&
            !shotActive &&
            (lastClientPos.x > 0 || lastClientPos.y > 0)
          ) {
            updateReticleAt(lastClientPos.x, lastClientPos.y, null);
          }
        }
        return;
      }
      if (event.key === "Escape") {
        if (shotActive) {
          event.preventDefault();
          closeAreaCapture();
          return;
        }
        if (dragContext) {
          closeDropIsland();
          return;
        }
        if (reticle.dataset.show === "true") {
          hideReticle();
        }
      } else if (
        event.key === "Enter" &&
        shotActive &&
        shotRect &&
        !shotDragging
      ) {
        event.preventDefault();
        const slots = effectiveDropSlots();
        const defSlot = slots.find((s) => s.isDefault) || slots[0] || null;
        commitShotCapture(defSlot);
      }
    },
    { capture: true, signal: sig },
  );

  document.addEventListener(
    "keyup",
    (event) => {
      if (!isAlive() || event.key !== "Alt") return;
      altKeyHeld = false;
      hideReticle();
    },
    { capture: true, signal: sig },
  );

  window.addEventListener(
    "blur",
    () => {
      if (!isAlive()) return;
      altKeyHeld = false;
      hideReticle();
    },
    { signal: sig },
  );

  document.addEventListener(
    "click",
    (event) => {
      if (!isAlive() || !paired || shotActive || dragContext) return;
      if (event.clientX || event.clientY) {
        lastClientPos = { x: event.clientX, y: event.clientY };
      }
      if (HOST_VIDEO_ADAPTER) {
        setTimeout(() => {
          if (isAlive()) void tryMountKnownBarsInDocument();
        }, 180);
      }
    },
    { capture: true, passive: true, signal: sig },
  );

  document.addEventListener(
    "pointermove",
    (event) => {
      if (!isAlive()) return;
      if (dragContext) closeDropIsland();
      if (event.clientX || event.clientY) {
        lastClientPos = { x: event.clientX, y: event.clientY };
      }
      if (event.isTrusted) {
        const nextAlt = Boolean(event.altKey);
        if (altKeyHeld && !nextAlt) {
          altKeyHeld = false;
          hideReticle();
        } else {
          altKeyHeld = nextAlt;
        }
      } else if (event.altKey) {
        altKeyHeld = true;
      }
      if (!paired || shotActive) return;

      if (!altKeyHeld) {
        if (event.target instanceof HTMLVideoElement) {
          void tryMountBarForVideo(event.target);
        }
        return;
      }

      const path = event.composedPath?.() || [];
      lastPointer = {
        x: event.clientX,
        y: event.clientY,
        target: path[0] || event.target,
      };
      if (pointerRaf) return;
      pointerRaf = requestAnimationFrame(() => {
        pointerRaf = 0;
        const sample = lastPointer;
        lastPointer = null;
        if (!sample || !isAlive()) return;
        updateReticleAt(sample.x, sample.y, sample.target);
      });
    },
    { capture: true, passive: true, signal: sig },
  );

  document.addEventListener(
    "mouseover",
    (event) => {
      if (!isAlive()) return;
      if (event.clientX || event.clientY) {
        lastClientPos = { x: event.clientX, y: event.clientY };
      }
      if (event.isTrusted) {
        const nextAlt = Boolean(event.altKey);
        if (altKeyHeld && !nextAlt) {
          altKeyHeld = false;
          hideReticle();
        } else {
          altKeyHeld = nextAlt;
        }
      } else if (event.altKey) {
        altKeyHeld = true;
      }
      if (!paired || dragContext || shotActive) return;
      const path = event.composedPath?.() || [];
      const top = path[0] || event.target;
      if (altKeyHeld) {
        updateReticleAt(event.clientX, event.clientY, top);
      } else if (top instanceof HTMLVideoElement) {
        void tryMountBarForVideo(top);
      }
    },
    { capture: true, passive: true, signal: sig },
  );

  document.addEventListener(
    "mouseleave",
    () => {
      if (!isAlive()) return;
      hideReticle();
    },
    { signal: sig },
  );

  document.addEventListener(
    "scroll",
    () => {
      if (!isAlive()) return;
      if (altKeyHeld && reticleMedia && reticle.dataset.show === "true") {
        syncReticleGeometry({ snap: true });
      }
    },
    { capture: true, passive: true, signal: sig },
  );

  window.addEventListener(
    "resize",
    () => {
      if (!isAlive()) return;
      realignAllBarButtons();
      if (altKeyHeld && reticleMedia && reticle.dataset.show === "true") {
        syncReticleGeometry({ snap: true });
      }
    },
    { passive: true, signal: sig },
  );

  /* -------------------------------------------------------------------------
   * 11. Desktop Font Sync & Extension State Wiring
   * ------------------------------------------------------------------------- */
  function resolveSyncedFontFamily(role, id) {
    if (typeof id !== "string" || !id.trim()) {
      return role === "mono" ? DEFAULT_MONO_FONT : DEFAULT_UI_FONT;
    }
    const trimmed = id.trim();
    if (
      trimmed.startsWith("local:") &&
      trimmed.slice(6).trim().length > 0 &&
      trimmed.length <= 120 &&
      !/[\u0000-\u001f\u007f]/.test(trimmed)
    ) {
      const base = role === "mono" ? DEFAULT_MONO_FONT : DEFAULT_UI_FONT;
      return `${JSON.stringify(trimmed.slice(6).trim())}, ${base}`;
    }
    if (role === "mono") {
      return trimmed === "plex" ? PLEX_MONO_FONT : DEFAULT_MONO_FONT;
    }
    if (trimmed === "system") return SYSTEM_UI_FONT;
    if (trimmed === "plex") return PLEX_UI_FONT;
    if (trimmed === "serif") {
      return 'Georgia, "Songti SC", "STSong", "Noto Serif CJK SC", SimSun, serif';
    }
    return DEFAULT_UI_FONT;
  }

  let opticalFontSeq = 0;

  function measureOverlayOpticalDropEm(resolvedFontFamily) {
    if (
      !resolvedFontFamily ||
      !document.body ||
      typeof CSS === "undefined" ||
      typeof CSS.supports !== "function" ||
      !CSS.supports("text-box", "trim-both cap alphabetic")
    ) {
      return 0;
    }
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText =
      "position:fixed;left:-9999px;top:0;display:inline-flex;align-items:baseline;" +
      "font-size:100px;line-height:normal;visibility:hidden;pointer-events:none;";
    probe.style.fontFamily = resolvedFontFamily;
    const normalSpan = document.createElement("span");
    normalSpan.textContent = "H概";
    const capSpan = document.createElement("span");
    capSpan.textContent = "H概";
    capSpan.style.setProperty("text-box", "trim-both cap alphabetic");
    probe.append(normalSpan, capSpan);
    document.body.append(probe);
    try {
      const rn = normalSpan.getBoundingClientRect();
      const rc = capSpan.getBoundingClientRect();
      if (rn.height <= 0 || rc.height <= 0 || rc.height >= rn.height) return 0;
      const emAscent = rc.bottom - rn.top;
      const emDescent = rn.bottom - rc.bottom;
      const emCenter = (emAscent - emDescent) / 2;
      const visualCenter = rc.height / 2;
      const rawEm = (emCenter - visualCenter) / 100;
      if (Math.abs(rawEm) < 0.03) return 0;
      return Math.max(-0.16, Math.min(0.16, Number(rawEm.toFixed(4))));
    } finally {
      probe.remove();
    }
  }

  function applyOverlayOpticalVars(resolvedFontFamily) {
    const dropEm = resolvedFontFamily
      ? measureOverlayOpticalDropEm(resolvedFontFamily)
      : 0;
    if (dropEm === 0) {
      host.style.removeProperty("--l2-icon-optical-y");
      host.style.removeProperty("--l2-pill-pad-t");
      host.style.removeProperty("--l2-pill-pad-b");
      return;
    }
    host.style.setProperty("--l2-icon-optical-y", `${dropEm}em`);
    host.style.setProperty(
      "--l2-pill-pad-t",
      dropEm < 0 ? `${(-dropEm * 1.8).toFixed(4)}em` : "0em",
    );
    host.style.setProperty(
      "--l2-pill-pad-b",
      dropEm > 0 ? `${(dropEm * 1.8).toFixed(4)}em` : "0em",
    );
  }

  function applySyncedFonts(fonts) {
    if (!fonts || typeof fonts !== "object") {
      syncedUiFontFamily = "";
      host.style.removeProperty("--l2-sync-ui-font");
      host.style.removeProperty("--l2-sync-mono-font");
      applyOverlayOpticalVars("");
      for (const node of document.querySelectorAll("[data-linkr2-bar-btn]")) {
        node.style.removeProperty("--l2-bar-font");
      }
      return;
    }
    const uiFamily = resolveSyncedFontFamily("ui", fonts.ui);
    const monoFamily = resolveSyncedFontFamily("mono", fonts.mono);
    const shouldAlignOverlay =
      uiFamily !== DEFAULT_UI_FONT && uiFamily !== SYSTEM_UI_FONT && uiFamily !== PLEX_UI_FONT;
    syncedUiFontFamily = uiFamily;
    host.style.setProperty("--l2-sync-ui-font", uiFamily);
    host.style.setProperty("--l2-sync-mono-font", monoFamily);
    const seq = ++opticalFontSeq;
    applyOverlayOpticalVars(shouldAlignOverlay ? uiFamily : "");
    if (shouldAlignOverlay) {
      void document.fonts?.ready.then(() => {
        if (seq === opticalFontSeq && syncedUiFontFamily === uiFamily) {
          applyOverlayOpticalVars(uiFamily);
        }
      });
    }
    for (const node of document.querySelectorAll("[data-linkr2-bar-btn]")) {
      node.style.setProperty("--l2-bar-font", uiFamily);
    }
  }

  let locked = false;
  function applyCaptureState(state) {
    if (state?.disabled) {
      teardown();
      return;
    }
    locked = Boolean(state?.locked);
    paired = Boolean(state?.paired);
    if ("fonts" in (state || {})) {
      applySyncedFonts(paired ? state.fonts : null);
    }
    if (Array.isArray(state?.dropSlots)) {
      dropSlots = state.dropSlots;
      if (dragContext && toast.dataset.mode === "drop") {
        renderDropSlots();
      }
      if (reticle.dataset.show === "true") {
        syncReticleTargetMeta();
      }
    }
    if (paired) {
      schedulePlayerBarMount();
    } else {
      altKeyHeld = false;
      hideReticle();
      closeDropIsland();
      closeAreaCapture();
      unmountPlayerBarButtons();
    }
  }

  let lastStateRefreshAt = 0;

  function refreshCaptureState(force = false) {
    if (!isAlive()) return;
    void chrome.runtime
      .sendMessage({ type: "GET_CAPTURE_STATE", force })
      .then((state) => {
        if (isAlive() && state) applyCaptureState(state);
      })
      .catch(() => undefined);
  }

  function refreshCaptureStateOnFocus() {
    if (!isAlive() || document.visibilityState !== "visible") return;
    const now = Date.now();
    if (!locked && now - lastStateRefreshAt < 15_000) return;
    lastStateRefreshAt = now;
    refreshCaptureState(locked);
  }

  window.addEventListener("focus", refreshCaptureStateOnFocus, { signal: sig });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "visible") refreshCaptureStateOnFocus();
    },
    { signal: sig },
  );

  function onCaptureMessage(message, _sender, sendResponse) {
    if (!isAlive()) return false;
    if (message?.type === "CAPTURE_STATE") {
      applyCaptureState(message);
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "PREPARE_CAPTURE") {
      hideReticle();
      closeDropIsland();
      closeAreaCapture();
      toast.dataset.show = "false";
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "START_AREA_CAPTURE") {
      if (Array.isArray(message.dropSlots)) {
        dropSlots = message.dropSlots;
      }
      paired = true;
      startAreaCapture();
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "SCREENSHOT_CAPTURED") {
      playShutterAndFly(message.rect || null, message.thumbDataUrl || "");
      const noun = message.isVideoFrame ? "视频帧" : "截图";
      const targetText = message.isLocal
        ? `正在保存${noun}到本地 · ${message.targetDisplay || "本地空间"}…`
        : message.targetDisplay
          ? `正在上传${noun}到 ${message.targetDisplay}…`
          : `正在上传${noun}到 LinkR2…`;
      showToast(targetText, {
        tone: "loading",
        thumbUrl: message.thumbDataUrl || "",
        autoHideMs: 0,
      });
      return false;
    }
    if (message?.type === "CAPTURE_RESULT") {
      if (message.ok) {
        const res = message.result || {};
        const hdSuffix = res.upgradedHd ? " · 高清原图" : "";
        const title = res.savedLocal
          ? message.isScreenshot
            ? `截图已存入本地 · ${res.targetDisplay || res.spaceName || "本地空间"}`
            : `已存入本地 · ${res.targetDisplay || res.spaceName || "本地空间"}${hdSuffix}`
          : message.isScreenshot
            ? `截图已上传到 ${res.targetDisplay || "LinkR2"}`
            : `已上传到 LinkR2${hdSuffix}`;
        showToast(title, {
          link: res.savedLocal ? "" : res.formattedLink || "",
          tone: "ok",
          thumbUrl: message.thumbDataUrl || "",
          autoHideMs: 5000,
        });
      } else {
        showToast(message.error || "采集失败，请重试。", {
          tone: "error",
          autoHideMs: 4000,
        });
      }
    }
    return false;
  }
  chrome.runtime.onMessage.addListener(onCaptureMessage);
  applyCaptureState(initialState);
  lastStateRefreshAt = Date.now();
})();
