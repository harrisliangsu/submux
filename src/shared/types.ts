import type { z } from "zod";
import {
  ACTIVE_RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  type BackendModelInfoSchema,
  type BackendProbeResultSchema,
  type ConcurrencyConfigSchema,
  type DaemonLockSchema,
  type DaemonRuntimeConfigSchema,
  type DefaultsConfigSchema,
  type EnqueueRunRequestSchema,
  type FeedbackRatingSchema,
  type FeedbackTagSchema,
  type ModelPerformanceStatsSchema,
  type PermissionLevelSchema,
  type PersistedStoreStateSchema,
  type ProfileSchema,
  type RoutingDecisionCandidateSchema,
  type RoutingDecisionSchema,
  type RoutingDecisionSourceSchema,
  type RunActivitySummarySchema,
  type RunFeedbackSchema,
  type RunRecordSchema,
  type RunStatusSchema,
  type RunStreamEventSchema,
  type RunStreamEventTypeSchema,
  type RunTimingSchema,
  type RunUsageSchema,
  type SessionRecordSchema,
  type SubmitFeedbackRequestSchema,
  type SubmuxConfigSchema,
  type SubmuxErrorCodeSchema,
  type TaskComplexitySchema,
  type TelemetryRecordSchema,
  type TelemetrySummarySchema,
  type TriggerModeSchema,
  type UiConfigSchema,
  type UiLocaleSchema,
  type WaitRunsRequestSchema
} from "./schema.js";

export type TriggerMode = z.infer<typeof TriggerModeSchema>;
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
export type SubmuxConfig = z.infer<typeof SubmuxConfigSchema>;

export type RunUsage = z.infer<typeof RunUsageSchema>;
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

export interface RunExecutionContext {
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
    | "queue_updated"
    | "config_updated"
    | "telemetry_updated";
  timestamp: string;
  runId?: string;
  sessionId?: string;
  run?: RunRecord;
  event?: RunStreamEvent;
}

export interface DaemonSnapshot {
  config: SubmuxConfig;
  concurrency: {
    running: number;
    queued: number;
    maxConcurrent: number;
    serializeSameWorkspaceWrites: boolean;
    activeLocks: Array<{ runId: string; workspaceKey: string }>;
  };
  runs: RunRecord[];
  sessions: SessionRecord[];
  backends?: Record<string, BackendProbeResult>;
  telemetry?: TelemetrySummary;
}
