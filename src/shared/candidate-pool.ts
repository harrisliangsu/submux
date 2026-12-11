import type {
  AutoRoutingStrategy,
  BackendProbeResult,
  CapabilityCatalogSnapshot,
  ModelCapabilityEntry,
  ModelCapabilityOverride,
  PermissionLevel,
  RoutingConfig
} from "./types.js";
import { getReasoningEffortRank } from "./routing-score.js";

export type ModelVendorId =
  | "openai"
  | "anthropic"
  | "google"
  | "xai"
  | "moonshot"
  | "zhipu"
  | "qwen"
  | "deepseek"
  | "minimax"
  | "other";

export interface ModelVendorMeta {
  vendorId: ModelVendorId;
  vendorLabel: string;
  canonicalSlug: string;
  generation: number;
}

export type EffortPruneReason =
  | "manual_disabled"
  | "extreme_minimal"
  | "extreme_ultra"
  | "lightweight_cap"
  | "non_deep_max"
  | "pareto_dominated"
  | "diminishing_roi";

export interface EffortEvaluation {
  effort: string;
  enabled: boolean;
  source: "manual" | "default";
  pruneReason?: EffortPruneReason;
  costUsd?: number;
  wallTimeSec?: number;
}

export type CandidateEligibilityStatus =
  | "selected_top_n"
  | "pinned_on"
  | "fallback_only_available"
  | "excluded_agent_off"
  | "excluded_permission"
  | "excluded_manual_off"
  | "excluded_unverified"
  | "excluded_superseded_gen"
  | "excluded_not_top_n";

export interface EvaluatedModelCandidate {
  backend: string;
  slug: string;
  canonicalSlug: string;
  vendorId: ModelVendorId;
  vendorLabel: string;
  generation: number;
  vendorRank?: number;
  eligible: boolean;
  status: CandidateEligibilityStatus;
  capability: ModelCapabilityEntry;
  activeEfforts: string[];
  effortEvaluations: EffortEvaluation[];
}

export interface SmartCandidatePoolResult {
  candidates: EvaluatedModelCandidate[];
  eligibleCandidates: EvaluatedModelCandidate[];
  summary: {
    totalReadyAgents: number;
    activeAgents: number;
    totalProbedModels: number;
    activeUniqueModels: number;
    activeModelBindings: number;
    filteredModelBindings: number;
    totalRawCombinations: number;
    activeCombinations: number;
  };
}

const VENDOR_LABELS: Record<ModelVendorId, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  xai: "xAI / Grok",
  moonshot: "Kimi / Moonshot",
  zhipu: "Zhipu GLM",
  qwen: "Qwen",
  deepseek: "DeepSeek",
  minimax: "MiniMax",
  other: "Other"
};

export function stripModelProviderPrefix(rawSlug: string): string {
  const trimmed = rawSlug.trim();
  const slashIdx = trimmed.lastIndexOf("/");
  const base = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  return base.replace(/[:#][^/:]+$/, "").trim();
}

function parseLeadingVersion(text: string, regex: RegExp, fallback: number): number {
  const m = regex.exec(text);
  if (!m?.[1]) return fallback;
  const normalized = m[1].replace(/-/g, ".");
  const parts = normalized.split(".");
  const major = Number.parseInt(parts[0] ?? "0", 10);
  const minor = parts[1] !== undefined ? Number.parseInt(parts[1], 10) : 0;
  if (!Number.isFinite(major)) return fallback;
  return Number((major + (Number.isFinite(minor) ? minor / 10 : 0)).toFixed(2));
}

export function inferModelVendor(rawSlug: string): ModelVendorMeta {
  const trimmed = rawSlug.trim();
  const slashIdx = trimmed.lastIndexOf("/");
  const prefix = slashIdx >= 0 ? trimmed.slice(0, slashIdx).toLowerCase() : "";
  const bare = stripModelProviderPrefix(trimmed);
  const lower = bare
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const cleanCanonical = lower.replace(/-(free|preview|latest)$/i, "");

  if (
    /^(gpt-|o1\b|o3\b|o4\b|codex-)/.test(lower) ||
    prefix.includes("openai") ||
    prefix.includes("codex")
  ) {
    let gen = 6.0;
    if (lower.startsWith("gpt-")) {
      gen = parseLeadingVersion(lower, /^gpt-(\d+(?:[.-]\d+)?)/, 6.0);
    } else if (/^o4\b/.test(lower)) {
      gen = 6.0;
    } else if (/^o3\b/.test(lower)) {
      gen = 5.9;
    } else if (/^o1\b/.test(lower)) {
      gen = 5.2;
    }
    return {
      vendorId: "openai",
      vendorLabel: VENDOR_LABELS.openai,
      canonicalSlug: cleanCanonical,
      generation: gen
    };
  }

  if (lower.startsWith("claude-") || prefix.includes("anthropic")) {
    const gen = parseLeadingVersion(
      lower,
      /claude-(?:opus|sonnet|haiku|fable)-(\d+(?:[.-]\d+)?)|claude-(\d+(?:[.-]\d+)?)/,
      4.5
    );
    return {
      vendorId: "anthropic",
      vendorLabel: VENDOR_LABELS.anthropic,
      canonicalSlug: cleanCanonical,
      generation: gen
    };
  }

  if (lower.startsWith("gemini-") || prefix.includes("google")) {
    const gen = parseLeadingVersion(lower, /^gemini-(\d+(?:[.-]\d+)?)/, 3.5);
    return {
      vendorId: "google",
      vendorLabel: VENDOR_LABELS.google,
      canonicalSlug: cleanCanonical,
      generation: gen
    };
  }

  if (lower.startsWith("grok-") || prefix.includes("xai") || prefix.includes("grok")) {
    const gen = parseLeadingVersion(lower, /^grok-(\d+(?:[.-]\d+)?)/, 4.5);
    return {
      vendorId: "xai",
      vendorLabel: VENDOR_LABELS.xai,
      canonicalSlug: cleanCanonical,
      generation: gen
    };
  }

  if (
    lower.startsWith("kimi-") ||
    /^k\d/.test(lower) ||
    prefix.includes("kimi") ||
    prefix.includes("moonshot")
  ) {
    const canonical = /^k\d/.test(cleanCanonical) ? `kimi-${cleanCanonical}` : cleanCanonical;
    const gen = parseLeadingVersion(canonical, /kimi-k(\d+(?:[.-]\d+)?)/, 3.0);
    return {
      vendorId: "moonshot",
      vendorLabel: VENDOR_LABELS.moonshot,
      canonicalSlug: canonical,
      generation: gen
    };
  }

  if (lower.startsWith("glm-") || prefix.includes("zhipu")) {
    const canonical = cleanCanonical.startsWith("glm-") ? cleanCanonical : `glm-${cleanCanonical}`;
    const gen = parseLeadingVersion(canonical, /^glm-(\d+(?:[.-]\d+)?)/, 5.0);
    return {
      vendorId: "zhipu",
      vendorLabel: VENDOR_LABELS.zhipu,
      canonicalSlug: canonical,
      generation: gen
    };
  }

  if (lower.startsWith("qwen") || prefix.includes("qwen") || prefix.includes("dashscope")) {
    const gen = parseLeadingVersion(lower, /^qwen-?(\d+(?:[.-]\d+)?)/, 3.5);
    return {
      vendorId: "qwen",
      vendorLabel: VENDOR_LABELS.qwen,
      canonicalSlug: cleanCanonical,
      generation: gen
    };
  }

  if (lower.startsWith("deepseek") || prefix.includes("deepseek")) {
    const gen = lower.includes("r1")
      ? 4.0
      : parseLeadingVersion(lower, /deepseek-v?(\d+(?:[.-]\d+)?)/, 4.0);
    return {
      vendorId: "deepseek",
      vendorLabel: VENDOR_LABELS.deepseek,
      canonicalSlug: cleanCanonical,
      generation: gen
    };
  }

  if (lower.startsWith("minimax") || prefix.includes("minimax")) {
    const gen = parseLeadingVersion(lower, /minimax-m?(\d+(?:[.-]\d+)?)/, 4.0);
    return {
      vendorId: "minimax",
      vendorLabel: VENDOR_LABELS.minimax,
      canonicalSlug: cleanCanonical,
      generation: gen
    };
  }

  return {
    vendorId: "other",
    vendorLabel: VENDOR_LABELS.other,
    canonicalSlug: cleanCanonical,
    generation: 1.0
  };
}

export function isFirstPartyBackendForVendor(
  backendId: string,
  vendorId: ModelVendorId
): boolean {
  switch (backendId) {
    case "agy":
      return vendorId === "google";
    case "codex":
      return vendorId === "openai";
    case "kimi":
      return vendorId === "moonshot";
    case "grok":
      return vendorId === "xai";
    default:
      return false;
  }
}

export function isLightweightFamily(capability: ModelCapabilityEntry, rawSlug: string): boolean {
  if (capability.family === "fast-lightweight" || capability.family === "mini" || capability.family === "luna") {
    return true;
  }
  const bare = stripModelProviderPrefix(rawSlug).toLowerCase();
  return /(flash-lite|nano|\blite\b|haiku|\bmini\b|\bluna\b|\bair\b)/.test(bare);
}

function isDeepReasoningFamily(capability: ModelCapabilityEntry, rawSlug: string): boolean {
  if (
    capability.family === "astra" ||
    capability.family === "claude-opus" ||
    capability.family === "reasoning" ||
    capability.family === "gemini-flagship" ||
    capability.family === "deep-reasoning"
  ) {
    return true;
  }
  const bare = stripModelProviderPrefix(rawSlug).toLowerCase();
  return /(astra|opus|fable|\bo3\b|neon|\br1\b)/.test(bare);
}

function meanQualityOf(scores: {
  coding?: number;
  review?: number;
  research?: number;
  testing?: number;
}, fallback: ModelCapabilityEntry["scores"]): number {
  const c = scores.coding ?? fallback.coding;
  const rv = scores.review ?? fallback.review;
  const rs = scores.research ?? fallback.research;
  const t = scores.testing ?? fallback.testing;
  return (c + rv + rs + t) / 4;
}

/**
 * Evaluates which reasoning efforts are enabled for Smart Routing on a model,
 * combining explicit user effort toggles (`override.enabledEfforts`) with
 * benchmark-grounded Pareto / diminishing-return effort pruning.
 */
export function evaluateModelEfforts(params: {
  rawSlug: string;
  supportedEfforts: readonly string[];
  defaultEffort: string;
  capability: ModelCapabilityEntry;
  override?: ModelCapabilityOverride;
  pruneInferiorEfforts: boolean;
  strategy: AutoRoutingStrategy;
}): EffortEvaluation[] {
  const {
    rawSlug,
    supportedEfforts,
    defaultEffort,
    capability,
    override,
    pruneInferiorEfforts,
    strategy
  } = params;

  const baseEfforts =
    supportedEfforts.length > 0 ? [...supportedEfforts] : [defaultEffort];

  const effMap = capability.effortScores ?? {};

  // 1. Explicit user effort selection takes precedence when non-empty.
  if (override?.enabledEfforts && override.enabledEfforts.length > 0) {
    const allowedSet = new Set(override.enabledEfforts.map((e) => e.toLowerCase()));
    const hasMatch = baseEfforts.some((e) => allowedSet.has(e.toLowerCase()));
    if (hasMatch) {
      return baseEfforts.map((eff) => {
        const lower = eff.toLowerCase();
        const measured = effMap[lower];
        const enabled = allowedSet.has(lower);
        return {
          effort: eff,
          enabled,
          source: "manual" as const,
          ...(!enabled ? { pruneReason: "manual_disabled" as const } : {}),
          ...(measured?.costUsd !== undefined ? { costUsd: measured.costUsd } : {}),
          ...(measured?.wallTimeSec !== undefined ? { wallTimeSec: measured.wallTimeSec } : {})
        };
      });
    }
  }

  // 2. If pruning is turned off globally, enable all supported efforts.
  if (!pruneInferiorEfforts) {
    return baseEfforts.map((eff) => {
      const measured = effMap[eff.toLowerCase()];
      return {
        effort: eff,
        enabled: true,
        source: "default" as const,
        ...(measured?.costUsd !== undefined ? { costUsd: measured.costUsd } : {}),
        ...(measured?.wallTimeSec !== undefined ? { wallTimeSec: measured.wallTimeSec } : {})
      };
    });
  }

  const isLite = isLightweightFamily(capability, rawSlug);
  const isDeep = isDeepReasoningFamily(capability, rawSlug);

  // Sort measured efforts by rank to detect Pareto dominance and severe diminishing ROI.
  const measuredRanked = Object.entries(effMap)
    .map(([effKey, m]) => ({
      effKey: effKey.toLowerCase(),
      rank: getReasoningEffortRank(effKey),
      avgQ: meanQualityOf(m, capability.scores),
      costUsd: m.costUsd,
      wallTimeSec: m.wallTimeSec
    }))
    .sort((a, b) => a.rank - b.rank);

  const paretoReasons = new Map<string, EffortPruneReason>();
  for (let i = 1; i < measuredRanked.length; i++) {
    const hi = measuredRanked[i]!;
    for (let j = 0; j < i; j++) {
      const lo = measuredRanked[j]!;
      // Strictly Pareto-dominated: higher effort yields <= quality for higher rank/cost/time.
      if (hi.avgQ <= lo.avgQ - 0.05) {
        paretoReasons.set(hi.effKey, "pareto_dominated");
        break;
      }
      // Severe diminishing ROI (skipped only in `flagship` max-capability tier):
      // < 0.85 pt average gain while measured cost or wall-time jumps >= 1.55x.
      if (strategy !== "flagship" && hi.avgQ - lo.avgQ < 0.85) {
        const costJump =
          hi.costUsd !== undefined && lo.costUsd !== undefined && lo.costUsd > 0
            ? hi.costUsd / lo.costUsd
            : 1;
        const timeJump =
          hi.wallTimeSec !== undefined && lo.wallTimeSec !== undefined && lo.wallTimeSec > 0
            ? hi.wallTimeSec / lo.wallTimeSec
            : 1;
        if (costJump >= 1.55 || timeJump >= 1.55) {
          paretoReasons.set(hi.effKey, "diminishing_roi");
          break;
        }
      }
    }
  }

  const evaluations: EffortEvaluation[] = baseEfforts.map((eff) => {
    const lower = eff.toLowerCase();
    const rank = getReasoningEffortRank(lower);
    const measured = effMap[lower];
    let pruneReason: EffortPruneReason | undefined = paretoReasons.get(lower);

    if (!pruneReason) {
      if (lower === "minimal" && baseEfforts.length > 1) {
        pruneReason = "extreme_minimal";
      } else if (lower === "ultra" && baseEfforts.length > 1) {
        pruneReason = "extreme_ultra";
      } else if (isLite && rank > 2) {
        pruneReason = "lightweight_cap";
      } else if (!isDeep && rank >= 5 && !measured) {
        pruneReason = "non_deep_max";
      }
    }

    return {
      effort: eff,
      enabled: pruneReason === undefined,
      source: "default" as const,
      ...(pruneReason ? { pruneReason } : {}),
      ...(measured?.costUsd !== undefined ? { costUsd: measured.costUsd } : {}),
      ...(measured?.wallTimeSec !== undefined ? { wallTimeSec: measured.wallTimeSec } : {})
    };
  });

  // Safety net: never leave 0 active efforts on a model.
  if (!evaluations.some((e) => e.enabled) && evaluations.length > 0) {
    const nonDominated =
      evaluations.find((e) => e.pruneReason !== "pareto_dominated" && e.effort.toLowerCase() !== "minimal") ??
      evaluations[0]!;
    nonDominated.enabled = true;
    delete nonDominated.pruneReason;
  }

  return evaluations;
}

function computeVendorRankingScore(
  cap: ModelCapabilityEntry,
  generation: number,
  maxVendorGen: number,
  isLite: boolean,
  strategy: AutoRoutingStrategy
): number {
  const avgCap =
    (cap.scores.coding * 0.34 +
      cap.scores.review * 0.26 +
      cap.scores.research * 0.2 +
      cap.scores.testing * 0.2);

  let base: number;
  if (strategy === "economy") {
    base = avgCap * 0.56 + cap.scores.costEfficiency * 0.30 + cap.scores.speed * 0.14;
  } else if (strategy === "fast") {
    base = avgCap * 0.56 + cap.scores.speed * 0.30 + cap.scores.costEfficiency * 0.14;
  } else if (strategy === "quality" || strategy === "flagship") {
    base = avgCap * 0.90 + cap.scores.speed * 0.06 + cap.scores.costEfficiency * 0.04;
  } else {
    base = avgCap * 0.78 + cap.scores.speed * 0.11 + cap.scores.costEfficiency * 0.11;
  }

  // Prefer synced benchmark evidence and explicit overrides over static curated priors.
  const sourceBonus =
    cap.source === "override"
      ? 7.5
      : cap.source === "synced"
        ? 5.5
        : cap.source === "curated"
          ? 1.0
          : -5.0;

  // Penalize older generations within the same vendor (e.g. 6.1/6.0/5.6 behind 6.2, glm-4.5 behind 5.4).
  const genGap = Math.max(0, maxVendorGen - generation);
  const genPenalty =
    genGap >= 0.45 ? Math.min(24, 8 + genGap * 14) : genGap * 36;

  // Prevent tiny flash-lite/nano models from crowding out primary models in balanced/quality/flagship Top-N.
  const litePenalty =
    isLite && (strategy === "balanced" || strategy === "quality" || strategy === "flagship")
      ? 6.5
      : 0;

  return Number((base + sourceBonus - genPenalty - litePenalty).toFixed(3));
}

const PERMISSION_RANK: Record<PermissionLevel, number> = {
  "read-only": 0,
  "workspace-write": 1,
  "workspace-exec": 2,
  "full-access": 3
};

/**
 * Shared 3-layer Candidate Pool builder (Agent switch × Provider Top-N × Effort Pareto Pruning)
 * used identically by both `submuxd` Smart Router and the Console UI (`Routing` & `Agents` tabs).
 */
export function buildSmartCandidatePool(params: {
  backends: Record<string, BackendProbeResult>;
  routing: RoutingConfig;
  defaultEffort: string;
  resolveCapability: (slug: string) => ModelCapabilityEntry;
  lookupOverride?: (slug: string) => ModelCapabilityOverride | undefined;
  maxAllowedPermRank?: number;
}): SmartCandidatePoolResult {
  const {
    backends,
    routing,
    defaultEffort,
    resolveCapability,
    lookupOverride,
    maxAllowedPermRank
  } = params;

  const disabledSet = new Set(routing.disabledBackends.map((b) => b.toLowerCase()));
  const topN = routing.topModelsPerProvider;

  let totalReadyAgents = 0;
  let activeAgents = 0;
  let totalProbedModels = 0;
  let totalRawCombinations = 0;

  interface RawSlot {
    backend: string;
    backendEnabled: boolean;
    permissionOk: boolean;
    slug: string;
    supportedEfforts: string[];
    vendor: ModelVendorMeta;
    capability: ModelCapabilityEntry;
    override?: ModelCapabilityOverride;
    effortEvaluations: EffortEvaluation[];
  }

  const rawSlots: RawSlot[] = [];

  for (const probe of Object.values(backends)) {
    if (!probe || !probe.available || probe.models.length === 0) continue;
    totalReadyAgents += 1;
    const backendEnabled = !disabledSet.has(probe.backend.toLowerCase());
    if (backendEnabled) activeAgents += 1;
    const permissionOk =
      maxAllowedPermRank === undefined ||
      probe.supportedPermissions.some((p) => PERMISSION_RANK[p] <= maxAllowedPermRank);

    for (const m of probe.models) {
      totalProbedModels += 1;
      const effList =
        m.supportedReasoningEfforts.length > 0 ? m.supportedReasoningEfforts : [defaultEffort];
      totalRawCombinations += effList.length;

      const capability = resolveCapability(m.slug);
      const override = lookupOverride?.(m.slug);
      const vendor = inferModelVendor(m.slug);
      const effortEvaluations = evaluateModelEfforts({
        rawSlug: m.slug,
        supportedEfforts: effList,
        defaultEffort,
        capability,
        ...(override ? { override } : {}),
        pruneInferiorEfforts: routing.pruneInferiorEfforts,
        strategy: routing.strategy
      });

      rawSlots.push({
        backend: probe.backend,
        backendEnabled,
        permissionOk,
        slug: m.slug,
        supportedEfforts: effList,
        vendor,
        capability,
        ...(override ? { override } : {}),
        effortEvaluations
      });
    }
  }

  // Check if at least one benchmark-verified (`synced` | `curated` | `override`) model is present
  // across active, permission-eligible backends (invariant to manual per-model disable toggles).
  const hasVerifiedActiveModel = rawSlots.some(
    (s) =>
      s.backendEnabled &&
      s.permissionOk &&
      s.capability.source !== "inferred"
  );

  // Compute max generation per vendor across active, permission-eligible models.
  // Keep this invariant to manual disable toggles so disabling a latest-gen model never
  // lowers maxGenByVendor or silently backfills older generations into Top-N.
  const maxGenByVendor = new Map<ModelVendorId, number>();
  for (const s of rawSlots) {
    if (!s.backendEnabled || !s.permissionOk) continue;
    const prev = maxGenByVendor.get(s.vendor.vendorId) ?? 0;
    if (s.vendor.generation > prev) {
      maxGenByVendor.set(s.vendor.vendorId, s.vendor.generation);
    }
  }

  // Rank unique canonical models within each vendor across active backends.
  // Ranking intentionally includes manually disabled models so turning a Top-N model OFF
  // strictly shrinks the active pool instead of promoting rank N+1 as a backfill.
  const canonicalByVendor = new Map<
    ModelVendorId,
    Map<
      string,
      {
        canonicalSlug: string;
        generation: number;
        bestScore: number;
        superseded: boolean;
      }
    >
  >();

  for (const s of rawSlots) {
    if (!s.backendEnabled || !s.permissionOk) continue;
    const isUnverifiedOther =
      hasVerifiedActiveModel &&
      s.capability.source === "inferred" &&
      s.vendor.vendorId === "other";
    if (isUnverifiedOther) continue;

    const maxGen = maxGenByVendor.get(s.vendor.vendorId) ?? s.vendor.generation;
    const isLite = isLightweightFamily(s.capability, s.slug);
    const rankScore = computeVendorRankingScore(
      s.capability,
      s.vendor.generation,
      maxGen,
      isLite,
      routing.strategy
    );
    const superseded = maxGen - s.vendor.generation >= 0.45;

    let vendorMap = canonicalByVendor.get(s.vendor.vendorId);
    if (!vendorMap) {
      vendorMap = new Map();
      canonicalByVendor.set(s.vendor.vendorId, vendorMap);
    }
    const existing = vendorMap.get(s.vendor.canonicalSlug);
    if (!existing || rankScore > existing.bestScore) {
      vendorMap.set(s.vendor.canonicalSlug, {
        canonicalSlug: s.vendor.canonicalSlug,
        generation: s.vendor.generation,
        bestScore: rankScore,
        superseded
      });
    }
  }

  const vendorRankLookup = new Map<string, { rank: number; superseded: boolean }>();
  for (const [vendorId, vendorMap] of canonicalByVendor.entries()) {
    const sorted = Array.from(vendorMap.values()).sort(
      (a, b) => b.bestScore - a.bestScore || b.generation - a.generation || a.canonicalSlug.localeCompare(b.canonicalSlug)
    );
    sorted.forEach((item, idx) => {
      vendorRankLookup.set(`${vendorId}\0${item.canonicalSlug}`, {
        rank: idx + 1,
        superseded: item.superseded
      });
    });
  }

  const candidates: EvaluatedModelCandidate[] = rawSlots.map((s) => {
    const activeEfforts = s.effortEvaluations.filter((e) => e.enabled).map((e) => e.effort);
    const rankInfo = vendorRankLookup.get(`${s.vendor.vendorId}\0${s.vendor.canonicalSlug}`);
    let status: CandidateEligibilityStatus;
    let eligible = false;

    if (!s.backendEnabled) {
      status = "excluded_agent_off";
    } else if (!s.permissionOk) {
      status = "excluded_permission";
    } else if (s.override?.disabledForAuto === true || (s.capability.disabledForAuto && s.override?.enabledForAuto !== true)) {
      status = "excluded_manual_off";
    } else if (s.override?.enabledForAuto === true) {
      status = "pinned_on";
      eligible = true;
    } else if (
      hasVerifiedActiveModel &&
      s.capability.source === "inferred" &&
      s.vendor.vendorId === "other"
    ) {
      status = "excluded_unverified";
    } else if (topN > 0 && rankInfo && rankInfo.rank > topN) {
      status = rankInfo.superseded ? "excluded_superseded_gen" : "excluded_not_top_n";
    } else if (topN === 0 && rankInfo?.superseded && maxGenByVendor.get(s.vendor.vendorId)! - s.vendor.generation >= 0.6) {
      // Even when Top-N is "All", keep 1-click awareness? No—when user explicitly chooses "All (0)", allow all verified models!
      status = "selected_top_n";
      eligible = true;
    } else {
      status = "selected_top_n";
      eligible = true;
    }

    return {
      backend: s.backend,
      slug: s.slug,
      canonicalSlug: s.vendor.canonicalSlug,
      vendorId: s.vendor.vendorId,
      vendorLabel: s.vendor.vendorLabel,
      generation: s.vendor.generation,
      ...(rankInfo ? { vendorRank: rankInfo.rank } : {}),
      eligible,
      status,
      capability: s.capability,
      activeEfforts,
      effortEvaluations: s.effortEvaluations
    };
  });

  // Safety net: if active backends exist with permission-eligible models yet 0 candidates
  // passed automatic filters (e.g. only unverified models exist), enable the first one —
  // unless the user manually disabled models (never backfill over explicit user toggles).
  if (
    !candidates.some((c) => c.eligible) &&
    !candidates.some((c) => c.status === "excluded_manual_off")
  ) {
    const fallback = candidates.find(
      (c) =>
        c.status !== "excluded_agent_off" &&
        c.status !== "excluded_permission" &&
        c.status !== "excluded_manual_off"
    );
    if (fallback) {
      fallback.eligible = true;
      fallback.status = "fallback_only_available";
    }
  }

  const eligibleCandidates = candidates.filter((c) => c.eligible);
  const uniqueActiveModels = new Set(eligibleCandidates.map((c) => `${c.vendorId}\0${c.canonicalSlug}`));
  const activeCombinations = eligibleCandidates.reduce((sum, c) => sum + c.activeEfforts.length, 0);

  return {
    candidates,
    eligibleCandidates,
    summary: {
      totalReadyAgents,
      activeAgents,
      totalProbedModels,
      activeUniqueModels: uniqueActiveModels.size,
      activeModelBindings: eligibleCandidates.length,
      filteredModelBindings: Math.max(0, totalProbedModels - eligibleCandidates.length),
      totalRawCombinations,
      activeCombinations
    }
  };
}

export function buildCandidateLookupKeys(rawSlug: string): string[] {
  const keys: string[] = [];
  const push = (v: string): void => {
    const k = v.trim().toLowerCase();
    if (k && !keys.includes(k)) keys.push(k);
  };
  push(rawSlug);
  const bare = stripModelProviderPrefix(rawSlug);
  push(bare);
  const clean = bare
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-+|-+$/g, "");
  push(clean);
  push(clean.replace(/-(free|highspeed|preview|latest|turbo)$/i, ""));
  return keys;
}

export function lookupModelOverride(
  rawSlug: string,
  overrides: Record<string, ModelCapabilityOverride>
): ModelCapabilityOverride | undefined {
  if (overrides[rawSlug]) return overrides[rawSlug];
  const keys = buildCandidateLookupKeys(rawSlug);
  for (const [k, val] of Object.entries(overrides)) {
    if (keys.includes(k.trim().toLowerCase())) {
      return val;
    }
  }
  return undefined;
}

export function resolveCapabilityFromSnapshot(
  rawSlug: string,
  snapshot: CapabilityCatalogSnapshot | undefined,
  overrides?: Record<string, ModelCapabilityOverride>
): ModelCapabilityEntry {
  const keys = buildCandidateLookupKeys(rawSlug);
  let found: ModelCapabilityEntry | undefined;
  if (snapshot?.entries) {
    const byLower = new Map<string, ModelCapabilityEntry>();
    for (const entry of snapshot.entries) {
      byLower.set(entry.model.toLowerCase(), entry);
    }
    for (const k of keys) {
      found = byLower.get(k);
      if (found) break;
    }
  }

  const base: ModelCapabilityEntry = found ?? {
    model: rawSlug,
    family: "general",
    source: "inferred",
    sourceLabel: "Model Family Prior",
    scores: {
      coding: 78,
      review: 78,
      research: 78,
      testing: 78,
      speed: 78,
      costEfficiency: 78
    },
    recommendedScenarios: ["coding", "research"],
    recommendedEfforts: {
      coding: "high",
      review: "high",
      research: "medium",
      testing: "medium"
    },
    benchmarkRefs: [],
    disabledForAuto: false
  };

  const ov = overrides ? lookupModelOverride(rawSlug, overrides) : undefined;
  if (!ov) return base;

  const hasScoreOverride =
    ov.coding !== undefined ||
    ov.review !== undefined ||
    ov.research !== undefined ||
    ov.testing !== undefined ||
    ov.speed !== undefined ||
    ov.costEfficiency !== undefined ||
    ov.recommendedScenarios !== undefined;

  return {
    ...base,
    source: hasScoreOverride ? "override" : base.source,
    scores: {
      coding: ov.coding ?? base.scores.coding,
      review: ov.review ?? base.scores.review,
      research: ov.research ?? base.scores.research,
      testing: ov.testing ?? base.scores.testing,
      speed: ov.speed ?? base.scores.speed,
      costEfficiency: ov.costEfficiency ?? base.scores.costEfficiency
    },
    recommendedScenarios: ov.recommendedScenarios ?? base.recommendedScenarios,
    ...(ov.disabledForAuto !== undefined
      ? { disabledForAuto: ov.disabledForAuto }
      : base.disabledForAuto !== undefined
        ? { disabledForAuto: base.disabledForAuto }
        : {})
  };
}
