import { z } from "zod";
import { calibrateComplexityWithRepoFacts } from "../daemon/auto-router.js";
import { classifyPromptByRules } from "../daemon/decision-engine.js";
import { collectRepoFacts } from "../daemon/repo-facts.js";
import { PlanStepRecordSchema, PreviewRoutingRequestSchema } from "../shared/schema.js";
import type { DaemonSnapshot, PlanDeclarationInput, PlanRecord, PlanStepRecord } from "../shared/types.js";
import { batchOverlap, scopeGroups } from "./scope-advice.js";
import { compareOutcomes, ComparisonSchema } from "./comparison.js";
import { MAX_WAVE_RUNS } from "./wave.js";
import { partitionKey, pathKeys, shapeKeys } from "../daemon/evolution.js";
import { resolveWriteLockClaim } from "../daemon/workspace-lock.js";

export const DelegationTaskSchema = PreviewRoutingRequestSchema.pick({
  prompt: true, permission: true, targetPaths: true, writePaths: true, taskScenario: true, taskComplexity: true
}).extend({
  explicit: z.boolean().optional().describe("The user explicitly requested delegation."),
  independentReview: z.boolean().optional().describe("An independent second opinion is required."),
  comparison: ComparisonSchema.optional(),
  assignment: z.enum(["host", "single"]).optional().describe("Keep work local or request exactly one cohesive assignment."),
  keepTogether: z.array(z.array(z.number().int().nonnegative()).max(64)).max(64).optional()
    .describe("Optional groups of zero-based writePaths indices (targetPaths for reads) that share one outcome. Only with independentPaths."),
  estimates: z.object({
    directMs: z.number().int().positive(),
    workerMs: z.number().int().positive(),
    coordinationMs: z.number().int().nonnegative()
  }).optional().describe("Optional comparable times for this task. Direct work, worker critical path and total handoff/queue/verification overhead. Omit if unknown."),
  independentPaths: z.boolean().optional().describe("The host identifies separable scopes in this subtask. Request candidate groups, never automatic dispatch.")
});

const threshold = { maxKnownFiles: 2, maxLines: 200 };
const smallOutcomeLimit = 2;
const namedReadThreshold = { maxLines: 1200, maxBytes: 40 * 1024 };

function availableSlots({ concurrency }: DaemonSnapshot) {
  return Math.max(0, concurrency.maxConcurrent - concurrency.running - concurrency.queued);
}

export function delegationGuide(snapshot: DaemonSnapshot) {
  return {
    directThreshold: {
      ...threshold,
      rule: "Keep small, known, low-risk work in the host unless delegation or independent review is requested."
    },
    namedReadThreshold,
    smallOutcomeLimit,
    availableSlots: availableSlots(snapshot),
    maxWaveRuns: MAX_WAVE_RUNS,
    routing: snapshot.config.routing.mode === "rules"
      ? "Choose a matching enabled profile and respect unmatchedPolicy."
      : "Omit profile for smart routing. Follow the configured classifier if present.",
    planning: "Honor the user and workflow. The host decides boundaries and acceptance. Preview its plan or reuse planId. Capacity limits dispatch only.",
    dynamicReplanHint: "Check planId after each result. Review revalidate and failures before reuse. Apply planPatch with the next run or sync_plan. Superseding or skipping can cancel live work."
  };
}

type Task = z.infer<typeof DelegationTaskSchema>;

function compareTime(estimate: NonNullable<Task["estimates"]>) {
  const delegatedMs = estimate.workerMs + estimate.coordinationMs;
  return { delegatedMs, savingMs: estimate.directMs - delegatedMs };
}

function localReason(snapshot: DaemonSnapshot, task?: Task) {
  if (!snapshot.config.enabled) return "disabled";
  if (task?.assignment === "host") return "host_only";
  if (snapshot.config.triggerMode === "explicit" && !task?.explicit) return "explicit_required";
}

// This is a preview, never a launch. Do not call external classifiers or probe CLIs here.
export async function recommendDelegation(
  snapshot: DaemonSnapshot, cwd: string | undefined, task: Task
) {
  const reason = localReason(snapshot, task);
  if (reason) return { action: "direct", reason };
  const classified = classifyPromptByRules(task.prompt, task.permission);
  const scenario = task.independentReview ? "review" : task.taskScenario ?? classified.scenario;
  const targets = [...new Set([...(task.targetPaths ?? []), ...(task.writePaths ?? [])])];
  const facts = cwd && targets.length
    ? await collectRepoFacts({ cwd, prompt: task.prompt, scenario, targetPaths: targets })
    : undefined;
  const complexity = task.taskComplexity ?? (facts ? calibrateComplexityWithRepoFacts({
    baseComplexity: classified.complexity, repoFacts: facts, hasExplicitHostComplexity: false
  }).complexity : classified.complexity);
  const estimate = task.estimates;
  const timing = estimate && compareTime(estimate);
  const context = { scenario, complexity, files: facts?.targetFileCount, lines: facts?.targetLineCount,
    ...(timing ? { estimate: timing } : {}) };
  const read = task.independentReview || task.permission === "read-only" ||
    (!task.writePaths?.length && (scenario === "research" || scenario === "review"));
  const single = { ...context, action: "single", reason: "one_assignment", ...(read ? { permission: "read-only" } : {}) };
  if (task.assignment || task.independentReview) return single;

  // The host estimates the whole option, including context transfer, queueing
  // and verification. Never extrapolate a duration from file counts or slots.
  if (!task.explicit && timing && timing.savingMs <= 0) {
    return { ...context, action: "direct", reason: "handoff_cost" };
  }
  const localCandidate = !task.explicit && !timing;
  const boundedComplexity = ["low", "medium"].includes(task.taskComplexity ?? classified.complexity);
  const measured = facts?.status === "ok" && facts.allTargetsMeasured &&
    !facts.sensitivePaths.length && facts.targetFileCount === targets.length;
  const bounded = measured && boundedComplexity && !facts.compositeUnsplit &&
    facts.diffSource === "none" && (facts.targetByteCount ?? Infinity) <= namedReadThreshold.maxBytes;
  const field = read ? "targetPaths" : "writePaths";
  const paths = task[field];
  const allowed = read || ((!task.permission || task.permission === "workspace-write") &&
    snapshot.config.defaults.permissionCeiling !== "read-only");
  // Look past a size shortcut only when the whole measured scope matches.
  // Reuse this partition below. No extra filesystem work on ordinary requests.
  const partition = localCandidate && task.comparison && snapshot.config.routing.enableEmpiricalCalibration &&
    task.independentPaths && cwd && allowed && measured && paths && paths.length > 1 &&
    targets.every(p => paths.includes(p)) ? scopeGroups(cwd, paths, task.keepTogether) : undefined;
  const comparison = partition?.decision === "consider" && task.comparison
    ? compareOutcomes(task.comparison, partition.groups, snapshot.config.routing) : undefined;
  const advice = comparison ? { ...context, comparison } : context;
  if (comparison?.prefer === "direct") return { ...advice, action: "direct", reason: "observed_outcomes" };
  const useSize = localCandidate && comparison?.prefer !== "delegated";
  if (useSize) {
    if (measured && targets.length <= threshold.maxKnownFiles && facts.targetLineCount <= threshold.maxLines &&
        complexity !== "high" && complexity !== "extreme") {
      return { ...advice, action: "direct", reason: "small_scope" };
    }
    if (bounded && task.permission === "read-only" && !task.writePaths?.length &&
        facts.targetLineCount <= namedReadThreshold.maxLines) {
      return { ...advice, action: "direct", reason: "named_read" };
    }
    if (!targets.length && complexity === "low") {
      return { ...context, action: "direct", reason: "simple_task" };
    }
  }

  const unbounded = !targets.length && (complexity === "high" || complexity === "extreme");
  // A host can identify independent deliverables even when each includes several phases.
  if (unbounded || (facts?.compositeUnsplit && !(task.independentPaths && paths && paths.length >= 2))) {
    return { ...context, action: "direct", reason: "host_planning",
      split: { decision: "clarify", reason: "uncertain_boundary" },
      hint: "Identify the next verifiable result and its inputs. Keep later decisions in the host. Preserve explicit requests." };
  }
  if (!paths || paths.length < 2) return single;
  if (!task.independentPaths) return { ...single, split: { decision: "keep", reason: "independence_unknown" } };
  if (!allowed) {
    return { ...single, split: { decision: "keep", reason: "permission_scope" } };
  }
  const split = cwd && facts?.status === "ok" && !facts.sensitivePaths.length
    ? partition ?? scopeGroups(cwd, paths, task.keepTogether) : { decision: "clarify", reason: "uncertain_scope" } as const;

  // Count coherent units only for a fully measured edit. A partial or missing
  // target, extra input, or ambiguous check prevents the small-work shortcut.
  if (useSize && !read && bounded && targets.every(p => paths.includes(p)) &&
      split.decision !== "clarify" && (split.decision === "keep" || split.groups.length <= smallOutcomeLimit) &&
      facts.targetLineCount <= threshold.maxLines) {
    return { ...advice, action: "direct", reason: "small_outcomes" };
  }
  if (split.decision === "keep") return { ...single, split };
  if (snapshot.config.evolution?.enabled && snapshot.adjustments?.length && localCandidate && !task.comparison &&
      bounded && !read && cwd && paths.length <= 8 && targets.every(p => paths.includes(p)) &&
      facts.targetLineCount <= 2 * threshold.maxLines && split.decision === "consider" && split.groups.length === 2) {
    const claim = resolveWriteLockClaim({ cwd, permission: "workspace-write", writePaths: paths });
    const normalized = claim.normalizedWritePaths;
    if (normalized?.length === paths.length) {
      const key = partitionKey(split.groups.map(group => pathKeys(claim.workspaceKey, group.map(i => normalized[i]!))));
      const match = snapshot.adjustments.find(a => !a.transfer && a.key === key && a.expiresAt > Date.now());
      if (match) return { ...single, reason: "local_history", split: { field, ...split },
        evolution: { signal: match.reason, batches: match.batches, objectives: match.objectives } };
      if (snapshot.config.evolution.crossTask !== false && (complexity === "low" || complexity === "medium")) {
        const shapes = split.groups.map(group => shapeKeys(claim.workspaceKey, group.map(i => normalized[i]!),
          scenario, snapshot.config.routing));
        if (shapes.every((part): part is string[] => !!part)) {
          const family = partitionKey(shapes);
          const observed = pathKeys(claim.workspaceKey, normalized);
          const related = snapshot.adjustments.find(a => a.transfer && a.key === family && a.expiresAt > Date.now() &&
            !observed.some(p => a.transfer!.observed.includes(p)));
          if (related?.transfer) return { ...single, reason: "cross_task_history", split: { field, ...split },
            evolution: { signal: related.reason, batches: related.batches, comparisons: related.transfer.comparisons,
              minSavingPct: related.transfer.minSavingPct, objectives: related.objectives },
            hint: related.objectives && related.objectives.tokensSavedPct < 0
              ? "One worker finished sooner but used more tokens. Keep both groups if cost matters."
              : related.objectives && related.objectives.timeSavedPct > 0 && related.objectives.tokensSavedPct > 0
                ? "One worker saved time and tokens on similar edits. Verify quality and keep both groups if useful."
                : related.objectives && related.objectives.timeSavedPct < 0
                  ? "One worker used fewer tokens but took longer. Keep both groups when speed matters."
                  : "One worker saved resources on similar edits. Keep both groups if useful." };
        }
      }
    }
  }
  return { ...advice, action: "direct", reason: "host_planning", split: { field, ...split },
    hint: split.decision === "consider"
      ? "Candidate groups use zero-based path indices. Confirm separate checks and stable shared inputs before delegating. Keep coupled work together."
      : "Keep one owner unless the inputs and independent checks are clear. Preserve explicit requests." };
}

// Only an unbroken chain of accepted evidence is reusable. Peel from the roots so
// missing parents and cycles stay unresolved, even in a long rolling plan.
function acceptedClosure(steps: PlanStepRecord[]) {
  const children = new Map<string, string[]>();
  const remaining = new Map<string, number>();
  const accepted = new Set<string>();
  for (const step of steps) {
    if (step.status !== "accepted") continue;
    if (!step.dependsOnSteps.length) accepted.add(step.stepId);
    else remaining.set(step.stepId, step.dependsOnSteps.length);
    for (const parent of step.dependsOnSteps) {
      const list = children.get(parent) ?? [];
      list.push(step.stepId);
      children.set(parent, list);
    }
  }
  // Set iteration visits newly inserted children in order.
  for (const id of accepted) {
    for (const child of children.get(id) ?? []) {
      const count = remaining.get(child)! - 1;
      remaining.set(child, count);
      if (!count) accepted.add(child);
    }
  }
  return accepted;
}

export function previewPlan(snapshot: DaemonSnapshot, plan: PlanDeclarationInput, task?: Task, cwd?: string) {
  const steps = plan.steps.map(s => PlanStepRecordSchema.parse({
    ...s, dependsOnSteps: [...new Set(s.dependsOnSteps)], updatedAt: ""
  }));
  return {
    preview: true, stepIds: steps.map(s => s.stepId), planId: plan.planId,
    ...nextSteps(snapshot, steps, plan.horizon ?? "complete", task, cwd)
  };
}

export function planCheckpoint(snapshot: DaemonSnapshot, plan: PlanRecord, task?: Task) {
  return {
    planId: plan.planId, revision: plan.revision, status: plan.status,
    ...nextSteps(snapshot, plan.steps, plan.horizon, task, plan.cwd, plan.workspaceKey)
  };
}

// Return references only. Never copy raw output into another session or retry a failed write.
function nextSteps(snapshot: DaemonSnapshot, steps: PlanStepRecord[], horizon: PlanRecord["horizon"],
  task?: Task, cwd?: string, workspaceKey?: string) {
  const byId = new Map(steps.map(s => [s.stepId, s]));
  const accepted = acceptedClosure(steps);
  const unmet = (s: PlanStepRecord) => s.dependsOnSteps.filter(id => !accepted.has(id));
  const revalidate = steps.filter(s => s.status === "accepted" && !accepted.has(s.stepId));
  const pending = steps.filter(s => !["accepted", "skipped", "superseded"].includes(s.status));
  const wave = pending.reduce((first, s) => Math.min(first, s.wave), Infinity);
  const current = pending.filter(s => s.wave === wave);
  const active = steps.filter(s => s.status === "running" || s.status === "queued");
  const review = current.filter(s => s.status === "completed");
  const recover = current.filter(s => s.status === "failed" || s.status === "cancelled");
  const planned = current.filter(s => s.status === "planned");
  const blocked = planned.map(s => ({
    stepId: s.stepId,
    unmet: unmet(s)
  })).filter(s => s.unmet.length);
  const unavailable = new Set(blocked.map(s => s.stepId));
  const evidence = (s: PlanStepRecord) => ({
    stepId: s.stepId, status: s.status, runId: s.latestRunId
  });
  const ready = planned.filter(s => !unavailable.has(s.stepId));
  const host = ready.filter(s => s.executor === "host");
  const workers = ready.filter(s => s.executor === "submux");
  const reason = localReason(snapshot, task) ?? (task?.assignment === "single" &&
    pending.filter(s => s.executor === "submux").length > 1 ? "reconcile_scope" : undefined);
  const pause = recover.length || review.length || host.length || reason;
  const candidates = workers.slice(0, MAX_WAVE_RUNS);
  const overlap = batchOverlap(candidates, cwd, workspaceKey);
  const next: PlanStepRecord[] = [];
  const limit = pause ? 0 : availableSlots(snapshot);
  for (const step of candidates) {
    if (next.length >= limit) break;
    const coupled = overlap?.conflicts?.some(({ steps: pair }) =>
      pair[1] === step.stepId && next.some(s => s.stepId === pair[0]));
    if (!coupled) next.push(step);
  }
  const action = recover.length ? "inspect_failure" : review.length ? "verify" :
    host.length ? "host" : next.length ? "dispatch" : active.length ? "wait" :
    workers.length ? reason ?? "wait" : revalidate.length ? "revalidate" :
    pending.length ? "revise_dependencies" : horizon === "rolling" ? "extend_or_finish" : "done";

  return {
    action,
    ...(overlap ? { overlap } : {}),
    revalidate: revalidate.slice(0, 32).map(s => ({ ...evidence(s), unmet: unmet(s) })),
    ...(current.length ? { wave } : {}),
    waiting: active.map(s => s.latestRunId).filter(Boolean),
    recover: recover.slice(0, 32).map(evidence),
    verify: review.slice(0, 32).map(evidence),
    blocked: blocked.slice(0, 32),
    host: host.slice(0, 32).map(s => s.stepId),
    dispatch: next.map(s => ({ stepId: s.stepId, dependsOnSteps: s.dependsOnSteps })),
    handoff: [...new Set([...next, ...host.slice(0, 32)].flatMap(s => s.dependsOnSteps))]
      .slice(0, 32).map(id => evidence(byId.get(id)!))
  };
}
