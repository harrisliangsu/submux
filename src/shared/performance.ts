import type { PerformanceSample, RunTiming } from "./types.js";

export const stages = ["admissionMs", "queuedMs", "runningMs"] as const;
export const measurements = ["duration", "admissionMs", "probeMs", "routingMs", "queuedMs", "runningMs",
  "processStartMs", "firstEventMs", "totalMs"] as const;
export type Measurement = typeof measurements[number];

// Never add nested clocks or interpret missing milestones as zero.
export function elapsed(t: RunTiming | undefined, key: Measurement): number | undefined {
  if (key === "duration") {
    if (t?.admissionMs === undefined || t.totalMs === undefined) return;
    return t.admissionMs + t.totalMs;
  }
  return t?.[key] ?? undefined;
}

export function distribution(rows: PerformanceSample[], key: Measurement) {
  const values = rows.flatMap(row => elapsed(row.timing, key) ?? []).sort((a,b) => a-b);
  const percentile = (p: number) => values[Math.ceil(p * values.length) - 1];
  return { samples: values.length, p50: percentile(.5), p95: percentile(.95) };
}

export function batchSpan(rows: PerformanceSample[], selected: PerformanceSample) {
  if (!selected.batchKey) return;
  const group = rows.filter(r => r.batchKey === selected.batchKey);
  if (group.length < 2) return;
  const times = group.map(r => ({ end: Date.parse(r.recordedAt), length: r.timing?.totalMs ?? NaN }));
  const span = Math.max(...times.map(t => t.end)) - Math.min(...times.map(t => t.end - t.length));
  return Number.isFinite(span) ? span : undefined;
}
