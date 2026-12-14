// A closed public format. Never copy prompts, patches, plans, error text or paths.
import { createHash } from "node:crypto";
import { z } from "zod";
import { stages } from "./mcp-observer.mjs";
import { discoveryBaseline, discoveryOrder, finishBaseline, finishPins } from "./module-cases.mjs";
import { armOrder, arms } from "./repository-study.mjs";
import { AUTO_ROUTING_STRATEGIES, HOST_ROLES, PermissionLevelSchema, RUN_STATUSES } from "../../dist/shared/schema.js";
import { resolveModelPricing } from "./isolated-sandbox.mjs";

const count = z.int().nonnegative();
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const tokens = z.tuple([count, count, count]).nullable();
const model = z.string().refine(name => name === "unknown" || !!resolveModelPricing(name));
const child = z.object({
  model, tokens, enqueuedMs: count.nullable(), startedMs: count.nullable(), finishedMs: count.nullable(),
  firstEventMs: count.nullable(), status: z.enum(RUN_STATUSES).optional(),
  processStartMs: count.nullable().optional(), permission: PermissionLevelSchema.optional(),
  probeMs: count.optional(), routingMs: count.optional(), queuedMs: count.nullable().optional()
});
const arm = z.object({
  wallMs: count, timedOut: z.boolean(), hostCompleted: z.boolean().nullable(),
  agentTurns: count.nullable(), hostToolCalls: count.nullable(), workspaceChanged: z.boolean().nullable(),
  toolEvents: z.object({ status: count, run: count, wait: count, cancel: count, failed: count, unnamed: count,
    deniedActions: count.optional(), submuxDenied: count.optional() }).nullable(),
  hostOutcome: z.enum(["timeout", "answered", "empty", "launch_error", "no_activity", "interrupted"]).optional(),
  mcpStages: z.object(Object.fromEntries(stages.map(k =>
    [k, ["deadline", "budget", "assist", "assist_skipped"].includes(k) ? count.optional() : count]))).nullish(),
  moduleTests: z.object({ passed: z.array(hash), failed: z.array(hash) }).nullish(),
  finish: z.object({ afterLastToolMs: count.nullable(), afterEditToolMs: count.nullable(),
    toolsAfterEdit: count.nullable() }).optional(),
  writes: z.object({ sourceFiles: count, testFiles: count, testsOk: z.boolean(), testsPassed: count.nullable() }).nullish(),
  usageIncomplete: z.boolean().nullable(), retryMs: count, retries: count,
  delegatedRunCount: count, hostTokens: tokens, childTokens: z.array(child),
  checks: z.tuple([count, count.positive()]).optional(), gradeError: z.boolean().optional(),
  resolved: z.boolean().optional(), patchBytes: count.optional(), patchSha256: hash.optional(),
  graderError: z.boolean().optional()
});
const task = z.string().regex(/^(C[123]|(?:astropy__astropy|matplotlib__matplotlib|mwaskom__seaborn|pydata__xarray|scikit-learn__scikit-learn|django__django|sympy__sympy|sphinx-doc__sphinx|pytest-dev__pytest|pylint-dev__pylint|psf__requests|pallets__flask)-\d+)$/);
const pair = z.object({
  id: task, order: z.array(z.enum(["control", "treatment", "explicit"])).min(2).max(3),
  tree: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/).optional(),
  imageId: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional(),
  control: arm, treatment: arm, explicit: arm.optional()
});
const runtime = z.object({
  revision: z.enum(["composite-api-v2", "swebench-verified-v1", "swebench-triples-v1", "swebench-discovery-v1", "swebench-finish-v1"]),
  harnessSha256: hash,
  baseline: z.object({ version, buildSha256: hash }).optional(),
  platform: z.enum(["darwin", "linux", "win32"]), arch: z.enum(["arm64", "x64", "arm", "ia32", "riscv64"]),
  node: version, agy: version.nullable(), codex: version.nullable(),
  catalogSha256: hash.nullable(), catalogPinned: z.literal(true).optional(),
  cuePanel: z.enum(["a", "b"]).optional(),
  moduleInputs: z.array(z.tuple([hash, hash])).optional(),
  allowSubmuxTools: z.boolean().optional(), macosKeychain: z.boolean(), empiricalCalibration: z.literal(false),
  ids: z.array(task), datasetSha256: hash.optional(), harnessVersion: version.optional()
});
const evidence = z.object({
  format: z.enum(["submux.bench.v1", "submux.bench.v2"]),
  suite: z.enum(["composite", "swebench"]),
  source: z.enum(["run", "regrade", "archive"]),
  stage: z.enum(["baseline", "intermediate", "experiment"]).optional(),
  version: version.nullable(), buildSha256: hash.nullable(),
  config: z.object({
    host: model, hostSha256: hash, backend: z.literal("codex-only"), timeoutMs: count.positive(),
    strategy: z.enum(AUTO_ROUTING_STRATEGIES), hostRole: z.enum(HOST_ROLES), maxConcurrent: count.positive(),
    seed: z.int().optional(), protocol: runtime.nullable()
  }),
  pairs: z.array(pair).min(1)
});

const priced = name => resolveModelPricing(name) ? name.toLowerCase() : "unknown";
const triple = u => u ? [u.uncachedInputTokens, u.cachedInputTokens, u.outputTokens] : null;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function settings(config) {
  return {
    host: priced(config.hostModel), hostSha256: createHash("sha256").update(config.hostModel).digest("hex"),
    backend: config.subagentBackend, strategy: config.strategy, hostRole: config.hostRole,
    maxConcurrent: config.maxConcurrent, timeoutMs: config.timeoutMs, seed: config.seed,
    protocol: config.protocol ?? null
  };
}

function project(entry, suite, official, id, archived = false) {
  const counts = archived ? entry.checks?.split("/").map(Number) :
    [entry.grade?.passedCount, entry.grade?.totalCount];
  if (suite === "composite" && !archived && entry.grade?.passed !== (counts[0] === counts[1])) {
    throw new Error("Grade contradicts check counts.");
  }
  if (official && (!official.submitted_ids?.includes(id) ||
      official.resolved_ids?.includes(id) !== entry.resolved)) throw new Error("Official grade mismatch.");
  return {
    wallMs: entry.wallMs, timedOut: entry.timedOut, hostCompleted: entry.hostCompleted ?? null,
    agentTurns: entry.agentTurns ?? null, hostToolCalls: entry.hostToolCalls ?? null,
    hostOutcome: entry.hostOutcome, mcpStages: entry.mcpStages, moduleTests: entry.moduleTests, writes: entry.writes,
    finish: entry.finish,
    toolEvents: entry.toolEvents ?? null, workspaceChanged: entry.workspaceChanged ?? null,
    usageIncomplete: entry.usageIncomplete ?? null, retryMs: entry.retryMs ?? 0, retries: entry.zeroTokenRetries ?? 0,
    delegatedRunCount: entry.delegatedRunCount,
    hostTokens: archived ? entry.hostTokens : triple(entry.hostUsage),
    childTokens: (archived ? entry.childTokens : entry.subagentRuns).map(c => ({
      model: priced(c.model), tokens: archived ? c.tokens : triple(c.usage),
      enqueuedMs: c.enqueuedMs ?? null, startedMs: c.startedMs ?? null, finishedMs: c.finishedMs ?? null,
      firstEventMs: c.timing?.firstEventMs ?? null, status: c.status, processStartMs: c.timing?.processStartMs,
      permission: c.permission, probeMs: c.timing?.probeMs, routingMs: c.timing?.routingMs, queuedMs: c.timing?.queuedMs
    })),
    ...(suite === "composite" ? { checks: counts, gradeError: entry.grade?.score === "grade_error" } :
      { patchBytes: entry.patchBytes, patchSha256: entry.patchSha256, resolved: entry.resolved,
        graderError: official ? ["error_ids", "infra_failure_ids", "incomplete_ids"].some(k => official[k]?.includes(id)) : undefined })
  };
}

function validate(input) {
  const record = evidence.parse(input);
  const { config, pairs, suite } = record;
  const ids = pairs.map(p => p.id);
  if (new Set(ids).size !== ids.length) throw new Error("Duplicate task IDs.");
  if (config.protocol && (!same(config.protocol.ids, ids) || !config.protocol.revision.startsWith(suite + "-"))) {
    throw new Error("Protocol does not match the completed sample.");
  }
  const three = record.format === "submux.bench.v2";
  const study = config.protocol?.revision === "swebench-triples-v1";
  const finish = config.protocol?.revision === "swebench-finish-v1";
  const discovery = finish || config.protocol?.revision === "swebench-discovery-v1";
  const previous = finish ? finishBaseline : discoveryBaseline;
  if (finish && !same(ids, Object.keys(finishPins).slice(0, ids.length))) throw new Error("Unexpected finish cases.");
  const moduleInputs = config.protocol?.moduleInputs;
  if (discovery !== !!config.protocol?.baseline || (discovery && (!moduleInputs || !config.protocol.catalogPinned ||
      typeof config.protocol.allowSubmuxTools !== "boolean" || !record.version ||
      !same(config.protocol.baseline, previous) || record.buildSha256 === previous.buildSha256))) {
    throw new Error("Invalid discovery comparison.");
  }
  if (moduleInputs && (!(study || discovery) || config.protocol.cuePanel || moduleInputs.length < ids.length)) {
    throw new Error("Inconsistent module trial inputs.");
  }
  if ((three && !config.protocol) || (suite === "swebench" && three !== study)) {
    throw new Error("A three-arm sample needs the matching protocol.");
  }
  if ((study || discovery) && !(config.protocol.harnessVersion && config.protocol.datasetSha256 && record.buildSha256)) {
    throw new Error("Missing study provenance.");
  }
  const expected = three ? arms : arms.slice(0, 2);
  for (const [index, row] of pairs.entries()) {
    if (three !== !!row.explicit || row.order.length !== expected.length || expected.some(k => !row.order.includes(k))) {
      throw new Error("Incomplete benchmark arm order.");
    }
    if (!discovery && row.control.delegatedRunCount) throw new Error("Control unexpectedly delegated.");
    const expectedOrder = discovery ? discoveryOrder(index) : armOrder(index, true);
    if ((study || discovery) && (!row.tree || !row.imageId || !same(row.order, expectedOrder))) {
      throw new Error("Missing study snapshot or incorrect arm order.");
    }
    for (const name of expected) {
      const a = row[name];
      const f = a.finish;
      if (!!f !== finish || (f && (f.afterLastToolMs > a.wallMs || f.afterEditToolMs > a.wallMs ||
          (f.afterEditToolMs == null) !== (f.toolsAfterEdit == null) ||
          (f.afterEditToolMs != null && (f.afterLastToolMs == null || f.afterLastToolMs > f.afterEditToolMs ||
            f.toolsAfterEdit >= a.hostToolCalls))))) {
        throw new Error("Invalid finish timing.");
      }
      if (!!moduleInputs !== (a.moduleTests !== undefined)) throw new Error("Missing or unexpected module checks.");
      if (discovery && a.mcpStages) {
        const { assist, assist_skipped, submit } = a.mcpStages;
        if (assist == null || assist_skipped == null || assist > submit || assist_skipped > assist ||
            (!finish && name === "control" && assist)) throw new Error("Inconsistent discovery observations.");
      }
      if ((three || discovery) && (a.retries || !a.hostOutcome || (!discovery && name === "control" && a.mcpStages != null) ||
          a.timedOut !== (a.hostOutcome === "timeout") ||
          a.hostCompleted !== ["empty", "answered"].includes(a.hostOutcome))) {
        throw new Error(discovery ? "Invalid discovery observations." : "Invalid three-arm observations.");
      }
      if (a.childTokens.length !== a.delegatedRunCount || (a.hostCompleted && a.timedOut) || a.retryMs > a.wallMs) {
        throw new Error("Inconsistent run observations.");
      }
      if (suite === "composite") {
        if (a.resolved !== undefined || a.patchBytes !== undefined || a.patchSha256 || a.graderError !== undefined) {
          throw new Error("Unexpected patch grade in composite sample.");
        }
        const total = { C1: 12, C2: 13, C3: 6 }[row.id];
        if (!a.checks || a.checks[1] !== total || a.checks[0] > total) throw new Error("Invalid composite checks.");
      } else if (row.id.startsWith("C") || a.resolved === undefined || a.patchBytes === undefined ||
                 (a.resolved && (!a.patchBytes || a.graderError)) ||
                 ((study || discovery) && (!a.patchSha256 || a.graderError === undefined || a.checks || a.writes))) {
        throw new Error("Invalid SWE-bench grade.");
      }
    }
  }
  return record;
}

export function normalize(input) {
  if (input.format) return validate(input);
  const suite = { "isolated-swebench-verified": "swebench", "isolated-multi-module-composite": "composite" }[input.suite];
  if (!suite || !Array.isArray(input.tasks)) throw new Error("Expected a completed benchmark report or public sample.");
  return validate({
    format: input.config?.withExplicit ? "submux.bench.v2" : "submux.bench.v1", suite, source: input.regradedAt ? "regrade" : "run",
    version: input.submuxVersion ?? null, buildSha256: input.buildSha256 ?? null, config: settings(input.config),
    pairs: input.tasks.map(row => {
      const id = suite === "composite" ? row.taskId : row.instanceId;
      return { id, order: row.executionOrder, tree: row.tree, imageId: row.imageId,
        control: project(row.control, suite, input.summary?.control?.officialHarnessReport, id),
        treatment: project(row.treatment, suite, input.summary?.treatment?.officialHarnessReport, id),
        ...(row.explicit ? { explicit: project(row.explicit, suite, input.summary?.explicit?.officialHarnessReport, id) } : {}) };
    })
  });
}

// Older samples have no reliable host completion or final usage markers.
export function historical(input) {
  if (!same(input.tokenOrder, ["uncachedInput", "cachedInput", "output"]) ||
      input.empiricalCalibration !== false || input.backend !== "codex") throw new Error("Unknown archive layout.");
  function convert(suite, { pairs, stage }) {
    return validate({
      format: "submux.bench.v1", source: "archive", suite, stage,
      version: null, buildSha256: null,
      config: settings({ hostModel: input.host, subagentBackend: "codex-only", strategy: input.strategy,
        hostRole: "sub-full", maxConcurrent: 4, timeoutMs: input[suite].timeoutMs, seed: input[suite].seed }),
      pairs: pairs.map(row => ({ id: row.id, order: row.order,
        control: project(row.control, suite, null, row.id, true), treatment: project(row.treatment, suite, null, row.id, true) }))
    });
  }
  return [convert("swebench", input.swebench), ...input.composite.attempts.map(a => convert("composite", a))];
}

export function assertComparable(before, after) {
  const key = sample => [sample.suite, sample.config, sample.pairs.map(p => [p.id, p.order, p.tree, p.imageId])];
  if (!before.config.protocol?.agy || !before.config.protocol.codex ||
      (before.suite === "swebench" && (!before.config.protocol.harnessVersion || !before.config.protocol.datasetSha256)) || !before.buildSha256 || !after.buildSha256 ||
      !same(key(before), key(after))) {
    throw new Error("Comparison requires matching protocol, environment, host, settings, task IDs and arm order.");
  }
}
