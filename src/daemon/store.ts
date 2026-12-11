import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  PersistedStoreStateSchema,
  PlanRecordSchema,
  RunRecordSchema,
  RunStreamEventSchema,
  SubmuxConfigSchema,
  createDefaultConfig,
  migrateLegacySubmuxConfig
} from "../shared/schema.js";
import {
  SubmuxError,
  isActiveRunStatus,
  type PersistedStoreState,
  type PlanDeclarationInput,
  type PlanPatchInput,
  type PlanRecord,
  type PlanRevisionEntry,
  type PlanStatus,
  type PlanStepInput,
  type PlanStepRecord,
  type PlanStepStatus,
  type RunRecord,
  type RunStreamEvent,
  type SessionRecord,
  type SubmuxConfig
} from "../shared/types.js";

export interface RunStoreOptions {
  dataDir: string;
  /**
   * When true (default), any persisted runs still marked `queued` or `running`
   * from a prior daemon process are immediately transitioned to `stale` and
   * never auto-replayed.
   */
  recoverOnLoad?: boolean;
}

export interface GetEventsOptions {
  afterSeq?: number;
  limit?: number;
}

export interface ClearFinishedResult {
  removedRunIds: string[];
  removedSessionIds: string[];
  removedPlanIds?: string[];
}

export type RunRecordUpdate = Partial<
  Omit<RunRecord, "runId" | "sessionId" | "turnIndex" | "enqueuedAt">
>;

function ensureDirSync(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

export function atomicWriteFileSync(
  targetPath: string,
  content: string,
  mode = 0o600
): void {
  ensureDirSync(path.dirname(targetPath));
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // Best-effort permission hardening on POSIX filesystems.
    }
  }
  fs.renameSync(tmpPath, targetPath);
}

function cloneRecord<T>(value: T): T {
  return structuredClone(value);
}

function summarizeRunOutcomeText(run: RunRecord): string | undefined {
  if (run.status === "completed") {
    const raw = run.resultText?.trim();
    if (!raw) return undefined;
    const firstMeaningful = raw
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0 && !line.startsWith("```"));
    if (!firstMeaningful) return undefined;
    return firstMeaningful.length > 240
      ? `${firstMeaningful.slice(0, 237)}...`
      : firstMeaningful;
  }
  if (run.errorMessage?.trim()) {
    const msg = run.errorMessage.trim();
    return msg.length > 240 ? `${msg.slice(0, 237)}...` : msg;
  }
  return undefined;
}

function computeAggregatePlanStatus(plan: PlanRecord): PlanStatus {
  const effectiveSteps = plan.steps.filter(
    (s) => s.status !== "skipped" && s.status !== "superseded"
  );
  if (effectiveSteps.length === 0) {
    return plan.horizon === "rolling" ? "active" : "cancelled";
  }

  const hasInProgressOrPlanned = effectiveSteps.some(
    (s) => s.status === "planned" || s.status === "queued" || s.status === "running"
  );
  if (hasInProgressOrPlanned || plan.horizon === "rolling") {
    return "active";
  }

  if (effectiveSteps.some((s) => s.status === "failed")) {
    return "failed";
  }
  if (effectiveSteps.every((s) => s.status === "completed" || s.status === "accepted")) {
    return "completed";
  }
  if (effectiveSteps.every((s) => s.status === "cancelled")) {
    return "cancelled";
  }
  return "active";
}

function toPlanStepRecord(
  input: PlanStepInput,
  revision: number,
  nowIso: string,
  existing?: PlanStepRecord
): PlanStepRecord {
  const step: PlanStepRecord = {
    stepId: input.stepId.trim(),
    title: input.title.trim(),
    ...(input.stage !== undefined
      ? { stage: input.stage.trim() }
      : existing?.stage
        ? { stage: existing.stage }
        : {}),
    wave: input.wave ?? existing?.wave ?? 1,
    executor: input.executor ?? existing?.executor ?? "submux",
    ...(input.delegateReason !== undefined
      ? { delegateReason: input.delegateReason.trim() }
      : existing?.delegateReason
        ? { delegateReason: existing.delegateReason }
        : {}),
    dependsOnSteps: input.dependsOnSteps
      ? [...new Set(input.dependsOnSteps)]
      : existing?.dependsOnSteps ?? [],
    ...(input.scenario !== undefined
      ? { scenario: input.scenario }
      : existing?.scenario
        ? { scenario: existing.scenario }
        : {}),
    targetPaths: input.targetPaths
      ? [...new Set(input.targetPaths)]
      : existing?.targetPaths ?? [],
    writePaths: input.writePaths
      ? [...new Set(input.writePaths)]
      : existing?.writePaths ?? [],
    status: input.status ?? existing?.status ?? "planned",
    addedInRevision: existing?.addedInRevision ?? revision,
    ...(existing?.supersededInRevision !== undefined
      ? { supersededInRevision: existing.supersededInRevision }
      : {}),
    ...(input.changeNote !== undefined
      ? { changeNote: input.changeNote.trim() }
      : existing?.changeNote
        ? { changeNote: existing.changeNote }
        : {}),
    runIds: existing ? [...existing.runIds] : [],
    ...(existing?.latestRunId ? { latestRunId: existing.latestRunId } : {}),
    ...(input.outcomeSummary !== undefined
      ? { outcomeSummary: input.outcomeSummary.trim() }
      : existing?.outcomeSummary
        ? { outcomeSummary: existing.outcomeSummary }
        : {}),
    updatedAt: nowIso
  };
  return step;
}

export class RunStore {
  public readonly dataDir: string;
  public readonly configPath: string;
  public readonly statePath: string;
  public readonly eventsDir: string;

  private readonly runs = new Map<string, RunRecord>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly plans = new Map<string, PlanRecord>();
  private readonly recoveredStaleRunIds: string[] = [];
  private freshConfigPendingSeed = false;

  constructor(options: RunStoreOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.configPath = path.join(this.dataDir, "config.json");
    this.statePath = path.join(this.dataDir, "state.json");
    this.eventsDir = path.join(this.dataDir, "events");

    ensureDirSync(this.dataDir);
    ensureDirSync(this.eventsDir);

    this.loadStateFromDisk();

    if (options.recoverOnLoad !== false) {
      const recovered = this.recoverStaleRuns();
      this.recoveredStaleRunIds.push(...recovered.map((r) => r.runId));
    }
  }

  public getRecoveredStaleRunIds(): string[] {
    return [...this.recoveredStaleRunIds];
  }

  public loadOrCreateConfig(): SubmuxConfig {
    if (fs.existsSync(this.configPath)) {
      this.freshConfigPendingSeed = false;
      const raw = fs.readFileSync(this.configPath, "utf8");
      const parsedJson: unknown = JSON.parse(raw);
      return SubmuxConfigSchema.parse(migrateLegacySubmuxConfig(parsedJson));
    }
    const defaults = createDefaultConfig();
    this.saveConfig(defaults, { keepFreshSeedPending: true });
    this.freshConfigPendingSeed = true;
    return defaults;
  }

  public isFreshConfigPendingSeed(): boolean {
    return this.freshConfigPendingSeed;
  }

  public markFreshConfigSeeded(): void {
    this.freshConfigPendingSeed = false;
  }

  public saveConfig(
    config: unknown,
    options?: { keepFreshSeedPending?: boolean }
  ): SubmuxConfig {
    const validated = SubmuxConfigSchema.parse(migrateLegacySubmuxConfig(config));
    atomicWriteFileSync(this.configPath, `${JSON.stringify(validated, null, 2)}\n`, 0o600);
    if (!options?.keepFreshSeedPending) {
      this.freshConfigPendingSeed = false;
    }
    return cloneRecord(validated);
  }

  private loadStateFromDisk(): void {
    if (!fs.existsSync(this.statePath)) {
      return;
    }
    const raw = fs.readFileSync(this.statePath, "utf8");
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = PersistedStoreStateSchema.parse(parsedJson);

    this.runs.clear();
    this.sessions.clear();
    this.plans.clear();

    for (const [runId, run] of Object.entries(parsed.runs)) {
      const eventsCount = this.countEventLinesOnDisk(runId);
      this.runs.set(runId, {
        ...run,
        eventCount: Math.max(run.eventCount, eventsCount)
      });
    }
    for (const [sessionId, session] of Object.entries(parsed.sessions)) {
      this.sessions.set(sessionId, session);
    }
    for (const [planId, plan] of Object.entries(parsed.plans)) {
      this.plans.set(planId, plan);
    }
  }

  private persistStateToDisk(): void {
    const state: PersistedStoreState = {
      schemaVersion: 1,
      runs: Object.fromEntries(this.runs.entries()),
      sessions: Object.fromEntries(this.sessions.entries()),
      plans: Object.fromEntries(this.plans.entries())
    };
    atomicWriteFileSync(this.statePath, `${JSON.stringify(state, null, 2)}\n`, 0o600);
  }

  private getEventFilePath(runId: string): string {
    const safeRunId = runId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.eventsDir, `${safeRunId}.ndjson`);
  }

  private countEventLinesOnDisk(runId: string): number {
    const filePath = this.getEventFilePath(runId);
    if (!fs.existsSync(filePath)) {
      return 0;
    }
    const content = fs.readFileSync(filePath, "utf8");
    let count = 0;
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        JSON.parse(trimmed);
        count++;
      } catch {
        // Ignore partial trailing line from an abrupt crash.
      }
    }
    return count;
  }

  /**
   * Marks any leftover `queued` or `running` records from a previous daemon
   * lifecycle as `stale` so write runs are never auto-replayed after a crash.
   */
  public recoverStaleRuns(nowIso = new Date().toISOString()): RunRecord[] {
    const marked: RunRecord[] = [];

    for (const run of this.runs.values()) {
      if (run.status === "queued" || run.status === "running") {
        const updated: RunRecord = {
          ...run,
          status: "stale",
          finishedAt: nowIso,
          errorCode: "STALE_AFTER_CRASH",
          errorMessage:
            "Daemon restarted before run completed; marked stale and not replayed."
        };
        delete updated.queuePosition;
        delete updated.waitReason;
        this.runs.set(run.runId, updated);
        this.syncPlanStepFromRunInMemory(updated, nowIso);
        this.appendEvent(run.runId, {
          type: "error",
          message: updated.errorMessage,
          data: { code: "STALE_AFTER_CRASH", previousStatus: run.status }
        });
        marked.push(cloneRecord(updated));
      }
    }

    if (marked.length > 0) {
      this.persistStateToDisk();
    }

    return marked;
  }

  private syncPlanStepFromRunInMemory(run: RunRecord, nowIso = new Date().toISOString()): void {
    if (!run.planId || !run.stepId) return;
    const plan = this.plans.get(run.planId);
    if (!plan) return;

    let stepIdx = plan.steps.findIndex((s) => s.stepId === run.stepId);
    let step: PlanStepRecord;
    const nextSteps = [...plan.steps];

    if (stepIdx === -1) {
      const maxWave = nextSteps.reduce((acc, s) => Math.max(acc, s.wave), 1);
      step = {
        stepId: run.stepId,
        title: run.prompt.trim().slice(0, 120) || run.stepId,
        wave: maxWave,
        executor: "submux",
        dependsOnSteps: [],
        targetPaths: run.targetPaths ? [...run.targetPaths] : [],
        writePaths: run.writePaths ? [...run.writePaths] : [],
        status: "queued",
        addedInRevision: plan.revision,
        runIds: [run.runId],
        latestRunId: run.runId,
        updatedAt: nowIso
      };
      nextSteps.push(step);
      stepIdx = nextSteps.length - 1;
    } else {
      const existing = nextSteps[stepIdx]!;
      const runIds = existing.runIds.includes(run.runId)
        ? existing.runIds
        : [...existing.runIds, run.runId];
      step = {
        ...existing,
        runIds,
        latestRunId: run.runId,
        ...(existing.writePaths.length === 0 && run.writePaths && run.writePaths.length > 0
          ? { writePaths: [...run.writePaths] }
          : {}),
        ...(existing.targetPaths.length === 0 && run.targetPaths && run.targetPaths.length > 0
          ? { targetPaths: [...run.targetPaths] }
          : {}),
        updatedAt: nowIso
      };
    }

    // Do not overwrite terminal skipped/superseded steps cancelled during replanning,
    // and never downgrade an already-accepted step back to completed.
    if (step.status !== "skipped" && step.status !== "superseded") {
      if (run.status === "queued") {
        step.status = "queued";
      } else if (run.status === "running") {
        step.status = "running";
      } else if (run.status === "completed") {
        if (step.status !== "accepted") {
          step.status = "completed";
        }
        const summary = summarizeRunOutcomeText(run);
        if (summary) {
          step.outcomeSummary = summary;
        }
      } else if (
        run.status === "failed" ||
        run.status === "timed_out" ||
        run.status === "stale"
      ) {
        if (step.latestRunId === run.runId) {
          step.status = "failed";
          const summary = summarizeRunOutcomeText(run);
          if (summary) {
            step.outcomeSummary = summary;
          }
        }
      } else if (run.status === "cancelled") {
        if (step.latestRunId === run.runId) {
          step.status = "cancelled";
        }
      }
    }

    nextSteps[stepIdx] = step;
    const updatedPlan: PlanRecord = {
      ...plan,
      updatedAt: nowIso,
      steps: nextSteps
    };
    updatedPlan.status = computeAggregatePlanStatus(updatedPlan);
    this.plans.set(plan.planId, updatedPlan);
  }

  public upsertPlanDeclaration(
    input: PlanDeclarationInput,
    context: { cwd?: string; workspaceKey?: string; nowIso?: string } = {}
  ): PlanRecord {
    const nowIso = context.nowIso ?? new Date().toISOString();
    const planId =
      input.planId?.trim() || `plan_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const existing = this.plans.get(planId);

    if (!existing) {
      const steps = input.steps.map((s) => toPlanStepRecord(s, 1, nowIso));
      const initialRev: PlanRevisionEntry = {
        revision: 1,
        timestamp: nowIso,
        trigger: "initial",
        summary: input.rationale?.trim() || input.title.trim(),
        addedStepIds: steps.map((s) => s.stepId),
        updatedStepIds: [],
        skippedStepIds: [],
        supersededStepIds: [],
        cancelledRunIds: []
      };
      const created: PlanRecord = PlanRecordSchema.parse({
        planId,
        revision: 1,
        horizon: input.horizon ?? "complete",
        status: "active",
        title: input.title.trim(),
        source: input.source?.trim() || "host",
        ...(input.externalRef ? { externalRef: input.externalRef.trim() } : {}),
        archetype: input.archetype ?? "custom",
        rationale: input.rationale?.trim() ?? "",
        ...(context.cwd ? { cwd: context.cwd } : {}),
        ...(context.workspaceKey ? { workspaceKey: context.workspaceKey } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
        steps,
        revisions: [initialRev]
      });
      created.status = computeAggregatePlanStatus(created);
      this.plans.set(planId, created);
      this.persistStateToDisk();
      return cloneRecord(created);
    }

    // Idempotent re-declaration or full-state refresh: preserve existing step runIds/progress.
    const existingByStepId = new Map(existing.steps.map((s) => [s.stepId, s]));
    const addedStepIds: string[] = [];
    const updatedStepIds: string[] = [];
    const nextRevision = existing.revision + 1;

    const mergedSteps: PlanStepRecord[] = [];
    const seenIds = new Set<string>();
    for (const stepInput of input.steps) {
      const id = stepInput.stepId.trim();
      seenIds.add(id);
      const prev = existingByStepId.get(id);
      if (!prev) {
        addedStepIds.push(id);
        mergedSteps.push(toPlanStepRecord(stepInput, nextRevision, nowIso));
      } else {
        const merged = toPlanStepRecord(stepInput, existing.revision, nowIso, prev);
        if (
          merged.title !== prev.title ||
          merged.status !== prev.status ||
          merged.wave !== prev.wave ||
          merged.outcomeSummary !== prev.outcomeSummary
        ) {
          updatedStepIds.push(id);
        }
        mergedSteps.push(merged);
      }
    }
    // Never silently erase prior steps omitted from a re-declaration; preserve them cleanly.
    for (const prev of existing.steps) {
      if (!seenIds.has(prev.stepId)) {
        mergedSteps.push(prev);
      }
    }

    const metaChanged =
      input.title.trim() !== existing.title ||
      (input.horizon !== undefined && input.horizon !== existing.horizon) ||
      (input.rationale !== undefined && input.rationale.trim() !== existing.rationale);
    const hasChanges = addedStepIds.length > 0 || updatedStepIds.length > 0 || metaChanged;

    const effectiveRevision = hasChanges ? nextRevision : existing.revision;
    const revisions = hasChanges
      ? [
          ...existing.revisions,
          {
            revision: effectiveRevision,
            timestamp: nowIso,
            trigger: "status_sync" as const,
            summary: input.rationale?.trim() || input.title.trim(),
            addedStepIds,
            updatedStepIds,
            skippedStepIds: [],
            supersededStepIds: [],
            cancelledRunIds: []
          }
        ].slice(-64)
      : existing.revisions;

    const nextPlan: PlanRecord = PlanRecordSchema.parse({
      ...existing,
      revision: effectiveRevision,
      horizon: input.horizon ?? existing.horizon,
      title: input.title.trim(),
      source: input.source?.trim() || existing.source,
      ...(input.externalRef !== undefined
        ? { externalRef: input.externalRef.trim() }
        : existing.externalRef
          ? { externalRef: existing.externalRef }
          : {}),
      archetype: input.archetype ?? existing.archetype,
      rationale: input.rationale !== undefined ? input.rationale.trim() : existing.rationale,
      ...(context.cwd ? { cwd: context.cwd } : {}),
      ...(context.workspaceKey ? { workspaceKey: context.workspaceKey } : {}),
      updatedAt: hasChanges ? nowIso : existing.updatedAt,
      steps: mergedSteps,
      revisions
    });
    nextPlan.status = computeAggregatePlanStatus(nextPlan);
    this.plans.set(planId, nextPlan);
    if (hasChanges) {
      this.persistStateToDisk();
    }
    return cloneRecord(nextPlan);
  }

  public applyPlanPatch(
    planId: string,
    patch: PlanPatchInput,
    options: { nowIso?: string } = {}
  ): { plan: PlanRecord; obsoleteRunIdsToCancel: string[] } {
    const existing = this.plans.get(planId);
    if (!existing) {
      throw new SubmuxError("INVALID_REQUEST", `Plan '${planId}' does not exist.`, 404, {
        planId
      });
    }

    const nowIso = options.nowIso ?? new Date().toISOString();
    const nextRevision = existing.revision + 1;
    const stepsMap = new Map<string, PlanStepRecord>(
      existing.steps.map((s) => [s.stepId, cloneRecord(s)])
    );
    const stepOrder = existing.steps.map((s) => s.stepId);

    const addedStepIds: string[] = [];
    const updatedStepIds: string[] = [];
    const skippedStepIds: string[] = [];
    const supersededStepIds: string[] = [];

    if (patch.updateSteps) {
      for (const upd of patch.updateSteps) {
        const id = upd.stepId.trim();
        const prev = stepsMap.get(id);
        if (!prev) continue;
        const nextStatus: PlanStepStatus = upd.status ?? prev.status;
        const next: PlanStepRecord = {
          ...prev,
          ...(upd.title !== undefined ? { title: upd.title.trim() } : {}),
          ...(upd.stage !== undefined ? { stage: upd.stage.trim() } : {}),
          ...(upd.wave !== undefined ? { wave: upd.wave } : {}),
          ...(upd.executor !== undefined ? { executor: upd.executor } : {}),
          ...(upd.delegateReason !== undefined
            ? { delegateReason: upd.delegateReason.trim() }
            : {}),
          ...(upd.dependsOnSteps !== undefined
            ? { dependsOnSteps: [...new Set(upd.dependsOnSteps)] }
            : {}),
          ...(upd.scenario !== undefined ? { scenario: upd.scenario } : {}),
          ...(upd.targetPaths !== undefined
            ? { targetPaths: [...new Set(upd.targetPaths)] }
            : {}),
          ...(upd.writePaths !== undefined
            ? { writePaths: [...new Set(upd.writePaths)] }
            : {}),
          status: nextStatus,
          ...(upd.outcomeSummary !== undefined
            ? { outcomeSummary: upd.outcomeSummary.trim() }
            : {}),
          ...(upd.changeNote !== undefined ? { changeNote: upd.changeNote.trim() } : {}),
          ...(nextStatus === "skipped" || nextStatus === "superseded"
            ? { supersededInRevision: nextRevision }
            : {}),
          updatedAt: nowIso
        };
        stepsMap.set(id, next);
        if (nextStatus === "skipped" && prev.status !== "skipped") {
          skippedStepIds.push(id);
        } else if (nextStatus === "superseded" && prev.status !== "superseded") {
          supersededStepIds.push(id);
        } else {
          updatedStepIds.push(id);
        }
      }
    }

    if (patch.appendSteps) {
      for (const item of patch.appendSteps) {
        const id = item.stepId.trim();
        const prev = stepsMap.get(id);
        if (prev) {
          stepsMap.set(id, toPlanStepRecord(item, prev.addedInRevision, nowIso, prev));
          updatedStepIds.push(id);
        } else {
          stepsMap.set(id, toPlanStepRecord(item, nextRevision, nowIso));
          stepOrder.push(id);
          addedStepIds.push(id);
        }
      }
    }

    if (patch.skipStepIds) {
      for (const rawId of patch.skipStepIds) {
        const id = rawId.trim();
        const prev = stepsMap.get(id);
        if (!prev || prev.status === "skipped") continue;
        stepsMap.set(id, {
          ...prev,
          status: "skipped",
          supersededInRevision: nextRevision,
          ...(patch.summary ? { changeNote: patch.summary.trim() } : {}),
          updatedAt: nowIso
        });
        if (!skippedStepIds.includes(id)) skippedStepIds.push(id);
      }
    }

    if (patch.supersedeStepIds) {
      for (const rawId of patch.supersedeStepIds) {
        const id = rawId.trim();
        const prev = stepsMap.get(id);
        if (!prev || prev.status === "superseded") continue;
        stepsMap.set(id, {
          ...prev,
          status: "superseded",
          supersededInRevision: nextRevision,
          ...(patch.summary ? { changeNote: patch.summary.trim() } : {}),
          updatedAt: nowIso
        });
        if (!supersededStepIds.includes(id)) supersededStepIds.push(id);
      }
    }

    const obsoleteStepSet = new Set<string>([...skippedStepIds, ...supersededStepIds]);
    const obsoleteRunIdsToCancel: string[] = [];
    if (patch.cancelObsoleteRuns !== false && obsoleteStepSet.size > 0) {
      const seenRunIds = new Set<string>();
      for (const stepId of obsoleteStepSet) {
        const step = stepsMap.get(stepId);
        if (step) {
          for (const rId of step.runIds) {
            const run = this.runs.get(rId);
            if (run && isActiveRunStatus(run.status) && !seenRunIds.has(rId)) {
              seenRunIds.add(rId);
              obsoleteRunIdsToCancel.push(rId);
            }
          }
        }
      }
      for (const run of this.runs.values()) {
        if (
          run.planId === planId &&
          run.stepId &&
          obsoleteStepSet.has(run.stepId) &&
          isActiveRunStatus(run.status) &&
          !seenRunIds.has(run.runId)
        ) {
          seenRunIds.add(run.runId);
          obsoleteRunIdsToCancel.push(run.runId);
        }
      }
    }

    const nextSteps = stepOrder
      .map((id) => stepsMap.get(id))
      .filter((s): s is PlanStepRecord => s !== undefined);

    const trigger =
      patch.trigger ??
      (supersededStepIds.length > 0 || skippedStepIds.length > 0
        ? "user_steer"
        : addedStepIds.length > 0
          ? "discovery"
          : "status_sync");

    const defaultSummaryParts: string[] = [];
    if (addedStepIds.length > 0) defaultSummaryParts.push(`+${addedStepIds.join(",")}`);
    if (supersededStepIds.length > 0)
      defaultSummaryParts.push(`superseded ${supersededStepIds.join(",")}`);
    if (skippedStepIds.length > 0) defaultSummaryParts.push(`skipped ${skippedStepIds.join(",")}`);
    if (updatedStepIds.length > 0) defaultSummaryParts.push(`updated ${updatedStepIds.join(",")}`);
    if (patch.setHorizon) defaultSummaryParts.push(`horizon=${patch.setHorizon}`);

    const revEntry: PlanRevisionEntry = {
      revision: nextRevision,
      timestamp: nowIso,
      trigger,
      summary:
        patch.summary?.trim() || defaultSummaryParts.join(" · ") || `Revision ${nextRevision}`,
      addedStepIds,
      updatedStepIds,
      skippedStepIds,
      supersededStepIds,
      cancelledRunIds: []
    };

    const nextPlan: PlanRecord = PlanRecordSchema.parse({
      ...existing,
      revision: nextRevision,
      horizon: patch.setHorizon ?? existing.horizon,
      title: patch.title !== undefined ? patch.title.trim() : existing.title,
      rationale: patch.rationale !== undefined ? patch.rationale.trim() : existing.rationale,
      updatedAt: nowIso,
      steps: nextSteps,
      revisions: [...existing.revisions, revEntry].slice(-64)
    });
    nextPlan.status = computeAggregatePlanStatus(nextPlan);

    this.plans.set(planId, nextPlan);
    this.persistStateToDisk();

    return {
      plan: cloneRecord(nextPlan),
      obsoleteRunIdsToCancel
    };
  }

  public recordPlanRevisionCancelledRuns(
    planId: string,
    revision: number,
    cancelledRunIds: string[]
  ): PlanRecord | undefined {
    const plan = this.plans.get(planId);
    if (!plan) return undefined;
    if (cancelledRunIds.length === 0) return cloneRecord(plan);

    const revisions = plan.revisions.map((entry) =>
      entry.revision === revision
        ? {
            ...entry,
            cancelledRunIds: [...new Set([...entry.cancelledRunIds, ...cancelledRunIds])]
          }
        : entry
    );
    const updated: PlanRecord = {
      ...plan,
      revisions
    };
    this.plans.set(planId, updated);
    this.persistStateToDisk();
    return cloneRecord(updated);
  }

  public getPlan(planId: string): PlanRecord | undefined {
    const plan = this.plans.get(planId);
    return plan ? cloneRecord(plan) : undefined;
  }

  public listPlans(): PlanRecord[] {
    return Array.from(this.plans.values())
      .map((p) => cloneRecord(p))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  public getRunsByPlan(planId: string): RunRecord[] {
    const result: RunRecord[] = [];
    for (const run of this.runs.values()) {
      if (run.planId === planId) {
        result.push(cloneRecord(run));
      }
    }
    result.sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
    return result;
  }

  public getNextStepAttempt(planId: string, stepId: string): number {
    const plan = this.plans.get(planId);
    const step = plan?.steps.find((s) => s.stepId === stepId);
    return (step?.runIds.length ?? 0) + 1;
  }

  public createRun(record: RunRecord): { run: RunRecord; session: SessionRecord } {
    const validated = RunRecordSchema.parse(record);
    if (this.runs.has(validated.runId)) {
      throw new Error(`Run already exists: ${validated.runId}`);
    }

    this.runs.set(validated.runId, validated);

    const existingSession = this.sessions.get(validated.sessionId);
    let session: SessionRecord;
    if (existingSession) {
      session = {
        ...existingSession,
        updatedAt: validated.enqueuedAt,
        cwd: validated.cwd,
        workspaceKey: validated.workspaceKey,
        backend: validated.backend,
        ...(validated.profileId ? { profileId: validated.profileId } : {}),
        runIds: [...existingSession.runIds, validated.runId],
        latestRunId: validated.runId
      };
    } else {
      session = {
        sessionId: validated.sessionId,
        createdAt: validated.enqueuedAt,
        updatedAt: validated.enqueuedAt,
        cwd: validated.cwd,
        workspaceKey: validated.workspaceKey,
        backend: validated.backend,
        ...(validated.backendThreadId ? { backendThreadId: validated.backendThreadId } : {}),
        ...(validated.profileId ? { profileId: validated.profileId } : {}),
        runIds: [validated.runId],
        latestRunId: validated.runId
      };
    }

    this.sessions.set(session.sessionId, session);
    this.syncPlanStepFromRunInMemory(validated, validated.enqueuedAt);
    this.persistStateToDisk();

    return {
      run: cloneRecord(validated),
      session: cloneRecord(session)
    };
  }

  public updateRun(runId: string, patch: RunRecordUpdate): RunRecord {
    const existing = this.runs.get(runId);
    if (!existing) {
      throw new Error(`Run not found: ${runId}`);
    }

    // Explicitly enforce immutable identity fields (Invariant 1).
    const next: RunRecord = {
      ...existing,
      ...patch,
      runId: existing.runId,
      sessionId: existing.sessionId,
      turnIndex: existing.turnIndex,
      enqueuedAt: existing.enqueuedAt
    };

    // Strip undefined optional keys so JSON stays clean.
    if (patch.queuePosition === undefined && "queuePosition" in patch) {
      delete next.queuePosition;
    }
    if (patch.waitReason === undefined && "waitReason" in patch) {
      delete next.waitReason;
    }

    this.runs.set(runId, next);
    const nowIso = new Date().toISOString();
    this.syncPlanStepFromRunInMemory(next, nowIso);

    const session = this.sessions.get(existing.sessionId);
    if (session) {
      const updatedSession: SessionRecord = {
        ...session,
        updatedAt: nowIso,
        ...(next.backendThreadId ? { backendThreadId: next.backendThreadId } : {})
      };
      this.sessions.set(session.sessionId, updatedSession);
    }

    this.persistStateToDisk();
    return cloneRecord(next);
  }

  public appendEvent(
    runId: string,
    input: {
      type: RunStreamEvent["type"];
      message?: string;
      data?: Record<string, unknown>;
      timestamp?: string;
    }
  ): RunStreamEvent {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error(`Run not found: ${runId}`);
    }

    const event: RunStreamEvent = RunStreamEventSchema.parse({
      seq: run.eventCount,
      timestamp: input.timestamp ?? new Date().toISOString(),
      // Invariant 1: always stamp immutable (runId, sessionId) from store record.
      runId: run.runId,
      sessionId: run.sessionId,
      type: input.type,
      ...(input.message !== undefined ? { message: input.message } : {}),
      ...(input.data !== undefined ? { data: input.data } : {})
    });

    const filePath = this.getEventFilePath(run.runId);
    fs.appendFileSync(filePath, `${JSON.stringify(event)}\n`, {
      encoding: "utf8",
      mode: 0o600
    });

    run.eventCount += 1;
    return cloneRecord(event);
  }

  public getEvents(runId: string, opts: GetEventsOptions = {}): RunStreamEvent[] {
    const filePath = this.getEventFilePath(runId);
    if (!fs.existsSync(filePath)) {
      return [];
    }

    const content = fs.readFileSync(filePath, "utf8");
    const events: RunStreamEvent[] = [];

    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = RunStreamEventSchema.parse(JSON.parse(trimmed));
        if (opts.afterSeq !== undefined && parsed.seq <= opts.afterSeq) {
          continue;
        }
        events.push(parsed);
        if (opts.limit !== undefined && events.length >= opts.limit) {
          break;
        }
      } catch {
        // Ignore truncated/corrupt trailing line from an unclean shutdown.
      }
    }

    return events;
  }

  public getRun(runId: string): RunRecord | undefined {
    const run = this.runs.get(runId);
    return run ? cloneRecord(run) : undefined;
  }

  public getSession(sessionId: string): SessionRecord | undefined {
    const session = this.sessions.get(sessionId);
    return session ? cloneRecord(session) : undefined;
  }

  public getSessionRuns(sessionId: string): RunRecord[] {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return [];
    }
    const result: RunRecord[] = [];
    for (const runId of session.runIds) {
      const run = this.runs.get(runId);
      if (run) {
        result.push(cloneRecord(run));
      }
    }
    return result;
  }

  public getRunsByBatch(batchId: string): RunRecord[] {
    const result: RunRecord[] = [];
    for (const run of this.runs.values()) {
      if (run.batchId === batchId) {
        result.push(cloneRecord(run));
      }
    }
    result.sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
    return result;
  }

  public listRuns(): RunRecord[] {
    return Array.from(this.runs.values())
      .map((r) => cloneRecord(r))
      .sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
  }

  public listSessions(): SessionRecord[] {
    return Array.from(this.sessions.values())
      .map((s) => cloneRecord(s))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /**
   * Clears terminal sessions and their runs while strictly preserving every
   * session that has an active (`queued` or `running`) run—along with its prior
   * turn history (Invariant 3).
   */
  public clearFinished(): ClearFinishedResult {
    const activeSessionIds = new Set<string>();
    for (const run of this.runs.values()) {
      if (isActiveRunStatus(run.status)) {
        activeSessionIds.add(run.sessionId);
      }
    }

    const removedRunIds: string[] = [];
    const removedSessionIds: string[] = [];

    for (const [sessionId, session] of this.sessions.entries()) {
      if (activeSessionIds.has(sessionId)) {
        continue;
      }
      removedSessionIds.push(sessionId);
      this.sessions.delete(sessionId);

      for (const runId of session.runIds) {
        if (this.runs.delete(runId)) {
          removedRunIds.push(runId);
          this.removeEventFile(runId);
        }
      }
    }

    // Defensive cleanup for any orphan terminal runs not linked to an active session.
    for (const [runId, run] of this.runs.entries()) {
      if (!isActiveRunStatus(run.status) && !activeSessionIds.has(run.sessionId)) {
        this.runs.delete(runId);
        removedRunIds.push(runId);
        this.removeEventFile(runId);
      }
    }

    // Preserve active or rolling plans (including their completed step summaries!) so UI
    // progress never regresses when intermediate finished runs are cleared. Remove only
    // completely closed plans that have zero active runs.
    const activePlanIdsWithRuns = new Set<string>();
    for (const run of this.runs.values()) {
      if (run.planId && isActiveRunStatus(run.status)) {
        activePlanIdsWithRuns.add(run.planId);
      }
    }
    const removedPlanIds: string[] = [];
    for (const [planId, plan] of this.plans.entries()) {
      if (
        plan.horizon === "complete" &&
        plan.status !== "active" &&
        !activePlanIdsWithRuns.has(planId)
      ) {
        this.plans.delete(planId);
        removedPlanIds.push(planId);
      }
    }

    if (
      removedRunIds.length > 0 ||
      removedSessionIds.length > 0 ||
      removedPlanIds.length > 0
    ) {
      this.persistStateToDisk();
    }

    return { removedRunIds, removedSessionIds, removedPlanIds };
  }

  private removeEventFile(runId: string): void {
    const filePath = this.getEventFilePath(runId);
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }
}
