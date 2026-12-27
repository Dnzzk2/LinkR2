export const VIRTUAL_THRESHOLD = 240;
export const LIST_ROW_HEIGHT = 52;
export type RowMap = { offsets: number[]; starts: number[] };

export function fixedRows(count: number, columns: number, stride: number): RowMap {
  const length = Math.ceil(count / Math.max(1, columns));
  const offsets = Array.from({ length: length + 1 }, (_, i) => i * stride);
  const starts = Array.from({ length: length + 1 }, (_, i) => Math.min(count, i * columns));
  return { offsets, starts };
}

/** Return the row containing a pixel offset or item index. The final entry
 * holds the total, so looking up a value beyond the end still lands on a row. */
export function rowAt(values: number[], value: number) {
  let lo = 0;
  let hi = Math.max(0, values.length - 2);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (values[mid] <= value) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Map a partial row through a fractional item index. Snapping both ways
 * to the first item would lose a column (or a whole row) on every toggle. */
function projectOffset(from: RowMap, to: RowMap, top: number) {
  const row = rowAt(from.offsets, top);
  const fraction = (top - from.offsets[row]) / (from.offsets[row + 1] - from.offsets[row]);
  const index = from.starts[row] + fraction * (from.starts[row + 1] - from.starts[row]);
  const target = rowAt(to.starts, index);
  const progress = (index - to.starts[target]) / (to.starts[target + 1] - to.starts[target]);
  return to.offsets[target] + progress * (to.offsets[target + 1] - to.offsets[target]);
}

/** Keep the inspected item at the same screen height if the rail changes
 * width. A focus left behind by scrolling must never pull us back to it. */
export function reflowScrollDelta(
  previous: RowMap,
  next: RowMap,
  top: number,
  height: number,
  preferredIndex?: number,
): number {
  const count = previous.starts.at(-1);
  if (!count || count !== next.starts.at(-1) || height <= 0) return 0;
  if (preferredIndex !== undefined && preferredIndex >= 0 && preferredIndex < count) {
    const oldRow = rowAt(previous.starts, preferredIndex);
    const newRow = rowAt(next.starts, preferredIndex);
    if (previous.offsets[oldRow] < top + height && previous.offsets[oldRow + 1] > top) {
      if (top > 0) return next.offsets[newRow] - previous.offsets[oldRow];
      // At the beginning, scroll only if the inspected item would leave the screen.
      return next.offsets[newRow] >= top + height
        ? Math.min(next.offsets[newRow], next.offsets[newRow + 1] - height) - top : 0;
    }
  }
  if (top <= 0) return 0;
  const end = previous.offsets[previous.offsets.length - 1];
  if (top + height >= end) return next.offsets[next.offsets.length - 1] - end;
  return projectOffset(previous, next, top) - top;
}

export function windowFor(map: RowMap, top: number, height: number, virtual: boolean) {
  const { offsets, starts } = map;
  const count = offsets.length - 1;
  const first = virtual ? Math.max(0, rowAt(offsets, top) - 2) : 0;
  const last = virtual ? Math.min(count, rowAt(offsets, top + height) + 3) : count;
  return {
    first, last,
    from: starts[first] ?? 0, to: starts[last] ?? 0,
    before: offsets[first] ?? 0, after: offsets[count] - offsets[last],
    firstVisible: starts[rowAt(offsets, top)] ?? 0,
  };
}

export function nextItem(
  current: number, count: number, key: string, map?: RowMap,
) {
  if (!count) return -1;
  if (key === "End") return count - 1;
  if (current < 0 || key === "Home") return 0;
  if (key === "ArrowLeft") return Math.max(0, current - 1);
  if (key === "ArrowRight") return Math.min(count - 1, current + 1);
  const step = key === "ArrowUp" ? -1 : 1;
  if (!map) return Math.min(count - 1, Math.max(0, current + step));
  const row = rowAt(map.starts, current);
  const target = row + step;
  if (target < 0 || target + 1 >= map.starts.length) return current;
  return Math.min(map.starts[target] + current - map.starts[row], map.starts[target + 1] - 1);
}
