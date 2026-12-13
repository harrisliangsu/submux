// Exact two-sided McNemar test conditional on discordant pairs. Accumulate
// binomial masses in log space to avoid overflowing factorials on large runs.
export function matchedP(wins, losses) {
  const n = wins + losses;
  if (!n) return null;
  let logMass = -n * Math.LN2, tail = 0;
  for (let i = 0; i <= Math.min(wins, losses); i++) {
    tail += Math.exp(logMass);
    logMass += Math.log((n - i) / (i + 1));
  }
  return Number(Math.min(1, 2 * tail).toPrecision(12));
}

// Replicates of one fixture task share a prompt, grader and reference.
// Give each distinct task one vote using the sum of its paired differences.
export function byTask(pairs) {
  const groups = new Map();
  for (const row of pairs) {
    const group = groups.get(row.taskId) ?? [];
    group.push(row);
    groups.set(row.taskId, group);
  }
  function summarize(key, usage = false) {
    let wins = 0, ties = 0, losses = 0, excluded = 0;
    for (const rows of groups.values()) {
      if (rows.some(r => [r.control, r.treatment].some(a =>
        (key === "passed" ? typeof a[key] !== "boolean" : !Number.isFinite(a[key])) ||
        (usage && (a.error || !(a.inputTokens > 0)))))) {
        excluded++;
        continue;
      }
      const delta = rows.reduce((d, r) => d + (r.treatment[key] - r.control[key]), 0);
      if (delta === 0) ties++;
      else if (key === "passed" ? delta > 0 : delta < 0) wins++;
      else losses++;
    }
    return { wins, ties, losses, excluded, twoSidedP: matchedP(wins, losses) };
  }
  return {
    pairs: pairs.length, tasks: groups.size, passed: summarize("passed"), wallMs: summarize("wallMs"),
    outputTokens: summarize("outputTokens", true), normCost: summarize("normCost", true)
  };
}
