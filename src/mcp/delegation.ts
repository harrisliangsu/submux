import { z } from "zod";
import { calibrateComplexityWithRepoFacts } from "../daemon/auto-router.js";
import { classifyPromptByRules } from "../daemon/decision-engine.js";
import { collectRepoFacts } from "../daemon/repo-facts.js";
import { pathsConflict, resolveWriteLockClaim } from "../daemon/workspace-lock.js";
import { PreviewRoutingRequestSchema } from "../shared/schema.js";
import type { DaemonSnapshot, PlanDeclarationInput, PlanRecord, PlanStepInput } from "../shared/types.js";
import { MAX_WAVE_RUNS } from "./wave.js";

export const DelegationTaskSchema = PreviewRoutingRequestSchema.pick({
  prompt: true, permission: true, targetPaths: true, writePaths: true
}).extend({
  explicit: z.boolean().optional().describe("The user explicitly requested delegation."),
  independentReview: z.boolean().optional().describe("An independent second opinion is required."),
  independentPaths: z.boolean().optional().describe("Host confirms the listed scopes are independent.")
});

const threshold = { maxKnownFiles: 2, maxLines: 200 };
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
    availableSlots: availableSlots(snapshot),
    maxWaveRuns: MAX_WAVE_RUNS,
    routing: snapshot.config.routing.mode === "rules"
      ? "Choose a matching enabled profile and respect unmatchedPolicy."
      : "Omit profile for smart routing. Follow the configured classifier if present.",
    requirePlanWhen: "Attach a plan once. Use runs with one stepId per independent assignment and a stable wave requestId. Reuse existing plans.",
    archetypes: [
      { id: "fanout_readonly", when: "Independent investigations", pattern: "Read in parallel, then synthesize in the host." },
      { id: "scout_then_edit", when: "Uncertain scope", pattern: "Scout read-only, then append edits and verification." },
      { id: "disjoint_writes", when: "Independent edits", pattern: "Agree on interfaces first. Declare disjoint writePaths and verify the combined diff." }
    ],
    dynamicReplanHint: "Request status with planId for next steps. Inspect failures before retrying. Use planPatch on the next run or op=sync_plan. Skipping or superseding can cancel live work."
  };
}

function disjoint(cwd: string, paths: string[]) {
  const claim = resolveWriteLockClaim({ cwd, permission: "workspace-write", writePaths: paths });
  return claim.lockMode === "shared-cooperative" && claim.lockTargets.length === paths.length &&
    claim.lockTargets.every((a, i, all) => !all.slice(0, i).some(b => pathsConflict(a, b)));
}

// This is a preview, never a launch. Do not call external classifiers or probe CLIs here.
export async function recommendDelegation(
  snapshot: DaemonSnapshot, cwd: string | undefined, task: z.infer<typeof DelegationTaskSchema>
) {
  if (!snapshot.config.enabled) return { action: "direct", reason: "disabled" };
  if (snapshot.config.triggerMode === "explicit" && !task.explicit) {
    return { action: "direct", reason: "explicit_required" };
  }
  const classified = classifyPromptByRules(task.prompt, task.permission);
  const scenario = task.independentReview ? "review" : classified.scenario;
  const targets = [...new Set([...(task.targetPaths ?? []), ...(task.writePaths ?? [])])];
  const facts = cwd && targets.length
    ? await collectRepoFacts({ cwd, prompt: task.prompt, scenario, targetPaths: targets })
    : undefined;
  const complexity = facts ? calibrateComplexityWithRepoFacts({
    baseComplexity: classified.complexity, repoFacts: facts, hasExplicitHostComplexity: false
  }).complexity : classified.complexity;
  const context = { scenario, complexity, files: facts?.targetFileCount, lines: facts?.targetLineCount };
  const measured = facts?.status === "ok" && facts.allTargetsMeasured &&
    !facts.sensitivePaths.length && facts.targetFileCount === targets.length;
  const small = measured && targets.length <= threshold.maxKnownFiles && facts.targetLineCount <= threshold.maxLines;
  const namedRead = measured && task.permission === "read-only" && !task.writePaths?.length &&
    facts.targetLineCount <= namedReadThreshold.maxLines && (facts.targetByteCount ?? Infinity) <= namedReadThreshold.maxBytes;
  if (!task.explicit && !task.independentReview) {
    if (small && complexity !== "high" && complexity !== "extreme") {
      return { ...context, action: "direct", reason: "small_scope" };
    }
    // A handful of named files at repository root can count as separate modules.
    // Keep the routing floor for dispatch, but don't split a cheap read on that basis.
    if (namedRead && !facts.compositeUnsplit && facts.diffSource === "none" &&
        (classified.complexity === "low" || classified.complexity === "medium")) {
      return { ...context, action: "direct", reason: "named_read" };
    }
    if (!targets.length && complexity === "low") {
      return { ...context, action: "direct", reason: "simple_task" };
    }
  }

  const read = task.independentReview || task.permission === "read-only" ||
    (!task.writePaths?.length && (scenario === "research" || scenario === "review"));
  const scopes = read ? targets : [...new Set(task.writePaths)];
  const width = Math.min(availableSlots(snapshot), MAX_WAVE_RUNS, scopes.length);
  const canSplit = width > 1 && cwd && task.independentPaths && facts?.status === "ok" &&
    (read || ((!task.permission || task.permission === "workspace-write") &&
      snapshot.config.defaults.permissionCeiling !== "read-only")) && disjoint(cwd, scopes);

  if (canSplit) {
    const steps: PlanStepInput[] = Array.from({ length: width }, (_, i) => {
      const group = scopes.filter((_, index) => index % width === i);
      return {
        stepId: `part-${i + 1}`, title: `Independent ${scenario} scope ${i + 1}`,
        wave: 1, scenario, targetPaths: group, ...(!read ? { writePaths: group } : {})
      };
    });
    steps.push({
      stepId: "verify", title: "Verify combined results", wave: 2, executor: "host",
      dependsOnSteps: steps.map(s => s.stepId)
    });
    const plan: PlanDeclarationInput = {
      title: read ? "Parallel investigation" : "Independent edits", archetype: read ? "fanout_readonly" : "disjoint_writes", steps
    };
    return { ...context, action: "plan", reason: "independent_scopes", plan,
      permission: read ? "read-only" : "workspace-write" };
  }
  if (!read && !scopes.length && (complexity === "high" || complexity === "extreme")) {
    const plan: PlanDeclarationInput = {
      title: "Investigate before editing", archetype: "scout_then_edit", horizon: "rolling",
      steps: [{ stepId: "scout", title: "Find affected paths and verification criteria", scenario: "research" }]
    };
    return { ...context, action: "plan", reason: "discover_scope", plan, permission: "read-only" };
  }
  return { ...context, action: "single", reason: width < 2 && scopes.length > 1 ? "capacity" : "one_assignment",
    ...(read ? { permission: "read-only" } : {}) };
}

// Return references only. Never copy raw output into another session or retry a failed write.
export function planCheckpoint(snapshot: DaemonSnapshot, plan: PlanRecord) {
  const byId = new Map(plan.steps.map(s => [s.stepId, s]));
  const pending = plan.steps.filter(s => !["accepted", "skipped", "superseded"].includes(s.status));
  const wave = pending.reduce((first, s) => Math.min(first, s.wave), Infinity);
  const current = pending.filter(s => s.wave === wave);
  const active = plan.steps.filter(s => s.status === "running" || s.status === "queued");
  const review = current.filter(s => s.status === "completed");
  const recover = current.filter(s => s.status === "failed" || s.status === "cancelled");
  const planned = current.filter(s => s.status === "planned");
  const blocked = planned.map(s => ({
    stepId: s.stepId,
    unmet: s.dependsOnSteps.filter(id => byId.get(id)?.status !== "accepted")
  })).filter(s => s.unmet.length);
  const unavailable = new Set(blocked.map(s => s.stepId));
  const evidence = (s: typeof plan.steps[number]) => ({
    stepId: s.stepId, status: s.status, runId: s.latestRunId
  });
  const ready = planned.filter(s => !unavailable.has(s.stepId));
  const host = ready.filter(s => s.executor === "host");
  const workers = ready.filter(s => s.executor === "submux");
  const pause = recover.length || review.length || host.length || !snapshot.config.enabled;
  const next = pause ? [] : workers.slice(0, Math.min(availableSlots(snapshot), MAX_WAVE_RUNS));
  const action = recover.length ? "inspect_failure" : review.length ? "verify" :
    host.length ? "host" : next.length ? "dispatch" : active.length ? "wait" :
    workers.length ? (snapshot.config.enabled ? "wait" : "disabled") :
    pending.length ? "revise_dependencies" : plan.horizon === "rolling" ? "extend_or_finish" : "done";

  return {
    planId: plan.planId, revision: plan.revision, status: plan.status, action,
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
