import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { atomicWriteFileSync } from "./store.js";
import {
  ModelCapabilityEntrySchema,
  ModelCapabilityScoresSchema,
  TaskScenarioSchema
} from "../shared/schema.js";
import {
  SubmuxError,
  type BackendModelInfo,
  type CapabilityCatalogSnapshot,
  type ModelCapabilityEntry,
  type ModelCapabilityOverride,
  type ModelCapabilityScores,
  type SyncBenchmarksRequest,
  type TaskScenario
} from "../shared/types.js";

export const SWE_BENCH_LEADERBOARD_URL =
  "https://raw.githubusercontent.com/swe-bench/swe-bench.github.io/master/data/leaderboards.json";

interface CuratedCapabilitySeed {
  model: string;
  family: string;
  scores: ModelCapabilityScores;
  recommendedScenarios: TaskScenario[];
  recommendedEfforts: Partial<Record<TaskScenario, string>>;
  benchmarkRefs: string[];
}

/**
 * Curated capability priors (0..100) grounded in public coding/reasoning benchmarks
 * (SWE-bench Verified, LiveCodeBench, Terminal-Bench, Artificial Analysis) plus
 * Codex CLI family calibration.
 */
export const CURATED_CAPABILITY_SEEDS: readonly CuratedCapabilitySeed[] = [
  {
    model: "gpt-6.2-astra",
    family: "astra",
    scores: { coding: 94, review: 97, research: 88, testing: 90, speed: 62, costEfficiency: 58 },
    recommendedScenarios: ["review", "coding"],
    recommendedEfforts: { coding: "high", review: "max", research: "medium", testing: "high" },
    benchmarkRefs: ["SWE-bench Verified", "LiveCodeBench", "Codex Family Prior"]
  },
  {
    model: "gpt-6.2-sol",
    family: "sol",
    scores: { coding: 94, review: 90, research: 91, testing: 92, speed: 80, costEfficiency: 78 },
    recommendedScenarios: ["coding", "testing", "research"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["SWE-bench Verified", "Terminal-Bench", "Codex Family Prior"]
  },
  {
    model: "gpt-6.1-terra",
    family: "terra",
    scores: { coding: 91, review: 86, research: 88, testing: 94, speed: 78, costEfficiency: 77 },
    recommendedScenarios: ["testing", "coding"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Terminal-Bench", "Codex Family Prior"]
  },
  {
    model: "gpt-6.1-sol",
    family: "sol",
    scores: { coding: 89, review: 86, research: 88, testing: 88, speed: 83, costEfficiency: 82 },
    recommendedScenarios: ["coding", "research"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Codex Family Prior"]
  },
  {
    model: "gpt-6-astra",
    family: "astra",
    scores: { coding: 88, review: 93, research: 85, testing: 86, speed: 66, costEfficiency: 64 },
    recommendedScenarios: ["review"],
    recommendedEfforts: { coding: "high", review: "max", research: "medium", testing: "high" },
    benchmarkRefs: ["Codex Family Prior"]
  },
  {
    model: "gpt-6-sol",
    family: "sol",
    scores: { coding: 86, review: 83, research: 86, testing: 85, speed: 85, costEfficiency: 84 },
    recommendedScenarios: ["coding", "research"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Codex Family Prior"]
  },
  {
    model: "gpt-6-luna",
    family: "luna",
    scores: { coding: 78, review: 75, research: 90, testing: 81, speed: 95, costEfficiency: 95 },
    recommendedScenarios: ["research", "testing"],
    recommendedEfforts: { coding: "medium", review: "medium", research: "low", testing: "low" },
    benchmarkRefs: ["Artificial Analysis Speed", "Codex Family Prior"]
  },
  {
    model: "gpt-5.6-sol",
    family: "sol",
    scores: { coding: 82, review: 79, research: 83, testing: 82, speed: 87, costEfficiency: 86 },
    recommendedScenarios: ["research", "coding"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Codex Family Prior"]
  },
  {
    model: "gpt-5.6-terra",
    family: "terra",
    scores: { coding: 81, review: 77, research: 81, testing: 84, speed: 86, costEfficiency: 85 },
    recommendedScenarios: ["testing"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Codex Family Prior"]
  },
  {
    model: "gpt-5.6-luna",
    family: "luna",
    scores: { coding: 73, review: 70, research: 86, testing: 76, speed: 96, costEfficiency: 96 },
    recommendedScenarios: ["research"],
    recommendedEfforts: { coding: "low", review: "medium", research: "low", testing: "low" },
    benchmarkRefs: ["Codex Family Prior"]
  },
  {
    model: "gpt-reserve",
    family: "reserve",
    scores: { coding: 85, review: 84, research: 84, testing: 84, speed: 76, costEfficiency: 75 },
    recommendedScenarios: ["coding"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Codex Family Prior"]
  },
  {
    model: "codex-auto-review",
    family: "review",
    scores: { coding: 74, review: 95, research: 84, testing: 78, speed: 75, costEfficiency: 76 },
    recommendedScenarios: ["review"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Codex Review Specialist Prior"]
  },
  {
    model: "gpt-5.4",
    family: "gpt-flagship",
    scores: { coding: 91, review: 90, research: 89, testing: 90, speed: 78, costEfficiency: 74 },
    recommendedScenarios: ["coding", "review", "testing"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["SWE-bench Verified", "LiveCodeBench"]
  },
  {
    model: "gpt-5.3-codex",
    family: "codex",
    scores: { coding: 90, review: 86, research: 86, testing: 91, speed: 80, costEfficiency: 78 },
    recommendedScenarios: ["coding", "testing"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["SWE-bench Verified", "Terminal-Bench"]
  },
  {
    model: "o3",
    family: "reasoning",
    scores: { coding: 90, review: 94, research: 86, testing: 88, speed: 58, costEfficiency: 55 },
    recommendedScenarios: ["review", "coding"],
    recommendedEfforts: { coding: "high", review: "high", research: "medium", testing: "high" },
    benchmarkRefs: ["SWE-bench Verified", "LiveCodeBench"]
  },
  {
    model: "o4-mini",
    family: "mini",
    scores: { coding: 82, review: 80, research: 87, testing: 84, speed: 91, costEfficiency: 92 },
    recommendedScenarios: ["research", "testing"],
    recommendedEfforts: { coding: "medium", review: "medium", research: "low", testing: "low" },
    benchmarkRefs: ["LiveCodeBench", "Artificial Analysis Speed"]
  },
  {
    model: "claude-opus-4",
    family: "claude-opus",
    scores: { coding: 94, review: 96, research: 90, testing: 90, speed: 60, costEfficiency: 54 },
    recommendedScenarios: ["review", "coding"],
    recommendedEfforts: { coding: "high", review: "max", research: "medium", testing: "high" },
    benchmarkRefs: ["SWE-bench Verified", "Terminal-Bench"]
  },
  {
    model: "claude-sonnet-4",
    family: "claude-sonnet",
    scores: { coding: 92, review: 90, research: 90, testing: 91, speed: 82, costEfficiency: 78 },
    recommendedScenarios: ["coding", "testing", "research"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["SWE-bench Verified", "Terminal-Bench"]
  },
  {
    model: "gemini-2.5-pro",
    family: "gemini-pro",
    scores: { coding: 90, review: 91, research: 92, testing: 88, speed: 78, costEfficiency: 79 },
    recommendedScenarios: ["research", "review", "coding"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["LiveCodeBench", "SWE-bench Verified"]
  }
];

const CURATED_BY_SLUG = new Map<string, CuratedCapabilitySeed>(
  CURATED_CAPABILITY_SEEDS.map((item) => [item.model.toLowerCase(), item])
);

const PersistedSyncedCatalogSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  syncedAt: z.string(),
  syncSource: z.string(),
  entries: z.array(ModelCapabilityEntrySchema)
});

type PersistedSyncedCatalog = z.infer<typeof PersistedSyncedCatalogSchema>;

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

export function inferModelCapabilityFromFamily(modelSlug: string): ModelCapabilityEntry {
  const lower = modelSlug.toLowerCase();

  if (/review/.test(lower)) {
    return {
      model: modelSlug,
      family: "review",
      source: "inferred",
      sourceLabel: "Family Curve Fallback",
      scores: { coding: 74, review: 92, research: 82, testing: 76, speed: 76, costEfficiency: 76 },
      recommendedScenarios: ["review"],
      recommendedEfforts: { review: "high", research: "low" },
      disabledForAuto: false,
      benchmarkRefs: ["Inferred (review family)"]
    };
  }

  if (/(astra|opus|\bo3\b|ultra|pro|r1)/.test(lower)) {
    return {
      model: modelSlug,
      family: "deep-reasoning",
      source: "inferred",
      sourceLabel: "Family Curve Fallback",
      scores: { coding: 90, review: 93, research: 85, testing: 87, speed: 64, costEfficiency: 60 },
      recommendedScenarios: ["review", "coding"],
      recommendedEfforts: { coding: "high", review: "max", research: "medium", testing: "high" },
      disabledForAuto: false,
      benchmarkRefs: ["Inferred (deep-reasoning family)"]
    };
  }

  if (/(luna|mini|flash|haiku|nano|lite|fast)/.test(lower)) {
    return {
      model: modelSlug,
      family: "fast-lightweight",
      source: "inferred",
      sourceLabel: "Family Curve Fallback",
      scores: { coding: 76, review: 73, research: 87, testing: 79, speed: 94, costEfficiency: 94 },
      recommendedScenarios: ["research", "testing"],
      recommendedEfforts: { coding: "medium", review: "medium", research: "low", testing: "low" },
      disabledForAuto: false,
      benchmarkRefs: ["Inferred (fast-lightweight family)"]
    };
  }

  if (/(terra|codex)/.test(lower)) {
    return {
      model: modelSlug,
      family: "agentic-exec",
      source: "inferred",
      sourceLabel: "Family Curve Fallback",
      scores: { coding: 88, review: 83, research: 85, testing: 90, speed: 80, costEfficiency: 79 },
      recommendedScenarios: ["testing", "coding"],
      recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
      disabledForAuto: false,
      benchmarkRefs: ["Inferred (agentic-exec family)"]
    };
  }

  if (/(sol|sonnet|gpt-6|gpt-5)/.test(lower)) {
    return {
      model: modelSlug,
      family: "balanced-flagship",
      source: "inferred",
      sourceLabel: "Family Curve Fallback",
      scores: { coding: 88, review: 85, research: 87, testing: 87, speed: 82, costEfficiency: 80 },
      recommendedScenarios: ["coding", "testing", "research"],
      recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
      disabledForAuto: false,
      benchmarkRefs: ["Inferred (balanced-flagship family)"]
    };
  }

  return {
    model: modelSlug,
    family: "generic",
    source: "inferred",
    sourceLabel: "Family Curve Fallback",
    scores: { coding: 80, review: 78, research: 80, testing: 79, speed: 78, costEfficiency: 78 },
    recommendedScenarios: ["coding", "research"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    disabledForAuto: false,
    benchmarkRefs: ["Inferred (generic fallback)"]
  };
}

export function getReasoningEffortRank(effort: string): number {
  switch (effort.toLowerCase()) {
    case "minimal":
      return 0;
    case "low":
      return 1;
    case "medium":
      return 2;
    case "high":
      return 3;
    case "xhigh":
      return 4;
    case "max":
      return 5;
    case "ultra":
      return 6;
    default:
      return 2;
  }
}

/**
 * Adjusts base model capability scores along the reasoning-effort curve:
 * lower efforts lift speed/cost efficiency and excel on fast research/triage;
 * higher efforts lift deep review and complex coding quality with diminishing speed returns.
 */
export function applyReasoningEffortCurve(
  base: ModelCapabilityScores,
  effort: string
): ModelCapabilityScores {
  const rank = getReasoningEffortRank(effort);
  const deltas: Record<
    number,
    { coding: number; review: number; research: number; testing: number; speed: number; cost: number }
  > = {
    0: { coding: -11, review: -15, research: -3, testing: -8, speed: 16, cost: 16 },
    1: { coding: -6, review: -10, research: 2, testing: -3, speed: 12, cost: 12 },
    2: { coding: -2, review: -4, research: 1, testing: 1, speed: 5, cost: 5 },
    3: { coding: 2, review: 1, research: 0, testing: 2, speed: -4, cost: -4 },
    4: { coding: 4, review: 4, research: -1, testing: 1, speed: -11, cost: -10 },
    5: { coding: 5, review: 6, research: -2, testing: 0, speed: -17, cost: -16 },
    6: { coding: 5.5, review: 7, research: -3, testing: -1, speed: -24, cost: -22 }
  };
  const d = deltas[rank] ?? deltas[2]!;
  return {
    coding: clampScore(base.coding + d.coding),
    review: clampScore(base.review + d.review),
    research: clampScore(base.research + d.research),
    testing: clampScore(base.testing + d.testing),
    speed: clampScore(base.speed + d.speed),
    costEfficiency: clampScore(base.costEfficiency + d.cost)
  };
}

function normalizeBenchmarkModelName(rawName: string): string | undefined {
  const cleaned = rawName.trim().replace(/^Model:\s*/i, "").replace(/-\d{8}$/, "");
  if (!cleaned) return undefined;
  // Extract well-known model slugs embedded in SWE-bench scaffold names like
  // "20250522_tools_claude-4-opus" or "Model: claude-opus-4-5".
  const directPatterns = [
    /\b(gpt-\d+(?:\.\d+)?-(?:astra|sol|terra|luna|codex|mini))\b/i,
    /\b(gpt-\d+(?:\.\d+)?)\b/i,
    /\b(o[34]-mini|o3|o1)\b/i,
    /\b(claude-(?:opus|sonnet|haiku)-\d+(?:[-.]\d+)?)\b/i,
    /\b(claude-\d+(?:[-.]\d+)?-(?:opus|sonnet|haiku))\b/i,
    /\b(gemini-\d+(?:\.\d+)?-(?:pro|flash))\b/i,
    /\b(deepseek-r1|deepseek-v\d+(?:\.\d+)?)\b/i,
    /\b(qwen[\d.]+-coder(?:-[a-z0-9]+)?)\b/i
  ];
  for (const rx of directPatterns) {
    const match = rx.exec(cleaned);
    if (match?.[1]) {
      return match[1].toLowerCase();
    }
  }
  return undefined;
}

function parseExternalBenchmarkPayload(
  payload: unknown,
  sourceLabel: string,
  syncedAt: string
): ModelCapabilityEntry[] {
  if (!payload || typeof payload !== "object") {
    throw new SubmuxError("INVALID_REQUEST", "Benchmark payload must be a JSON object.", 400);
  }
  const obj = payload as Record<string, unknown>;

  // Format A: Native submux capability JSON `{ models: [...] }` or `{ entries: [...] }`.
  const nativeList = Array.isArray(obj.models)
    ? obj.models
    : Array.isArray(obj.entries)
      ? obj.entries
      : undefined;
  if (nativeList && nativeList.length > 0) {
    const entries: ModelCapabilityEntry[] = [];
    for (const raw of nativeList) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const model = typeof item.model === "string" ? item.model.trim() : "";
      if (!model) continue;
      const base = CURATED_BY_SLUG.get(model.toLowerCase())
        ? {
            ...inferModelCapabilityFromFamily(model),
            ...CURATED_BY_SLUG.get(model.toLowerCase())!
          }
        : inferModelCapabilityFromFamily(model);

      const rawScores =
        item.scores && typeof item.scores === "object"
          ? (item.scores as Record<string, unknown>)
          : item;
      const parsedScores = ModelCapabilityScoresSchema.parse({
        coding: typeof rawScores.coding === "number" ? rawScores.coding : base.scores.coding,
        review: typeof rawScores.review === "number" ? rawScores.review : base.scores.review,
        research:
          typeof rawScores.research === "number" ? rawScores.research : base.scores.research,
        testing: typeof rawScores.testing === "number" ? rawScores.testing : base.scores.testing,
        speed: typeof rawScores.speed === "number" ? rawScores.speed : base.scores.speed,
        costEfficiency:
          typeof rawScores.costEfficiency === "number"
            ? rawScores.costEfficiency
            : base.scores.costEfficiency
      });
      const recScenarios = Array.isArray(item.recommendedScenarios)
        ? item.recommendedScenarios
            .map((s) => TaskScenarioSchema.safeParse(s))
            .filter((r) => r.success)
            .map((r) => r.data)
        : base.recommendedScenarios;

      entries.push({
        model,
        family: typeof item.family === "string" && item.family.trim() ? item.family.trim() : base.family,
        source: "synced",
        sourceLabel,
        scores: parsedScores,
        recommendedScenarios: recScenarios.length > 0 ? recScenarios : base.recommendedScenarios,
        recommendedEfforts: base.recommendedEfforts,
        disabledForAuto: false,
        benchmarkRefs: Array.isArray(item.benchmarkRefs)
          ? item.benchmarkRefs.filter((r): r is string => typeof r === "string")
          : [sourceLabel],
        updatedAt: syncedAt
      });
    }
    if (entries.length > 0) {
      return entries;
    }
  }

  // Format B: Official SWE-bench `leaderboards.json` (`{ leaderboards: [{ name, results: [...] }] }`).
  if (Array.isArray(obj.leaderboards)) {
    const bestResolvedByModel = new Map<string, { resolved: number; boardName: string }>();
    const preferredBoards = obj.leaderboards.filter((board) => {
      if (!board || typeof board !== "object") return false;
      const name = String((board as Record<string, unknown>).name ?? "").toLowerCase();
      return name === "verified" || name === "bash only" || name === "bash-only";
    });
    const targetBoards = preferredBoards.length > 0 ? preferredBoards : obj.leaderboards;

    for (const board of targetBoards) {
      if (!board || typeof board !== "object") continue;
      const boardObj = board as Record<string, unknown>;
      const boardName = typeof boardObj.name === "string" ? boardObj.name : "SWE-bench";
      const results = Array.isArray(boardObj.results) ? boardObj.results : [];
      for (const row of results) {
        if (!row || typeof row !== "object") continue;
        const r = row as Record<string, unknown>;
        const rawResolved =
          typeof r.resolved === "number"
            ? r.resolved
            : typeof r.resolved === "string"
              ? Number.parseFloat(r.resolved)
              : NaN;
        if (!Number.isFinite(rawResolved) || rawResolved <= 0 || rawResolved > 100) continue;

        const tags = Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === "string") : [];
        const candidates = [
          ...tags,
          typeof r.name === "string" ? r.name : "",
          typeof r.folder === "string" ? r.folder : ""
        ];
        let slug: string | undefined;
        for (const text of candidates) {
          slug = normalizeBenchmarkModelName(text);
          if (slug) break;
        }
        if (!slug) continue;

        const prev = bestResolvedByModel.get(slug);
        if (!prev || rawResolved > prev.resolved) {
          bestResolvedByModel.set(slug, { resolved: rawResolved, boardName });
        }
      }
    }

    const entries: ModelCapabilityEntry[] = [];
    for (const [slug, stat] of bestResolvedByModel.entries()) {
      const base = CURATED_BY_SLUG.get(slug)
        ? { ...inferModelCapabilityFromFamily(slug), ...CURATED_BY_SLUG.get(slug)! }
        : inferModelCapabilityFromFamily(slug);
      // Map SWE-bench % resolved (typically 30..85%) onto calibrated 65..98 coding scale.
      const calibratedCoding = clampScore(Math.min(98, 52 + stat.resolved * 0.56));
      const calibratedTesting = clampScore(Math.min(97, 50 + stat.resolved * 0.55));
      entries.push({
        model: slug,
        family: base.family,
        source: "synced",
        sourceLabel: `SWE-bench (${stat.boardName})`,
        scores: {
          ...base.scores,
          coding: calibratedCoding,
          testing: calibratedTesting
        },
        recommendedScenarios: base.recommendedScenarios,
        recommendedEfforts: base.recommendedEfforts,
        disabledForAuto: false,
        benchmarkRefs: [`SWE-bench ${stat.boardName}: ${stat.resolved.toFixed(1)}%`],
        updatedAt: syncedAt
      });
    }

    if (entries.length > 0) {
      return entries.sort((a, b) => b.scores.coding - a.scores.coding);
    }
  }

  throw new SubmuxError(
    "INVALID_REQUEST",
    "Unrecognized benchmark JSON schema. Expected submux `{ models: [...] }` or SWE-bench `{ leaderboards: [...] }`.",
    400
  );
}

export class CapabilityCatalog {
  public readonly filePath: string;
  private synced?: PersistedSyncedCatalog;

  constructor(dataDir: string) {
    const resolvedDir = path.resolve(dataDir);
    fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
    this.filePath = path.join(resolvedDir, "capabilities.json");
    this.loadSyncedFromDisk();
  }

  private loadSyncedFromDisk(): void {
    if (!fs.existsSync(this.filePath)) {
      this.synced = undefined;
      return;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as unknown;
      this.synced = PersistedSyncedCatalogSchema.parse(raw);
    } catch {
      this.synced = undefined;
    }
  }

  public getSyncedMeta(): { syncedAt?: string; syncSource?: string } {
    return {
      ...(this.synced?.syncedAt ? { syncedAt: this.synced.syncedAt } : {}),
      ...(this.synced?.syncSource ? { syncSource: this.synced.syncSource } : {})
    };
  }

  /**
   * Resolves capability entry for a model slug using strict precedence:
   * User override (config.json) > Synced benchmark (capabilities.json) > Curated prior > Family curve fallback.
   */
  public resolveModel(
    modelSlug: string,
    overrides?: Record<string, ModelCapabilityOverride>
  ): ModelCapabilityEntry {
    const lower = modelSlug.toLowerCase();
    const syncedMatch = this.synced?.entries.find((e) => e.model.toLowerCase() === lower);
    const curatedSeed = CURATED_BY_SLUG.get(lower);

    let base: ModelCapabilityEntry;
    if (syncedMatch) {
      base = structuredClone(syncedMatch);
      base.model = modelSlug;
    } else if (curatedSeed) {
      base = {
        model: modelSlug,
        family: curatedSeed.family,
        source: "curated",
        sourceLabel: "Built-in Benchmark Prior",
        scores: { ...curatedSeed.scores },
        recommendedScenarios: [...curatedSeed.recommendedScenarios],
        recommendedEfforts: { ...curatedSeed.recommendedEfforts },
        disabledForAuto: false,
        benchmarkRefs: [...curatedSeed.benchmarkRefs]
      };
    } else {
      base = inferModelCapabilityFromFamily(modelSlug);
    }

    const override =
      overrides?.[modelSlug] ??
      Object.entries(overrides ?? {}).find(([k]) => k.toLowerCase() === lower)?.[1];

    if (!override) {
      return base;
    }

    return {
      ...base,
      source: "override",
      sourceLabel: override.note ? `User Override (${override.note})` : "User Override",
      scores: {
        coding: override.coding ?? base.scores.coding,
        review: override.review ?? base.scores.review,
        research: override.research ?? base.scores.research,
        testing: override.testing ?? base.scores.testing,
        speed: override.speed ?? base.scores.speed,
        costEfficiency: override.costEfficiency ?? base.scores.costEfficiency
      },
      recommendedScenarios:
        override.recommendedScenarios && override.recommendedScenarios.length > 0
          ? [...override.recommendedScenarios]
          : base.recommendedScenarios,
      disabledForAuto: override.disabledForAuto ?? base.disabledForAuto
    };
  }

  public getSnapshot(
    probedModels: readonly BackendModelInfo[] = [],
    overrides?: Record<string, ModelCapabilityOverride>
  ): CapabilityCatalogSnapshot {
    const slugs = new Set<string>();
    for (const m of probedModels) {
      slugs.add(m.slug);
    }
    if (slugs.size === 0) {
      for (const seed of CURATED_CAPABILITY_SEEDS) {
        slugs.add(seed.model);
      }
    }
    for (const key of Object.keys(overrides ?? {})) {
      slugs.add(key);
    }

    const entries = Array.from(slugs).map((slug) => this.resolveModel(slug, overrides));
    return {
      ...this.getSyncedMeta(),
      entries
    };
  }

  public async syncBenchmarks(
    request: SyncBenchmarksRequest = {},
    opts: { timeoutMs?: number; fetchFn?: typeof fetch } = {}
  ): Promise<{ syncedCount: number; syncedAt: string; syncSource: string }> {
    const syncedAt = new Date().toISOString();
    let payload: unknown;
    let syncSource: string;

    if (request.filePath) {
      const resolvedFile = path.resolve(request.filePath);
      if (!fs.existsSync(resolvedFile)) {
        throw new SubmuxError(
          "INVALID_REQUEST",
          `Benchmark file does not exist: ${resolvedFile}`,
          404
        );
      }
      try {
        payload = JSON.parse(fs.readFileSync(resolvedFile, "utf8")) as unknown;
      } catch {
        throw new SubmuxError(
          "INVALID_REQUEST",
          `Benchmark file is not valid JSON: ${resolvedFile}`,
          400
        );
      }
      syncSource = `file:${path.basename(resolvedFile)}`;
    } else {
      const targetUrl = request.url ?? SWE_BENCH_LEADERBOARD_URL;
      syncSource = request.url ? request.url : "swe-bench";
      const fetchImpl = opts.fetchFn ?? fetch;
      const timeoutMs = opts.timeoutMs ?? 12_000;
      let res: Response;
      try {
        res = await fetchImpl(targetUrl, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new SubmuxError(
          "BACKEND_UNAVAILABLE",
          `Failed to fetch benchmark feed (${syncSource}): ${msg}`,
          502
        );
      }
      if (!res.ok) {
        throw new SubmuxError(
          "BACKEND_UNAVAILABLE",
          `Benchmark feed returned HTTP ${res.status} (${syncSource}).`,
          502
        );
      }
      try {
        payload = (await res.json()) as unknown;
      } catch {
        throw new SubmuxError(
          "INVALID_REQUEST",
          `Benchmark feed did not return valid JSON (${syncSource}).`,
          502
        );
      }
    }

    const entries = parseExternalBenchmarkPayload(payload, syncSource, syncedAt);
    const persisted: PersistedSyncedCatalog = {
      schemaVersion: 1,
      syncedAt,
      syncSource,
      entries
    };
    atomicWriteFileSync(this.filePath, `${JSON.stringify(persisted, null, 2)}\n`, 0o600);
    this.synced = persisted;

    return {
      syncedCount: entries.length,
      syncedAt,
      syncSource
    };
  }
}
