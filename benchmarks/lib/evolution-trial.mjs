import fs from "node:fs";

// Report the trials in their original order, including the warm-up evidence.
// A trial is one fixture, regardless of how many worker processes it launched.
export function evolutionTrial() {
  const attempts = JSON.parse(fs.readFileSync(new URL("../results/local-review-v0.19.0.json", import.meta.url), "utf8"));
  return summarizeTrials(attempts);
}

export function summarizeTrials(attempts) {
  return attempts.map(({ label, version, build, trials }) => {
    const held = trials.filter(t => !t.training);
    const runs = held.flatMap(t => t.workers);
    const sum = (rows, fn) => rows.reduce((n,r) => n + fn(r), 0);
    const observed = getter => runs.every(r => Number.isSafeInteger(getter(r))) ? sum(runs, getter) : null;
    return {
      label, version, build,
      warmup: trials.filter(t => t.training).map(t => t.workers.length),
      evaluated: held.length,
      advice: held.map(t => t.reason),
      launches: runs.length,
      completed: runs.filter(r => r.status === "completed").length,
      behaviorPasses: sum(held, t => t.grade.passed),
      checks: sum(held, t => t.grade.total),
      fourFiles: held.filter(t => t.grade.filesChanged === 4).length,
      testTarget: held.filter(t => t.grade.tests.length === 2 && t.grade.tests.every(n => n >= 42)).length,
      totalTokens: observed(r => r.usage?.totalTokens),
      uncachedInput: observed(r => r.usage?.inputTokens - r.usage?.cachedInputTokens),
      wallMs: sum(held, t => t.wallMs),
      verifyMs: sum(held, t => t.verifyMs)
    };
  });
}
