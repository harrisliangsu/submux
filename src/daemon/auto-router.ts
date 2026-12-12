import {
  buildModelLookupCandidates,
  type CapabilityCatalog
} from "./capability-catalog.js";
import {
  classifyPromptByRules,
  classifyTask,
  type TaskClassificationResult
} from "./decision-engine.js";
import { clampPermission, findProbedModel, resolveRunPolicy, type ResolvedRunPolicy } from "./policy.js";
import { collectRepoFacts } from "./repo-facts.js";
import {
  buildSmartCandidatePool,
  inferModelVendor,
  type EvaluatedModelCandidate,
  type ModelVendorId
} from "../shared/candidate-pool.js";
import {
  buildEmpiricalIndex,
  getReasoningEffortRank,
  scoreCandidateCombination,
  type EmpiricalLookup
} from "../shared/routing-score.js";
import { DEFAULT_LAUNCH_PERMISSION, PERMISSION_LEVELS } from "../shared/schema.js";
import {
  SubmuxError,
  type BackendProbeResult,
  type EnqueueRunRequest,
  type PermissionLevel,
  type PreviewRoutingRequest,
  type RepoFactSummary,
  type RoutingDecision,
  type RoutingDecisionCandidate,
  type RoutingPreviewResult,
  type SubmuxConfig,
  type TaskComplexity,
  type TaskScenario,
  type TelemetryRecord,
  type TelemetrySummary
} from "../shared/types.js";

export const CROSS_VENDOR_REVIEW_BONUS = 0.025;
export const CROSS_VENDOR_MAX_SCORE_GAP = 0.04;

const COMPLEXITY_ORDER: readonly TaskComplexity[] = ["low", "medium", "high", "extreme"];

function resolveVendorHint(rawHint: string): { vendorId: ModelVendorId; normalizedHint: string } {
  const lower = rawHint.trim().toLowerCase();
  const directMap: Record<string, ModelVendorId> = {
    openai: "openai",
    codex: "openai",
    "openai-codex": "openai",
    anthropic: "anthropic",
    claude: "anthropic",
    google: "google",
    gemini: "google",
    xai: "xai",
    grok: "xai",
    moonshot: "moonshot",
    kimi: "moonshot",
    "kimi-code": "moonshot",
    zhipu: "zhipu",
    glm: "zhipu",
    qwen: "qwen",
    deepseek: "deepseek",
    minimax: "minimax"
  };
  if (directMap[lower]) {
    return { vendorId: directMap[lower]!, normalizedHint: lower };
  }
  return {
    vendorId: inferModelVendor(rawHint).vendorId,
    normalizedHint: lower
  };
}

function isCandidateDifferentVendor(
  candidateSlug: string,
  candidateCapVendor: string | undefined,
  preferDifferentVendorFrom: string
): boolean {
  const target = resolveVendorHint(preferDifferentVendorFrom);
  const candMeta = inferModelVendor(candidateSlug);
  const candVendorId =
    candMeta.vendorId !== "other"
      ? candMeta.vendorId
      : candidateCapVendor
        ? resolveVendorHint(candidateCapVendor).vendorId
        : "other";

  if (target.vendorId !== "other" && candVendorId !== "other") {
    return candVendorId !== target.vendorId;
  }
  const candRaw = (candidateCapVendor ?? candMeta.canonicalSlug).trim().toLowerCase();
  return Boolean(candRaw && target.normalizedHint && candRaw !== target.normalizedHint);
}

export function calibrateComplexityWithRepoFacts(params: {
  baseComplexity: TaskComplexity;
  repoFacts: RepoFactSummary;
  hasExplicitHostComplexity: boolean;
}): { complexity: TaskComplexity; factSignals: string[] } {
  const { baseComplexity, repoFacts, hasExplicitHostComplexity } = params;
  const signals: string[] = [];
  const diffTotalLines = repoFacts.diffInsertions + repoFacts.diffDeletions;

  if (repoFacts.targetFileCount > 0 || repoFacts.targetLineCount > 0) {
    signals.push(`repo:${repoFacts.targetFileCount}f/${repoFacts.targetLineCount}L`);
  }
  if (repoFacts.diffSource !== "none" && (repoFacts.diffFilesChanged > 0 || diffTotalLines > 0)) {
    signals.push(
      `diff:${repoFacts.diffSource}(+${repoFacts.diffInsertions}/-${repoFacts.diffDeletions})`
    );
  }
  if (repoFacts.sensitivePaths.length > 0) {
    signals.push(`sensitive:${repoFacts.sensitivePaths[0]}`);
  }
  if (repoFacts.compositeUnsplit) {
    signals.push("composite_unsplit");
  }

  let floorIdx = 0; // low
  if (
    repoFacts.targetLineCount >= 3000 ||
    diffTotalLines >= 1500 ||
    (repoFacts.sensitivePaths.length >= 2 &&
      (repoFacts.targetLineCount >= 1200 || diffTotalLines >= 600))
  ) {
    floorIdx = 3; // extreme
  } else if (
    repoFacts.targetLineCount >= 1200 ||
    repoFacts.targetFileCount >= 6 ||
    repoFacts.topLevelModules.length >= 3 ||
    diffTotalLines >= 500 ||
    (repoFacts.sensitivePaths.length > 0 &&
      (repoFacts.targetLineCount >= 350 || diffTotalLines >= 120))
  ) {
    floorIdx = 2; // high
  } else if (
    repoFacts.targetLineCount >= 300 ||
    repoFacts.targetFileCount >= 3 ||
    diffTotalLines >= 100 ||
    repoFacts.sensitivePaths.length > 0
  ) {
    floorIdx = 1; // medium
  }

  const baseIdx = COMPLEXITY_ORDER.indexOf(baseComplexity);
  if (hasExplicitHostComplexity) {
    // Respect explicit host complexity except guarding sensitive paths against trivial 'low' tier.
    if (baseComplexity === "low" && repoFacts.sensitivePaths.length > 0 && floorIdx >= 1) {
      signals.push("floor:low->medium(sensitive)");
      return { complexity: "medium", factSignals: signals };
    }
    return { complexity: baseComplexity, factSignals: signals };
  }

  const calibratedIdx = Math.max(baseIdx, floorIdx);
  const calibrated = COMPLEXITY_ORDER[calibratedIdx] ?? baseComplexity;
  if (calibrated !== baseComplexity) {
    signals.push(`floor:${baseComplexity}->${calibrated}`);
  }
  return { complexity: calibrated, factSignals: signals };
}

const PERMISSION_RANK: Record<PermissionLevel, number> = {
  "read-only": 0,
  "workspace-write": 1,
  "workspace-exec": 2,
  "full-access": 3
};

function defaultPermissionForScenario(scenario: TaskScenario): PermissionLevel {
  switch (scenario) {
    case "review":
    case "research":
      return "read-only";
    case "testing":
      return "workspace-exec";
    case "coding":
    default:
      return "workspace-write";
  }
}

export { defaultPermissionForScenario };

interface HostJudgmentHints {
  taskScenario?: TaskScenario | undefined;
  taskComplexity?: PreviewRoutingRequest["taskComplexity"];
  decisionConfidence?: number | undefined;
  decisionSource?: string | undefined;
  decisionReason?: string | undefined;
}

/**
 * Shared classification resolver used by both live `routeAutoTask` and dry-run
 * `previewAutoRoute`. Preserves any partial or complete host-delegated judgment
 * (`taskScenario` and/or `taskComplexity`) and fills missing dimensions via rules.
 */
async function resolveTaskClassification(params: {
  config: SubmuxConfig;
  prompt: string;
  permission?: PermissionLevel | undefined;
  hostHints: HostJudgmentHints;
  dryRunOnly?: boolean;
  env?: NodeJS.ProcessEnv | undefined;
  fetchFn?: typeof fetch | undefined;
}): Promise<TaskClassificationResult> {
  const { config, prompt, permission, hostHints, dryRunOnly } = params;
  const hasHostJudgment =
    hostHints.taskScenario !== undefined || hostHints.taskComplexity !== undefined;

  if (hasHostJudgment) {
    const needsRulesFill =
      hostHints.taskScenario === undefined || hostHints.taskComplexity === undefined;
    const rulesFill = needsRulesFill ? classifyPromptByRules(prompt, permission) : undefined;
    const scenario = hostHints.taskScenario ?? rulesFill!.scenario;
    const complexity = hostHints.taskComplexity ?? rulesFill!.complexity;
    const sourceTag = hostHints.decisionSource?.trim() || "host-agent";
    const signals = [
      `caller:${sourceTag}`,
      ...(rulesFill ? rulesFill.signals.slice(0, 4) : [])
    ];
    return {
      scenario,
      complexity,
      confidence: hostHints.decisionConfidence ?? rulesFill?.confidence ?? 0.9,
      source: "auto_decision",
      signals,
      reason:
        hostHints.decisionReason?.trim() ||
        `Host-delegated (${sourceTag}): ${scenario}/${complexity}`,
      decisionMs: 0
    };
  }

  // Dry-run simulator is strictly read-only: never spawns external commands or sends outbound HTTP.
  if (dryRunOnly) {
    const rules = classifyPromptByRules(prompt, permission);
    const provider = config.routing.decisionProvider;
    if (provider.mode === "rules") {
      return rules;
    }
    const label =
      provider.mode === "skill" && provider.skillName ? `/${provider.skillName}` : provider.mode;
    return {
      ...rules,
      reason: `${rules.reason} (dry-run rules; live mode uses ${label})`
    };
  }

  return classifyTask(config.routing.decisionProvider, prompt, {
    ...(permission ? { requestedPermission: permission } : {}),
    ...(params.env ? { env: params.env } : {}),
    ...(params.fetchFn ? { fetchFn: params.fetchFn } : {})
  });
}

export interface RouteAutoTaskInput {
  config: SubmuxConfig;
  request: EnqueueRunRequest;
  catalog: CapabilityCatalog;
  getBackendProbe?: (backendId: string) => BackendProbeResult | undefined;
  getAllBackendProbes?: () => Record<string, BackendProbeResult>;
  telemetrySummary?: TelemetrySummary;
  telemetryRecords?: readonly TelemetryRecord[];
  inheritedProfileId?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  /** Optional precomputed classification (used by deterministic tests or replay). */
  classificationOverride?: TaskClassificationResult;
  /** Skip local filesystem/git repo-fact preflight (used when preview omits explicit cwd). */
  skipRepoFacts?: boolean;
}

interface ScoredCandidate {
  backend: string;
  model: string;
  reasoningEffort: string;
  rawScore: number;
  score: number;
  meetsCapabilityFloor: boolean;
  crossVendorBonus?: number;
  capabilityVendor?: string;
  reason: string;
}

export function isSmartDispatchRequest(
  config: SubmuxConfig,
  request: Pick<EnqueueRunRequest, "profile">,
  inheritedProfileId?: string
): boolean {
  if (inheritedProfileId !== undefined) return false;
  const wantsUnmatched = request.profile === undefined || request.profile === "auto";
  if (!wantsUnmatched) return false;
  return (
    config.routing.mode === "smart" ||
    (config.routing.mode === "rules" && config.routing.unmatchedPolicy === "smart")
  );
}

export async function routeAutoTask(input: RouteAutoTaskInput): Promise<ResolvedRunPolicy> {
  const { config, request, catalog, getBackendProbe, inheritedProfileId } = input;

  const isSmartDispatch = isSmartDispatchRequest(config, request, inheritedProfileId);

  if (!isSmartDispatch) {
    return resolveRunPolicy(config, request, {
      ...(getBackendProbe ? { getBackendProbe } : {}),
      ...(inheritedProfileId ? { inheritedProfileId } : {})
    });
  }

  if (!config.enabled) {
    throw new SubmuxError(
      "SUBMUX_DISABLED",
      "submux is currently disabled in configuration.",
      403
    );
  }

  const routingStartMs = Date.now();
  const routingCfg = config.routing;

  const rawClassification =
    input.classificationOverride ??
    (await resolveTaskClassification({
      config,
      prompt: request.prompt,
      permission: request.permission,
      hostHints: {
        taskScenario: request.taskScenario,
        taskComplexity: request.taskComplexity,
        decisionConfidence: request.decisionConfidence,
        decisionSource: request.decisionSource,
        decisionReason: request.decisionReason
      },
      env: input.env,
      fetchFn: input.fetchFn
    }));

  const repoFacts = input.skipRepoFacts
    ? undefined
    : await collectRepoFacts({
        cwd: request.cwd,
        prompt: request.prompt,
        scenario: rawClassification.scenario,
        ...(request.targetPaths ? { targetPaths: request.targetPaths } : {}),
        ...(request.writePaths ? { writePaths: request.writePaths } : {}),
        ...(request.diffBase ? { diffBase: request.diffBase } : {}),
        hasPlan: Boolean(request.plan || request.planId || request.planPatch)
      });

  const calibrated = repoFacts
    ? calibrateComplexityWithRepoFacts({
        baseComplexity: rawClassification.complexity,
        repoFacts,
        hasExplicitHostComplexity: request.taskComplexity !== undefined
      })
    : { complexity: rawClassification.complexity, factSignals: [] as string[] };

  const classification: TaskClassificationResult = {
    ...rawClassification,
    complexity: calibrated.complexity,
    signals: [...rawClassification.signals, ...calibrated.factSignals]
  };

  // Smart routing is strictly decoupled from static routing rules: enforce least-privilege
  // scenario permissions clamped by request permission, global ceiling, and adapter capability.
  const scenarioPermission = defaultPermissionForScenario(classification.scenario);
  const launchPermission = request.permission ?? DEFAULT_LAUNCH_PERMISSION;
  const maxAllowedPermRank = Math.min(
    PERMISSION_RANK[launchPermission],
    PERMISSION_RANK[scenarioPermission],
    PERMISSION_RANK[config.defaults.permissionCeiling]
  );

  const lookupOverride = (slug: string) => {
    if (routingCfg.modelOverrides[slug]) return routingCfg.modelOverrides[slug];
    const keys = buildModelLookupCandidates(slug);
    return Object.entries(routingCfg.modelOverrides).find(([k]) =>
      keys.includes(k.toLowerCase())
    )?.[1];
  };

  // Collect eligible backends & candidates through the 3-layer Candidate Pool Governance engine
  // (Agent switch × Provider Top-N × Effort Pareto Pruning).
  const allProbesRecord = input.getAllBackendProbes?.();
  const pinned = config.defaults.allowCallerOverride ? request.model : undefined;
  const matchesPin = (backend: string, model: string) =>
    model === pinned || (backend === "opencode" && !!pinned?.startsWith(model + "#"));
  // An explicit selection may name a model outside the automatic ranking.
  // Keep manual exclusions, disabled agents and permission limits in force.
  const includeCandidate = (candidate: EvaluatedModelCandidate) =>
    candidate.eligible || (matchesPin(candidate.backend, candidate.slug) &&
      ["excluded_unverified", "excluded_not_top_n", "excluded_superseded_gen"].includes(candidate.status));
  const candidateModelSpecs: Array<{
    backend: string;
    slug: string;
    efforts: string[];
    probe?: BackendProbeResult;
  }> = [];

  if (allProbesRecord) {
    const allProbes = Object.values(allProbesRecord);
    const readyProbes = allProbes.filter((p) => p.available && p.models.length > 0);
    if (readyProbes.length === 0) {
      const unauth = allProbes
        .filter((p) => p.status === "unauthenticated")
        .map((p) => (p.authHint ? `${p.backend} (${p.authHint})` : p.backend));
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        unauth.length > 0
          ? `No authenticated Agent CLI backend is ready. Sign in first: ${unauth.join(", ")}.`
          : "No Agent CLI backend is currently available.",
        503
      );
    }

    const disabledSet = new Set(routingCfg.disabledBackends.map((b) => b.toLowerCase()));
    const enabledReadyProbes = readyProbes.filter(
      (p) => !disabledSet.has(p.backend.toLowerCase())
    );
    if (enabledReadyProbes.length === 0) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        "All ready Agent CLI backends are currently disabled for Smart Routing. Enable at least one Agent in the Agents tab.",
        503
      );
    }

    const permissionEligible = enabledReadyProbes.filter((p) =>
      p.supportedPermissions.some((perm) => PERMISSION_RANK[perm] <= maxAllowedPermRank)
    );
    if (permissionEligible.length === 0) {
      throw new SubmuxError(
        "PERMISSION_DENIED",
        `No enabled Agent CLI backend supports permission at or below '${PERMISSION_LEVELS[maxAllowedPermRank] ?? "read-only"}'.`,
        403
      );
    }

    const pool = buildSmartCandidatePool({
      backends: allProbesRecord,
      routing: routingCfg,
      defaultEffort: config.defaults.reasoningEffort,
      resolveCapability: (slug) => catalog.resolveModel(slug, routingCfg.modelOverrides),
      lookupOverride,
      maxAllowedPermRank
    });

    for (const cand of pool.candidates.filter(includeCandidate)) {
      const probe = allProbesRecord[cand.backend];
      candidateModelSpecs.push({
        backend: cand.backend,
        slug: cand.slug,
        efforts: cand.activeEfforts,
        ...(probe ? { probe } : {})
      });
    }
  } else if (getBackendProbe) {
    const defaultBackend = config.defaults.backend;
    const probe = getBackendProbe(defaultBackend);
    if (!probe || !probe.available) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probe?.error
          ? `Backend '${defaultBackend}' is unavailable: ${probe.error}`
          : `Backend '${defaultBackend}' is unavailable.`,
        503,
        { backend: defaultBackend }
      );
    }
    if (probe.models.length === 0) {
      throw new SubmuxError(
        "INVALID_MODEL",
        `Backend '${defaultBackend}' reported an empty model catalog; refresh backend probe first.`,
        400,
        { backend: defaultBackend }
      );
    }
    const singleBackendRecord: Record<string, BackendProbeResult> = {
      [defaultBackend]: { ...probe, backend: defaultBackend }
    };
    const pool = buildSmartCandidatePool({
      backends: singleBackendRecord,
      routing: { ...routingCfg, disabledBackends: [] },
      defaultEffort: config.defaults.reasoningEffort,
      resolveCapability: (slug) => catalog.resolveModel(slug, routingCfg.modelOverrides),
      lookupOverride,
      maxAllowedPermRank
    });
    for (const cand of pool.candidates.filter(includeCandidate)) {
      candidateModelSpecs.push({
        backend: defaultBackend,
        slug: cand.slug,
        efforts: cand.activeEfforts,
        probe
      });
    }
  } else {
    // Fallback strictly when unit tests omit both getAllBackendProbes and getBackendProbe.
    const defaultBackend = config.defaults.backend;
    const seen = new Map<string, Set<string>>();
    const add = (slug: string, effort: string): void => {
      const cap = catalog.resolveModel(slug, routingCfg.modelOverrides);
      if (cap.disabledForAuto) return;
      const set = seen.get(slug) ?? new Set<string>();
      set.add(effort);
      seen.set(slug, set);
    };
    add(config.defaults.model, config.defaults.reasoningEffort);
    for (const p of config.profiles) {
      if (p.enabled && p.backend === defaultBackend) {
        add(p.model, p.reasoningEffort);
      }
    }
    for (const [slug, efforts] of seen.entries()) {
      candidateModelSpecs.push({ backend: defaultBackend, slug, efforts: Array.from(efforts) });
    }
  }

  if (candidateModelSpecs.length === 0) {
    throw new SubmuxError(
      "INVALID_MODEL",
      "No eligible models available for auto routing across ready backends.",
      400
    );
  }

  const empiricalIndex = routingCfg.enableEmpiricalCalibration
    ? buildEmpiricalIndex(input.telemetrySummary, input.telemetryRecords, {
        scenario: classification.scenario,
        complexity: classification.complexity,
        minSamples: routingCfg.empiricalMinSamples
      })
    : new Map<string, EmpiricalLookup>();

  const scored: ScoredCandidate[] = [];
  for (const spec of candidateModelSpecs) {
    const cap = catalog.resolveModel(spec.slug, routingCfg.modelOverrides);

    for (const effort of spec.efforts) {
      const breakdown = scoreCandidateCombination({
        backend: spec.backend,
        capability: cap,
        effort,
        scenario: classification.scenario,
        complexity: classification.complexity,
        strategy: routingCfg.strategy,
        hostRole: routingCfg.hostRole,
        enableEmpiricalCalibration: routingCfg.enableEmpiricalCalibration,
        empiricalMinSamples: routingCfg.empiricalMinSamples,
        empiricalLookup: empiricalIndex.get(`${spec.backend}\0${spec.slug}\0${effort}`)
      });

      scored.push({
        backend: spec.backend,
        model: breakdown.model,
        reasoningEffort: breakdown.reasoningEffort,
        rawScore: breakdown.score,
        score: breakdown.score,
        meetsCapabilityFloor: breakdown.meetsCapabilityFloor,
        ...(cap.vendor ? { capabilityVendor: cap.vendor } : {}),
        reason: breakdown.reason
      });
    }
  }

  const preferDifferentVendorFrom = request.preferDifferentVendorFrom?.trim();
  if (classification.scenario === "review" && preferDifferentVendorFrom && scored.length > 0) {
    let topRawScore = -Infinity;
    for (const cand of scored) {
      if (cand.rawScore > topRawScore) {
        topRawScore = cand.rawScore;
      }
    }
    for (const cand of scored) {
      const withinNarrowGap = topRawScore - cand.rawScore <= CROSS_VENDOR_MAX_SCORE_GAP + 1e-9;
      if (
        cand.meetsCapabilityFloor &&
        withinNarrowGap &&
        isCandidateDifferentVendor(cand.model, cand.capabilityVendor, preferDifferentVendorFrom)
      ) {
        cand.crossVendorBonus = CROSS_VENDOR_REVIEW_BONUS;
        cand.score = Number((cand.rawScore + CROSS_VENDOR_REVIEW_BONUS).toFixed(4));
        cand.reason = `${cand.reason} xvendor=+${CROSS_VENDOR_REVIEW_BONUS.toFixed(3)}`;
      }
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.backend === config.defaults.backend) -
        Number(a.backend === config.defaults.backend) ||
      a.backend.localeCompare(b.backend) ||
      a.model.localeCompare(b.model) ||
      getReasoningEffortRank(a.reasoningEffort) - getReasoningEffortRank(b.reasoningEffort)
  );

  // If an explicit model is allowed, choose among providers that actually carry it.
  // An explicit variant on OpenCode uses the base entry for scoring.
  const matching = pinned ? scored.filter(c => matchesPin(c.backend, c.model)) : scored;
  if (pinned && !matching.length && (allProbesRecord || getBackendProbe)) {
    throw new SubmuxError("INVALID_MODEL", `No eligible backend offers '${pinned}'.`, 400, { model: pinned });
  }
  const winner = (pinned && request.reasoningEffort
    ? matching.find(c => c.reasoningEffort === request.reasoningEffort) : undefined)
    ?? matching[0] ?? scored[0]!;
  const backend = winner.backend;
  const probe = allProbesRecord?.[backend] ?? getBackendProbe?.(backend);
  let selectedModel = winner.model;
  let selectedEffort = winner.reasoningEffort;

  const callerOverrodeModel = request.model !== undefined && request.model !== scored[0]!.model;
  const callerOverrodeEffort =
    request.reasoningEffort !== undefined && request.reasoningEffort !== scored[0]!.reasoningEffort;

  if (!config.defaults.allowCallerOverride) {
    if (callerOverrodeModel) {
      throw new SubmuxError(
        "CALLER_OVERRIDE_DISABLED",
        `Caller model override ('${request.model}') is disallowed when allowCallerOverride is false.`,
        403,
        { requestedModel: request.model, selectedModel }
      );
    }
    if (callerOverrodeEffort) {
      throw new SubmuxError(
        "CALLER_OVERRIDE_DISABLED",
        `Caller reasoningEffort override ('${request.reasoningEffort}') is disallowed when allowCallerOverride is false.`,
        403,
        { requestedReasoningEffort: request.reasoningEffort, selectedEffort }
      );
    }
  } else {
    if (request.model !== undefined) selectedModel = request.model;
    if (request.reasoningEffort !== undefined) selectedEffort = request.reasoningEffort;
  }

  // Re-validate final (model, effort) against live probe (Invariant 6).
  if (probe && probe.models.length > 0) {
    const modelInfo = findProbedModel(probe, selectedModel);
    if (!modelInfo) {
      throw new SubmuxError(
        "INVALID_MODEL",
        `Model '${selectedModel}' is not supported by backend '${backend}'.`,
        400,
        { backend, model: selectedModel }
      );
    }
    if (backend === "opencode" && selectedModel.includes("#") && !request.reasoningEffort) {
      selectedEffort = selectedModel.split("#")[1]!;
    }
    if (
      modelInfo.supportedReasoningEfforts.length > 0 &&
      !modelInfo.supportedReasoningEfforts.includes(selectedEffort)
    ) {
      throw new SubmuxError(
        "INVALID_REASONING_EFFORT",
        `Reasoning effort '${selectedEffort}' is not supported by model '${selectedModel}'. Available: ${modelInfo.supportedReasoningEfforts.join(", ")}.`,
        400,
        { backend, model: selectedModel, reasoningEffort: selectedEffort, supportedReasoningEfforts: modelInfo.supportedReasoningEfforts }
      );
    }
  }

  const supportedPermissions: readonly PermissionLevel[] = probe
    ? probe.supportedPermissions
    : PERMISSION_LEVELS;

  const permission = clampPermission({
    ...(request.permission !== undefined ? { requested: request.permission } : {}),
    profilePermission: scenarioPermission,
    permissionCeiling: config.defaults.permissionCeiling,
    supportedPermissions
  });

  let permissionClampedFrom: PermissionLevel | undefined;
  if (request.permission !== undefined && request.permission !== permission) {
    permissionClampedFrom = request.permission;
  } else if (
    request.permission === undefined &&
    PERMISSION_RANK[scenarioPermission] > PERMISSION_RANK[permission]
  ) {
    permissionClampedFrom = scenarioPermission;
  } else if (
    request.permission === undefined &&
    PERMISSION_RANK[DEFAULT_LAUNCH_PERMISSION] < PERMISSION_RANK[scenarioPermission]
  ) {
    permissionClampedFrom = scenarioPermission;
  }

  // Keep top-4 distinct candidates (preferring distinct models so comparison is rich and readable).
  const topCandidates: RoutingDecisionCandidate[] = [];
  const seenCandidateKeys = new Set<string>();

  const pushCandidate = (cand: ScoredCandidate, selected: boolean): void => {
    const key = `${cand.backend}\0${cand.model}\0${cand.reasoningEffort}`;
    if (seenCandidateKeys.has(key)) return;
    seenCandidateKeys.add(key);
    topCandidates.push({
      backend: cand.backend,
      model: cand.model,
      reasoningEffort: cand.reasoningEffort,
      score: cand.score,
      meetsCapabilityFloor: cand.meetsCapabilityFloor,
      ...(cand.crossVendorBonus !== undefined ? { crossVendorBonus: cand.crossVendorBonus } : {}),
      selected,
      reason: cand.reason
    });
  };

  if (callerOverrodeModel || callerOverrodeEffort) {
    topCandidates.push({
      backend,
      model: selectedModel,
      reasoningEffort: selectedEffort,
      selected: true,
      reason: "caller_override"
    });
    seenCandidateKeys.add(`${backend}\0${selectedModel}\0${selectedEffort}`);
  } else {
    pushCandidate(winner, true);
  }

  const representedModels = new Set<string>([`${backend}\0${selectedModel}`]);
  for (const cand of scored) {
    if (topCandidates.length >= 4) break;
    const modelKey = `${cand.backend}\0${cand.model}`;
    if (!representedModels.has(modelKey)) {
      representedModels.add(modelKey);
      pushCandidate(cand, false);
    }
  }
  for (const cand of scored) {
    if (topCandidates.length >= 4) break;
    pushCandidate(cand, false);
  }

  const totalDecisionMs = Math.max(classification.decisionMs, Date.now() - routingStartMs);
  const isUnmatchedSmartFallback = config.routing.mode === "rules";
  const crossVendorApplied =
    classification.scenario === "review" && preferDifferentVendorFrom
      ? Boolean(winner.crossVendorBonus && winner.crossVendorBonus > 0)
      : undefined;

  const reasonParts = [
    `${isUnmatchedSmartFallback ? "Smart fallback" : "Smart"}(${routingCfg.strategy}): ${classification.scenario}/${classification.complexity}`,
    `selected ${backend}/${selectedModel} (${selectedEffort}, score=${winner.score.toFixed(2)})`,
    classification.reason
  ];
  if (calibrated.factSignals.length > 0) {
    reasonParts.push(`facts[${calibrated.factSignals.join(", ")}]`);
  }
  if (crossVendorApplied) {
    reasonParts.push(`cross-vendor(!=${preferDifferentVendorFrom}, +${CROSS_VENDOR_REVIEW_BONUS})`);
  }
  if (permissionClampedFrom) {
    reasonParts.push(`permission clamped ${permissionClampedFrom} -> ${permission}`);
  }
  const effectiveFallbackReason =
    classification.fallbackReason ??
    (isUnmatchedSmartFallback ? "unmatched_rule_smart_fallback" : undefined);

  const decision: RoutingDecision = {
    triggerMode: config.triggerMode,
    routingMode: config.routing.mode,
    source: classification.source,
    decisionMs: totalDecisionMs,
    scenario: classification.scenario,
    complexity: classification.complexity,
    confidence: classification.confidence,
    callerOverrodeModel,
    callerOverrodeEffort,
    ...(permissionClampedFrom ? { permissionClampedFrom } : {}),
    permissionClampedTo: permission,
    ...(preferDifferentVendorFrom ? { preferDifferentVendorFrom } : {}),
    ...(crossVendorApplied !== undefined ? { crossVendorApplied } : {}),
    ...(repoFacts && repoFacts.status !== "unavailable" ? { repoFacts } : {}),
    ...(effectiveFallbackReason ? { fallbackReason: effectiveFallbackReason } : {}),
    reason: reasonParts.join(" · ").slice(0, 500),
    candidates: topCandidates
  };

  return {
    backend,
    model: selectedModel,
    reasoningEffort: selectedEffort,
    permission,
    decision
  };
}

/**
 * Dry-run simulator for Smart Auto Routing (zero execution, zero queue mutation).
 * Evaluates a user-provided prompt using the live config, decision provider,
 * benchmark priors, hostRole, and local telemetry calibration.
 */
export async function previewAutoRoute(input: {
  config: SubmuxConfig;
  request: PreviewRoutingRequest;
  catalog: CapabilityCatalog;
  getBackendProbe?: (backendId: string) => BackendProbeResult | undefined;
  getAllBackendProbes?: () => Record<string, BackendProbeResult>;
  telemetrySummary?: TelemetrySummary;
  telemetryRecords?: readonly TelemetryRecord[];
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}): Promise<RoutingPreviewResult> {
  const { config, request, catalog, getBackendProbe, getAllBackendProbes } = input;
  const simConfig: SubmuxConfig = {
    ...config,
    enabled: true,
    routing: {
      ...config.routing,
      mode: "smart"
    }
  };

  const classification = await resolveTaskClassification({
    config: simConfig,
    prompt: request.prompt,
    permission: request.permission,
    hostHints: {
      taskScenario: request.taskScenario,
      taskComplexity: request.taskComplexity,
      decisionConfidence: request.decisionConfidence,
      decisionSource: request.decisionSource,
      decisionReason: request.decisionReason
    },
    dryRunOnly: true,
    env: input.env,
    fetchFn: input.fetchFn
  });

  const explicitPreviewCwd = request.cwd?.trim();
  const resolved = await routeAutoTask({
    config: simConfig,
    request: {
      prompt: request.prompt,
      cwd: explicitPreviewCwd || process.cwd(),
      profile: "auto",
      ...(request.permission ? { permission: request.permission } : {}),
      ...(request.taskComplexity ? { taskComplexity: request.taskComplexity } : {}),
      ...(request.targetPaths ? { targetPaths: request.targetPaths } : {}),
      ...(request.writePaths ? { writePaths: request.writePaths } : {}),
      ...(request.diffBase ? { diffBase: request.diffBase } : {}),
      ...(request.preferDifferentVendorFrom
        ? { preferDifferentVendorFrom: request.preferDifferentVendorFrom }
        : {})
    },
    catalog,
    ...(getBackendProbe ? { getBackendProbe } : {}),
    ...(getAllBackendProbes ? { getAllBackendProbes } : {}),
    ...(input.telemetrySummary ? { telemetrySummary: input.telemetrySummary } : {}),
    ...(input.telemetryRecords ? { telemetryRecords: input.telemetryRecords } : {}),
    classificationOverride: classification,
    skipRepoFacts: !explicitPreviewCwd
  });

  const mergedSignals = resolved.decision.repoFacts
    ? [
        ...classification.signals,
        ...(resolved.decision.complexity && resolved.decision.complexity !== classification.complexity
          ? [`floor:${classification.complexity}->${resolved.decision.complexity}`]
          : [])
      ]
    : classification.signals;

  return {
    classification: {
      scenario: classification.scenario,
      complexity: (resolved.decision.complexity as TaskComplexity | undefined) ?? classification.complexity,
      confidence: classification.confidence,
      source: classification.source,
      signals: mergedSignals,
      reason: classification.reason,
      decisionMs: classification.decisionMs,
      ...(classification.fallbackReason ? { fallbackReason: classification.fallbackReason } : {})
    },
    selected: {
      backend: resolved.backend,
      ...(resolved.profileId ? { profileId: resolved.profileId } : {}),
      model: resolved.model,
      reasoningEffort: resolved.reasoningEffort,
      permission: resolved.permission
    },
    hostRole: config.routing.hostRole,
    decision: resolved.decision
  };
}
