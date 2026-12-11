// Deterministic cursor pagination over timestamp-sorted events.
// Buggy implementation for Task T3.

export function paginateEvents(events, options = {}) {
  const limit = Math.max(1, options.limit ?? 10);
  const sorted = [...events].sort((a, b) => a.timestampMs - b.timestampMs);

  let filtered = sorted;
  if (options.cursor) {
    const cursorTs = Number(options.cursor);
    filtered = sorted.filter((ev) => ev.timestampMs > cursorTs);
  }

  const page = filtered.slice(0, limit);
  const hasMore = filtered.length > limit;
  const nextCursor = hasMore ? String(page[page.length - 1].timestampMs) : null;

  return { items: page, nextCursor, hasMore };
}
