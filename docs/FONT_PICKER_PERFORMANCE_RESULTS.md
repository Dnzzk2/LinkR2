# Font Picker Performance Results

Measured on the same Mac (Apple M5, arm64, macOS 27.3) using Tauri release
builds of commit `33bc727` (baseline) and the optimized build on top of it.
The measurements use an injected, temporary benchmark harness; it is not part
of the app. The temporary vault and benchmark keys were removed afterward.

## Method

- Start the release `.app` with an isolated `VAULT_PATH`, open Preferences →
  General & Storage, and wait until the font prefetch and the font picker
  triggers are ready.
- Trigger the interface-font picker with `trigger.click()` and time with
  `performance.now()` (values in ms):
  - request duration: `/api/desktop/fonts` fetch start → end;
  - click → search input is present, enabled and focusable;
  - click → first system-font option is in the DOM (same sampling frame as the
    input in this build);
  - first-frame option count, then settled count after five animation frames.
- Reopen the picker 30 times and take the p95.
- Scroll the list from top to bottom in 30 animation-frame steps and measure the
  frame times (p95). The optimized build defers inline preview glyphs while
  scrolling and restores them after 120 ms of quiet; the baseline has no such
  deferral.
- For the sample-rendering control, reload with an injected style that hides
  the inline `Aa云 / Il01` samples before the first render and measure the
  same first open without samples.

## Results (ms unless noted)

| Metric | Before | After |
| --- | ---: | ---: |
| First `/api/desktop/fonts` request | 111 | 120 |
| First open: click → search input ready | 565 | 70 |
| First open: click → first system-font row | 565 | 70 |
| First open: options on first frame | 275 | 16 |
| First open: settled options | 275 | 11 |
| Warm reopen (30×): median click → first system row | 38 | 17 |
| Warm reopen (30×): p95 click → first system row | 41 | 20 |
| Reopen input-ready p95 | 40 | 20 |
| First open without inline samples | 53 | 13 |
| Continuous scroll: frame-time p95 | 38 | 18 |
| Continuous scroll: 30-step elapsed | 616 | 567 |
| Options after scrolling to bottom | 275 | 17 |

The first font request is the cached native scan introduced earlier; its
duration is noisy (111 vs 120 ms) and finished before the click in both runs.
The open interaction is the bottleneck.

Inline samples explain most of the baseline first-open, because opening once
registers and shapes all 275 option rows. Removing samples reduced it from 565
to 53 ms. After virtualization, an intermediate build (before sample deferral)
showed the same effect while scrolling: frame p95 116 ms with samples versus
17 ms without. Deferring samples during scroll brought the final build back to
18 ms without removing them at rest.

## 1,000 simulated fonts

The optimized app was reloaded with a temporary fake `/api/desktop/fonts`
response containing 1,000 families. The interface font picker then reported:

- first frame 16 options, settled 11 options, bottom 17 options (all ≤ 24 total
  including the 4 built-in rows);
- after scrolling to the bottom, `aria-posinset=1004` (4 built-ins + 1,000
  system fonts) was mounted;
- after selecting `Bench Font 1000` and reopening, the selected option was
  visible again after 51 ms with `aria-posinset=1004`.

## Verification and limits

- `pnpm run typecheck` passed.
- `pnpm run test:web` passed with 120 tests.
- `pnpm run desktop:test` passed with 89 Rust tests.
- Not verified: VoiceOver announcements, real trackpad momentum scrolling, and
  pointer-driven hover accuracy were not exercised by this automated harness.
  The 1,000-font scenario verifies list scale only, not real font shaping.
  Reopen p95 is from 30 in-session reopens; it is not a cold-start distribution.
