import { matchedP } from "./paired.mjs";

// Clopper-Pearson lower limit. Invert P(X >= hits) by bisection.
// Compute the mass from n downwards in log space, including for sparse tails.
function lower(hits, n, tailProbability = 0.05 / 4) {
  if (!hits) return 0;
  let low = 0, high = 1;
  for (let i = 0; i < 52; i++) {
    const p = (low + high) / 2;
    const odds = Math.log1p(-p) - Math.log(p);
    let mass = n * Math.log(p), tail = 0;
    for (let k = n; k >= hits; k--) {
      tail += Math.exp(mass);
      mass += Math.log(k / (n - k + 1)) + odds;
    }
    if (tail < tailProbability) low = p;
    else high = p;
  }
  return low;
}

const pp = x => Number((100 * x).toFixed(6));

// Two-sided interval for one binary event, not a difference of two rates.
export function eventInterval(hits, n) {
  if (!n) return null;
  return [pp(lower(hits, n, 0.025)), pp(1 - lower(n - hits, n, 0.025))];
}

// Win and loss are mutually exclusive paired events. Cover each marginal
// probability at 97.5%, then subtract opposite endpoints (Bonferroni).
export function differenceInterval(wins, losses, n) {
  const bound = (a, b) => lower(a, n) - (1 - lower(n - b, n));
  return [pp(bound(wins, losses)), pp(-bound(losses, wins))];
}

export function contrast(rows, a, b, outcome = "delivered") {
  let wins = 0, losses = 0, both = 0, neither = 0, min = 0, max = 0;
  let startMin = 0, startMax = 0, missingStarts = 0;
  const earlyExit = arm => ["launch_error", "no_activity"].includes(arm.host);
  const groups = new Map();
  for (const row of rows) {
    const left = row[a][outcome], right = row[b][outcome];
    min += Number(right ?? false) - Number(left ?? true);
    max += Number(right ?? true) - Number(left ?? false);
    // Sensitivity check only. Early exits remain failures in the primary analysis.
    const l = earlyExit(row[a]) ? null : left, r = earlyExit(row[b]) ? null : right;
    if (earlyExit(row[a]) || earlyExit(row[b])) missingStarts++;
    startMin += Number(r ?? false) - Number(l ?? true);
    startMax += Number(r ?? true) - Number(l ?? false);
    if (!groups.has(row.repo)) groups.set(row.repo, []);
    if (left == null || right == null) continue;
    groups.get(row.repo).push(Number(right) - Number(left));
    if (left && right) both++;
    else if (left) losses++;
    else if (right) wins++;
    else neither++;
  }
  const n = rows.length, unknown = n - wins - losses - both - neither;
  const distinct = groups.size === n;
  const infer = !unknown && distinct;
  const sum = xs => xs.reduce((s, x) => s + x, 0);
  const mean = xs => sum(xs) / xs.length;
  const effects = unknown ? [] : [...groups.values()].map(mean);
  const total = sum(effects);
  const omitted = effects.length < 2 ? [] : effects.map(x => (total - x) / (effects.length - 1));
  return {
    assigned: n, wins, losses, both, neither, unknown, discordant: wins + losses,
    deltaPp: unknown ? null : pp((wins - losses) / n),
    identificationPp: [pp(min / n), pp(max / n)],
    ...(outcome === "delivered" ? {
      startupSensitivity: { affectedPairs: missingStarts, boundsPp: [pp(startMin / n), pp(startMax / n)] }
    } : {}),
    equalRepoPp: unknown ? null : pp(mean(effects)),
    omitOneRepoPp: effects.length < 2 ? null : [pp(Math.min(...omitted)), pp(Math.max(...omitted))],
    interval95Pp: infer ? differenceInterval(wins, losses, n) : null,
    twoSidedP: infer ? matchedP(wins, losses) : null
  };
}

// Planning only. Conditional on K discordant pairs, X wins are binomial.
// Average the exact two-sided rejection probability over K ~ Bin(n, d).
function expectation(n, p, values) {
  if (p === 1) return values[n];
  let mass = n * Math.log1p(-p), result = 0;
  for (let k = 0; k <= n; k++) {
    result += Math.exp(mass) * values[k];
    mass += Math.log((n - k) / (k + 1)) + Math.log(p / (1 - p));
  }
  return result;
}

export function planPairs(discordance, gain = 0.10) {
  if (!(gain > 0 && gain <= discordance && discordance <= 1)) return null;
  const conditional = [0];
  let cutoff = -1;
  for (let n = 1; n <= 1200; n++) {
    // The next lower-tail cutoff stays fixed or advances by one.
    if (matchedP(cutoff + 1, n - cutoff - 1) <= 0.05) cutoff++;
    const rejection = Array.from({ length: n + 1 }, (_, i) => Number(i <= cutoff || i >= n - cutoff));
    conditional[n] = expectation(n, (1 + gain / discordance) / 2, rejection);
    const power = expectation(n, discordance, conditional);
    if (power >= 0.80) return { pairs: n, power: Number(power.toFixed(6)) };
  }
  return null;
}
