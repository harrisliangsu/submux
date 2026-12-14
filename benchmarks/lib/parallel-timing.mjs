// Use unions: one host can await overlapping requests and several workers
// can run concurrently. A worker outside a wait need not imply useful work.
function union(spans) {
  const out = [];
  for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
const duration = spans => spans.reduce((s, [a, b]) => s + b - a, 0);
const contains = (spans, t) => spans.some(([a, b]) => a <= t && t < b);
const signatures = calls => calls.map(c => JSON.stringify([c.kind, c.start, c.limit, c.watch])).sort();

export function parallelTiming({ calls, workers, events, wallMs, stages }) {
  const replies = calls.filter(c => c.end != null);
  const starts = calls.filter(c => c.end == null);
  const waits = replies.filter(c => c.kind === "wait");
  const local = events.filter(e => e.kind === "other" || e.kind === "read");
  const lastTool = Math.max(...local.map(e => e.at), ...replies.map(c => c.end));
  // The CLI reports completed steps. A gap can include work inside a tool.
  const observed = [...events.map(e => e.at), ...calls.map(c => c.end ?? c.start)].sort((a, b) => a - b);
  let gap = null;
  for (let i = 1; i < observed.length; i++) {
    const start = observed[i - 1], end = observed[i];
    if (!gap || end - start > gap.ms) gap = { start, end, ms: end - start };
  }
  const measured = JSON.stringify(signatures(starts)) === JSON.stringify(signatures(replies)) &&
    waits.length === (stages?.wait ?? 0) &&
    calls.every(c => c.start >= 0 && (c.end == null || (c.start <= c.end && c.end <= wallMs))) &&
    (!workers.length || (stages && replies.some(c => ["run", "assist"].includes(c.kind))));
  const wait = union(waits.map(c => [c.start, c.end]));
  const basic = {
    firstObservationMs: observed[0] ?? null, longestObservedGap: gap,
    waitCalls: measured ? waits.length : null, waitMs: measured ? duration(wait) : null,
    waitBytes: measured ? waits.reduce((n, r) => n + r.bytes, 0) : null,
    afterLastToolMs: measured && lastTool >= 0 && lastTool <= wallMs ? wallMs - lastTool : null,
    hostReads: local.filter(e => e.kind === "read").length
  };
  if (!workers.length || !measured || workers.some(w => w.start == null || w.end == null ||
      w.queued == null || w.queued > w.start || w.start > w.end || w.end > wallMs)) {
    return { ...basic, parallel: null };
  }
  const active = union(workers.map(w => [w.start, w.end]));
  const first = active[0][0], last = active.at(-1)[1];
  const overlap = active.reduce((n, [a,b]) => n + wait.reduce((m, [c,d]) =>
    m + Math.max(0, Math.min(b, d) - Math.max(a, c)), 0), 0);
  const pickup = Math.min(...waits.filter(c => c.evidence && c.done && !c.failed && c.end >= last).map(c => c.end));
  const cited = new Set(workers.flatMap(w => w.files));
  const after = local.filter(e => e.at >= pickup);
  const dispatch = Math.min(...workers.map(w => w.queued));
  const firstWait = Math.min(...waits.map(c => c.start).filter(t => t >= dispatch));
  return { ...basic, parallel: {
    firstDispatchMs: dispatch, firstQueueMs: first - dispatch,
    activeMs: duration(active), gapMs: last - first - duration(active),
    inWaitMs: overlap, outsideWaitMs: duration(active) - overlap,
    hostToolsDuringWorkers: local.filter(e => contains(active, e.at)).length,
    firstWaitAfterDispatchMs: Number.isFinite(firstWait) ? firstWait - dispatch : null,
    afterWorkersMs: wallMs - last,
    pickupMs: Number.isFinite(pickup) ? pickup - last : null,
    afterPickupMs: Number.isFinite(pickup) ? wallMs - pickup : null,
    toolsAfterPickup: Number.isFinite(pickup) ? after.length : null,
    readsOfCitedFilesAfterPickup: Number.isFinite(pickup) ?
      after.filter(e => e.files?.some(i => cited.has(i))).length : null
  } };
}
