import type { z } from "zod";
import {
  ACTIVE_RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  type AutoRoutingStrategySchema,
  type BackendModelInfoSchema,
  type BackendProbeResultSchema,
  type BackendStatusSchema,
  type BenchmarkLeaderboardRowSchema,
  type BenchmarkPresetSchema,
  type CapabilityCatalogSnapshotSchema,
  type CapabilitySourceSchema,
  type ConcurrencyConfigSchema,
  type DaemonLockSchema,
  type DaemonRuntimeConfigSchema,
  type DecisionHttpFormatSchema,
  type DecisionProviderConfigSchema,
  type DecisionProviderModeSchema,
  type DefaultsConfigSchema,
  type DiscoveredDecisionToolSchema,
  type EffortCapabilityScoresSchema,
  type EnqueueRunRequestSchema,
  type FeedbackRatingSchema,
  type FeedbackTagSchema,
  type HostRoleSchema,
  type LockIsolationModeSchema,
  type ModelCapabilityEntrySchema,
  type ModelCapabilityOverrideSchema,
  type ModelCapabilityScoresSchema,
  type ModelPerformanceStatsSchema,
  type PermissionLevelSchema,
  type PersistedStoreStateSchema,
  type PlanArchetypeSchema,
  type PlanDeclarationInputSchema,
  type PlanHorizonSchema,
  type PlanPatchInputSchema,
  type PlanRecordSchema,
  type PlanRevisionEntrySchema,
  type PlanRevisionTriggerSchema,
  type PlanStatusSchema,
  type PlanStepExecutorSchema,
  type PlanStepInputSchema,
  type PlanStepRecordSchema,
  type PlanStepStatusSchema,
  type PlanStepUpdateInputSchema,
  type PreviewRoutingRequestSchema,
  type ProfileSchema,
  type ReplayRoutingRequestSchema,
  type RepoFactDiffSourceSchema,
  type RepoFactSummarySchema,
  type RoutingConfigSchema,
  type RoutingDecisionCandidateSchema,
  type RoutingDecisionSchema,
  type RoutingDecisionSourceSchema,
  type RoutingModeSchema,
  type RunActivitySummarySchema,
  type RunFeedbackSchema,
  type RunRecordSchema,
  type RunScopeAuditSchema,
  type RunStatusSchema,
  type RunStreamEventSchema,
  type RunStreamEventTypeSchema,
  type RunTimingSchema,
  type RunUsageSchema,
  type RunWaitReasonSchema,
  type ScopeEnforcementLevelSchema,
  type SessionRecordSchema,
  type SubmitFeedbackRequestSchema,
  type SubmuxConfigSchema,
  type SubmuxErrorCodeSchema,
  type SyncBenchmarksRequestSchema,
  type SyncPlanRequestSchema,
  type TaskComplexitySchema,
  type TaskScenarioSchema,
  type TelemetryRecordSchema,
  type TelemetrySummarySchema,
  type TriggerModeSchema,
  type UiConfigSchema,
  type UiLocaleSchema,
  type UnmatchedPolicySchema,
  type WaitReasonCodeSchema,
  type WaitRunsRequestSchema
} from "./schema.js";

export type TriggerMode = z.infer<typeof TriggerModeSchema>;
export type RoutingMode = z.infer<typeof RoutingModeSchema>;
export type UnmatchedPolicy = z.infer<typeof UnmatchedPolicySchema>;
export type TaskScenario = z.infer<typeof TaskScenarioSchema>;
export type AutoRoutingStrategy = z.infer<typeof AutoRoutingStrategySchema>;
export type HostRole = z.infer<typeof HostRoleSchema>;
export type DecisionProviderMode = z.infer<typeof DecisionProviderModeSchema>;
export type DecisionHttpFormat = z.infer<typeof DecisionHttpFormatSchema>;
export type BenchmarkPreset = z.infer<typeof BenchmarkPresetSchema>;
export type EffortCapabilityScores = z.infer<typeof EffortCapabilityScoresSchema>;
export type BenchmarkLeaderboardRow = z.infer<typeof BenchmarkLeaderboardRowSchema>;
export type DiscoveredDecisionTool = z.infer<typeof DiscoveredDecisionToolSchema>;
export type CapabilitySource = z.infer<typeof CapabilitySourceSchema>;
export type BackendStatus = z.infer<typeof BackendStatusSchema>;
export type UiLocale = z.infer<typeof UiLocaleSchema>;
export type PermissionLevel = z.infer<typeof PermissionLevelSchema>;
export type RunStatus = z.infer<typeof RunStatusSchema>;
export type RunStreamEventType = z.infer<typeof RunStreamEventTypeSchema>;
export type SubmuxErrorCode = z.infer<typeof SubmuxErrorCodeSchema>;

export type ProfileConfig = z.infer<typeof ProfileSchema>;
export type ConcurrencyConfig = z.infer<typeof ConcurrencyConfigSchema>;
export type DefaultsConfig = z.infer<typeof DefaultsConfigSchema>;
export type DaemonRuntimeConfig = z.infer<typeof DaemonRuntimeConfigSchema>;
export type UiConfig = z.infer<typeof UiConfigSchema>;
export type ModelCapabilityScores = z.infer<typeof ModelCapabilityScoresSchema>;
export type ModelCapabilityOverride = z.infer<typeof ModelCapabilityOverrideSchema>;
export type DecisionProviderConfig = z.infer<typeof DecisionProviderConfigSchema>;
export type RoutingConfig = z.infer<typeof RoutingConfigSchema>;
export type ModelCapabilityEntry = z.infer<typeof ModelCapabilityEntrySchema>;
export type CapabilityCatalogSnapshot = z.infer<typeof CapabilityCatalogSnapshotSchema>;
export type SyncBenchmarksRequest = z.infer<typeof SyncBenchmarksRequestSchema>;
export type ReplayRoutingRequest = z.infer<typeof ReplayRoutingRequestSchema>;
export type PreviewRoutingRequest = z.infer<typeof PreviewRoutingRequestSchema>;
export type SubmuxConfig = z.infer<typeof SubmuxConfigSchema>;

export type RunUsage = z.infer<typeof RunUsageSchema>;
export type LockIsolationMode = z.infer<typeof LockIsolationModeSchema>;
export type ScopeEnforcementLevel = z.infer<typeof ScopeEnforcementLevelSchema>;
export type WaitReasonCode = z.infer<typeof WaitReasonCodeSchema>;
export type RunWaitReason = z.infer<typeof RunWaitReasonSchema>;
export type RunScopeAudit = z.infer<typeof RunScopeAuditSchema>;
export type RepoFactDiffSource = z.infer<typeof RepoFactDiffSourceSchema>;
export type RepoFactSummary = z.infer<typeof RepoFactSummarySchema>;
export type PlanHorizon = z.infer<typeof PlanHorizonSchema>;
export type PlanArchetype = z.infer<typeof PlanArchetypeSchema>;
export type PlanStepExecutor = z.infer<typeof PlanStepExecutorSchema>;
export type PlanStepStatus = z.infer<typeof PlanStepStatusSchema>;
export type PlanStatus = z.infer<typeof PlanStatusSchema>;
export type PlanRevisionTrigger = z.infer<typeof PlanRevisionTriggerSchema>;
export type PlanRevisionEntry = z.infer<typeof PlanRevisionEntrySchema>;
export type PlanStepRecord = z.infer<typeof PlanStepRecordSchema>;
export type PlanRecord = z.infer<typeof PlanRecordSchema>;
export type PlanStepInput = z.infer<typeof PlanStepInputSchema>;
export type PlanDeclarationInput = z.infer<typeof PlanDeclarationInputSchema>;
export type PlanStepUpdateInput = z.infer<typeof PlanStepUpdateInputSchema>;
export type PlanPatchInput = z.infer<typeof PlanPatchInputSchema>;
export type SyncPlanRequest = z.infer<typeof SyncPlanRequestSchema>;
export type RoutingDecisionSource = z.infer<typeof RoutingDecisionSourceSchema>;
export type TaskComplexity = z.infer<typeof TaskComplexitySchema>;
export type RoutingDecisionCandidate = z.infer<typeof RoutingDecisionCandidateSchema>;
export type RoutingDecision = z.infer<typeof RoutingDecisionSchema>;
export type RunTiming = z.infer<typeof RunTimingSchema>;
export type RunActivitySummary = z.infer<typeof RunActivitySummarySchema>;
export type FeedbackRating = z.infer<typeof FeedbackRatingSchema>;
export type FeedbackTag = z.infer<typeof FeedbackTagSchema>;
export type RunFeedback = z.infer<typeof RunFeedbackSchema>;
export type SubmitFeedbackRequest = z.infer<typeof SubmitFeedbackRequestSchema>;
export type TelemetryRecord = z.infer<typeof TelemetryRecordSchema>;
export type ModelPerformanceStats = z.infer<typeof ModelPerformanceStatsSchema>;
export type TelemetrySummary = z.infer<typeof TelemetrySummarySchema>;
export type RunStreamEvent = z.infer<typeof RunStreamEventSchema>;
export type RunRecord = z.infer<typeof RunRecordSchema>;
export type SessionRecord = z.infer<typeof SessionRecordSchema>;
export type PersistedStoreState = z.infer<typeof PersistedStoreStateSchema>;
export type DaemonLock = z.infer<typeof DaemonLockSchema>;

export type EnqueueRunRequest = z.infer<typeof EnqueueRunRequestSchema>;
export type WaitRunsRequest = z.infer<typeof WaitRunsRequestSchema>;
export type BackendModelInfo = z.infer<typeof BackendModelInfoSchema>;
export type BackendProbeResult = z.infer<typeof BackendProbeResultSchema>;

export function isActiveRunStatus(status: RunStatus): boolean {
  return ACTIVE_RUN_STATUSES.has(status);
}

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

export function requiresWriteLock(permission: PermissionLevel): boolean {
  return permission !== "read-only";
}

export class SubmuxError extends Error {
  public readonly code: SubmuxErrorCode;
  public readonly httpStatus: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: SubmuxErrorCode,
    message: string,
    httpStatus = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "SubmuxError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }

  public toJSON(): {
    error: {
      code: SubmuxErrorCode;
      message: string;
      details?: Record<string, unknown>;
    };
  } {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {})
      }
    };
  }
}

export type SteeringMethod = NonNullable<BackendProbeResult["steeringMethod"]>;
export type SteerHandler = (prompt: string) => Promise<"accepted" | "rejected" | "uncertain">;

export interface RunExecutionContext {
  readonly steeringMethod?: SteeringMethod;
  readonly checkSteering?: () => void;
  readonly releaseChildPid?: (pid: number) => void;
  readonly cancelGraceMs?: number;
  readonly registerSteer?: (handler: SteerHandler | undefined) => void;
  readonly backendInstance?: string;
  readonly runId: string;
  readonly sessionId: string;
  readonly turnIndex: number;
  readonly prompt: string;
  readonly cwd: string;
  readonly workspaceKey: string;
  readonly backend: string;
  readonly model: string;
  readonly reasoningEffort: string;
  readonly permission: PermissionLevel;
  readonly writePaths?: string[];
  readonly lockMode?: LockIsolationMode;
  readonly scopeEnforcement?: ScopeEnforcementLevel;
  readonly backendThreadId?: string;
  readonly profileId?: string;
  readonly signal: AbortSignal;
  emitEvent(event: Omit<RunStreamEvent, "seq" | "timestamp" | "runId" | "sessionId"> & {
    runId?: string;
    sessionId?: string;
  }): void;
  registerChildPid(pid: number): void;
}

export interface RunExecutionResult {
  resultText?: string;
  backendThreadId?: string;
  diffSummary?: string;
  usage?: RunUsage;
}

export type RunExecutor = (ctx: RunExecutionContext) => Promise<RunExecutionResult>;

export interface SchedulerNotification {
  type:
    | "run_enqueued"
    | "run_started"
    | "run_event"
    | "run_finished"
    | "run_feedback"
    | "plan_updated"
    | "queue_updated"
    | "config_updated"
    | "telemetry_updated";
  timestamp: string;
  runId?: string;
  sessionId?: string;
  planId?: string;
  run?: RunRecord;
  plan?: PlanRecord;
  event?: RunStreamEvent;
}

export interface ReplayMetricBucket {
  /** @deprecated Alias of effortPermissionMatchRate. This has never measured classification. */
  scenarioMatchRate: number;
  /** Share of all cases with a valid route in the expected effort range and permission. */
  effortPermissionMatchRate?: number;
  /** Classification is evaluated only for Smart Routing, independently of dispatch. */
  scenarioAccuracy?: number;
  complexityAccuracy?: number;
  jointClassificationAccuracy?: number;
  unroutableCases?: number;
  overthinkingWasteRate?: number;
  underProvisionRate?: number;
  /** Relative estimates require assignments in both arms for every case. */
  estimatedRelativeLatency?: number;
  estimatedRelativeCost?: number;
  invalidModelRate: number;
}

export type ReplayAssignment =
  | { model: string; reasoningEffort: string; permission: PermissionLevel; matched: boolean; errorCode?: never }
  | { model?: never; reasoningEffort?: never; permission?: never; matched: false; errorCode: SubmuxErrorCode };

export interface ReplayCaseDiff {
  id: string;
  title: string;
  expectedScenario: TaskScenario;
  expectedComplexity: TaskComplexity;
  acceptableEffortRank?: [number, number];
  expectReadOnly?: boolean;
  before: ReplayAssignment;
  after: ReplayAssignment & {
    classifiedScenario: TaskScenario;
    classifiedComplexity: TaskComplexity;
  };
}

export interface HistoricalReplayCase {
  runId: string;
  originalModel: string;
  originalEffort: string;
  feedbackRating: FeedbackRating;
  feedbackTags: FeedbackTag[];
  replayedModel: string;
  replayedEffort: string;
  changed: boolean;
}

export interface RoutingReplayReport {
  generatedAt: string;
  strategy: AutoRoutingStrategy;
  empiricalCalibrationUsed: boolean;
  golden: {
    totalCases: number;
    before: ReplayMetricBucket;
    after: ReplayMetricBucket;
    cases: ReplayCaseDiff[];
  };
  historical: {
    totalFeedbackRuns: number;
    unroutableCases?: number;
    negativeRuns: number;
    positiveRuns: number;
    negativeRerouted: number;
    positivePreserved: number;
    cases: HistoricalReplayCase[];
  };
}

export interface RoutingPreviewResult {
  classification: {
    scenario: TaskScenario;
    complexity: TaskComplexity;
    confidence: number;
    source: RoutingDecisionSource;
    signals: string[];
    reason: string;
    decisionMs: number;
    fallbackReason?: string;
  };
  selected: {
    backend: string;
    profileId?: string;
    model: string;
    reasoningEffort: string;
    permission: PermissionLevel;
  };
  hostRole: HostRole;
  decision: RoutingDecision;
}

export interface ObjectiveEvidence {
  strategy: AutoRoutingStrategy;
  timeSavedPct: number;
  tokensSavedPct: number;
  rated: number;
  /** Positive host decisions on workers without an explicit user rating. */
  accepted?: number;
  workers: number;
  quality: "unknown" | "partial" | "positive";
}

export interface ScopeAdjustment {
  key: string;
  batches: number;
  reason: "input_heavy" | "queue_heavy" | "paired";
  objectives?: ObjectiveEvidence;
  expiresAt: number;
  transfer?: { comparisons: number; minSavingPct?: number; observed: string[] };
}

export interface HistoryHealth {
  index: "empty" | "pending" | "ready" | "unavailable";
  indexedEvents: number;
  pendingEvents: number;
  writeErrors: number;
  review?: { at: string; samples: number; batches: number; adjustments: number;
    inputHeavy: number; queueHeavy: number; followups: number; reverted: number;
    transfers?: number; comparisons?: number; withdrawn?: number; nextAt?: string;
    objectives?: ObjectiveEvidence[]; tradeoffs?: number; qualityHolds?: number };
}

export type PerformanceSample = Pick<TelemetryRecord,
  "recordedAt" | "runId" | "batchKey" | "status" | "backend" | "model" | "reasoningEffort" |
  "executionStarted" | "timing" | "usage" | "activity" | "attempt" | "scopeResult" | "planVerdict">;
export interface PerformanceHistory {
  recent: PerformanceSample[];
  health?: HistoryHealth;
}

export type ConsolePanel = "queue" | "profiles" | "agents" | "performance" | "settings";

export interface DaemonSnapshot {
  /** Console only. A new installation can display runs before profile seeding finishes. */
  catalogRefresh?: "initializing" | "refreshing" | "failed";
  catalogPending?: string[];
  /** Only carried between daemon and MCP on status. Never part of model or UI history. */
  adjustments?: ScopeAdjustment[];
  configRevision?: string;
  config: SubmuxConfig;
  concurrency: {
    running: number;
    queued: number;
    maxConcurrent: number;
    serializeSameWorkspaceWrites: boolean;
    activeLocks: Array<{
      runId: string;
      workspaceKey: string;
      lockMode?: LockIsolationMode;
      writePaths?: string[];
    }>;
  };
  runs: RunRecord[];
  sessions: SessionRecord[];
  plans?: PlanRecord[];
  backends?: Record<string, BackendProbeResult>;
  telemetry?: TelemetrySummary;
  capabilities?: CapabilityCatalogSnapshot;
  decisionTools?: DiscoveredDecisionTool[];
}
