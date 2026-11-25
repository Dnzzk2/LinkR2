export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

/**
 * Hold results back until the AsyncButton spinner has had time to be read,
 * so an error never shows up while the button is still spinning.
 * Mirrors the delay/minVisible pair used by AsyncButton.
 */
export async function settleSpinner(
  startedAt: number,
  delay = 0,
  minVisible = 500,
): Promise<void> {
  const elapsed = performance.now() - startedAt;
  if (elapsed < delay) return;
  const remaining = delay + minVisible - elapsed;
  if (remaining > 0) await sleep(remaining);
}

/** Keep a destructive spinner visible for at least a second. */
export async function holdDeleteIndicator(startedAt: number): Promise<void> {
  const remaining = 1000 - (performance.now() - startedAt);
  if (remaining > 0) await sleep(remaining);
}

/** Keep a successful action's spinner visible for a minimum duration. */
export async function holdAction(startedAt: number, minimum: number): Promise<void> {
  const remaining = minimum - (performance.now() - startedAt);
  if (remaining > 0) await sleep(remaining);
}
