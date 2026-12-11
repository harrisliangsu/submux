import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { atomicWriteFileSync } from "./store.js";
import { fetchTextWithProxy } from "../shared/http-fetch.js";
import {
  BENCHMARK_PRESET_META,
  BenchmarkLeaderboardRowSchema,
  ModelCapabilityEntrySchema,
  ModelCapabilityScoresSchema,
  TaskScenarioSchema
} from "../shared/schema.js";
import {
  applyReasoningEffortCurve,
  getReasoningEffortRank
} from "../shared/routing-score.js";
import {
  SubmuxError,
  type BackendModelInfo,
  type BenchmarkLeaderboardRow,
  type BenchmarkPreset,
  type CapabilityCatalogSnapshot,
  type EffortCapabilityScores,
  type ModelCapabilityEntry,
  type ModelCapabilityOverride,
  type ModelCapabilityScores,
  type SyncBenchmarksRequest,
  type TaskScenario
} from "../shared/types.js";

export { applyReasoningEffortCurve, getReasoningEffortRank };

export const SWE_BENCH_LEADERBOARD_URL = BENCHMARK_PRESET_META["swe-bench"].url;
export const ARTIFICIAL_ANALYSIS_CODING_URL = BENCHMARK_PRESET_META["artificial-analysis"].url;
export const LMARENA_LEADERBOARD_URL = BENCHMARK_PRESET_META.lmarena.url;
export const LIVECODEBENCH_LEADERBOARD_URL = BENCHMARK_PRESET_META.livecodebench.url;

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
 * (Artificial Analysis Coding Agents, SWE-bench Verified, LiveCodeBench, Terminal-Bench)
 * used as zero-network defaults before a live leaderboard sync.
 */
export const CURATED_CAPABILITY_SEEDS: readonly CuratedCapabilitySeed[] = [
  {
    model: "gpt-6.2-astra",
    family: "astra",
    scores: { coding: 94, review: 97, research: 88, testing: 90, speed: 62, costEfficiency: 58 },
    recommendedScenarios: ["review", "coding"],
    recommendedEfforts: { coding: "high", review: "max", research: "medium", testing: "high" },
    benchmarkRefs: ["Artificial Analysis", "SWE-bench Verified"]
  },
  {
    model: "gpt-6.2-sol",
    family: "sol",
    scores: { coding: 94, review: 90, research: 91, testing: 92, speed: 80, costEfficiency: 78 },
    recommendedScenarios: ["coding", "testing", "research"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Artificial Analysis", "Terminal-Bench"]
  },
  {
    model: "gpt-6.1-terra",
    family: "terra",
    scores: { coding: 91, review: 86, research: 88, testing: 94, speed: 78, costEfficiency: 77 },
    recommendedScenarios: ["testing", "coding"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Terminal-Bench", "Artificial Analysis"]
  },
  {
    model: "gpt-6.1-sol",
    family: "sol",
    scores: { coding: 89, review: 86, research: 88, testing: 88, speed: 83, costEfficiency: 82 },
    recommendedScenarios: ["coding", "research"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Artificial Analysis"]
  },
  {
    model: "gpt-6-astra",
    family: "astra",
    scores: { coding: 88, review: 93, research: 85, testing: 86, speed: 66, costEfficiency: 64 },
    recommendedScenarios: ["review"],
    recommendedEfforts: { coding: "high", review: "max", research: "medium", testing: "high" },
    benchmarkRefs: ["Artificial Analysis"]
  },
  {
    model: "gpt-6-sol",
    family: "sol",
    scores: { coding: 79, review: 77, research: 80, testing: 79, speed: 85, costEfficiency: 84 },
    recommendedScenarios: ["coding", "research"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Model Family Prior"]
  },
  {
    model: "gpt-6-luna",
    family: "luna",
    scores: { coding: 74, review: 72, research: 85, testing: 76, speed: 94, costEfficiency: 95 },
    recommendedScenarios: ["research", "testing"],
    recommendedEfforts: { coding: "medium", review: "medium", research: "low", testing: "low" },
    benchmarkRefs: ["Artificial Analysis Speed"]
  },
  {
    model: "gpt-5.6-sol",
    family: "sol",
    scores: { coding: 75, review: 73, research: 77, testing: 76, speed: 87, costEfficiency: 86 },
    recommendedScenarios: ["research", "coding"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Model Family Prior"]
  },
  {
    model: "gpt-5.6-terra",
    family: "terra",
    scores: { coding: 74, review: 71, research: 75, testing: 78, speed: 86, costEfficiency: 85 },
    recommendedScenarios: ["testing"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Model Family Prior"]
  },
  {
    model: "gpt-5.6-luna",
    family: "luna",
    scores: { coding: 70, review: 68, research: 81, testing: 73, speed: 95, costEfficiency: 96 },
    recommendedScenarios: ["research"],
    recommendedEfforts: { coding: "low", review: "medium", research: "low", testing: "low" },
    benchmarkRefs: ["Model Family Prior"]
  },
  {
    model: "gpt-reserve",
    family: "reserve",
    scores: { coding: 78, review: 77, research: 78, testing: 78, speed: 76, costEfficiency: 75 },
    recommendedScenarios: ["coding"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Model Family Prior"]
  },
  {
    model: "codex-auto-review",
    family: "review",
    scores: { coding: 74, review: 91, research: 84, testing: 78, speed: 75, costEfficiency: 76 },
    recommendedScenarios: ["review"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Review Specialist Prior"]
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
  },
  {
    model: "gemini-4-neon",
    family: "gemini-flagship",
    scores: { coding: 95, review: 95, research: 96, testing: 94, speed: 74, costEfficiency: 70 },
    recommendedScenarios: ["coding", "review", "research"],
    recommendedEfforts: { coding: "high", review: "xhigh", research: "medium", testing: "high" },
    benchmarkRefs: ["Artificial Analysis"]
  },
  {
    model: "gemini-4-carbon",
    family: "gemini-pro",
    scores: { coding: 91, review: 92, research: 94, testing: 92, speed: 82, costEfficiency: 80 },
    recommendedScenarios: ["coding", "research", "testing"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Artificial Analysis"]
  },
  {
    model: "gemini-4-hydrogen",
    family: "gemini-pro",
    scores: { coding: 89, review: 89, research: 91, testing: 89, speed: 84, costEfficiency: 84 },
    recommendedScenarios: ["coding", "research"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Artificial Analysis"]
  },
  {
    model: "gemini-3.5-flash-lite",
    family: "fast-lightweight",
    scores: { coding: 72, review: 69, research: 78, testing: 74, speed: 96, costEfficiency: 96 },
    recommendedScenarios: ["research"],
    recommendedEfforts: { coding: "low", review: "medium", research: "low", testing: "low" },
    benchmarkRefs: ["Built-in Speed Prior"]
  },
  {
    model: "claude-opus-4-6",
    family: "claude-opus",
    scores: { coding: 95, review: 96, research: 92, testing: 91, speed: 62, costEfficiency: 56 },
    recommendedScenarios: ["review", "coding"],
    recommendedEfforts: { coding: "high", review: "max", research: "medium", testing: "high" },
    benchmarkRefs: ["SWE-bench Verified", "Artificial Analysis"]
  },
  {
    model: "claude-sonnet-4-6",
    family: "claude-sonnet",
    scores: { coding: 93, review: 91, research: 91, testing: 92, speed: 82, costEfficiency: 78 },
    recommendedScenarios: ["coding", "testing", "research"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["SWE-bench Verified", "Artificial Analysis"]
  },
  {
    model: "kimi-k3.1-pro",
    family: "kimi",
    scores: { coding: 86, review: 86, research: 89, testing: 91, speed: 80, costEfficiency: 84 },
    recommendedScenarios: ["testing", "research", "coding"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Artificial Analysis"]
  },
  {
    model: "glm-5.3",
    family: "glm",
    scores: { coding: 82, review: 82, research: 87, testing: 81, speed: 85, costEfficiency: 88 },
    recommendedScenarios: ["research", "coding"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Artificial Analysis"]
  },
  {
    model: "qwen3-coder-plus",
    family: "qwen",
    scores: { coding: 86, review: 83, research: 85, testing: 85, speed: 86, costEfficiency: 88 },
    recommendedScenarios: ["coding", "testing"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["LiveCodeBench"]
  },
  {
    model: "grok-4.6",
    family: "grok",
    scores: { coding: 90, review: 88, research: 89, testing: 89, speed: 84, costEfficiency: 80 },
    recommendedScenarios: ["coding", "research", "testing"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Artificial Analysis"]
  },
  {
    model: "grok-4.5",
    family: "grok",
    scores: { coding: 86, review: 84, research: 86, testing: 85, speed: 86, costEfficiency: 84 },
    recommendedScenarios: ["coding", "research"],
    recommendedEfforts: { coding: "medium", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Artificial Analysis"]
  },
  {
    model: "claude-opus-5-5",
    family: "claude-opus",
    scores: { coding: 95, review: 96, research: 92, testing: 92, speed: 62, costEfficiency: 58 },
    recommendedScenarios: ["review", "coding"],
    recommendedEfforts: { coding: "high", review: "high", research: "medium", testing: "high" },
    benchmarkRefs: ["Artificial Analysis", "SWE-bench Verified"]
  },
  {
    model: "claude-sonnet-5-5",
    family: "claude-sonnet",
    scores: { coding: 92, review: 90, research: 91, testing: 91, speed: 82, costEfficiency: 78 },
    recommendedScenarios: ["coding", "testing", "research"],
    recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
    benchmarkRefs: ["Artificial Analysis", "SWE-bench Verified"]
  }
];

const CURATED_BY_SLUG = new Map<string, CuratedCapabilitySeed>(
  CURATED_CAPABILITY_SEEDS.map((item) => [item.model.toLowerCase(), item])
);

const PersistedSyncedCatalogSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  syncedAt: z.string(),
  syncSource: z.string(),
  syncSourceLabel: z.string().optional(),
  syncSourceUrl: z.string().optional(),
  entries: z.array(ModelCapabilityEntrySchema),
  leaderboard: z.array(BenchmarkLeaderboardRowSchema).default([])
});

type PersistedSyncedCatalog = z.infer<typeof PersistedSyncedCatalogSchema>;

interface ParsedBenchmarkResult {
  entries: ModelCapabilityEntry[];
  leaderboard: BenchmarkLeaderboardRow[];
}

const MAX_PERSISTED_LEADERBOARD_ROWS = 100;

function sanitizeUrlForPersistence(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return rawUrl.split("?")[0]?.split("#")[0] ?? rawUrl;
  }
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function toModelSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/-\d{8}$/, "")
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function getBaseSeedForModel(modelSlug: string): ModelCapabilityEntry {
  const curated = CURATED_BY_SLUG.get(modelSlug.toLowerCase());
  if (curated) {
    return {
      model: modelSlug,
      family: curated.family,
      source: "curated",
      sourceLabel: "Built-in Benchmark Prior",
      scores: { ...curated.scores },
      recommendedScenarios: [...curated.recommendedScenarios],
      recommendedEfforts: { ...curated.recommendedEfforts },
      disabledForAuto: false,
      benchmarkRefs: [...curated.benchmarkRefs]
    };
  }
  return inferModelCapabilityFromFamily(modelSlug);
}

export function stripProviderPrefix(rawSlug: string): string {
  const trimmed = rawSlug.trim();
  const slashIdx = trimmed.lastIndexOf("/");
  const base = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  return base.replace(/[:#][^/:]+$/, "").trim();
}

export function buildModelLookupCandidates(rawSlug: string): string[] {
  const candidates: string[] = [];
  const push = (val: string): void => {
    const k = val.trim().toLowerCase();
    if (k && !candidates.includes(k)) candidates.push(k);
  };

  push(rawSlug);
  const slashIdx = rawSlug.lastIndexOf("/");
  const providerPrefix = slashIdx >= 0 ? rawSlug.slice(0, slashIdx).trim().toLowerCase() : "";
  const stripped = stripProviderPrefix(rawSlug);
  push(stripped);

  const slugified = toModelSlug(stripped);
  push(slugified);

  const withoutSuffix = slugified.replace(/-(free|highspeed|preview|latest|turbo)$/i, "");
  push(withoutSuffix);

  // Map provider-qualified short names like `kimi-coding/k3.1-pro` -> `kimi-k3.1-pro`.
  if (providerPrefix.includes("kimi") && /^k\d/.test(withoutSuffix)) {
    push(`kimi-${withoutSuffix}`);
  }
  if (providerPrefix.includes("zhipu") && !withoutSuffix.startsWith("glm-")) {
    push(`glm-${withoutSuffix}`);
  }

  return candidates;
}

export function inferModelCapabilityFromFamily(modelSlug: string): ModelCapabilityEntry {
  const bare = stripProviderPrefix(modelSlug).toLowerCase();

  if (/review/.test(bare)) {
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

  // Check fast/lightweight family BEFORE deep-reasoning so `flash-lite` or `mini-pro` isn't misclassified.
  if (/(luna|mini|flash|haiku|nano|lite|fast|highspeed|spark)/.test(bare)) {
    return {
      model: modelSlug,
      family: "fast-lightweight",
      source: "inferred",
      sourceLabel: "Family Curve Fallback",
      scores: { coding: 74, review: 71, research: 84, testing: 76, speed: 94, costEfficiency: 94 },
      recommendedScenarios: ["research", "testing"],
      recommendedEfforts: { coding: "medium", review: "medium", research: "low", testing: "low" },
      disabledForAuto: false,
      benchmarkRefs: ["Inferred (fast-lightweight family)"]
    };
  }

  if (/(astra|opus|fable|\bo3\b|ultra|\bmax\b|pro|r1|neon)/.test(bare)) {
    return {
      model: modelSlug,
      family: "deep-reasoning",
      source: "inferred",
      sourceLabel: "Family Curve Fallback",
      scores: { coding: 86, review: 89, research: 83, testing: 84, speed: 66, costEfficiency: 62 },
      recommendedScenarios: ["review", "coding"],
      recommendedEfforts: { coding: "high", review: "max", research: "medium", testing: "high" },
      disabledForAuto: false,
      benchmarkRefs: ["Inferred (deep-reasoning family)"]
    };
  }

  if (/(terra|codex|coder|sonnet)/.test(bare)) {
    return {
      model: modelSlug,
      family: "agentic-exec",
      source: "inferred",
      sourceLabel: "Family Curve Fallback",
      scores: { coding: 84, review: 80, research: 82, testing: 86, speed: 80, costEfficiency: 79 },
      recommendedScenarios: ["testing", "coding"],
      recommendedEfforts: { coding: "high", review: "high", research: "low", testing: "medium" },
      disabledForAuto: false,
      benchmarkRefs: ["Inferred (agentic-exec family)"]
    };
  }

  if (/(sol|sonnet|gpt-6|gpt-5)/.test(bare)) {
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

function normalizeBenchmarkModelName(rawName: string): string | undefined {
  const cleaned = rawName.trim().replace(/^Model:\s*/i, "").replace(/-\d{8}$/, "");
  if (!cleaned) return undefined;
  const directPatterns = [
    /\b(gpt-\d+(?:\.\d+)?-(?:astra|sol|terra|luna|codex|mini))\b/i,
    /\b(gpt-\d+(?:\.\d+)?)\b/i,
    /\b(o[34]-mini|o3|o1)\b/i,
    /\b(claude-(?:opus|sonnet|haiku|fable)-\d+(?:[-.]\d+)?)\b/i,
    /\b(claude-\d+(?:[-.]\d+)?-(?:opus|sonnet|haiku|fable))\b/i,
    /\b(gemini-\d+(?:\.\d+)?-(?:pro|flash|neon|carbon|hydrogen|argon))\b/i,
    /\b(deepseek-r1|deepseek-v\d+(?:\.\d+)?(?:-[a-z0-9]+)?)\b/i,
    /\b(qwen[\d.]+-(?:coder|max)(?:-[a-z0-9]+)?)\b/i,
    /\b(glm-\d+(?:\.\d+)?(?:-[a-z0-9]+)?)\b/i,
    /\b(kimi-k\d+(?:\.\d+)?(?:-[a-z0-9]+)?)\b/i,
    /\b(grok-\d+(?:\.\d+)?)\b/i
  ];
  for (const rx of directPatterns) {
    const match = rx.exec(cleaned);
    if (match?.[1]) {
      return match[1].toLowerCase();
    }
  }
  return undefined;
}

function extractBalancedJsonArray(source: string, key: string): unknown[] | undefined {
  const idx = source.indexOf(`"${key}":[`);
  if (idx === -1) return undefined;
  const start = source.indexOf("[", idx);
  if (start === -1) return undefined;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let end = -1;
  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === "[") depth++;
      else if (ch === "]") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
  }
  if (end <= start) return undefined;
  try {
    const parsed = JSON.parse(source.slice(start, end)) as unknown;
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

interface RawAaRow {
  agentName?: string;
  display?: { agent?: string; model?: string };
  model?: {
    release?: { shortName?: string };
    name?: string;
    effort?: { slug?: string };
  } | null;
  indexScore?: number;
  mean?: {
    reward?: number;
    costUsd?: number;
    agentWallTimeSec?: number;
  };
  evals?: Array<{
    datasetIndexName?: string;
    mean?: { reward?: number };
  }>;
}

function parseArtificialAnalysisRows(
  rawRows: RawAaRow[],
  sourceLabel: string,
  syncedAt: string
): ParsedBenchmarkResult {
  const validRows = rawRows.filter(
    (r) => r && typeof r === "object" && typeof r.indexScore === "number" && r.indexScore > 0
  );
  if (validRows.length === 0) {
    throw new SubmuxError("INVALID_REQUEST", "No Artificial Analysis coding-agent rows found.", 400);
  }

  // Compute reference maxima with safe anchors so both full live feeds & small fixtures calibrate consistently.
  let maxFc = 50;
  let maxQna = 70;
  let maxTb = 72;
  let maxIdx = 62;

  for (const r of validRows) {
    const idxPct = (r.indexScore ?? 0) * 100;
    if (idxPct > maxIdx) maxIdx = idxPct;
    for (const ev of r.evals ?? []) {
      const pct = typeof ev.mean?.reward === "number" ? ev.mean.reward * 100 : undefined;
      if (pct === undefined) continue;
      if (ev.datasetIndexName?.includes("frontiercode") && pct > maxFc) maxFc = pct;
      if (ev.datasetIndexName?.includes("swe-atlas") && pct > maxQna) maxQna = pct;
      if (ev.datasetIndexName?.includes("terminal-bench") && pct > maxTb) maxTb = pct;
    }
  }

  const sorted = [...validRows].sort((a, b) => (b.indexScore ?? 0) - (a.indexScore ?? 0));
  const leaderboard: BenchmarkLeaderboardRow[] = [];

  const aggregated = new Map<
    string,
    {
      bestIndex: number;
      bestScores: ModelCapabilityScores;
      bestRef: string;
      bestCostUsd?: number;
      bestWallTimeSec?: number;
      effortScores: Record<string, { index: number; scores: EffortCapabilityScores }>;
    }
  >();

  sorted.forEach((row, index) => {
    const idxPct = (row.indexScore ?? 0) * 100;
    const displayName = (
      row.model?.release?.shortName ||
      row.display?.model ||
      row.model?.name ||
      "unknown"
    ).trim();
    const slug = toModelSlug(displayName);
    if (!slug) return;

    const agent = (row.agentName || row.display?.agent || "").trim() || undefined;
    const effort = row.model?.effort?.slug?.trim().toLowerCase() || undefined;
    const base = getBaseSeedForModel(slug);

    let fcPct: number | undefined;
    let qnaPct: number | undefined;
    let tbPct: number | undefined;
    for (const ev of row.evals ?? []) {
      const pct = typeof ev.mean?.reward === "number" ? ev.mean.reward * 100 : undefined;
      if (pct === undefined) continue;
      if (ev.datasetIndexName?.includes("frontiercode")) fcPct = pct;
      else if (ev.datasetIndexName?.includes("swe-atlas")) qnaPct = pct;
      else if (ev.datasetIndexName?.includes("terminal-bench")) tbPct = pct;
    }

    const wallTimeSec =
      typeof row.mean?.agentWallTimeSec === "number" && row.mean.agentWallTimeSec > 0
        ? Math.round(row.mean.agentWallTimeSec)
        : undefined;
    const costUsd =
      typeof row.mean?.costUsd === "number" && row.mean.costUsd > 0
        ? Number(row.mean.costUsd.toFixed(2))
        : undefined;

    const coding = clampScore(42 + ((fcPct ?? idxPct) / maxFc) * 54);
    const research = clampScore(42 + ((qnaPct ?? idxPct) / maxQna) * 54);
    const testing = clampScore(42 + ((tbPct ?? idxPct) / maxTb) * 54);
    const deepBonus =
      effort === "max" || effort === "xhigh"
        ? 3.5
        : effort === "high"
          ? 2
          : effort === "low"
            ? -2
            : 0;
    const review = clampScore(research * 0.56 + coding * 0.44 + deepBonus);
    const speed =
      wallTimeSec !== undefined
        ? clampScore(98 - Math.max(0, Math.log2(Math.max(300, wallTimeSec) / 350)) * 12)
        : base.scores.speed;
    const costEfficiency =
      costUsd !== undefined
        ? clampScore(96 - Math.max(0, Math.log2(Math.max(0.2, costUsd) / 0.25)) * 7.2)
        : base.scores.costEfficiency;

    const scores: ModelCapabilityScores = {
      coding,
      review,
      research,
      testing,
      speed,
      costEfficiency
    };

    leaderboard.push({
      rank: index + 1,
      model: slug,
      displayName,
      ...(agent ? { agent } : {}),
      ...(effort ? { effort } : {}),
      headlineScore: Number(idxPct.toFixed(1)),
      headlineUnit: "%",
      scores,
      ...(wallTimeSec !== undefined ? { wallTimeSec } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
      sourceLabel
    });

    const refParts = [`AA Index ${idxPct.toFixed(1)}%`];
    if (fcPct !== undefined) refParts.push(`FC ${fcPct.toFixed(1)}%`);
    if (qnaPct !== undefined) refParts.push(`QnA ${qnaPct.toFixed(1)}%`);
    if (tbPct !== undefined) refParts.push(`TB ${tbPct.toFixed(1)}%`);
    const refLabel = refParts.join(" · ");

    const effPayload: EffortCapabilityScores = {
      ...scores,
      ...(wallTimeSec !== undefined ? { wallTimeSec } : {}),
      ...(costUsd !== undefined ? { costUsd } : {})
    };

    const prev = aggregated.get(slug);
    if (!prev) {
      aggregated.set(slug, {
        bestIndex: idxPct,
        bestScores: scores,
        bestRef: refLabel,
        ...(costUsd !== undefined ? { bestCostUsd: costUsd } : {}),
        ...(wallTimeSec !== undefined ? { bestWallTimeSec: wallTimeSec } : {}),
        effortScores: effort ? { [effort]: { index: idxPct, scores: effPayload } } : {}
      });
    } else {
      if (effort) {
        const prevEff = prev.effortScores[effort];
        if (!prevEff || idxPct > prevEff.index) {
          prev.effortScores[effort] = { index: idxPct, scores: effPayload };
        }
      }
      if (idxPct > prev.bestIndex) {
        prev.bestIndex = idxPct;
        prev.bestScores = scores;
        prev.bestRef = refLabel;
        if (costUsd !== undefined) prev.bestCostUsd = costUsd;
        if (wallTimeSec !== undefined) prev.bestWallTimeSec = wallTimeSec;
      }
    }
  });

  const entries: ModelCapabilityEntry[] = [];
  for (const [slug, agg] of aggregated.entries()) {
    const base = getBaseSeedForModel(slug);
    const flatEffortScores: Record<string, EffortCapabilityScores> = {};
    for (const [effKey, effVal] of Object.entries(agg.effortScores)) {
      flatEffortScores[effKey] = effVal.scores;
    }
    const hasEffortScores = Object.keys(flatEffortScores).length > 0;
    entries.push({
      model: slug,
      family: base.family,
      source: "synced",
      sourceLabel,
      scores: agg.bestScores,
      ...(agg.bestWallTimeSec !== undefined ? { wallTimeSec: agg.bestWallTimeSec } : {}),
      ...(agg.bestCostUsd !== undefined ? { costUsd: agg.bestCostUsd } : {}),
      ...(hasEffortScores ? { effortScores: flatEffortScores } : {}),
      recommendedScenarios: base.recommendedScenarios,
      recommendedEfforts: base.recommendedEfforts,
      disabledForAuto: false,
      benchmarkRefs: [agg.bestRef],
      updatedAt: syncedAt
    });
  }

  entries.sort((a, b) => b.scores.coding - a.scores.coding);
  return { entries, leaderboard: leaderboard.slice(0, MAX_PERSISTED_LEADERBOARD_ROWS) };
}

function tryParseArtificialAnalysisHtml(
  html: string,
  sourceLabel: string,
  syncedAt: string
): ParsedBenchmarkResult | undefined {
  if (!html.includes("benchmarkRows")) return undefined;
  const matches = html.match(/self\.__next_f\.push\(\[1,"[\s\S]*?"\]\)/g) ?? [];
  const decodedParts: string[] = [];
  for (const m of matches) {
    const inner = m.slice(m.indexOf(',"') + 1, m.lastIndexOf("])"));
    try {
      decodedParts.push(JSON.parse(inner) as string);
    } catch {
      // Ignore malformed chunk.
    }
  }
  if (decodedParts.length === 0) return undefined;

  // Concatenate all decoded RSC payloads so data split across multiple chunks parses intact.
  const combined = decodedParts.join("");
  if (!combined.includes('"benchmarkRows":[')) return undefined;

  const highlightRows = extractBalancedJsonArray(combined, "rows") ?? [];
  const benchmarkRows = extractBalancedJsonArray(combined, "benchmarkRows");
  if (!benchmarkRows || benchmarkRows.length === 0) return undefined;

  const resolved: RawAaRow[] = [];
  for (const item of benchmarkRows) {
    if (typeof item === "string") {
      const refMatch = /:rows:(\d+)$/.exec(item);
      const refIdx = refMatch?.[1] ? Number.parseInt(refMatch[1], 10) : -1;
      const target = refIdx >= 0 ? highlightRows[refIdx] : undefined;
      if (target && typeof target === "object") {
        resolved.push(target as RawAaRow);
      }
    } else if (item && typeof item === "object") {
      resolved.push(item as RawAaRow);
    }
  }
  if (resolved.length > 0) {
    return parseArtificialAnalysisRows(resolved, sourceLabel, syncedAt);
  }
  return undefined;
}

function parseLmArenaCatalog(
  obj: Record<string, unknown>,
  sourceLabel: string,
  syncedAt: string
): ParsedBenchmarkResult | undefined {
  const codingMap =
    obj.coding && typeof obj.coding === "object" && !Array.isArray(obj.coding)
      ? (obj.coding as Record<string, { rating?: number }>)
      : undefined;
  const fullMap =
    obj.full && typeof obj.full === "object" && !Array.isArray(obj.full)
      ? (obj.full as Record<string, { rating?: number }>)
      : undefined;
  const hardMap =
    obj.hard_6 && typeof obj.hard_6 === "object" && !Array.isArray(obj.hard_6)
      ? (obj.hard_6 as Record<string, { rating?: number }>)
      : obj.expert && typeof obj.expert === "object" && !Array.isArray(obj.expert)
        ? (obj.expert as Record<string, { rating?: number }>)
        : undefined;

  const primary = codingMap ?? fullMap;
  if (!primary) return undefined;

  const validPairs = Object.entries(primary)
    .filter(([, val]) => val && typeof val === "object" && typeof val.rating === "number")
    .sort((a, b) => (b[1].rating ?? 0) - (a[1].rating ?? 0));

  if (validPairs.length === 0) return undefined;

  const topRating = validPairs[0]![1].rating ?? 1500;
  const minRating = Math.min(1150, validPairs[Math.min(validPairs.length - 1, 79)]![1].rating ?? 1150);
  const span = Math.max(150, topRating - minRating);
  const scaleElo = (elo: number): number =>
    clampScore(54 + Math.max(0, Math.min(1, (elo - minRating) / span)) * 43);

  const leaderboard: BenchmarkLeaderboardRow[] = [];
  const bestBySlug = new Map<
    string,
    { rating: number; scores: ModelCapabilityScores; ref: string; effortScores: Record<string, EffortCapabilityScores> }
  >();

  // Index ALL models into capability entries so installed models ranked below #80 still match,
  // while capping the UI display leaderboard to top 80 rows.
  validPairs.forEach(([rawModel, stat], idx) => {
    const rating = stat.rating!;
    const hardRating = hardMap?.[rawModel]?.rating ?? rating;
    const fullRating = fullMap?.[rawModel]?.rating ?? rating;

    const effort = /thinking-32k|thinking-max/i.test(rawModel)
      ? "max"
      : /thinking-16k|thinking/i.test(rawModel)
        ? "high"
        : undefined;
    const stripped = rawModel
      .replace(/-thinking(?:-[a-z0-9]+)?$/i, "")
      .replace(/-\d{8}$/, "");
    const slug = normalizeBenchmarkModelName(stripped) ?? toModelSlug(stripped);
    if (!slug) return;

    const base = getBaseSeedForModel(slug);
    const coding = scaleElo(rating);
    const review = scaleElo(hardRating);
    const research = scaleElo(fullRating);
    const testing = clampScore(coding * 0.65 + review * 0.35);

    const scores: ModelCapabilityScores = {
      coding,
      review,
      research,
      testing,
      speed: base.scores.speed,
      costEfficiency: base.scores.costEfficiency
    };

    if (leaderboard.length < 80) {
      leaderboard.push({
        rank: idx + 1,
        model: slug,
        displayName: rawModel,
        ...(effort ? { effort } : {}),
        headlineScore: Math.round(rating),
        headlineUnit: "Elo",
        scores,
        sourceLabel
      });
    }

    const ref = `LMArena Coding: ${Math.round(rating)} Elo`;
    const prev = bestBySlug.get(slug);
    if (!prev) {
      bestBySlug.set(slug, {
        rating,
        scores,
        ref,
        effortScores: effort ? { [effort]: { ...scores } } : {}
      });
    } else {
      if (effort && !prev.effortScores[effort]) {
        prev.effortScores[effort] = { ...scores };
      }
      if (rating > prev.rating) {
        prev.rating = rating;
        prev.scores = scores;
        prev.ref = ref;
      }
    }
  });

  const entries: ModelCapabilityEntry[] = Array.from(bestBySlug.entries()).map(([slug, item]) => {
    const base = getBaseSeedForModel(slug);
    const hasEffortScores = Object.keys(item.effortScores).length > 0;
    return {
      model: slug,
      family: base.family,
      source: "synced",
      sourceLabel,
      scores: item.scores,
      ...(hasEffortScores ? { effortScores: item.effortScores } : {}),
      recommendedScenarios: base.recommendedScenarios,
      recommendedEfforts: base.recommendedEfforts,
      disabledForAuto: false,
      benchmarkRefs: [item.ref],
      updatedAt: syncedAt
    };
  });

  return { entries, leaderboard };
}

function parseGenericCsv(
  rawText: string,
  sourceLabel: string,
  syncedAt: string
): ParsedBenchmarkResult | undefined {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return undefined;

  const headers = parseCsvLine(lines[0]!).map((h) => h.toLowerCase());
  const modelCol = headers.findIndex((h) => /model|name|slug/.test(h));
  const scoreCol = headers.findIndex((h) => /score|rating|elo|resolved|pass|index/.test(h));
  if (modelCol === -1 || scoreCol === -1) return undefined;

  const parsedRows: Array<{ rawName: string; slug: string; rawScore: number }> = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]!);
    const rawName = cols[modelCol] ?? "";
    const rawScore = Number.parseFloat(cols[scoreCol] ?? "");
    if (!rawName || !Number.isFinite(rawScore) || rawScore < 0) continue;
    const slug = normalizeBenchmarkModelName(rawName) ?? toModelSlug(rawName);
    if (!slug) continue;
    parsedRows.push({ rawName, slug, rawScore });
  }
  if (parsedRows.length === 0) return undefined;

  parsedRows.sort((a, b) => b.rawScore - a.rawScore);
  const maxVal = parsedRows[0]!.rawScore;
  const isElo = maxVal > 200;
  // Normalize 0..1 proportions cleanly to 0..100 percentages BEFORE display & calibration.
  const isProportion = !isElo && maxVal <= 1.0 && maxVal > 0;
  const minVal = parsedRows[parsedRows.length - 1]!.rawScore;
  const span = Math.max(isElo ? 150 : 15, maxVal - minVal);

  const leaderboard: BenchmarkLeaderboardRow[] = [];
  const entriesBySlug = new Map<string, ModelCapabilityEntry>();

  parsedRows.forEach((row, idx) => {
    const base = getBaseSeedForModel(row.slug);
    const normalizedDisplay = isProportion ? row.rawScore * 100 : row.rawScore;
    const calibrated = isElo
      ? clampScore(54 + Math.max(0, Math.min(1, (row.rawScore - minVal) / span)) * 43)
      : clampScore(normalizedDisplay);
    const scores: ModelCapabilityScores = {
      ...base.scores,
      coding: calibrated,
      review: clampScore(calibrated * 0.96),
      testing: clampScore(calibrated * 0.98)
    };
    if (leaderboard.length < 80) {
      leaderboard.push({
        rank: idx + 1,
        model: row.slug,
        displayName: row.rawName,
        headlineScore: isElo ? Math.round(normalizedDisplay) : Number(normalizedDisplay.toFixed(1)),
        headlineUnit: isElo ? "Elo" : "%",
        scores,
        sourceLabel
      });
    }
    if (!entriesBySlug.has(row.slug)) {
      entriesBySlug.set(row.slug, {
        model: row.slug,
        family: base.family,
        source: "synced",
        sourceLabel,
        scores,
        recommendedScenarios: base.recommendedScenarios,
        recommendedEfforts: base.recommendedEfforts,
        disabledForAuto: false,
        benchmarkRefs: [
          `${sourceLabel}: ${isElo ? `${Math.round(normalizedDisplay)} Elo` : `${normalizedDisplay.toFixed(1)}%`}`
        ],
        updatedAt: syncedAt
      });
    }
  });

  return {
    entries: Array.from(entriesBySlug.values()),
    leaderboard
  };
}

function parseExternalBenchmarkJson(
  payload: unknown,
  sourceLabel: string,
  syncedAt: string
): ParsedBenchmarkResult {
  if (!payload || typeof payload !== "object") {
    throw new SubmuxError("INVALID_REQUEST", "Benchmark payload must be a JSON object.", 400);
  }
  const obj = payload as Record<string, unknown>;

  // Format 1: Direct Artificial Analysis JSON `{ benchmarkRows: [...] }`.
  if (Array.isArray(obj.benchmarkRows) && obj.benchmarkRows.length > 0) {
    return parseArtificialAnalysisRows(obj.benchmarkRows as RawAaRow[], sourceLabel, syncedAt);
  }

  // Format 2: AI Model Index / LiveCodeBench `{ models: [{ name, score, slug?, creator? }] }`.
  if (
    Array.isArray(obj.models) &&
    obj.models.length > 0 &&
    typeof (obj.models[0] as Record<string, unknown>)?.score === "number" &&
    typeof (obj.models[0] as Record<string, unknown>)?.model !== "string"
  ) {
    const rawModels = (obj.models as Array<Record<string, unknown>>)
      .filter((m) => typeof m.score === "number" && Number.isFinite(m.score) && (m.score as number) >= 0)
      .sort((a, b) => (b.score as number) - (a.score as number));

    // Normalize 0..1 proportions (e.g. LiveCodeBench `0.917`) to 0..100 percentages BEFORE display & calibration!
    const maxRawScore = rawModels.length > 0 ? Number(rawModels[0]!.score) : 0;
    const isProportion = maxRawScore > 0 && maxRawScore <= 1.0;

    const leaderboard: BenchmarkLeaderboardRow[] = [];
    const entriesBySlug = new Map<string, ModelCapabilityEntry>();

    rawModels.forEach((item, idx) => {
      const rawName = String(item.name ?? item.slug ?? "").trim();
      if (!rawName) return;
      const rawScore = Number(item.score);
      const scorePct = isProportion ? rawScore * 100 : rawScore;
      const slug =
        normalizeBenchmarkModelName(rawName) ??
        normalizeBenchmarkModelName(String(item.slug ?? "")) ??
        toModelSlug(rawName);
      if (!slug) return;

      const creator = typeof item.creator === "string" && item.creator.trim() ? item.creator.trim() : undefined;
      const base = getBaseSeedForModel(slug);
      const calibratedCoding = clampScore(Math.min(98, 42 + scorePct * 0.62));
      const calibratedTesting = clampScore(Math.min(97, 40 + scorePct * 0.6));
      const scores: ModelCapabilityScores = {
        ...base.scores,
        coding: calibratedCoding,
        testing: calibratedTesting
      };

      if (leaderboard.length < MAX_PERSISTED_LEADERBOARD_ROWS) {
        leaderboard.push({
          rank: typeof item.rank === "number" ? item.rank : idx + 1,
          model: slug,
          displayName: rawName,
          ...(creator ? { agent: creator } : {}),
          headlineScore: Number(scorePct.toFixed(1)),
          headlineUnit: "%",
          scores,
          sourceLabel
        });
      }

      if (!entriesBySlug.has(slug)) {
        entriesBySlug.set(slug, {
          model: slug,
          family: base.family,
          source: "synced",
          sourceLabel,
          scores,
          recommendedScenarios: base.recommendedScenarios,
          recommendedEfforts: base.recommendedEfforts,
          disabledForAuto: false,
          benchmarkRefs: [`${sourceLabel}: ${scorePct.toFixed(1)}%`],
          updatedAt: syncedAt
        });
      }
    });

    if (leaderboard.length > 0) {
      return {
        entries: Array.from(entriesBySlug.values()),
        leaderboard
      };
    }
  }

  // Format 3: Native submux capability JSON `{ models: [{ model, scores }] }` or `{ entries: [...] }`.
  const nativeList = Array.isArray(obj.models)
    ? obj.models
    : Array.isArray(obj.entries)
      ? obj.entries
      : undefined;
  if (nativeList && nativeList.length > 0) {
    const entries: ModelCapabilityEntry[] = [];
    const leaderboard: BenchmarkLeaderboardRow[] = [];
    for (const raw of nativeList) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const model = typeof item.model === "string" ? item.model.trim() : "";
      if (!model) continue;
      const base = getBaseSeedForModel(model);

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
        family:
          typeof item.family === "string" && item.family.trim() ? item.family.trim() : base.family,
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

      leaderboard.push({
        rank: leaderboard.length + 1,
        model,
        displayName: model,
        headlineScore: parsedScores.coding,
        headlineUnit: "pts",
        scores: parsedScores,
        sourceLabel
      });
    }
    if (entries.length > 0) {
      leaderboard.sort((a, b) => b.headlineScore - a.headlineScore);
      leaderboard.forEach((row, i) => {
        row.rank = i + 1;
      });
      return { entries, leaderboard: leaderboard.slice(0, MAX_PERSISTED_LEADERBOARD_ROWS) };
    }
  }

  // Format 4: Official SWE-bench `leaderboards.json` (`{ leaderboards: [{ name, results: [...] }] }`).
  if (Array.isArray(obj.leaderboards)) {
    const bestResolvedByModel = new Map<
      string,
      { resolved: number; boardName: string; agent?: string; displayName: string }
    >();
    // Prefer strictly "Verified" board when available so different splits aren't mixed together.
    const verifiedBoards = obj.leaderboards.filter((board) => {
      if (!board || typeof board !== "object") return false;
      return String((board as Record<string, unknown>).name ?? "").toLowerCase() === "verified";
    });
    const bashBoards = obj.leaderboards.filter((board) => {
      if (!board || typeof board !== "object") return false;
      const name = String((board as Record<string, unknown>).name ?? "").toLowerCase();
      return name === "bash only" || name === "bash-only";
    });
    const targetBoards =
      verifiedBoards.length > 0
        ? verifiedBoards
        : bashBoards.length > 0
          ? bashBoards
          : obj.leaderboards.slice(0, 1);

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

        const tags = Array.isArray(r.tags)
          ? r.tags.filter((t): t is string => typeof t === "string")
          : [];
        const rawName = typeof r.name === "string" ? r.name.trim() : "";
        const candidates = [...tags, rawName, typeof r.folder === "string" ? r.folder : ""];
        let slug: string | undefined;
        for (const text of candidates) {
          slug = normalizeBenchmarkModelName(text);
          if (slug) break;
        }
        if (!slug) continue;

        const prev = bestResolvedByModel.get(slug);
        if (!prev || rawResolved > prev.resolved) {
          bestResolvedByModel.set(slug, {
            resolved: rawResolved,
            boardName,
            ...(rawName ? { agent: rawName.slice(0, 48) } : {}),
            displayName: slug
          });
        }
      }
    }

    const sortedStats = Array.from(bestResolvedByModel.entries()).sort(
      (a, b) => b[1].resolved - a[1].resolved
    );
    const entries: ModelCapabilityEntry[] = [];
    const leaderboard: BenchmarkLeaderboardRow[] = [];

    sortedStats.forEach(([slug, stat], idx) => {
      const base = getBaseSeedForModel(slug);
      const calibratedCoding = clampScore(Math.min(98, 52 + stat.resolved * 0.56));
      const calibratedTesting = clampScore(Math.min(97, 50 + stat.resolved * 0.55));
      const scores: ModelCapabilityScores = {
        ...base.scores,
        coding: calibratedCoding,
        testing: calibratedTesting
      };

      entries.push({
        model: slug,
        family: base.family,
        source: "synced",
        sourceLabel: `SWE-bench (${stat.boardName})`,
        scores,
        recommendedScenarios: base.recommendedScenarios,
        recommendedEfforts: base.recommendedEfforts,
        disabledForAuto: false,
        benchmarkRefs: [`SWE-bench ${stat.boardName}: ${stat.resolved.toFixed(1)}%`],
        updatedAt: syncedAt
      });

      leaderboard.push({
        rank: idx + 1,
        model: slug,
        displayName: stat.displayName,
        ...(stat.agent ? { agent: stat.agent } : {}),
        headlineScore: Number(stat.resolved.toFixed(1)),
        headlineUnit: "%",
        scores,
        sourceLabel: `SWE-bench (${stat.boardName})`
      });
    });

    if (entries.length > 0) {
      return { entries, leaderboard };
    }
  }

  // Format 5: Official LMArena arena-catalog (`leaderboard-text.json`).
  const lmParsed = parseLmArenaCatalog(obj, sourceLabel, syncedAt);
  if (lmParsed && lmParsed.entries.length > 0) {
    return lmParsed;
  }

  throw new SubmuxError(
    "INVALID_REQUEST",
    "Unrecognized benchmark schema. Supported: Artificial Analysis, LMArena, SWE-bench, LiveCodeBench, Submux JSON, or CSV.",
    400
  );
}

export function parseExternalBenchmarkText(
  rawText: string,
  sourceLabel: string,
  syncedAt: string
): ParsedBenchmarkResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new SubmuxError("INVALID_REQUEST", "Benchmark response body is empty.", 400);
  }

  // 1. Try JSON first.
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const json = JSON.parse(trimmed) as unknown;
      return parseExternalBenchmarkJson(json, sourceLabel, syncedAt);
    } catch (err) {
      if (err instanceof SubmuxError) throw err;
    }
  }

  // 2. Try Artificial Analysis Next.js RSC HTML.
  const aaParsed = tryParseArtificialAnalysisHtml(rawText, sourceLabel, syncedAt);
  if (aaParsed) {
    return aaParsed;
  }

  // 3. Try CSV leaderboard (e.g. Hugging Face Arena CSV).
  const csvParsed = parseGenericCsv(rawText, sourceLabel, syncedAt);
  if (csvParsed) {
    return csvParsed;
  }

  throw new SubmuxError(
    "INVALID_REQUEST",
    `Unable to parse benchmark payload from '${sourceLabel}'.`,
    400
  );
}

export class CapabilityCatalog {
  public readonly filePath: string;
  private synced?: PersistedSyncedCatalog;
  private syncedFileMtimeMs = -1;

  constructor(dataDir: string) {
    const resolvedDir = path.resolve(dataDir);
    fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
    this.filePath = path.join(resolvedDir, "capabilities.json");
    this.loadSyncedFromDisk();
  }

  private reloadIfDiskChanged(): void {
    if (!fs.existsSync(this.filePath)) {
      if (this.synced !== undefined) {
        this.synced = undefined;
        this.syncedFileMtimeMs = -1;
      }
      return;
    }
    try {
      const mtime = fs.statSync(this.filePath).mtimeMs;
      if (mtime !== this.syncedFileMtimeMs) {
        this.loadSyncedFromDisk();
      }
    } catch {
      // Ignore stat race.
    }
  }

  private loadSyncedFromDisk(): void {
    if (!fs.existsSync(this.filePath)) {
      this.synced = undefined;
      this.syncedFileMtimeMs = -1;
      return;
    }
    try {
      const stat = fs.statSync(this.filePath);
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as unknown;
      this.synced = PersistedSyncedCatalogSchema.parse(raw);
      this.syncedFileMtimeMs = stat.mtimeMs;
    } catch {
      this.synced = undefined;
      this.syncedFileMtimeMs = -1;
    }
  }

  public getSyncedMeta(): {
    syncedAt?: string;
    syncSource?: string;
    syncSourceLabel?: string;
    syncSourceUrl?: string;
    syncedModelCount: number;
  } {
    this.reloadIfDiskChanged();
    return {
      ...(this.synced?.syncedAt ? { syncedAt: this.synced.syncedAt } : {}),
      ...(this.synced?.syncSource ? { syncSource: this.synced.syncSource } : {}),
      ...(this.synced?.syncSourceLabel ? { syncSourceLabel: this.synced.syncSourceLabel } : {}),
      ...(this.synced?.syncSourceUrl ? { syncSourceUrl: this.synced.syncSourceUrl } : {}),
      syncedModelCount: this.synced?.leaderboard.length || this.synced?.entries.length || 0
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
    this.reloadIfDiskChanged();
    const lookupKeys = buildModelLookupCandidates(modelSlug);
    const syncedEntries = this.synced?.entries ?? [];
    let syncedMatch: ModelCapabilityEntry | undefined;
    for (const key of lookupKeys) {
      syncedMatch = syncedEntries.find((e) => e.model.toLowerCase() === key);
      if (syncedMatch) break;
    }
    if (!syncedMatch) {
      // Allow versioned-date matches like `deepseek-v4.1-flash` -> `deepseek-v4.1-flash-1017`.
      const strippedSlug = lookupKeys[lookupKeys.length - 1] ?? "";
      if (strippedSlug.length >= 6) {
        syncedMatch = syncedEntries.find(
          (e) =>
            e.model.toLowerCase().startsWith(`${strippedSlug}-`) ||
            strippedSlug.startsWith(`${e.model.toLowerCase()}-`)
        );
      }
    }

    let curatedSeed: CuratedCapabilitySeed | undefined;
    for (const key of lookupKeys) {
      curatedSeed = CURATED_BY_SLUG.get(key);
      if (curatedSeed) break;
    }

    let base: ModelCapabilityEntry;
    if (syncedMatch) {
      base = structuredClone(syncedMatch);
      base.model = modelSlug;
      // Backfill per-effort costUsd / wallTimeSec from persisted leaderboard rows if synced prior to v0.6.0.
      const boardRows = this.synced?.leaderboard ?? [];
      for (const row of boardRows) {
        if (!lookupKeys.includes(row.model.toLowerCase())) continue;
        if (base.costUsd === undefined && row.costUsd !== undefined) base.costUsd = row.costUsd;
        if (base.wallTimeSec === undefined && row.wallTimeSec !== undefined) {
          base.wallTimeSec = row.wallTimeSec;
        }
        if (row.effort && base.effortScores?.[row.effort.toLowerCase()]) {
          const effTarget = base.effortScores[row.effort.toLowerCase()]!;
          if (effTarget.costUsd === undefined && row.costUsd !== undefined) {
            effTarget.costUsd = row.costUsd;
          }
          if (effTarget.wallTimeSec === undefined && row.wallTimeSec !== undefined) {
            effTarget.wallTimeSec = row.wallTimeSec;
          }
        }
      }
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

    const lower = modelSlug.toLowerCase();
    const override =
      overrides?.[modelSlug] ??
      Object.entries(overrides ?? {}).find(([k]) => lookupKeys.includes(k.toLowerCase()))?.[1];

    if (!override) {
      return base;
    }

    // Preserve untouched per-effort measured scores; only patch score dimensions the user actually overrode!
    let mergedEffortScores = base.effortScores ? structuredClone(base.effortScores) : undefined;
    if (mergedEffortScores) {
      for (const effKey of Object.keys(mergedEffortScores)) {
        const effObj = mergedEffortScores[effKey]!;
        if (override.coding !== undefined) effObj.coding = override.coding;
        if (override.review !== undefined) effObj.review = override.review;
        if (override.research !== undefined) effObj.research = override.research;
        if (override.testing !== undefined) effObj.testing = override.testing;
        if (override.speed !== undefined) effObj.speed = override.speed;
        if (override.costEfficiency !== undefined) effObj.costEfficiency = override.costEfficiency;
      }
    }

    const hasScoreOverride =
      override.coding !== undefined ||
      override.review !== undefined ||
      override.research !== undefined ||
      override.testing !== undefined ||
      override.speed !== undefined ||
      override.costEfficiency !== undefined ||
      (override.recommendedScenarios !== undefined && override.recommendedScenarios.length > 0);

    return {
      ...base,
      ...(mergedEffortScores ? { effortScores: mergedEffortScores } : {}),
      source: hasScoreOverride ? "override" : base.source,
      sourceLabel: hasScoreOverride
        ? override.note
          ? `User Override (${override.note})`
          : "User Override"
        : base.sourceLabel,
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
    this.reloadIfDiskChanged();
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
      entries,
      leaderboard: this.synced?.leaderboard ?? []
    };
  }

  public async syncBenchmarks(
    request: SyncBenchmarksRequest = {},
    opts: { timeoutMs?: number; fetchFn?: typeof fetch } = {}
  ): Promise<{ syncedCount: number; syncedAt: string; syncSource: string; syncSourceLabel: string }> {
    const syncedAt = new Date().toISOString();
    let rawText: string;
    let syncSource: string;
    let syncSourceLabel: string;
    let syncSourceUrl: string;

    if (request.filePath) {
      const resolvedFile = path.resolve(request.filePath);
      if (!fs.existsSync(resolvedFile)) {
        throw new SubmuxError(
          "INVALID_REQUEST",
          `Benchmark file does not exist: ${resolvedFile}`,
          404
        );
      }
      rawText = fs.readFileSync(resolvedFile, "utf8");
      syncSource = `file:${path.basename(resolvedFile)}`;
      syncSourceLabel = path.basename(resolvedFile);
      syncSourceUrl = resolvedFile;
    } else {
      const presetKey: BenchmarkPreset = request.preset ?? "artificial-analysis";
      const presetMeta = BENCHMARK_PRESET_META[presetKey];
      const targetUrl = request.url ?? presetMeta.url;
      syncSource = request.url ? "custom" : presetKey;
      syncSourceLabel = request.url ? new URL(request.url).hostname : presetMeta.label;
      // Strip query string / credentials before persisting URL metadata to disk.
      syncSourceUrl = sanitizeUrlForPersistence(targetUrl);

      const timeoutMs = opts.timeoutMs ?? 15_000;
      let res: { status: number; ok: boolean; text: string };
      try {
        res = await fetchTextWithProxy({
          url: targetUrl,
          method: "GET",
          headers: {
            Accept: "application/json, text/html, text/csv, text/plain;q=0.8",
            "User-Agent": "submux-benchmark-sync/0.3"
          },
          timeoutMs,
          allowPrivateTargets: false,
          ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {})
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new SubmuxError(
          "BACKEND_UNAVAILABLE",
          `Failed to fetch benchmark feed (${syncSourceLabel}): ${msg}`,
          502
        );
      }
      if (!res.ok) {
        throw new SubmuxError(
          "BACKEND_UNAVAILABLE",
          `Benchmark feed returned HTTP ${res.status} (${syncSourceLabel}).`,
          502
        );
      }
      rawText = res.text;
    }

    const parsed = parseExternalBenchmarkText(rawText, syncSourceLabel, syncedAt);
    const persisted: PersistedSyncedCatalog = {
      schemaVersion: 1,
      syncedAt,
      syncSource,
      syncSourceLabel,
      syncSourceUrl,
      entries: parsed.entries,
      leaderboard: parsed.leaderboard.slice(0, MAX_PERSISTED_LEADERBOARD_ROWS)
    };
    atomicWriteFileSync(this.filePath, `${JSON.stringify(persisted, null, 2)}\n`, 0o600);
    this.synced = persisted;
    try {
      this.syncedFileMtimeMs = fs.statSync(this.filePath).mtimeMs;
    } catch {
      this.syncedFileMtimeMs = Date.now();
    }

    return {
      syncedCount: parsed.leaderboard.length || parsed.entries.length,
      syncedAt,
      syncSource,
      syncSourceLabel
    };
  }
}
