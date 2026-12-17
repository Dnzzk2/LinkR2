export type VirtualRange = { start: number; end: number };

export type VirtualWindowInput = {
  count: number;
  rowHeight: number;
  overscan: number;
  /** Scroll offset of the real scroll container. */
  scrollTop: number;
  /** Height of the real scroll container viewport. */
  viewportHeight: number;
  /** Offset of the first virtual row inside the scroll content. */
  listTop: number;
};

/** Pure equivalent of the measurement inside useVirtualRows. */
export function computeVirtualWindow(input: VirtualWindowInput): VirtualRange {
  const { count, rowHeight, overscan, scrollTop, viewportHeight, listTop } = input;
  const viewTop = scrollTop - listTop;
  const viewBottom = viewTop + viewportHeight;
  return {
    start: Math.max(0, Math.floor(viewTop / rowHeight) - overscan),
    end: Math.min(count, Math.ceil(viewBottom / rowHeight) + overscan),
  };
}

/** Clamp a previous window after the option list changes (for example search). */
export function clampVirtualRange(range: VirtualRange, count: number): VirtualRange {
  const start = Math.max(0, Math.min(range.start, Math.max(0, count - 1)));
  const end = Math.min(count, Math.max(range.end, start));
  return { start, end };
}
