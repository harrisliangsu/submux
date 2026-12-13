import { describe, expect, it } from "vitest";
import { createDefaultConfig } from "../src/shared/schema.js";
import type { RunRecord } from "../src/shared/types.js";
import { compareOutcomes, executionSummary } from "../src/mcp/comparison.js";

const groups = [[0, 1], [2, 3]];
const observation = (id: string, directMs: number, delegatedMs: number) => ({
  id, direct: { accepted: true, wallMs: directMs, totalTokens: 400 },
  delegated: { accepted: true, wallMs: delegatedMs, totalTokens: 700 }
});

describe("paired delegation comparisons", () => {
  const samples = [observation("a", 80, 60), observation("b", 90, 70), observation("c", 100, 110)];
  const routing = createDefaultConfig().routing;
  it("compares paired differences, respects path ownership and exposes resource conflicts", () => {
    const input = { groups: [[3, 2], [0, 1]], pairs: samples };
    const same = compareOutcomes(input, groups, routing);
    expect(same).toMatchObject({ prefer: "neutral", reason: "tradeoff", samples: 3, medianSavedMs: 20,
      medianSavedTokens: -300, direct: { accepted: 3, reworkKnown: 0 } });
    expect(compareOutcomes(input, groups, { ...routing, strategy: "fast" }))
      .toMatchObject({ prefer: "neutral", reason: "tradeoff" });
    expect(compareOutcomes(input, groups, { ...routing, strategy: "economy" }).prefer).toBe("direct");
    expect(compareOutcomes(input, groups, { ...routing, strategy: "flagship" }).prefer).toBe("neutral");
    expect(compareOutcomes(input, [[0,2],[1,3]], routing)).toMatchObject({ reason: "different_groups", prefer: "neutral" });
    expect(compareOutcomes({ ...input, pairs: [...samples, samples[0]!] }, groups, routing))
      .toMatchObject({ reason: "duplicate_pair", prefer: "neutral" });
  });

  it("does not turn failed runs into savings and counts rework only with coverage", () => {
    const fast = { ...routing, strategy: "fast" as const };
    const original = samples[0]!;
    const failure = { ...original, delegated: { ...original.delegated, wallMs: 1, accepted: false } };
    const rejected = compareOutcomes({ groups, pairs: [failure, ...samples.slice(1)] }, groups, fast);
    expect(rejected).toMatchObject({ prefer: "direct", reason: "acceptance", delegated: { accepted: 2 } });
    expect(rejected).not.toHaveProperty("medianSavedMs");
    const retry = { ...original, delegated: { ...original.delegated, reworked: true } };
    expect(compareOutcomes({ groups, pairs: [retry, ...samples.slice(1)] }, groups, fast))
      .toMatchObject({ prefer: "neutral", reason: "partial_rework" });
    const both = { ...failure, direct: { ...original.direct, accepted: false } };
    expect(compareOutcomes({ groups, pairs: [both, ...samples.slice(1)] }, groups, fast).prefer).toBe("neutral");
  });

  it("does not let outliers override either the majority or the total", () => {
    const mixed = [samples[0]!, samples[1]!, observation("slow", 100, 800)];
    const fast = { ...routing, strategy: "fast" as const };
    expect(compareOutcomes({ groups, pairs: mixed }, groups, fast)).toMatchObject({
      prefer: "neutral", reason: "inconclusive", medianSavedMs: 20
    });
    const next = { groups, pairs: [...mixed, observation("latest", 900, 80)] };
    expect(compareOutcomes(next, groups, fast)).toMatchObject({ prefer: "neutral", reason: "tradeoff" });
    const sustained = { groups, pairs: [...next.pairs, observation("repeat", 900, 80)] };
    expect(compareOutcomes(sustained, groups, fast).prefer).toBe("delegated");
    const swapped = { groups, pairs: sustained.pairs.map(({ id, direct, delegated }) =>
      ({ id, direct: delegated, delegated: direct })) };
    expect(compareOutcomes(swapped, groups, fast).prefer).toBe("direct");
  });
});

describe("returned run costs", () => {
  const run = (runId: string, start: number, end: number, tokens?: number) => ({
    runId, status: "completed", enqueuedAt: new Date(start).toISOString(), finishedAt: new Date(end).toISOString(),
    usage: { totalTokens: tokens }
  } as RunRecord);
  const a = run("a", 0, 20, 5);
  it("uses wall time across overlapping runs, counts retries and deduplicates the same receipt", () => {
    const b = run("b", 5, 45, 50);
    expect(executionSummary([b, a, a])).toEqual({
      runs: 2, completed: 2, tokenRuns: 2, totalTokens: 55, queueToFinishMs: 45
    });
    expect(executionSummary([a, { ...b, status: "failed" }, run("retry", 60, 90, 11)]))
      .toEqual({ runs: 3, completed: 2, tokenRuns: 3, totalTokens: 66, queueToFinishMs: 90 });
  });

  it("does not invent missing usage, durations or a total during a partial wait", () => {
    const unknown = run("b", 10, 30);
    expect(executionSummary([])).toBeUndefined();
    expect(executionSummary([a, { ...unknown, status: "running" }])).toBeUndefined();
    expect(executionSummary([a, { ...unknown, status: "cancelled", finishedAt: undefined }]))
      .toEqual({ runs: 2, completed: 1, tokenRuns: 1 });
    expect(executionSummary([a, run("backwards", 60, 50)])).not.toHaveProperty("queueToFinishMs");
  });
});
