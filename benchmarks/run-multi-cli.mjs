#!/usr/bin/env node
/**
 * Reproducible N=12 Multi-CLI Mixed Pool Benchmark for submux
 *
 * Probes ALL ready Phase 1 Agent CLIs on the machine (Antigravity/agy, Codex,
 * Kimi Code, Grok Build, OpenCode, Pi, Qoder), enables every ready CLI in
 * submux Smart Routing (Balanced, Top-4 per provider, Effort Pareto Pruning,
 * empiricalCalibration=false), and runs the exact same 12 objectively graded
 * `mini-ledger` tasks end-to-end.
 *
 * Purpose:
 *   Validates real-world multi-CLI pool reliability, permission safety clamping
 *   (read-only vs write/exec), cross-CLI routing diversity, wall time, and pass rate.
 *
 * Usage:
 *   node benchmarks/run-multi-cli.mjs --dry-run
 *   node benchmarks/run-multi-cli.mjs [--strategy balanced] [--out benchmarks/results/multi-cli-v0.7.2.json]
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createDefaultAdapterRegistry } from "../dist/adapters/registry.js";
import { previewAutoRoute } from "../dist/daemon/auto-router.js";
import { CapabilityCatalog } from "../dist/daemon/capability-catalog.js";
import { createDefaultConfig } from "../dist/shared/schema.js";
import {
  BENCHMARK_TASKS,
  computeNormalizedTokenCost,
  median,
  prepareIsolatedWorkspace
} from "./run-same-family.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    tasks: null,
    strategy: "balanced",
    hostRole: "sub-full",
    timeoutMs: 240_000,
    out: path.join(__dirname, "results", "multi-cli-latest.json")
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--tasks" && argv[i + 1]) opts.tasks = argv[++i].split(",").map((s) => s.trim());
    else if (arg === "--strategy" && argv[i + 1]) opts.strategy = argv[++i];
    else if (arg === "--host-role" && argv[i + 1]) opts.hostRole = argv[++i];
    else if (arg === "--timeout-ms" && argv[i + 1]) opts.timeoutMs = Number(argv[++i]);
    else if (arg === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selectedTasks = opts.tasks
    ? BENCHMARK_TASKS.filter((t) => opts.tasks.includes(t.id))
    : BENCHMARK_TASKS;

  const registry = createDefaultAdapterRegistry();
  const allProbes = await registry.probeAll({ force: true });
  const readyBackends = Object.values(allProbes)
    .filter((p) => p.available && p.models.length > 0)
    .map((p) => ({
      backend: p.backend,
      version: p.version ?? "unknown",
      modelCount: p.models.length,
      supportedPermissions: p.supportedPermissions
    }));

  if (readyBackends.length === 0) {
    console.error("No ready Phase 1 Agent CLIs found.");
    process.exit(1);
  }

  const capDir = fs.existsSync(path.join(os.homedir(), ".submux", "capabilities.json"))
    ? path.join(os.homedir(), ".submux")
    : fs.mkdtempSync(path.join(os.tmpdir(), "submux-multi-bench-caps-"));
  const catalog = new CapabilityCatalog(capDir);

  const config = createDefaultConfig();
  config.routing.mode = "smart";
  config.routing.strategy = opts.strategy;
  config.routing.hostRole = opts.hostRole;
  config.routing.topModelsPerProvider = 4;
  config.routing.pruneInferiorEfforts = true;
  config.routing.disabledBackends = [];
  config.routing.enableEmpiricalCalibration = false;

  console.log(`\n=== submux Multi-CLI Mixed Pool Benchmark (N=${selectedTasks.length}) ===`);
  console.log(
    `Ready CLIs (${readyBackends.length}): ${readyBackends
      .map((b) => `${b.backend}@${b.version}(${b.modelCount})`)
      .join(", ")}`
  );
  console.log(
    `Routing: Smart Routing (strategy=${opts.strategy}, hostRole=${opts.hostRole}, Top-4 + Pareto, empirical=off)\n`
  );

  if (opts.dryRun) {
    console.log("Task | Category | Perm            | Classified               | Selected Backend / Model @ Effort");
    console.log("-----|----------|-----------------|--------------------------|-----------------------------------------------");
    for (const task of selectedTasks) {
      const route = await previewAutoRoute({
        config,
        request: { prompt: task.prompt, permission: task.permission },
        catalog,
        getBackendProbe: (id) => allProbes[id],
        getAllBackendProbes: () => allProbes
      });
      console.log(
        `${task.id.padEnd(4)} | ${task.category.padEnd(8)} | ${task.permission.padEnd(15)} | ` +
          `${`${route.classification.scenario}/${route.classification.complexity}`.padEnd(24)} | ` +
          `${route.selected.backend}/${route.selected.model} @ ${route.selected.reasoningEffort}`
      );
    }
    return;
  }

  const rows = [];
  for (let idx = 0; idx < selectedTasks.length; idx++) {
    const task = selectedTasks[idx];
    const route = await previewAutoRoute({
      config,
      request: { prompt: task.prompt, permission: task.permission },
      catalog,
      getBackendProbe: (id) => allProbes[id],
      getAllBackendProbes: () => allProbes
    });

    const adapter = registry.get(route.selected.backend);
    const cwd = prepareIsolatedWorkspace(`multi-${task.id}`);
    const t0 = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), opts.timeoutMs);
    let finalText = "";
    let usage = undefined;
    let runError = undefined;
    let toolCalls = 0;

    console.log(
      `[${idx + 1}/${selectedTasks.length}] Task ${task.id} (${task.category}/${task.expectedDifficulty}) -> ${route.selected.backend}/${route.selected.model} @ ${route.selected.reasoningEffort}`
    );

    try {
      const runId = `bench_multi_${task.id}_${Date.now()}`;
      const res = await adapter.run(
        {
          runId,
          sessionId: `sess_${runId}`,
          turnIndex: 1,
          prompt: task.prompt,
          cwd,
          model: route.selected.model,
          reasoningEffort: route.selected.reasoningEffort,
          permission: task.permission
        },
        (ev) => {
          if (ev.type === "tool_start") toolCalls++;
        },
        ac.signal
      );
      finalText = res.resultText ?? "";
      usage = res.usage;
    } catch (err) {
      runError = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }

    const wallMs = Date.now() - t0;
    let grade;
    if (runError) {
      grade = { passed: false, score: "error", passedCount: 0, totalCount: 1, failedChecks: [runError] };
    } else {
      try {
        grade = await task.grade({ cwd, finalText });
      } catch (err) {
        grade = {
          passed: false,
          score: "grade_error",
          passedCount: 0,
          totalCount: 1,
          failedChecks: [err instanceof Error ? err.message : String(err)]
        };
      }
    }

    fs.rmSync(cwd, { recursive: true, force: true });

    const inputTokens = usage?.inputTokens ?? 0;
    const cachedInputTokens = usage?.cachedInputTokens ?? 0;
    const outputTokens = usage?.outputTokens ?? 0;
    const normCost = computeNormalizedTokenCost(usage);

    const row = {
      taskId: task.id,
      category: task.category,
      expectedDifficulty: task.expectedDifficulty,
      permission: task.permission,
      backend: route.selected.backend,
      model: route.selected.model,
      reasoningEffort: route.selected.reasoningEffort,
      classification: `${route.classification.scenario}/${route.classification.complexity}`,
      passed: grade.passed,
      gradeScore: grade.score,
      failedChecks: grade.failedChecks,
      wallMs,
      toolCalls,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      normCost,
      error: runError ?? null
    };
    rows.push(row);

    console.log(
      `    ${row.passed ? "PASS" : "FAIL"} (${row.gradeScore}) | ${(row.wallMs / 1000).toFixed(1)}s | ` +
        `out=${row.outputTokens} tok` +
        (row.failedChecks.length > 0 ? ` | failed: ${row.failedChecks.join("; ")}` : "")
    );
  }

  const passed = rows.filter((r) => r.passed).length;
  const totalWallSec = Number((rows.reduce((s, r) => s + r.wallMs, 0) / 1000).toFixed(1));
  const medianWallSec = Number((median(rows.map((r) => r.wallMs)) / 1000).toFixed(1));
  const backendDistribution = {};
  for (const r of rows) {
    backendDistribution[r.backend] = (backendDistribution[r.backend] ?? 0) + 1;
  }

  const report = {
    generatedAt: new Date().toISOString(),
    methodology: {
      fixture: "benchmarks/fixtures/mini-ledger",
      readyBackends,
      routing: `submux Smart Routing (strategy=${opts.strategy}, hostRole=${opts.hostRole}, topModelsPerProvider=4, pruneInferiorEfforts=true, empiricalCalibration=false)`
    },
    summary: {
      tasks: rows.length,
      passed,
      passRatePct: Number(((passed / rows.length) * 100).toFixed(1)),
      totalWallSec,
      medianWallSec,
      totalInputTokens: rows.reduce((s, r) => s + r.inputTokens, 0),
      totalOutputTokens: rows.reduce((s, r) => s + r.outputTokens, 0),
      backendDistribution
    },
    tasks: rows
  };

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, JSON.stringify(report, null, 2) + "\n");

  console.log("\n=== MULTI-CLI MIXED POOL SUMMARY ===");
  console.log(JSON.stringify(report.summary, null, 2));
  console.log(`\nSaved multi-CLI JSON report to ${opts.out}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
