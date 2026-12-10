import type { CapabilityCatalog } from "./capability-catalog.js";
import { classifyTask, type TaskClassificationResult } from "./decision-engine.js";
import { clampPermission, resolveRunPolicy, type ResolvedRunPolicy } from "./policy.js";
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
  type RoutingDecision,
  type RoutingDecisionCandidate,
  type SubmuxConfig,
  type TaskScenario,
  type TelemetryRecord,
  type TelemetrySummary
} from "../shared/types.js";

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

export interface RouteAutoTaskInput {
  config: SubmuxConfig;
  request: EnqueueRunRequest;
  catalog: CapabilityCatalog;
  getBackendProbe?: (backendId: string) => BackendProbeResult | undefined;
  telemetrySummary?: TelemetrySummary;
  telemetryRecords?: readonly TelemetryRecord[];
  inheritedProfileId?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  /** Optional precomputed classification (used by deterministic tests or replay). */
  classificationOverride?: TaskClassificationResult;
}

interface ScoredCandidate {
  backend: string;
  model: string;
  reasoningEffort: string;
  score: number;
  reason: string;
}

export async function routeAutoTask(input: RouteAutoTaskInput): Promise<ResolvedRunPolicy> {
  const { config, request, catalog, getBackendProbe, inheritedProfileId } = input;

  const isAutoDispatch =
    config.triggerMode === "auto" &&
    inheritedProfileId === undefined &&
    (request.profile === undefined || request.profile === "auto");

  if (!isAutoDispatch) {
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
  const classification =
    input.classificationOverride ??
    (await classifyTask(routingCfg.decisionProvider, request.prompt, {
      ...(request.permission ? { requestedPermission: request.permission } : {}),
      ...(input.env ? { env: input.env } : {}),
      ...(input.fetchFn ? { fetchFn: input.fetchFn } : {})
    }));

  const backend = config.defaults.backend;
  const probe = getBackendProbe?.(backend);
  if (getBackendProbe && (!probe || !probe.available)) {
    throw new SubmuxError(
      "BACKEND_UNAVAILABLE",
      probe?.error
        ? `Backend '${backend}' is unavailable: ${probe.error}`
        : `Backend '${backend}' is unavailable.`,
      503,
      { backend }
    );
  }

  // Build candidate pool strictly from available probed models (Invariant 6: zero unprobed/unavailable models).
  const candidateModelSpecs: Array<{ slug: string; efforts: string[] }> = [];
  if (probe && probe.models.length > 0) {
    for (const m of probe.models) {
      const cap = catalog.resolveModel(m.slug, routingCfg.modelOverrides);
      if (cap.disabledForAuto) continue;
      const efforts =
        m.supportedReasoningEfforts.length > 0
          ? m.supportedReasoningEfforts
          : [config.defaults.reasoningEffort];
      candidateModelSpecs.push({ slug: m.slug, efforts });
    }
  } else {
    // Fallback when unit tests omit getBackendProbe: evaluate models declared in enabled profiles + defaults.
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
      if (p.enabled && p.backend === backend) {
        add(p.model, p.reasoningEffort);
      }
    }
    for (const [slug, efforts] of seen.entries()) {
      candidateModelSpecs.push({ slug, efforts: Array.from(efforts) });
    }
  }

  if (candidateModelSpecs.length === 0) {
    throw new SubmuxError(
      "INVALID_MODEL",
      `No eligible models available for auto routing on backend '${backend}'.`,
      400,
      { backend }
    );
  }

  const empiricalIndex = routingCfg.enableEmpiricalCalibration
    ? buildEmpiricalIndex(input.telemetrySummary, input.telemetryRecords)
    : new Map<string, EmpiricalLookup>();

  const scored: ScoredCandidate[] = [];
  for (const spec of candidateModelSpecs) {
    const cap = catalog.resolveModel(spec.slug, routingCfg.modelOverrides);

    for (const effort of spec.efforts) {
      const breakdown = scoreCandidateCombination({
        backend,
        capability: cap,
        effort,
        scenario: classification.scenario,
        complexity: classification.complexity,
        strategy: routingCfg.strategy,
        enableEmpiricalCalibration: routingCfg.enableEmpiricalCalibration,
        empiricalMinSamples: routingCfg.empiricalMinSamples,
        empiricalLookup: empiricalIndex.get(`${backend}\0${spec.slug}\0${effort}`)
      });

      scored.push({
        backend,
        model: breakdown.model,
        reasoningEffort: breakdown.reasoningEffort,
        score: breakdown.score,
        reason: breakdown.reason
      });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.model.localeCompare(b.model) ||
      getReasoningEffortRank(a.reasoningEffort) - getReasoningEffortRank(b.reasoningEffort)
  );

  const winner = scored[0]!;
  let selectedModel = winner.model;
  let selectedEffort = winner.reasoningEffort;

  const callerOverrodeModel = request.model !== undefined && request.model !== selectedModel;
  const callerOverrodeEffort =
    request.reasoningEffort !== undefined && request.reasoningEffort !== selectedEffort;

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
    const modelInfo = probe.models.find((m) => m.slug === selectedModel);
    if (!modelInfo) {
      throw new SubmuxError(
        "INVALID_MODEL",
        `Model '${selectedModel}' is not supported by backend '${backend}'.`,
        400,
        { backend, model: selectedModel }
      );
    }
    if (
      modelInfo.supportedReasoningEfforts.length > 0 &&
      !modelInfo.supportedReasoningEfforts.includes(selectedEffort)
    ) {
      throw new SubmuxError(
        "INVALID_REASONING_EFFORT",
        `Reasoning effort '${selectedEffort}' is not supported by model '${selectedModel}'.`,
        400,
        { backend, model: selectedModel, reasoningEffort: selectedEffort }
      );
    }
  }

  // Match an enabled built-in/custom profile if one shares the classified scenario ID.
  const matchedProfile = config.profiles.find(
    (p) => p.enabled && p.id === classification.scenario
  );
  const scenarioPermission = matchedProfile
    ? matchedProfile.permission
    : defaultPermissionForScenario(classification.scenario);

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
    const key = `${cand.model}\0${cand.reasoningEffort}`;
    if (seenCandidateKeys.has(key)) return;
    seenCandidateKeys.add(key);
    topCandidates.push({
      ...(matchedProfile ? { profileId: matchedProfile.id } : {}),
      backend: cand.backend,
      model: cand.model,
      reasoningEffort: cand.reasoningEffort,
      score: cand.score,
      selected,
      reason: cand.reason
    });
  };

  if (callerOverrodeModel || callerOverrodeEffort) {
    topCandidates.push({
      ...(matchedProfile ? { profileId: matchedProfile.id } : {}),
      backend,
      model: selectedModel,
      reasoningEffort: selectedEffort,
      selected: true,
      reason: "caller_override"
    });
    seenCandidateKeys.add(`${selectedModel}\0${selectedEffort}`);
  } else {
    pushCandidate(winner, true);
  }

  const representedModels = new Set<string>([selectedModel]);
  for (const cand of scored) {
    if (topCandidates.length >= 4) break;
    if (!representedModels.has(cand.model)) {
      representedModels.add(cand.model);
      pushCandidate(cand, false);
    }
  }
  for (const cand of scored) {
    if (topCandidates.length >= 4) break;
    pushCandidate(cand, false);
  }

  const totalDecisionMs = Math.max(classification.decisionMs, Date.now() - routingStartMs);
  const reasonParts = [
    `Auto(${routingCfg.strategy}): ${classification.scenario}/${classification.complexity}`,
    `selected ${selectedModel} (${selectedEffort}, score=${winner.score.toFixed(2)})`,
    classification.reason
  ];
  if (permissionClampedFrom) {
    reasonParts.push(`permission clamped ${permissionClampedFrom} -> ${permission}`);
  }

  const decision: RoutingDecision = {
    triggerMode: config.triggerMode,
    source: classification.source,
    decisionMs: totalDecisionMs,
    scenario: classification.scenario,
    complexity: classification.complexity,
    confidence: classification.confidence,
    callerOverrodeModel,
    callerOverrodeEffort,
    ...(permissionClampedFrom ? { permissionClampedFrom } : {}),
    permissionClampedTo: permission,
    ...(classification.fallbackReason ? { fallbackReason: classification.fallbackReason } : {}),
    reason: reasonParts.join(" · ").slice(0, 500),
    candidates: topCandidates
  };

  return {
    ...(matchedProfile ? { profileId: matchedProfile.id } : {}),
    backend,
    model: selectedModel,
    reasoningEffort: selectedEffort,
    permission,
    decision
  };
}
