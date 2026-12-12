import { buildSmartCandidatePool, lookupModelOverride } from "../shared/candidate-pool.js";
import { scoreCandidateCombination } from "../shared/routing-score.js";
import { PERMISSION_LEVELS, SubmuxConfigSchema } from "../shared/schema.js";
import type {
  BackendModelInfo,
  BackendProbeResult,
  PermissionLevel,
  ProfileConfig,
  SubmuxConfig,
  TaskComplexity,
  TaskScenario
} from "../shared/types.js";
import type { CapabilityCatalog } from "./capability-catalog.js";
import { findProbedModel } from "./policy.js";

const PREFERRED_BACKEND_ORDER = [
  "codex",
  "agy",
  "opencode",
  "kimi",
  "grok",
  "qoder",
  "pi"
] as const;

const PERMISSION_RANK: Record<PermissionLevel, number> = {
  "read-only": 0,
  "workspace-write": 1,
  "workspace-exec": 2,
  "full-access": 3
};

interface BuiltinProfileSeedSpec {
  scenario: TaskScenario;
  complexity: TaskComplexity;
  desiredPermission: PermissionLevel;
  fallbackEffort: string;
}

const BUILTIN_PROFILE_SPECS: Record<string, BuiltinProfileSeedSpec> = {
  coding: {
    scenario: "coding",
    complexity: "high",
    desiredPermission: "workspace-write",
    fallbackEffort: "high"
  },
  review: {
    scenario: "review",
    complexity: "extreme",
    desiredPermission: "read-only",
    fallbackEffort: "high"
  },
  research: {
    scenario: "research",
    complexity: "low",
    desiredPermission: "read-only",
    fallbackEffort: "low"
  },
  testing: {
    scenario: "testing",
    complexity: "medium",
    desiredPermission: "workspace-exec",
    fallbackEffort: "medium"
  }
};

export interface SeedFreshConfigResult {
  changed: boolean;
  seeded: boolean;
  config: SubmuxConfig;
}

function isModelBindingValid(
  probe: BackendProbeResult | undefined,
  modelSlug: string,
  effort: string
): boolean {
  if (!probe || !probe.available || probe.models.length === 0) return false;
  const found = findProbedModel(probe, modelSlug);
  if (!found) return false;
  if (found.supportedReasoningEfforts.length === 0) {
    return effort.trim().length > 0;
  }
  return found.supportedReasoningEfforts.includes(effort);
}

function isExistingConfigAlreadyValid(
  config: SubmuxConfig,
  probes: Record<string, BackendProbeResult>
): boolean {
  const defaultProbe = probes[config.defaults.backend];
  if (
    !isModelBindingValid(
      defaultProbe,
      config.defaults.model,
      config.defaults.reasoningEffort
    )
  ) {
    return false;
  }

  for (const profile of config.profiles) {
    if (!profile.builtin) continue;
    const probe = probes[profile.backend];
    if (!isModelBindingValid(probe, profile.model, profile.reasoningEffort)) {
      return false;
    }
    if (!probe?.supportedPermissions.includes(profile.permission)) {
      return false;
    }
  }

  return true;
}

function pickFallbackEffort(model: BackendModelInfo, preferred: string): string {
  const supported = model.supportedReasoningEfforts;
  if (supported.length === 0) return preferred;
  if (supported.includes(preferred)) return preferred;
  for (const candidate of ["high", "medium", "low", "xhigh", "max"]) {
    if (supported.includes(candidate)) return candidate;
  }
  return supported[0] ?? preferred;
}

function pickBestCandidateOnBackend(params: {
  probe: BackendProbeResult;
  config: SubmuxConfig;
  catalog: CapabilityCatalog;
  scenario: TaskScenario;
  complexity: TaskComplexity;
  fallbackEffort: string;
}): { model: string; reasoningEffort: string; score: number } {
  const { probe, config, catalog, scenario, complexity, fallbackEffort } = params;
  const routingCfg = config.routing;
  const singleRecord: Record<string, BackendProbeResult> = {
    [probe.backend]: probe
  };
  const pool = buildSmartCandidatePool({
    backends: singleRecord,
    routing: { ...routingCfg, disabledBackends: [] },
    defaultEffort: fallbackEffort,
    resolveCapability: (slug) => catalog.resolveModel(slug, routingCfg.modelOverrides),
    lookupOverride: (slug) => lookupModelOverride(slug, routingCfg.modelOverrides)
  });

  const modelMap = new Map(probe.models.map((m) => [m.slug, m]));
  let best: { model: string; reasoningEffort: string; score: number } | undefined;

  for (const cand of pool.eligibleCandidates) {
    const modelInfo = modelMap.get(cand.slug);
    const efforts =
      cand.activeEfforts.length > 0
        ? cand.activeEfforts
        : [pickFallbackEffort(modelInfo ?? probe.models[0]!, fallbackEffort)];
    for (const effort of efforts) {
      if (
        modelInfo &&
        modelInfo.supportedReasoningEfforts.length > 0 &&
        !modelInfo.supportedReasoningEfforts.includes(effort)
      ) {
        continue;
      }
      const breakdown = scoreCandidateCombination({
        backend: probe.backend,
        capability: cand.capability,
        effort,
        scenario,
        complexity,
        strategy: "balanced",
        hostRole: routingCfg.hostRole,
        enableEmpiricalCalibration: false,
        empiricalMinSamples: routingCfg.empiricalMinSamples
      });
      if (!best || breakdown.score > best.score) {
        best = {
          model: cand.slug,
          reasoningEffort: effort,
          score: breakdown.score
        };
      }
    }
  }

  if (best) {
    return best;
  }

  const firstModel = probe.models[0]!;
  return {
    model: firstModel.slug,
    reasoningEffort: pickFallbackEffort(firstModel, fallbackEffort),
    score: 0
  };
}

function backendPreferenceIndex(backendId: string): number {
  const idx = PREFERRED_BACKEND_ORDER.indexOf(
    backendId as (typeof PREFERRED_BACKEND_ORDER)[number]
  );
  return idx >= 0 ? idx : PREFERRED_BACKEND_ORDER.length;
}

function rankReadyBackends(
  readyProbes: BackendProbeResult[],
  config: SubmuxConfig,
  catalog: CapabilityCatalog
): BackendProbeResult[] {
  const scored = readyProbes.map((probe) => ({
    probe,
    score: pickBestCandidateOnBackend({
      probe,
      config,
      catalog,
      scenario: "coding",
      complexity: "high",
      fallbackEffort: "high"
    }).score
  }));

  scored.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 0.015) {
      return b.score - a.score;
    }
    const prefDiff =
      backendPreferenceIndex(a.probe.backend) - backendPreferenceIndex(b.probe.backend);
    if (prefDiff !== 0) return prefDiff;
    return a.probe.backend.localeCompare(b.probe.backend);
  });

  return scored.map((entry) => entry.probe);
}

function pickLowestSupportedPermission(
  supported: readonly PermissionLevel[],
  ceiling: PermissionLevel
): PermissionLevel {
  const sorted = [...supported].sort(
    (a, b) => PERMISSION_RANK[a] - PERMISSION_RANK[b]
  );
  return sorted[0] ?? ceiling ?? PERMISSION_LEVELS[1];
}

/**
 * Dynamically seeds a brand-new `config.json` (never an existing user config) from
 * the local machine's ready Phase 1 CLI probes so non-Codex users or Codex users
 * with different model catalogs get working defaults and built-in routing rules
 * immediately on first run.
 */
export function seedFreshConfigFromProbes(
  config: SubmuxConfig,
  probes: Record<string, BackendProbeResult>,
  catalog: CapabilityCatalog
): SeedFreshConfigResult {
  const readyProbes = Object.values(probes).filter(
    (p) => p.available && p.models.length > 0
  );
  if (readyProbes.length === 0) {
    return { changed: false, seeded: false, config };
  }

  // If current default backend & all built-in profiles already match valid probed
  // models, efforts, and supported permissions (e.g. Codex with default catalog),
  // keep the default config completely untouched.
  if (isExistingConfigAlreadyValid(config, probes)) {
    return { changed: false, seeded: true, config };
  }

  const ranked = rankReadyBackends(readyProbes, config, catalog);
  const currentDefaultProbe = probes[config.defaults.backend];
  const primaryProbe =
    currentDefaultProbe && currentDefaultProbe.available && currentDefaultProbe.models.length > 0
      ? currentDefaultProbe
      : ranked[0]!;

  const defaultsPick = pickBestCandidateOnBackend({
    probe: primaryProbe,
    config,
    catalog,
    scenario: "coding",
    complexity: "high",
    fallbackEffort: "high"
  });

  const nextBackendLimits =
    primaryProbe.backend === config.defaults.backend
      ? { ...config.concurrency.backendLimits }
      : { [primaryProbe.backend]: config.concurrency.backendLimits[config.defaults.backend] ?? 2 };

  const nextProfiles: ProfileConfig[] = config.profiles.map((profile) => {
    if (!profile.builtin) {
      return profile;
    }
    const spec = BUILTIN_PROFILE_SPECS[profile.id] ?? {
      scenario: "coding" as TaskScenario,
      complexity: "medium" as TaskComplexity,
      desiredPermission: profile.permission,
      fallbackEffort: profile.reasoningEffort
    };

    let targetProbe: BackendProbeResult = primaryProbe;
    let targetPermission: PermissionLevel = spec.desiredPermission;

    if (!primaryProbe.supportedPermissions.includes(spec.desiredPermission)) {
      const compatibleProbe = ranked.find((p) =>
        p.supportedPermissions.includes(spec.desiredPermission)
      );
      if (compatibleProbe) {
        targetProbe = compatibleProbe;
      } else {
        targetProbe = primaryProbe;
        targetPermission = pickLowestSupportedPermission(
          primaryProbe.supportedPermissions,
          config.defaults.permissionCeiling
        );
      }
    }

    const pick = pickBestCandidateOnBackend({
      probe: targetProbe,
      config,
      catalog,
      scenario: spec.scenario,
      complexity: spec.complexity,
      fallbackEffort: spec.fallbackEffort
    });

    return {
      ...profile,
      backend: targetProbe.backend,
      model: pick.model,
      reasoningEffort: pick.reasoningEffort,
      permission: targetPermission
    };
  });

  const nextConfig = SubmuxConfigSchema.parse({
    ...config,
    concurrency: {
      ...config.concurrency,
      backendLimits: nextBackendLimits
    },
    defaults: {
      ...config.defaults,
      backend: primaryProbe.backend,
      model: defaultsPick.model,
      reasoningEffort: defaultsPick.reasoningEffort
    },
    profiles: nextProfiles
  });

  return {
    changed: JSON.stringify(nextConfig) !== JSON.stringify(config),
    seeded: true,
    config: nextConfig
  };
}
