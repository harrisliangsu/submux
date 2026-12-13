import { createHash } from "node:crypto";
import path from "node:path";
import { CODE_EXTENSIONS, isSensitiveRepoPath } from "./repo-facts.js";
import type { HistoryHealth, RunRecord, ScopeAdjustment, SubmuxConfig, TelemetryRecord } from "../shared/types.js";
import { executionKey } from "../shared/routing-score.js";
import { batchSpan } from "../shared/performance.js";

const horizon = 30 * 86_400_000;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const pathKeys = (workspace: string, paths: string[]) => paths.map(p => hash([workspace, p])).sort();
export const partitionKey = (groups: string[][]) => hash(groups.map(group => hash(group)).sort());

// Neither prompts nor module names define similarity. The workspace, routing
// strategy, technical scenario, source language and source/test roles do.
export function shapeKeys(workspace: string, paths: string[], scenario: string | undefined,
  routing: Pick<SubmuxConfig["routing"], "mode" | "strategy">) {
  if (scenario !== "coding" && scenario !== "testing") return;
  const keys: string[] = [];
  for (const file of paths) {
    const { ext, name } = path.posix.parse(file);
    if (!CODE_EXTENSIONS.has(ext) || isSensitiveRepoPath(file)) return;
    const check = /^test_|[._-](?:spec|test)$/i.test(name);
    keys.push(hash(["shape", workspace, routing.mode, routing.strategy, scenario, ext, check]));
  }
  return keys.sort();
}

export function historyFields(run: RunRecord, policy?: Policy) {
  const paths = policy && run.lockMode === "shared-cooperative" && run.permission === "workspace-write" &&
    run.writePaths?.length && run.writePaths.length <= 8 ? run.writePaths : undefined;
  const decision = run.routingDecision;
  const shape = paths && policy && policy.evolution.crossTask !== false && decision &&
    decision.complexity !== "high" && decision.complexity !== "extreme" &&
    !decision.callerOverrodeModel && !decision.callerOverrodeEffort
    ? shapeKeys(run.workspaceKey, paths, decision.scenario, policy) : undefined;
  return {
    ...(run.batchId ? { batchKey: hash([run.workspaceKey, run.batchId]) } : {}),
    ...(run.scopeAudit ? { scopeResult: run.scopeAudit.auditStatus === "verified"
      ? (run.scopeAudit.clean ? "clean" : "drift") : "unknown" } : {}),
    ...(run.attempt ? { attempt: run.attempt } : {}),
    ...(paths ? { scopeKeys: pathKeys(run.workspaceKey, paths) } : {}),
    ...(shape && paths ? { shapeKeys: shape, changedScope: paths.every(p => run.scopeAudit?.modifiedPaths.includes(p)) } : {})
  };
}

type Policy = Pick<SubmuxConfig, "evolution"> & Pick<SubmuxConfig["routing"], "strategy" | "mode">;

function usable(row: TelemetryRecord) {
  return row.kind === "run_outcome" && row.executionStarted === true && row.status === "completed" &&
    row.permission === "workspace-write" && row.turnIndex === 1 && (row.attempt ?? 1) === 1 &&
    row.feedback?.rating !== "negative" && row.scopeResult !== "drift";
}

// These are costs observed on the worker side. Neither completion nor token volume
// supplies a direct-work baseline. Only suggest trying a single owner for a repeated pair.
function signal(rows: TelemetryRecord[], strategy: Policy["strategy"]): ScopeAdjustment["reason"] | undefined {
  if (!rows.every(usable) || strategy === "quality" || strategy === "flagship") return;
  const [a, b] = rows.map(r => ({
    end: Date.parse(r.recordedAt), start: Date.parse(r.recordedAt) - (r.timing?.runningMs ?? NaN)
  }));
  if (a && b && (a.end <= b.start || b.end <= a.start) &&
      rows.some(r => (r.timing?.queuedMs ?? 0) >= Math.max(1000, r.timing?.runningMs ?? Infinity))) {
    return "queue_heavy";
  }
  if (strategy === "economy" && rows.every(({ usage }) => usage?.inputTokens && usage.outputTokens &&
      usage.inputTokens >= Math.max(8000, usage.outputTokens * 20))) return "input_heavy";
}

// An exact-scope follow-up is observational, not proof that a host used the advice.
// Withdraw a suggestion on a regression; never use a partial token sum as a saving.
function followupCheck(history: TelemetryRecord[][], recent: TelemetryRecord[], reason: ScopeAdjustment["reason"]) {
  const sample = history[0]![0]!;
  const scope = hash(history[0]!.flatMap(r => r.scopeKeys!).sort());
  const last = Math.max(...history.flat().map(r => Date.parse(r.recordedAt)));
  const later = recent.filter(r => !r.batchKey && usable(r) && executionKey(r) === executionKey(sample) &&
    hash(r.scopeKeys) === scope && Date.parse(r.recordedAt) - (r.timing?.totalMs ?? Infinity) >= last);
  const budgets = history.map(pair => reason === "input_heavy"
    ? pair.reduce((sum, r) => sum + (r.usage?.totalTokens ?? NaN), 0)
    : batchSpan(pair, pair[0]!) ?? NaN).sort((a, b) => a - b);
  const baseline = budgets[Math.ceil(budgets.length / 2) - 1]!;
  const reverted = later.some(r => {
    const value = resource(r, reason);
    return !budgets.every(Number.isFinite) || !value || value >= baseline;
  });
  return { reverted, count: later.length, later, baseline };
}

type Opportunity = {
  pair: TelemetryRecord[];
  history: TelemetryRecord[][];
  reason?: ScopeAdjustment["reason"];
  check?: ReturnType<typeof followupCheck>;
};

function cleanChange(row: TelemetryRecord) {
  return usable(row) && row.changedScope === true && row.scopeResult === "clean";
}

function resource(row: TelemetryRecord, reason: ScopeAdjustment["reason"]) {
  return reason === "input_heavy" ? row.usage?.totalTokens : row.timing?.totalMs;
}

// One vote per distinct partition, no matter how often it was repeated.
// Require both execution styles on each scope before transferring the signal.
function reviewTransfers(opportunities: Opportunity[], recent: TelemetryRecord[], minimum: number,
  adjustments: ScopeAdjustment[], scopes: Map<string, string[]>, shapes: Map<string, string[]>) {
  const families = new Map<string, Opportunity[]>();
  for (const item of opportunities) {
    if (!item.pair.every(row => row.shapeKeys)) continue;
    const key = partitionKey(item.pair.map(row => row.shapeKeys!));
    const family = families.get(key) ?? [];
    family.push(item);
    families.set(key, family);
  }
  let comparisons = 0, withdrawn = 0;
  for (const [key, family] of families) {
    const confirmed = family.filter(x => x.check?.count);
    comparisons += confirmed.length;
    if (confirmed.length < minimum) continue;
    const reason = confirmed[0]!.reason!;
    const parts = confirmed[0]!.pair.map(r => hash(r.shapeKeys));
    const whole = hash(confirmed[0]!.pair.flatMap(r => r.shapeKeys!).sort());
    const related = [...parts, whole];
    const rows = confirmed.flatMap(x => [...x.history.flat(), ...x.check!.later]);
    const observed = confirmed.flatMap(x => x.pair.flatMap(r => r.scopeKeys!));
    const sameWorker = executionKey(rows[0]!);
    if (new Set(observed).size !== observed.length ||
        new Set(rows.map(r => r.sessionId)).size !== rows.length ||
        family.some(x => x.reason !== reason || !x.check) ||
        rows.some(r => !cleanChange(r) || executionKey(r) !== sameWorker) ||
        recent.some(r => r.shapeKeys && related.includes(hash(r.shapeKeys)) && !cleanChange(r))) {
      withdrawn++;
      continue;
    }
    const baseline = Math.min(...confirmed.map(x => x.check!.baseline));
    const last = Math.max(...rows.map(r => Date.parse(r.recordedAt)));
    // Do not promote held-out single runs to new paired observations.
    const regression = recent.some(r => {
      if (r.batchKey || !r.shapeKeys || hash(r.shapeKeys) !== whole || Date.parse(r.recordedAt) <= last ||
          executionKey(r) !== sameWorker) return false;
      const value = resource(r, reason);
      return !value || value >= baseline;
    });
    if (regression || confirmed.some(x => x.check!.reverted)) {
      withdrawn++;
      continue;
    }
    const minSavingPct = Math.floor(100 * Math.min(...confirmed.flatMap(x =>
      x.check!.later.map(r => 1 - resource(r, reason)! / x.check!.baseline))));
    scopes.set(key, observed);
    shapes.set(key, related);
    adjustments.push({ key, reason, batches: confirmed.reduce((n,x) => n + x.history.length, 0),
      expiresAt: Math.min(...rows.map(r => Date.parse(r.recordedAt))) + horizon,
      transfer: { comparisons: confirmed.length, minSavingPct, observed } });
  }
  return { comparisons, withdrawn, transfers: shapes.size };
}

export function reviewHistory(records: TelemetryRecord[], policy: Pick<Policy, "evolution" | "strategy">, now: number) {
  const waves = new Map<string, TelemetryRecord[]>(), blocked = new Set<string>();
  const partial = new Set<string>();
  const recent = records.filter(r => {
    const age = now - Date.parse(r.recordedAt);
    const eligible = r.scopeKeys && age >= 0 && age < horizon;
    if (r.batchKey && !eligible) partial.add(r.batchKey);
    return eligible;
  });
  for (const row of recent) {
    if (!usable(row)) for (const p of row.scopeKeys!) blocked.add(p);
    if (!row.batchKey || partial.has(row.batchKey)) continue;
    const wave = waves.get(row.batchKey) ?? [];
    wave.push(row);
    waves.set(row.batchKey, wave);
  }

  const groups = new Map<string, TelemetryRecord[][]>();
  let batches = 0;
  for (const rows of waves.values()) {
    if (rows.length !== 2) continue;
    const paths = rows.flatMap(r => r.scopeKeys!);
    if (paths.length > 8 || new Set(paths).size !== paths.length) continue;
    const key = partitionKey(rows.map(r => r.scopeKeys!));
    const history = groups.get(key) ?? [];
    history.push(rows);
    groups.set(key, history);
    batches++;
  }
  const adjustments: ScopeAdjustment[] = [];
  const scopes = new Map<string, string[]>();
  const shapes = new Map<string, string[]>();
  const opportunities: Opportunity[] = [];
  let followups = 0, reverted = 0;
  for (const [key, history] of groups) {
    const rows = history.flat();
    const item: Opportunity = { history, pair: history[0]! };
    opportunities.push(item);
    if (rows.some(r => r.scopeKeys!.some(p => blocked.has(p))) ||
        new Set(rows.map(r => r.sessionId)).size !== rows.length || new Set(rows.map(executionKey)).size !== 1) continue;
    const reasons = history.map(pair => signal(pair, policy.strategy));
    const reason = reasons[0];
    if (reason && reasons.every(x => x === reason)) {
      const check = followupCheck(history, recent, reason);
      if (rows.every(r => r.shapeKeys) &&
          history.every(pair => partitionKey(pair.map(r => r.shapeKeys!)) === partitionKey(item.pair.map(r => r.shapeKeys!))) &&
          check.later.every(r => r.shapeKeys && hash(r.shapeKeys) === hash(item.pair.flatMap(x => x.shapeKeys!).sort()))) {
        item.check = check;
        item.reason = reason;
      }
      if (history.length < policy.evolution.minBatches) continue;
      followups += check.count;
      if (check.reverted) { reverted++; continue; }
      scopes.set(key, history[0]!.flatMap(r => r.scopeKeys!));
      adjustments.push({ key, batches: history.length, reason,
        expiresAt: Math.min(...rows.map(r => Date.parse(r.recordedAt))) + horizon });
    }
  }
  const transfer = policy.evolution.crossTask !== false
    ? reviewTransfers(opportunities, recent, policy.evolution.minBatches, adjustments, scopes, shapes) : undefined;
  const inputHeavy = adjustments.filter(a => a.reason === "input_heavy").length;
  return { scopes, shapes, adjustments, review: { ...transfer, at: new Date(now).toISOString(), samples: recent.length, batches,
    adjustments: adjustments.length, inputHeavy, queueHeavy: adjustments.length - inputHeavy, followups, reverted } };
}

export class Evolution {
  private policy?: Policy;
  private timer?: ReturnType<typeof setInterval>;
  private dirty = false;
  private anchor?: number;
  private last?: ReturnType<typeof reviewHistory>;

  constructor(private recent: () => TelemetryRecord[],
    private report: (review: NonNullable<HistoryHealth["review"]>) => void,
    private readClock: () => number | undefined) {}

  configure({ evolution, routing }: SubmuxConfig) {
    if (!evolution?.enabled) return this.stop();
    const policy = { evolution: { ...evolution }, strategy: routing.strategy, mode: routing.mode };
    if (JSON.stringify(policy) === JSON.stringify(this.policy)) return;
    this.stop();
    this.policy = policy;
    const now = Date.now();
    const at = this.readClock();
    if (at && at <= now && at + this.period > now) {
      // Reconstruct only previously eligible outcomes. In particular, a
      // restart or an unrelated settings change cannot accelerate learning.
      const records = this.recent();
      const newer = (r: TelemetryRecord) => Date.parse(r.recordedAt) > at ||
        !!(r.feedback && Date.parse(r.feedback.submittedAt) > at);
      this.anchor = at;
      this.last = reviewHistory(records.filter(r => !newer(r)), policy, at);
      for (const row of records) if (newer(row)) this.changed(row);
      this.schedule(at + this.period - now);
    } else {
      this.review();
      this.schedule(this.period);
    }
  }

  private get period() { return this.policy!.evolution.intervalSeconds * 1000; }

  private schedule(delay: number) {
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!this.policy) return;
      if (this.dirty || this.last?.adjustments.some(a => a.expiresAt <= Date.now())) this.review();
      else this.anchor = Date.now();
      if (delay !== this.period) this.schedule(this.period);
    }, Math.max(1, delay)).unref();
  }

  fields(run: RunRecord) { return historyFields(run, this.policy); }
  get summary(): HistoryHealth["review"] {
    if (!this.policy || !this.last) return;
    return { ...this.last.review, nextAt: new Date(this.anchor! + this.period).toISOString() };
  }

  changed(row: TelemetryRecord) {
    this.dirty = true;
    const last = this.last;
    if (last && row.scopeKeys && (row.kind === "run_feedback" ? row.feedback?.rating === "negative" : !usable(row) ||
        (row.shapeKeys && !cleanChange(row)))) {
      // Failures in other workspaces must not invalidate unrelated advice.
      last.adjustments = last.adjustments.filter(a =>
        !last.scopes.get(a.key)?.some(p => row.scopeKeys!.includes(p)) &&
        !(row.shapeKeys && last.shapes.get(a.key)?.includes(hash(row.shapeKeys))));
      last.review = { ...last.review, adjustments: last.adjustments.length,
        ...(last.review.transfers === undefined ? {} : { transfers: last.adjustments.filter(a => a.transfer).length }),
        inputHeavy: last.adjustments.filter(a => a.reason === "input_heavy").length,
        queueHeavy: last.adjustments.filter(a => a.reason === "queue_heavy").length };
    }
  }

  private review() {
    if (!this.policy) return;
    this.anchor = Date.now();
    this.last = reviewHistory(this.recent(), this.policy, this.anchor);
    this.report(this.last.review);
    this.dirty = false;
  }

  active() {
    return this.last?.adjustments.filter(a => a.expiresAt > Date.now()) ?? [];
  }

  reset() {
    this.last = undefined;
    this.dirty = true;
    if (this.policy) this.schedule(this.period);
  }

  stop() {
    clearInterval(this.timer);
    this.policy = undefined;
    this.reset();
  }
}
