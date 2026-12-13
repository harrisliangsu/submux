import { createHash } from "node:crypto";
import type { HistoryHealth, RunRecord, ScopeAdjustment, SubmuxConfig, TelemetryRecord } from "../shared/types.js";
import { executionKey } from "../shared/routing-score.js";
import { batchSpan } from "../shared/performance.js";

const horizon = 30 * 86_400_000;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const pathKeys = (workspace: string, paths: string[]) => paths.map(p => hash([workspace, p])).sort();
export const partitionKey = (groups: string[][]) => hash(groups.map(group => hash(group)).sort());

export function historyFields(run: RunRecord, learn: boolean) {
  return {
    ...(run.batchId ? { batchKey: hash([run.workspaceKey, run.batchId]) } : {}),
    ...(run.scopeAudit ? { scopeResult: run.scopeAudit.auditStatus === "verified"
      ? (run.scopeAudit.clean ? "clean" : "drift") : "unknown" } : {}),
    ...(run.attempt ? { attempt: run.attempt } : {}),
    ...(learn && run.lockMode === "shared-cooperative" && run.permission === "workspace-write" &&
      run.writePaths?.length && run.writePaths.length <= 8 ? { scopeKeys: pathKeys(run.workspaceKey, run.writePaths) } : {})
  };
}

type Policy = Pick<SubmuxConfig, "evolution"> & { strategy: SubmuxConfig["routing"]["strategy"] };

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
    const value = reason === "input_heavy" ? r.usage?.totalTokens : r.timing?.totalMs;
    return !budgets.every(Number.isFinite) || !value || value >= baseline;
  });
  return { reverted, count: later.length };
}

export function reviewHistory(records: TelemetryRecord[], policy: Policy, now: number) {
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
  let followups = 0, reverted = 0;
  for (const [key, history] of groups) {
    const rows = history.flat();
    if (history.length < policy.evolution.minBatches || rows.some(r => r.scopeKeys!.some(p => blocked.has(p))) ||
        new Set(rows.map(r => r.sessionId)).size !== rows.length || new Set(rows.map(executionKey)).size !== 1) continue;
    const reasons = history.map(pair => signal(pair, policy.strategy));
    const reason = reasons[0];
    if (reason && reasons.every(x => x === reason)) {
      const check = followupCheck(history, recent, reason);
      followups += check.count;
      if (check.reverted) { reverted++; continue; }
      scopes.set(key, history[0]!.flatMap(r => r.scopeKeys!));
      adjustments.push({ key, batches: history.length, reason,
        expiresAt: Math.min(...rows.map(r => Date.parse(r.recordedAt))) + horizon });
    }
  }
  const inputHeavy = adjustments.filter(a => a.reason === "input_heavy").length;
  return { scopes, adjustments, review: { at: new Date(now).toISOString(), samples: recent.length, batches,
    adjustments: adjustments.length, inputHeavy, queueHeavy: adjustments.length - inputHeavy, followups, reverted } };
}

export class Evolution {
  private policy?: Policy;
  private timer?: ReturnType<typeof setInterval>;
  private dirty = false;
  private last?: ReturnType<typeof reviewHistory>;

  constructor(private recent: () => TelemetryRecord[],
    private report: (review: NonNullable<HistoryHealth["review"]>) => void) {}

  configure({ evolution, routing }: SubmuxConfig) {
    this.stop();
    if (!evolution?.enabled) return;
    this.policy = { evolution: { ...evolution }, strategy: routing.strategy };
    this.dirty = true;
    // Also catch up at daemon start. Never extend the daemon's idle lifetime.
    this.review();
    this.timer = setInterval(() => this.review(), evolution.intervalSeconds * 1000).unref();
  }

  get enabled() { return !!this.policy; }
  get summary(): HistoryHealth["review"] { return this.last?.review; }

  changed(row: TelemetryRecord) {
    this.dirty = true;
    const last = this.last;
    if (last && row.scopeKeys && (row.kind === "run_feedback" ? row.feedback?.rating === "negative" : !usable(row))) {
      // A failure in another workspace must not invalidate unrelated advice.
      last.adjustments = last.adjustments.filter(a => !last.scopes.get(a.key)?.some(p => row.scopeKeys!.includes(p)));
      last.review = { ...last.review, adjustments: last.adjustments.length,
        inputHeavy: last.adjustments.filter(a => a.reason === "input_heavy").length,
        queueHeavy: last.adjustments.filter(a => a.reason === "queue_heavy").length };
    }
  }

  review() {
    if (!this.policy || (!this.dirty && !this.last?.adjustments.some(a => a.expiresAt <= Date.now()))) return;
    this.last = reviewHistory(this.recent(), this.policy, Date.now());
    if (this.last.review.samples) this.report(this.last.review);
    this.dirty = false;
  }

  active() {
    return this.last?.adjustments.filter(a => a.expiresAt > Date.now()) ?? [];
  }

  reset() {
    this.last = undefined;
    this.dirty = true;
  }

  stop() {
    clearInterval(this.timer);
    this.policy = undefined;
    this.reset();
  }
}
