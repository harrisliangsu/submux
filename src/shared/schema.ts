import { z } from "zod";

export const SUBMUX_CONFIG_SCHEMA_VERSION = 1 as const;
export const SUBMUX_VERSION = "0.29.0";
export const DEFAULT_TOP_MODELS_PER_PROVIDER = 4;
export const DEFAULT_PRUNE_INFERIOR_EFFORTS = true;

export const BACKEND_STATUSES = [
  "ready",
  "unauthenticated",
  "not_installed",
  "error"
] as const;
export const BackendStatusSchema = z.enum(BACKEND_STATUSES);

export interface KnownBackendMeta {
  id: string;
  name: string;
  defaultBinary: string;
  loginHint: string;
}

export const KNOWN_BACKENDS: readonly KnownBackendMeta[] = [
  { id: "agy", name: "Antigravity CLI", defaultBinary: "agy", loginHint: "agy login" },
  { id: "codex", name: "Codex CLI", defaultBinary: "codex", loginHint: "codex login" },
  { id: "kimi", name: "Kimi Code CLI", defaultBinary: "kimi", loginHint: "kimi login" },
  { id: "grok", name: "Grok Build", defaultBinary: "grok", loginHint: "grok login" },
  { id: "opencode", name: "OpenCode", defaultBinary: "opencode", loginHint: "opencode auth login" },
  { id: "pi", name: "Pi", defaultBinary: "pi", loginHint: "pi auth login <provider>" },
  { id: "qoder", name: "Qoder CLI", defaultBinary: "qoder", loginHint: "qoder login" }
] as const;

export const TRIGGER_MODES = ["explicit", "auto"] as const;
export const TriggerModeSchema = z.enum(TRIGGER_MODES);

export const ROUTING_MODES = ["rules", "smart"] as const;
export const RoutingModeSchema = z.enum(ROUTING_MODES);

export const UNMATCHED_POLICIES = ["reject", "default", "smart"] as const;
export const UnmatchedPolicySchema = z.enum(UNMATCHED_POLICIES);

export const TASK_SCENARIOS = ["coding", "review", "research", "testing"] as const;
export const TaskScenarioSchema = z.enum(TASK_SCENARIOS);

export const TASK_COMPLEXITIES = ["low", "medium", "high", "extreme"] as const;
export const TaskComplexitySchema = z.enum(TASK_COMPLEXITIES);

export const AUTO_ROUTING_STRATEGIES = [
  "economy",
  "fast",
  "balanced",
  "quality",
  "flagship"
] as const;
export const AutoRoutingStrategySchema = z.enum(AUTO_ROUTING_STRATEGIES);

export const HOST_ROLES = ["host-plan-sub-exec", "sub-full", "collaborative"] as const;
export const HostRoleSchema = z.enum(HOST_ROLES);

export const DECISION_PROVIDER_MODES = ["rules", "skill", "http", "command"] as const;
export const DecisionProviderModeSchema = z.enum(DECISION_PROVIDER_MODES);

export const DECISION_HTTP_FORMATS = ["generic", "systemone"] as const;
export const DecisionHttpFormatSchema = z.enum(DECISION_HTTP_FORMATS);

export const BENCHMARK_PRESETS = [
  "artificial-analysis",
  "lmarena",
  "swe-bench",
  "livecodebench"
] as const;
export const BenchmarkPresetSchema = z.enum(BENCHMARK_PRESETS);

export interface BenchmarkPresetMeta {
  id: z.infer<typeof BenchmarkPresetSchema>;
  label: string;
  shortLabel: string;
  url: string;
  siteUrl: string;
}

export const BENCHMARK_PRESET_META: Record<
  z.infer<typeof BenchmarkPresetSchema>,
  BenchmarkPresetMeta
> = {
  "artificial-analysis": {
    id: "artificial-analysis",
    label: "Artificial Analysis · Coding Agents",
    shortLabel: "Artificial Analysis",
    url: "https://artificialanalysis.ai/agents/coding-agents",
    siteUrl: "https://artificialanalysis.ai/agents/coding-agents"
  },
  lmarena: {
    id: "lmarena",
    label: "LMArena · Coding Arena",
    shortLabel: "LMArena",
    url: "https://raw.githubusercontent.com/lmarena/arena-catalog/main/data/leaderboard-text.json",
    siteUrl: "https://huggingface.co/spaces/lmarena-ai/arena-leaderboard"
  },
  "swe-bench": {
    id: "swe-bench",
    label: "SWE-bench Verified",
    shortLabel: "SWE-bench",
    url: "https://raw.githubusercontent.com/swe-bench/swe-bench.github.io/master/data/leaderboards.json",
    siteUrl: "https://www.swebench.com/"
  },
  livecodebench: {
    id: "livecodebench",
    label: "LiveCodeBench",
    shortLabel: "LiveCodeBench",
    url: "https://raw.githubusercontent.com/EvanZhouDev/ai-model-index/main/data/llm/livecodebench.json",
    siteUrl: "https://livecodebench.github.io/"
  }
};

export const CAPABILITY_SOURCES = ["curated", "synced", "inferred", "override"] as const;
export const CapabilitySourceSchema = z.enum(CAPABILITY_SOURCES);

export const UI_LOCALES = ["zh-CN", "en", "auto"] as const;
export const UiLocaleSchema = z.enum(UI_LOCALES);

export const PERMISSION_LEVELS = [
  "read-only",
  "workspace-write",
  "workspace-exec",
  "full-access"
] as const;
export const PermissionLevelSchema = z.enum(PERMISSION_LEVELS);

export const DEFAULT_LAUNCH_PERMISSION = "workspace-write" as const;

export const RUN_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "stale"
] as const;
export const RunStatusSchema = z.enum(RUN_STATUSES);

export const ACTIVE_RUN_STATUSES = new Set<z.infer<typeof RunStatusSchema>>([
  "queued",
  "running"
]);

export const TERMINAL_RUN_STATUSES = new Set<z.infer<typeof RunStatusSchema>>([
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "stale"
]);

export const RUN_STREAM_EVENT_TYPES = [
  "phase",
  "thinking",
  "tool_start",
  "tool_end",
  "delta",
  "usage",
  "diff_summary",
  "done",
  "error"
] as const;
export const RunStreamEventTypeSchema = z.enum(RUN_STREAM_EVENT_TYPES);

export const LOCK_ISOLATION_MODES = [
  "read-only",
  "repo-exclusive",
  "shared-cooperative",
  "worktree-isolated"
] as const;
export const LockIsolationModeSchema = z.enum(LOCK_ISOLATION_MODES);

export const SCOPE_ENFORCEMENT_LEVELS = [
  "none",
  "repo-exclusive",
  "os-worktree",
  "tool-restricted",
  "cooperative-prompt"
] as const;
export const ScopeEnforcementLevelSchema = z.enum(SCOPE_ENFORCEMENT_LEVELS);

export const WAIT_REASON_CODES = [
  "paused",
  "session_fifo",
  "global_slot_full",
  "backend_limit",
  "write_lock_active",
  "write_lock_starvation_guard"
] as const;
export const WaitReasonCodeSchema = z.enum(WAIT_REASON_CODES);

export const PLAN_HORIZONS = ["rolling", "complete"] as const;
export const PlanHorizonSchema = z.enum(PLAN_HORIZONS);

export const PLAN_ARCHETYPES = [
  "direct",
  "fanout_readonly",
  "scout_then_edit",
  "disjoint_writes",
  "custom"
] as const;
export const PlanArchetypeSchema = z.enum(PLAN_ARCHETYPES);

export const PLAN_STEP_EXECUTORS = ["submux", "host"] as const;
export const PlanStepExecutorSchema = z.enum(PLAN_STEP_EXECUTORS);

export const PLAN_STEP_STATUSES = [
  "planned",
  "queued",
  "running",
  "completed",
  "accepted",
  "failed",
  "cancelled",
  "skipped",
  "superseded"
] as const;
export const PlanStepStatusSchema = z.enum(PLAN_STEP_STATUSES);

export const PLAN_STATUSES = ["active", "completed", "failed", "cancelled"] as const;
export const PlanStatusSchema = z.enum(PLAN_STATUSES);

export const PLAN_REVISION_TRIGGERS = [
  "initial",
  "discovery",
  "user_steer",
  "review_fix",
  "scope_fallback",
  "status_sync"
] as const;
export const PlanRevisionTriggerSchema = z.enum(PLAN_REVISION_TRIGGERS);

export const SUBMUX_ERROR_CODES = [
  "CONFIG_CONFLICT",
  "ASSIST_SKIPPED",
  "SUBMUX_DISABLED",
  "PROFILE_NOT_FOUND",
  "PROFILE_DISABLED",
  "BACKEND_UNAVAILABLE",
  "INVALID_MODEL",
  "INVALID_REASONING_EFFORT",
  "CALLER_OVERRIDE_DISABLED",
  "PERMISSION_DENIED",
  "RUN_NOT_FOUND",
  "SESSION_NOT_FOUND",
  "INVALID_REQUEST",
  "UNAUTHORIZED",
  "RUN_TIMED_OUT",
  "RUN_IDLE_TIMED_OUT",
  "CANCELLED",
  "STALE_AFTER_CRASH",
  "INTERNAL_ERROR"
] as const;
export const SubmuxErrorCodeSchema = z.enum(SUBMUX_ERROR_CODES);

const NonEmptyTrimmedString = z.string().trim().min(1);

const FORBIDDEN_SECRET_KEY_PATTERN =
  /^(api[-_]?key|access[-_]?token|auth[-_]?token|bearer[-_]?token|token|secret|password|private[-_]?key|authorization)$/i;

export const ProfileIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/i, "Profile id must start with alphanumeric and contain only a-z, 0-9, _, -");

export const ProfileSchema = z.strictObject({
  id: ProfileIdSchema,
  name: z.string().trim().min(1).max(120),
  builtin: z.boolean().default(false),
  enabled: z.boolean().default(true),
  whenToUse: z.string().trim().max(500).default(""),
  backend: NonEmptyTrimmedString.max(64),
  model: NonEmptyTrimmedString.max(128),
  reasoningEffort: NonEmptyTrimmedString.max(32),
  permission: PermissionLevelSchema
});

export const ConcurrencyConfigSchema = z.strictObject({
  maxConcurrent: z.number().int().min(1).max(32).default(2),
  serializeSameWorkspaceWrites: z.boolean().default(true),
  backendLimits: z
    .record(
      NonEmptyTrimmedString.max(64).refine(
        (key) => !FORBIDDEN_SECRET_KEY_PATTERN.test(key),
        "Secret-like keys are forbidden in config"
      ),
      z.number().int().min(1).max(32)
    )
    .default({ codex: 2 })
});

export const DefaultsConfigSchema = z.strictObject({
  backend: NonEmptyTrimmedString.max(64).default("codex"),
  model: NonEmptyTrimmedString.max(128).default("gpt-6.2-sol"),
  reasoningEffort: NonEmptyTrimmedString.max(32).default("high"),
  permissionCeiling: PermissionLevelSchema.default("workspace-write"),
  allowCallerOverride: z.boolean().default(false)
});

export const DaemonRuntimeConfigSchema = z.strictObject({
  idleExitMs: z.number().int().min(100).max(86_400_000).default(600_000),
  defaultTimeoutMs: z.number().int().min(100).max(86_400_000).default(600_000),
  defaultIdleTimeoutMs: z.number().int().min(100).max(86_400_000).default(180_000),
  cancelGraceMs: z.number().int().min(50).max(30_000).default(3_000)
});

export const DEFAULT_DAEMON_RUNTIME_CONFIG = DaemonRuntimeConfigSchema.parse({});

export const SteeringMethodSchema = z.enum(["native", "interrupt_resume"]);
export const SupervisionConfigSchema = z.strictObject({
  steering: z.enum(["off", "on_request", "always"]).default("on_request"),
  allowInterruptResume: z.boolean().default(true),
  watchIntervalMs: z.union([z.literal(0), z.number().int().min(1000).max(150000)]).default(30000),
  includeWorkerText: z.boolean().default(true),
  checkSourceLines: z.boolean().optional()
});
export const DEFAULT_SUPERVISION_CONFIG = SupervisionConfigSchema.parse({});

export const EvolutionConfigSchema = z.strictObject({
  enabled: z.boolean().default(false),
  crossTask: z.boolean().optional(),
  planFeedback: z.boolean().optional(),
  intervalSeconds: z.number().int().min(10).max(7 * 86400).default(86400),
  minBatches: z.number().int().min(2).max(20).default(2)
});
export const DEFAULT_EVOLUTION_CONFIG = EvolutionConfigSchema.parse({});

export const UiConfigSchema = z.strictObject({
  locale: UiLocaleSchema.default("zh-CN"),
  catalogRefreshSeconds: z.number().int().min(60).max(3600).optional()
});

export const DEFAULT_UI_CONFIG = UiConfigSchema.parse({});

const Score0To100Schema = z.number().min(0).max(100);

export const ModelCapabilityScoresSchema = z.strictObject({
  coding: Score0To100Schema,
  review: Score0To100Schema,
  research: Score0To100Schema,
  testing: Score0To100Schema,
  speed: Score0To100Schema,
  costEfficiency: Score0To100Schema
});

export const ModelCapabilityOverrideSchema = z.strictObject({
  coding: Score0To100Schema.optional(),
  review: Score0To100Schema.optional(),
  research: Score0To100Schema.optional(),
  testing: Score0To100Schema.optional(),
  speed: Score0To100Schema.optional(),
  costEfficiency: Score0To100Schema.optional(),
  recommendedScenarios: z.array(TaskScenarioSchema).max(4).optional(),
  enabledForAuto: z.boolean().optional(),
  disabledForAuto: z.boolean().optional(),
  enabledEfforts: z.array(NonEmptyTrimmedString.max(32)).max(12).optional(),
  note: z.string().trim().max(160).optional()
});

export const DecisionProviderConfigSchema = z.strictObject({
  mode: DecisionProviderModeSchema.default("rules"),
  skillName: NonEmptyTrimmedString.max(120).optional(),
  skillPath: NonEmptyTrimmedString.max(500).optional(),
  endpointUrl: z
    .string()
    .trim()
    .max(500)
    .refine(
      (val) => /^https?:\/\//i.test(val),
      "endpointUrl must start with http:// or https://"
    )
    .optional(),
  httpFormat: DecisionHttpFormatSchema.default("generic"),
  tokenEnvVar: z
    .string()
    .trim()
    .regex(
      /^[A-Z_][A-Z0-9_]{0,63}$/,
      "tokenEnvVar must be an environment variable name (e.g. DECISION_API_TOKEN), never a secret value"
    )
    .optional(),
  command: NonEmptyTrimmedString.max(260).optional(),
  args: z.array(z.string().max(200)).max(20).default([]),
  timeoutMs: z.number().int().min(100).max(30_000).default(5_000)
});

export const DiscoveredDecisionToolSchema = z.object({
  id: NonEmptyTrimmedString,
  name: NonEmptyTrimmedString,
  description: z.string(),
  hosts: z.array(z.string()).default([]),
  skillDir: NonEmptyTrimmedString,
  recommended: z.boolean().default(false)
});

export const DEFAULT_DECISION_PROVIDER_CONFIG = DecisionProviderConfigSchema.parse({});

const LEGACY_REMOVED_BACKENDS = new Set(["claude", "omp", "gemini", "qwen"]);

export const RoutingConfigSchema = z.strictObject({
  mode: RoutingModeSchema.default("smart"),
  unmatchedPolicy: UnmatchedPolicySchema.default("smart"),
  strategy: AutoRoutingStrategySchema.default("balanced"),
  hostRole: HostRoleSchema.default("sub-full"),
  topModelsPerProvider: z.number().int().min(0).max(20).default(DEFAULT_TOP_MODELS_PER_PROVIDER),
  pruneInferiorEfforts: z.boolean().default(DEFAULT_PRUNE_INFERIOR_EFFORTS),
  disabledBackends: z
    .array(NonEmptyTrimmedString.max(64))
    .max(32)
    .default([])
    .transform((list) => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const raw of list) {
        const lower = raw.toLowerCase();
        if (LEGACY_REMOVED_BACKENDS.has(lower) || seen.has(lower)) continue;
        seen.add(lower);
        out.push(raw);
      }
      return out;
    }),
  enableEmpiricalCalibration: z.boolean().default(true),
  empiricalMinSamples: z.number().int().min(1).max(50).default(2),
  benchmarkPreset: BenchmarkPresetSchema.default("artificial-analysis"),
  benchmarkCustomUrl: z
    .string()
    .trim()
    .max(500)
    .refine(
      (val) => /^https?:\/\//i.test(val),
      "benchmarkCustomUrl must start with http:// or https://"
    )
    .optional(),
  decisionProvider: DecisionProviderConfigSchema.default(DEFAULT_DECISION_PROVIDER_CONFIG),
  modelOverrides: z
    .record(
      NonEmptyTrimmedString.max(128).refine(
        (key) => !FORBIDDEN_SECRET_KEY_PATTERN.test(key),
        "Secret-like keys are forbidden in config"
      ),
      ModelCapabilityOverrideSchema
    )
    .default({})
});

export const DEFAULT_ROUTING_CONFIG = RoutingConfigSchema.parse({});

export const EffortCapabilityScoresSchema = z.object({
  coding: Score0To100Schema.optional(),
  review: Score0To100Schema.optional(),
  research: Score0To100Schema.optional(),
  testing: Score0To100Schema.optional(),
  speed: Score0To100Schema.optional(),
  costEfficiency: Score0To100Schema.optional(),
  wallTimeSec: z.number().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional()
});

export const BenchmarkLeaderboardRowSchema = z.object({
  rank: z.number().int().min(1),
  model: NonEmptyTrimmedString,
  displayName: NonEmptyTrimmedString,
  agent: z.string().optional(),
  effort: z.string().optional(),
  headlineScore: z.number().finite(),
  headlineUnit: z.string(),
  scores: ModelCapabilityScoresSchema,
  wallTimeSec: z.number().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  sourceLabel: z.string()
});

export const ModelCapabilityEntrySchema = z.object({
  model: NonEmptyTrimmedString,
  family: NonEmptyTrimmedString,
  vendor: z.string().optional(),
  source: CapabilitySourceSchema,
  sourceLabel: z.string(),
  scores: ModelCapabilityScoresSchema,
  wallTimeSec: z.number().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  effortScores: z.record(NonEmptyTrimmedString, EffortCapabilityScoresSchema).optional(),
  recommendedScenarios: z.array(TaskScenarioSchema).default([]),
  recommendedEfforts: z
    .object({
      coding: NonEmptyTrimmedString.optional(),
      review: NonEmptyTrimmedString.optional(),
      research: NonEmptyTrimmedString.optional(),
      testing: NonEmptyTrimmedString.optional()
    })
    .default({}),
  disabledForAuto: z.boolean().default(false),
  benchmarkRefs: z.array(z.string()).default([]),
  updatedAt: z.string().optional()
});

export const CapabilityCatalogSnapshotSchema = z.object({
  syncedAt: z.string().optional(),
  syncSource: z.string().optional(),
  syncSourceLabel: z.string().optional(),
  syncSourceUrl: z.string().optional(),
  syncedModelCount: z.number().int().nonnegative().default(0),
  entries: z.array(ModelCapabilityEntrySchema),
  leaderboard: z.array(BenchmarkLeaderboardRowSchema).default([])
});

export const SyncBenchmarksRequestSchema = z.strictObject({
  preset: BenchmarkPresetSchema.optional(),
  url: z
    .string()
    .trim()
    .max(500)
    .refine((val) => /^https?:\/\//i.test(val), "url must start with http:// or https://")
    .optional(),
  filePath: NonEmptyTrimmedString.max(500).optional()
});

export const ReplayRoutingRequestSchema = z.strictObject({
  strategy: AutoRoutingStrategySchema.optional(),
  useEmpiricalCalibration: z.boolean().optional()
});

export const PreviewRoutingRequestSchema = z.strictObject({
  prompt: NonEmptyTrimmedString,
  cwd: NonEmptyTrimmedString.max(500).optional(),
  permission: PermissionLevelSchema.optional(),
  taskScenario: TaskScenarioSchema.optional(),
  taskComplexity: TaskComplexitySchema.optional(),
  decisionConfidence: z.number().min(0).max(1).optional(),
  decisionSource: NonEmptyTrimmedString.max(80).optional(),
  decisionReason: NonEmptyTrimmedString.max(300).optional(),
  targetPaths: z.array(NonEmptyTrimmedString.max(260)).max(64).optional(),
  writePaths: z.array(NonEmptyTrimmedString.max(260)).max(64).optional(),
  diffBase: NonEmptyTrimmedString.max(160).optional(),
  preferDifferentVendorFrom: NonEmptyTrimmedString.max(128).optional()
});

export const SubmuxConfigSchema = z
  .strictObject({
    schemaVersion: z.literal(SUBMUX_CONFIG_SCHEMA_VERSION).default(SUBMUX_CONFIG_SCHEMA_VERSION),
    enabled: z.boolean().default(true),
    triggerMode: TriggerModeSchema.default("auto"),
    concurrency: ConcurrencyConfigSchema.default({
      maxConcurrent: 2,
      serializeSameWorkspaceWrites: true,
      backendLimits: { codex: 2 }
    }),
    defaults: DefaultsConfigSchema.default({
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permissionCeiling: "workspace-write",
      allowCallerOverride: false
    }),
    daemon: DaemonRuntimeConfigSchema.default(DEFAULT_DAEMON_RUNTIME_CONFIG),
    supervision: SupervisionConfigSchema.default(DEFAULT_SUPERVISION_CONFIG),
    evolution: EvolutionConfigSchema.default(DEFAULT_EVOLUTION_CONFIG),
    ui: UiConfigSchema.default(DEFAULT_UI_CONFIG),
    routing: RoutingConfigSchema.default(DEFAULT_ROUTING_CONFIG),
    profiles: z.array(ProfileSchema).min(1)
  })
  .superRefine((cfg, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < cfg.profiles.length; i++) {
      const profile = cfg.profiles[i];
      if (!profile) continue;
      const lower = profile.id.toLowerCase();
      if (seen.has(lower)) {
        ctx.addIssue({
          code: "custom",
          path: ["profiles", i, "id"],
          message: `Duplicate profile id: ${profile.id}`
        });
      }
      seen.add(lower);
    }
  });

export function createBuiltinProfiles(): z.infer<typeof ProfileSchema>[] {
  return [
    {
      id: "coding",
      name: "代码实现与重构",
      builtin: true,
      enabled: true,
      whenToUse: "跨文件代码实现、模块重构、功能补齐",
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    },
    {
      id: "review",
      name: "代码审查与第二意见",
      builtin: true,
      enabled: true,
      whenToUse: "Diff 深度审查、架构与边界缺陷复核（严格只读）",
      backend: "codex",
      model: "gpt-6.2-astra",
      reasoningEffort: "max",
      permission: "read-only"
    },
    {
      id: "research",
      name: "代码库探索与调研",
      builtin: true,
      enabled: true,
      whenToUse: "大范围代码检索、调用链梳理、日志分析（严格只读）",
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "low",
      permission: "read-only"
    },
    {
      id: "testing",
      name: "测试与排错",
      builtin: true,
      enabled: true,
      whenToUse: "执行单测、复现故障、验证修复",
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "medium",
      permission: "workspace-exec"
    }
  ];
}

export function migrateLegacySubmuxConfig(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }
  const cloned = structuredClone(raw) as Record<string, unknown>;
  const existingRouting =
    cloned.routing && typeof cloned.routing === "object" && !Array.isArray(cloned.routing)
      ? ({ ...(cloned.routing as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  const hasExplicitRoutingMode =
    existingRouting.mode === "rules" || existingRouting.mode === "smart";

  if (cloned.triggerMode === "profile") {
    cloned.triggerMode = "auto";
    if (!hasExplicitRoutingMode) {
      existingRouting.mode = "rules";
    }
    if (existingRouting.unmatchedPolicy === undefined) {
      existingRouting.unmatchedPolicy = "reject";
    }
  } else if (cloned.triggerMode === "explicit" && !hasExplicitRoutingMode) {
    existingRouting.mode = "rules";
    if (existingRouting.unmatchedPolicy === undefined) {
      existingRouting.unmatchedPolicy = "default";
    }
  } else if (cloned.triggerMode === "auto" && !hasExplicitRoutingMode) {
    existingRouting.mode = "smart";
    if (existingRouting.unmatchedPolicy === undefined) {
      existingRouting.unmatchedPolicy = "smart";
    }
  }

  // Migrate legacy v0.3.0/v0.3.1 non-generic httpFormat aliases cleanly to standard "systemone".
  if (
    existingRouting.decisionProvider &&
    typeof existingRouting.decisionProvider === "object" &&
    !Array.isArray(existingRouting.decisionProvider)
  ) {
    const dp = { ...(existingRouting.decisionProvider as Record<string, unknown>) };
    if (
      typeof dp.httpFormat === "string" &&
      dp.httpFormat !== "generic" &&
      dp.httpFormat !== "systemone"
    ) {
      dp.httpFormat = "systemone";
    }
    existingRouting.decisionProvider = dp;
  }

  if (Object.keys(existingRouting).length > 0) {
    cloned.routing = existingRouting;
  }
  return cloned;
}

export function createDefaultConfig(): z.infer<typeof SubmuxConfigSchema> {
  return SubmuxConfigSchema.parse({
    schemaVersion: SUBMUX_CONFIG_SCHEMA_VERSION,
    enabled: true,
    triggerMode: "auto",
    concurrency: {
      maxConcurrent: 2,
      serializeSameWorkspaceWrites: true,
      backendLimits: {
        codex: 2
      }
    },
    defaults: {
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permissionCeiling: "workspace-write",
      allowCallerOverride: false
    },
    daemon: DEFAULT_DAEMON_RUNTIME_CONFIG,
    ui: DEFAULT_UI_CONFIG,
    routing: DEFAULT_ROUTING_CONFIG,
    profiles: createBuiltinProfiles()
  });
}

export const RunUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional()
});

export const ROUTING_DECISION_SOURCES = [
  "explicit",
  "profile",
  "session_inherit",
  "auto_rules",
  "auto_decision",
  "fallback"
] as const;
export const RoutingDecisionSourceSchema = z.enum(ROUTING_DECISION_SOURCES);

export const RepoFactDiffSourceSchema = z.enum([
  "none",
  "explicit_base",
  "working_tree",
  "upstream_branch",
  "last_commit"
]);

export const RepoFactSummarySchema = z.object({
  status: z.enum(["ok", "partial", "timeout", "unavailable"]).default("ok"),
  elapsedMs: z.number().int().nonnegative().default(0),
  targetFileCount: z.number().int().nonnegative().default(0),
  allTargetsMeasured: z.boolean().optional(),
  targetByteCount: z.number().int().nonnegative().optional(),
  targetLineCount: z.number().int().nonnegative().default(0),
  topLevelModules: z.array(NonEmptyTrimmedString.max(512)).max(16).default([]),
  sensitivePaths: z.array(NonEmptyTrimmedString.max(4096)).max(12).default([]),
  diffSource: RepoFactDiffSourceSchema.default("none"),
  diffFilesChanged: z.number().int().nonnegative().default(0),
  diffInsertions: z.number().int().nonnegative().default(0),
  diffDeletions: z.number().int().nonnegative().default(0),
  filteredNoiseFiles: z.number().int().nonnegative().default(0),
  compositeUnsplit: z.boolean().default(false)
});

export const RoutingDecisionCandidateSchema = z.object({
  profileId: ProfileIdSchema.optional(),
  backend: NonEmptyTrimmedString,
  model: NonEmptyTrimmedString,
  reasoningEffort: NonEmptyTrimmedString,
  score: z.number().finite().optional(),
  meetsCapabilityFloor: z.boolean().optional(),
  crossVendorBonus: z.number().finite().optional(),
  selected: z.boolean().default(false),
  reason: z.string().max(240).optional()
});

export const RoutingDecisionSchema = z.object({
  triggerMode: z
    .enum(["explicit", "auto", "profile"])
    .transform((v): z.infer<typeof TriggerModeSchema> => (v === "profile" ? "auto" : v)),
  routingMode: RoutingModeSchema.optional(),
  source: RoutingDecisionSourceSchema,
  decisionMs: z.number().int().nonnegative().default(0),
  scenario: z.string().trim().min(1).max(64).optional(),
  complexity: TaskComplexitySchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
  callerOverrodeModel: z.boolean().default(false),
  callerOverrodeEffort: z.boolean().default(false),
  permissionClampedFrom: PermissionLevelSchema.optional(),
  permissionClampedTo: PermissionLevelSchema,
  preferDifferentVendorFrom: NonEmptyTrimmedString.max(128).optional(),
  crossVendorApplied: z.boolean().optional(),
  repoFacts: RepoFactSummarySchema.optional(),
  fallbackReason: z.string().max(240).optional(),
  reason: z.string().max(500),
  candidates: z.array(RoutingDecisionCandidateSchema).max(10).default([])
});

export const RunTimingSchema = z.object({
  // Receipt by the daemon through enqueue. Includes probes and routing.
  admissionMs: z.number().int().nonnegative().optional(),
  probeMs: z.number().int().nonnegative().optional(),
  routingMs: z.number().int().nonnegative().optional(),
  decisionMs: z.number().int().nonnegative().optional(),
  queuedMs: z.number().int().nonnegative().optional(),
  // From running to first adapter PID registration. Null means none observed on finalization.
  processStartMs: z.number().int().nonnegative().nullable().optional(),
  firstEventMs: z.number().int().nonnegative().optional(),
  runningMs: z.number().int().nonnegative().optional(),
  totalMs: z.number().int().nonnegative().optional()
});

export const RunActivitySummarySchema = z.object({
  thinkingEvents: z.number().int().nonnegative().default(0),
  toolCalls: z.number().int().nonnegative().default(0),
  fileChanges: z.number().int().nonnegative().default(0)
});

export const FEEDBACK_RATINGS = ["positive", "negative"] as const;
export const FeedbackRatingSchema = z.enum(FEEDBACK_RATINGS);

export const FEEDBACK_TAGS = [
  "accurate",
  "fast",
  "too_slow",
  "low_quality",
  "overthinking",
  "wrong_model"
] as const;
export const FeedbackTagSchema = z.enum(FEEDBACK_TAGS);

export const RunFeedbackSchema = z.object({
  rating: FeedbackRatingSchema,
  tags: z.array(FeedbackTagSchema).max(4).default([]),
  note: z.string().trim().max(300).optional(),
  submittedAt: z.string()
});

export const SubmitFeedbackRequestSchema = z.strictObject({
  rating: FeedbackRatingSchema,
  tags: z.array(FeedbackTagSchema).max(4).optional(),
  note: z.string().trim().max(300).optional()
});

export const TelemetryRecordSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  batchKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  scopeKeys: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(8).optional(),
  shapeKeys: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(8).optional(),
  changedScope: z.boolean().optional(),
  scopeResult: z.enum(["clean", "drift", "unknown"]).optional(),
  attempt: z.number().int().positive().optional(),
  executionStarted: z.boolean().optional(),
  recordedAt: z.string(),
  kind: z.enum(["run_outcome", "run_feedback", "plan_verdict"]),
  planVerdict: z.object({
    status: z.enum(["accepted", "failed", "withdrawn"]),
    submittedAt: z.string().datetime(),
    revision: z.number().int().positive()
  }).optional(),
  runId: NonEmptyTrimmedString,
  sessionId: NonEmptyTrimmedString,
  turnIndex: z.number().int().min(1),
  profileId: ProfileIdSchema.optional(),
  backend: NonEmptyTrimmedString,
  model: NonEmptyTrimmedString,
  reasoningEffort: NonEmptyTrimmedString,
  permission: PermissionLevelSchema,
  status: RunStatusSchema,
  errorCode: SubmuxErrorCodeSchema.optional(),
  routingDecision: RoutingDecisionSchema.optional(),
  timing: RunTimingSchema.optional(),
  usage: RunUsageSchema.optional(),
  activity: RunActivitySummarySchema.optional(),
  feedback: RunFeedbackSchema.optional()
});

export const ModelPerformanceStatsSchema = z.object({
  backend: NonEmptyTrimmedString,
  model: NonEmptyTrimmedString,
  reasoningEffort: NonEmptyTrimmedString,
  totalRuns: z.number().int().nonnegative(),
  completedRuns: z.number().int().nonnegative(),
  failedRuns: z.number().int().nonnegative(),
  cancelledRuns: z.number().int().nonnegative(),
  timedOutRuns: z.number().int().nonnegative(),
  successRate: z.number().min(0).max(1),
  medianRunningMs: z.number().int().nonnegative().optional(),
  medianQueuedMs: z.number().int().nonnegative().optional(),
  avgCacheHitRate: z.number().min(0).max(1).optional(),
  positiveFeedback: z.number().int().nonnegative(),
  negativeFeedback: z.number().int().nonnegative(),
  tooSlowCount: z.number().int().nonnegative().default(0),
  overthinkingCount: z.number().int().nonnegative().default(0),
  lowQualityCount: z.number().int().nonnegative().default(0),
  wrongModelCount: z.number().int().nonnegative().default(0)
});

export const TelemetrySummarySchema = z.object({
  totalRuns: z.number().int().nonnegative(),
  unstartedRuns: z.number().int().nonnegative().optional(),
  completedRuns: z.number().int().nonnegative(),
  successRate: z.number().min(0).max(1),
  medianRunningMs: z.number().int().nonnegative().optional(),
  avgCacheHitRate: z.number().min(0).max(1).optional(),
  positiveFeedback: z.number().int().nonnegative(),
  negativeFeedback: z.number().int().nonnegative(),
  byModelEffort: z.array(ModelPerformanceStatsSchema)
});

export const RunStreamEventSchema = z.object({
  seq: z.number().int().nonnegative(),
  timestamp: z.string(),
  runId: NonEmptyTrimmedString,
  sessionId: NonEmptyTrimmedString,
  type: RunStreamEventTypeSchema,
  message: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional()
});

export const RunWaitReasonSchema = z.object({
  code: WaitReasonCodeSchema,
  blockerRunIds: z.array(NonEmptyTrimmedString).default([]),
  backend: NonEmptyTrimmedString.optional(),
  backendLimit: z.number().int().min(1).optional(),
  maxConcurrent: z.number().int().min(1).optional(),
  conflictScope: z.string().max(400).optional(),
  waitingSince: z.string().optional()
});

export const RunScopeAuditSchema = z
  .object({
    auditStatus: z.enum(["verified", "unverified"]).default("unverified"),
    declaredWritePaths: z.array(z.string().min(1).max(4096)).default([]),
    lockMode: LockIsolationModeSchema,
    enforcement: ScopeEnforcementLevelSchema,
    modifiedPaths: z.array(z.string().min(1).max(4096)).default([]),
    unclaimedDirtyPaths: z.array(z.string().min(1).max(4096)).default([]),
    overlappingConcurrency: z.boolean().default(false),
    clean: z.boolean().default(false),
    auditedAt: z.string()
  })
  .transform((val) =>
    val.auditStatus !== "verified" && val.clean ? { ...val, clean: false } : val
  );

export const PlanRevisionEntrySchema = z.object({
  revision: z.number().int().min(1),
  timestamp: z.string(),
  trigger: PlanRevisionTriggerSchema,
  summary: z.string().trim().max(1000),
  addedStepIds: z.array(NonEmptyTrimmedString.max(96)).default([]),
  updatedStepIds: z.array(NonEmptyTrimmedString.max(96)).default([]),
  skippedStepIds: z.array(NonEmptyTrimmedString.max(96)).default([]),
  supersededStepIds: z.array(NonEmptyTrimmedString.max(96)).default([]),
  cancelledRunIds: z.array(NonEmptyTrimmedString.max(96)).default([])
});

export const PlanStepRecordSchema = z.object({
  stepId: NonEmptyTrimmedString.max(96),
  title: z.string().trim().min(1).max(240),
  stage: z.string().trim().max(80).optional(),
  wave: z.number().int().min(1).max(99).default(1),
  executor: PlanStepExecutorSchema.default("submux"),
  delegateReason: z.string().trim().max(300).optional(),
  dependsOnSteps: z.array(NonEmptyTrimmedString.max(96)).max(32).default([]),
  scenario: TaskScenarioSchema.optional(),
  targetPaths: z.array(NonEmptyTrimmedString.max(4096)).max(64).default([]),
  writePaths: z.array(NonEmptyTrimmedString.max(4096)).max(64).default([]),
  writePathsNormalized: z.boolean().optional(),
  status: PlanStepStatusSchema.default("planned"),
  addedInRevision: z.number().int().min(1).default(1),
  supersededInRevision: z.number().int().min(1).optional(),
  changeNote: z.string().trim().max(1000).optional(),
  runIds: z.array(NonEmptyTrimmedString).default([]),
  latestRunId: NonEmptyTrimmedString.optional(),
  outcomeSummary: z.string().trim().max(500).optional(),
  updatedAt: z.string()
});

export const PlanRecordSchema = z.object({
  planId: NonEmptyTrimmedString.max(96),
  revision: z.number().int().min(1).default(1),
  horizon: PlanHorizonSchema.default("complete"),
  status: PlanStatusSchema.default("active"),
  title: z.string().trim().min(1).max(240),
  source: z.string().trim().min(1).max(64).default("host"),
  externalRef: z.string().trim().max(160).optional(),
  archetype: PlanArchetypeSchema.default("custom"),
  rationale: z.string().trim().max(500).default(""),
  cwd: NonEmptyTrimmedString.optional(),
  workspaceKey: NonEmptyTrimmedString.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  steps: z.array(PlanStepRecordSchema).min(1).max(4096),
  revisions: z.array(PlanRevisionEntrySchema).max(64).default([])
});

export const PlanStepInputSchema = z.strictObject({
  stepId: NonEmptyTrimmedString.max(96),
  title: z.string().trim().min(1).max(240),
  stage: z.string().trim().max(80).optional(),
  wave: z.number().int().min(1).max(99).optional(),
  executor: PlanStepExecutorSchema.optional(),
  delegateReason: z.string().trim().max(300).optional(),
  dependsOnSteps: z.array(NonEmptyTrimmedString.max(96)).max(32).optional(),
  scenario: TaskScenarioSchema.optional(),
  targetPaths: z.array(NonEmptyTrimmedString.max(260)).max(64).optional(),
  writePaths: z.array(NonEmptyTrimmedString.max(260)).max(64).optional(),
  status: PlanStepStatusSchema.optional(),
  outcomeSummary: z.string().trim().max(500).optional(),
  changeNote: z.string().trim().max(300).optional()
});

export const PlanDeclarationInputSchema = z
  .strictObject({
    planId: NonEmptyTrimmedString.max(96).optional(),
    title: z.string().trim().min(1).max(240),
    horizon: PlanHorizonSchema.optional(),
    source: z.string().trim().min(1).max(64).optional(),
    externalRef: z.string().trim().max(160).optional(),
    archetype: PlanArchetypeSchema.optional(),
    rationale: z.string().trim().max(500).optional(),
    steps: z.array(PlanStepInputSchema).min(1).max(64)
  })
  .superRefine((plan, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < plan.steps.length; i++) {
      const id = plan.steps[i]?.stepId.trim();
      if (!id) continue;
      if (seen.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i, "stepId"],
          message: `Duplicate stepId in plan declaration: ${id}`
        });
      }
      seen.add(id);
    }
  });

export const PlanStepUpdateInputSchema = z.strictObject({
  stepId: NonEmptyTrimmedString.max(96),
  title: z.string().trim().min(1).max(240).optional(),
  stage: z.string().trim().max(80).optional(),
  wave: z.number().int().min(1).max(99).optional(),
  executor: PlanStepExecutorSchema.optional(),
  delegateReason: z.string().trim().max(300).optional(),
  dependsOnSteps: z.array(NonEmptyTrimmedString.max(96)).max(32).optional(),
  scenario: TaskScenarioSchema.optional(),
  targetPaths: z.array(NonEmptyTrimmedString.max(260)).max(64).optional(),
  writePaths: z.array(NonEmptyTrimmedString.max(260)).max(64).optional(),
  status: PlanStepStatusSchema.optional(),
  outcomeSummary: z.string().trim().max(500).optional(),
  changeNote: z.string().trim().max(300).optional()
});

export const PlanPatchInputSchema = z.strictObject({
  planId: NonEmptyTrimmedString.max(96).optional(),
  trigger: PlanRevisionTriggerSchema.optional(),
  summary: z.string().trim().max(400).optional(),
  title: z.string().trim().min(1).max(240).optional(),
  rationale: z.string().trim().max(500).optional(),
  setHorizon: PlanHorizonSchema.optional(),
  appendSteps: z.array(PlanStepInputSchema).max(32).optional(),
  updateSteps: z.array(PlanStepUpdateInputSchema).max(64).optional(),
  skipStepIds: z.array(NonEmptyTrimmedString.max(96)).max(32).optional(),
  supersedeStepIds: z.array(NonEmptyTrimmedString.max(96)).max(32).optional(),
  cancelObsoleteRuns: z.boolean().optional()
});

export const SyncPlanRequestSchema = z
  .strictObject({
    op: z.literal("sync_plan").optional(),
    cwd: NonEmptyTrimmedString.optional(),
    planId: NonEmptyTrimmedString.max(96).optional(),
    plan: PlanDeclarationInputSchema.optional(),
    planPatch: PlanPatchInputSchema.optional()
  })
  .refine((val) => Boolean(val.plan || val.planPatch), {
    message: "Either plan or planPatch must be provided when syncing a plan"
  });

export const RunRecordSchema = z.object({
  runId: NonEmptyTrimmedString,
  assist: z.literal(true).optional(),
  sourceCheckRequested: z.literal(true).optional(),
  requestFingerprint: z.object({ key: z.string(), payload: z.string() }).optional(),
  backendInstance: z.string().optional(),
  sessionId: NonEmptyTrimmedString,
  turnIndex: z.number().int().min(1),
  batchId: NonEmptyTrimmedString.optional(),
  planId: NonEmptyTrimmedString.max(96).optional(),
  stepId: NonEmptyTrimmedString.max(96).optional(),
  attempt: z.number().int().min(1).optional(),
  status: RunStatusSchema,
  prompt: z.string(),
  cwd: NonEmptyTrimmedString,
  workspaceKey: NonEmptyTrimmedString,
  targetPaths: z.array(NonEmptyTrimmedString.max(4096)).max(64).optional(),
  writePaths: z.array(NonEmptyTrimmedString.max(4096)).max(64).optional(),
  lockMode: LockIsolationModeSchema.optional(),
  scopeEnforcement: ScopeEnforcementLevelSchema.optional(),
  profileId: ProfileIdSchema.optional(),
  backend: NonEmptyTrimmedString,
  model: NonEmptyTrimmedString,
  reasoningEffort: NonEmptyTrimmedString,
  permission: PermissionLevelSchema,
  timeoutMs: z.number().int().min(1).optional(),
  idleTimeoutMs: z.number().int().min(1).optional(),
  enqueuedAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  queuePosition: z.number().int().min(1).optional(),
  waitReason: RunWaitReasonSchema.optional(),
  backendThreadId: z.string().optional(),
  resultText: z.string().optional(),
  errorCode: SubmuxErrorCodeSchema.optional(),
  errorMessage: z.string().optional(),
  diffSummary: z.string().optional(),
  usage: RunUsageSchema.optional(),
  routingDecision: RoutingDecisionSchema.optional(),
  timing: RunTimingSchema.optional(),
  activity: RunActivitySummarySchema.optional(),
  scopeAudit: RunScopeAuditSchema.optional(),
  feedback: RunFeedbackSchema.optional(),
  eventCount: z.number().int().nonnegative().default(0)
});

export const SessionRecordSchema = z.object({
  sessionId: NonEmptyTrimmedString,
  createdAt: z.string(),
  updatedAt: z.string(),
  cwd: NonEmptyTrimmedString,
  workspaceKey: NonEmptyTrimmedString,
  backend: NonEmptyTrimmedString,
  backendThreadId: z.string().optional(),
  profileId: ProfileIdSchema.optional(),
  runIds: z.array(NonEmptyTrimmedString),
  latestRunId: NonEmptyTrimmedString
});

export const PersistedStoreStateSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  runs: z.record(z.string(), RunRecordSchema).default({}),
  sessions: z.record(z.string(), SessionRecordSchema).default({}),
  plans: z.record(z.string(), PlanRecordSchema).default({})
});

export const DaemonLockSchema = z.strictObject({
  pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65535),
  token: z.string().regex(/^[a-f0-9]{64}$/i, "Daemon token must be 32 random bytes in hex"),
  version: NonEmptyTrimmedString,
  startedAt: z.string()
});

export const WaitMsSchema = z
  .number()
  .int()
  .refine((value) => value === 0 || (value >= 50 && value <= 150_000), {
    message: "waitMs must be 0 or between 50 and 150000 ms"
  });

export const RequestIdSchema = NonEmptyTrimmedString.max(128);
export const SteerRequestSchema = z.strictObject({
  requestId: RequestIdSchema,
  prompt: NonEmptyTrimmedString
});

export const EnqueueRunRequestSchema = z.strictObject({
  steerable: z.boolean().optional(),
  requestId: RequestIdSchema.optional(),
  op: z.enum(["run", "assist"]).optional(),
  prompt: NonEmptyTrimmedString,
  cwd: NonEmptyTrimmedString,
  profile: ProfileIdSchema.optional(),
  model: NonEmptyTrimmedString.optional(),
  reasoningEffort: NonEmptyTrimmedString.optional(),
  permission: PermissionLevelSchema.optional(),
  sessionId: NonEmptyTrimmedString.optional(),
  batchId: NonEmptyTrimmedString.optional(),
  planId: NonEmptyTrimmedString.max(96).optional(),
  stepId: NonEmptyTrimmedString.max(96).optional(),
  plan: PlanDeclarationInputSchema.optional(),
  planPatch: PlanPatchInputSchema.optional(),
  targetPaths: z.array(NonEmptyTrimmedString.max(260)).max(64).optional(),
  writePaths: z.array(NonEmptyTrimmedString.max(260)).max(64).optional(),
  diffBase: NonEmptyTrimmedString.max(160).optional(),
  preferDifferentVendorFrom: NonEmptyTrimmedString.max(128).optional(),
  async: z.boolean().optional(),
  waitMs: WaitMsSchema.optional(),
  timeoutMs: z.number().int().min(100).max(86_400_000).optional(),
  idleTimeoutMs: z.number().int().min(100).max(86_400_000).optional(),
  taskScenario: TaskScenarioSchema.optional(),
  taskComplexity: TaskComplexitySchema.optional(),
  decisionConfidence: z.number().min(0).max(1).optional(),
  decisionSource: NonEmptyTrimmedString.max(80).optional(),
  decisionReason: NonEmptyTrimmedString.max(300).optional()
});

// One optional, fresh investigation. No session, plan, writes, or synchronous wait.
// Parse this at BOTH boundaries. HTTP clients do not necessarily go through MCP.
export const AssistRequestSchema = EnqueueRunRequestSchema.pick({
  prompt: true, cwd: true, requestId: true, targetPaths: true, profile: true, timeoutMs: true
}).extend({
  op: z.literal("assist"),
  permission: z.literal("read-only").default("read-only"),
  async: z.literal(true).default(true)
});

export const WaitRunsRequestSchema = z
  .strictObject({
    watch: z.boolean().optional(),
    runIds: z.array(NonEmptyTrimmedString).min(1).optional(),
    batchId: NonEmptyTrimmedString.optional(),
    planId: NonEmptyTrimmedString.optional(),
    until: z.enum(["all", "any"]).default("all"),
    waitMs: WaitMsSchema.optional()
  })
  .refine(
    (val) =>
      (val.runIds && val.runIds.length > 0) || Boolean(val.batchId) || Boolean(val.planId),
    {
      message: "Either runIds, batchId, or planId must be provided"
    }
  );

export const BackendModelInfoSchema = z.object({
  slug: NonEmptyTrimmedString,
  displayName: z.string().optional(),
  supportedReasoningEfforts: z.array(NonEmptyTrimmedString).default([])
});

export const BackendProbeResultSchema = z.object({
  steeringMethod: SteeringMethodSchema.optional(),
  backend: NonEmptyTrimmedString,
  available: z.boolean(),
  status: BackendStatusSchema.optional(),
  configuredProviders: z.array(NonEmptyTrimmedString).optional(),
  authHint: z.string().optional(),
  binaryPath: z.string().optional(),
  version: z.string().optional(),
  supportedPermissions: z.array(PermissionLevelSchema),
  models: z.array(BackendModelInfoSchema).default([]),
  error: z.string().optional(),
  probeMs: z.number().int().nonnegative().optional(),
  probedAt: z.string()
});
