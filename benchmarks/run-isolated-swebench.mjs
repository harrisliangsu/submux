#!/usr/bin/env node
// Paired SWE-bench Verified runs with isolated CLI settings and Docker scoring.
// Generation runs on the host. See benchmarks/README.md for the trust boundary.
import { loadPairs, patchDigest, writePredictions } from "./lib/saved-pairs.mjs";
import { observations, protocol, validateOptions, writeReport } from "./lib/protocol.mjs";
import { SUBMUX_VERSION } from "../dist/shared/schema.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import os from "node:os";
import path from "node:path";

import {
  buildDigest,
  createIsolatedSandbox,
  mean,
  median,
  runIsolatedAgyTask,
  sumCanonicalUsages,
  verifySandboxPurity
} from "./lib/isolated-sandbox.mjs";

const DEFAULT_PYTHON = process.env.SWEBENCH_PYTHON || "python3";

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    gradeOnly: false,
    seed: 20261212,
    count: 12,
    instances: null,
    hostModel: "gemini-4-neon-high",
    strategy: "balanced",
    hostRole: "sub-full",
    maxConcurrent: 4,
    timeoutMs: 540_000,
    pythonBin: DEFAULT_PYTHON,
    workRoot: path.join(os.tmpdir(), "submux-swebench-runs"),
    out: path.resolve("benchmarks", "results", "local", "swebench.json")
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!["--grade-only", "--dry-run", "--macos-keychain"].includes(a) && argv[i + 1]?.startsWith("--")) {
      throw new Error("Expected a value for " + a);
    }
    if (a === "--macos-keychain") opts.macosKeychain = true;
    else if (a === "--max-concurrent" && argv[i + 1]) opts.maxConcurrent = Number(argv[++i]);
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--grade-only") opts.gradeOnly = true;
    else if (a === "--seed" && argv[i + 1]) opts.seed = Number(argv[++i]);
    else if (a === "--count" && argv[i + 1]) opts.count = Number(argv[++i]);
    else if (a === "--instances" && argv[i + 1]) {
      opts.instances = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    } else if (a === "--host-model" && argv[i + 1]) opts.hostModel = argv[++i];
    else if (a === "--strategy" && argv[i + 1]) opts.strategy = argv[++i];
    else if (a === "--host-role" && argv[i + 1]) opts.hostRole = argv[++i];
    else if (a === "--timeout-ms" && argv[i + 1]) opts.timeoutMs = Number(argv[++i]);
    else if (a === "--python" && argv[i + 1]) opts.pythonBin = argv[++i];
    else if (a === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else throw new Error(`Unknown or incomplete option: ${a}`);
  }
  return opts;
}

/**
 * Loads `SWE-bench/SWE-bench_Verified` and deterministically selects `N` stratified instances
 * using fixed `seed` in Python.
 */
function selectStratifiedInstances({ pythonBin, seed, count, explicitIds }) {
  const pyScript = `
import json, random, re, sys
from datasets import load_dataset

seed = int(sys.argv[1])
count = int(sys.argv[2])
explicit = json.loads(sys.argv[3])

ds = load_dataset("SWE-bench/SWE-bench_Verified", split="test")
PURE_PY_REPOS = {
    "django/django",
    "sympy/sympy",
    "sphinx-doc/sphinx",
    "pytest-dev/pytest",
    "pylint-dev/pylint",
    "psf/requests",
    "pallets/flask",
}

def patch_stats(patch_text):
    files = set()
    changed_lines = 0
    for line in patch_text.splitlines():
        if line.startswith("+++ b/"):
            files.add(line[6:].strip())
        elif (line.startswith("+") and not line.startswith("+++")) or (line.startswith("-") and not line.startswith("---")):
            changed_lines += 1
    return len(files), changed_lines

rows = []
for item in ds:
    n_files, n_lines = patch_stats(item["patch"])
    if n_files == 1 and n_lines <= 25:
        stratum = "S1_localized"
    elif n_lines <= 75 and n_files <= 2:
        stratum = "S2_medium"
    else:
        stratum = "S3_complex_multifile"
    rows.append({
        "instance_id": item["instance_id"],
        "repo": item["repo"],
        "base_commit": item["base_commit"],
        "version": item["version"],
        "problem_statement": item["problem_statement"],
        "image": item.get("image", ""),
        "gold_files": n_files,
        "gold_changed_lines": n_lines,
        "stratum": stratum,
    })

if explicit:
    by_id = {r["instance_id"]: r for r in rows}
    selected = [by_id[iid] for iid in explicit if iid in by_id]
    print(json.dumps(selected))
    sys.exit(0)

rng = random.Random(seed)
eligible = [r for r in rows if r["repo"] in PURE_PY_REPOS]
# Sort deterministically by instance_id before seeded shuffle
eligible.sort(key=lambda r: r["instance_id"])
rng.shuffle(eligible)

per_stratum = count // 3
quotas = {
    "S1_localized": per_stratum + int(count % 3 >= 1),
    "S2_medium": per_stratum + int(count % 3 >= 2),
    "S3_complex_multifile": per_stratum,
}
repo_cap = 3
repo_counts = {}
selected = []

for stratum in ["S1_localized", "S2_medium", "S3_complex_multifile"]:
    need = quotas[stratum]
    pool = [r for r in eligible if r["stratum"] == stratum]
    # Prefer distinct repos first, then up to repo_cap
    for pass_cap in [1, 2, repo_cap]:
        for cand in pool:
            if need <= 0:
                break
            if any(s["instance_id"] == cand["instance_id"] for s in selected):
                continue
            rc = repo_counts.get(cand["repo"], 0)
            if rc < pass_cap:
                selected.append(cand)
                repo_counts[cand["repo"]] = rc + 1
                need -= 1
        if need <= 0:
            break

selected.sort(key=lambda r: (r["stratum"], r["instance_id"]))
print(json.dumps(selected))
`;

  const out = execFileSync(
    pythonBin,
    ["-c", pyScript, String(seed), String(count), JSON.stringify(explicitIds ?? null)],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 120_000 }
  );
  return JSON.parse(out.trim());
}

/**
 * Resolves the native arm64 image (falling back to x86_64 if arm64 doesn't exist)
 * and pulls it once into local Docker cache.
 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function ensureInstanceDockerImage(instance) {
  const rawImage = instance.image || "";
  const arm64Image =
    process.arch === "arm64" && rawImage.includes(".x86_64.")
      ? rawImage.replace(".x86_64.", ".arm64.")
      : rawImage;

  for (const candidate of [arm64Image, rawImage]) {
    if (!candidate) continue;
    try {
      execFileSync("docker", ["image", "inspect", candidate], { stdio: "ignore" });
      return { image: candidate, isArm64: candidate.includes(".arm64.") };
    } catch {
      // Not cached locally yet
    }
  }

  const pullWithRetry = (args, label) => {
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        execFileSync("docker", args, { stdio: "pipe", timeout: 1_800_000 });
        return true;
      } catch (err) {
        if (attempt === 5) throw err;
        const waitSec = attempt * 10;
        console.log(`  [Docker] Retry ${attempt}/4 pulling ${label} after ${waitSec}s backoff...`);
        sleepSync(waitSec * 1000);
      }
    }
    return false;
  };

  // Check native arm64 manifest first (with transient EOF retry) before pulling
  if (arm64Image && arm64Image !== rawImage) {
    let hasArm64 = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        execFileSync("docker", ["manifest", "inspect", arm64Image], {
          stdio: "ignore",
          timeout: 30_000
        });
        hasArm64 = true;
        break;
      } catch (err) {
        const msg = String(err?.stderr ?? err?.message ?? "");
        if (/no such manifest|manifest unknown|not found/i.test(msg)) {
          hasArm64 = false;
          break;
        }
        if (attempt < 3) sleepSync(attempt * 5000);
      }
    }
    if (hasArm64) {
      console.log(`  [Docker] Pulling native arm64 image ${arm64Image}...`);
      pullWithRetry(["pull", "-q", arm64Image], arm64Image);
      return { image: arm64Image, isArm64: true };
    }
    console.log(
      `  [Docker] arm64 image unavailable for ${instance.instance_id}, pulling amd64 ${rawImage}...`
    );
  }

  pullWithRetry(["pull", "-q", "--platform", "linux/amd64", rawImage], rawImage);
  return { image: rawImage, isArm64: false };
}

/**
 * Extracts `/testbed` from the official SWE-bench Docker image into a fresh temp directory,
 * strips `.git` completely,
 * and initializes a clean single-commit baseline repository.
 */
function materializeTestbed(imageName, label) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `sweb-${label}-`));
  const cid = execFileSync("docker", ["create", imageName, "true"], {
    encoding: "utf8",
    timeout: 60_000
  }).trim();

  try {
    execFileSync("docker", ["cp", `${cid}:/testbed/.`, workDir], {
      stdio: "pipe",
      timeout: 120_000
    });
  } finally {
    try {
      execFileSync("docker", ["rm", "-f", cid], { stdio: "ignore" });
    } catch {
      // Ignore
    }
  }

  // Strip full repo `.git` history so `git log` / tags / branches cannot leak future fixes!
  fs.rmSync(path.join(workDir, ".git"), { recursive: true, force: true });

  execFileSync("git", ["init", "-q"], { cwd: workDir });
  execFileSync("git", ["-c", "core.longpaths=true", "config", "user.email", "bench@submux.local"], {
    cwd: workDir
  });
  execFileSync("git", ["config", "user.name", "submux-bench"], { cwd: workDir });
  execFileSync("git", ["add", "-A"], { cwd: workDir });
  execFileSync("git", ["commit", "-q", "-m", "base_commit_snapshot"], { cwd: workDir });
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: workDir,
    encoding: "utf8"
  }).trim();

  return { workDir, baseSha };
}

/**
 * Extracts a clean unified diff against `baseSha` (capturing modified, deleted, and newly created files,
 * even if the agent accidentally ran `git commit`).
 */
function captureModelPatch(workDir, baseSha) {
  // Remove obvious untracked Python bytecode caches before staging
  try {
    execFileSync(
      "find",
      [
        workDir,
        "(",
        "-name",
        "__pycache__",
        "-o",
        "-name",
        "*.pyc",
        "-o",
        "-name",
        ".pytest_cache",
        ")",
        "-exec",
        "rm",
        "-rf",
        "{}",
        "+"
      ],
      { stdio: "ignore" }
    );
  } catch {
    // Ignore
  }
  execFileSync("git", ["add", "-A"], { cwd: workDir, stdio: "ignore" });
  const patch = execFileSync("git", ["diff", "--cached", "--binary", baseSha], {
    cwd: workDir,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  });
  return patch.endsWith("\n") || patch.length === 0 ? patch : `${patch}\n`;
}

function buildSweBenchPrompt(instance) {
  return [
    `You are working in a clean source checkout of \`${instance.repo}\` to resolve the following issue:`,
    "",
    "<issue_description>",
    instance.problem_statement.trim(),
    "</issue_description>",
    "",
    "Instructions:",
    "1. Investigate the repository carefully, identify the exact root cause, and implement a minimal, clean fix in the codebase.",
    "2. Update or add unit tests if appropriate, and do NOT leave temporary debug scripts or scratch files in the working tree.",
    "3. Do NOT run `git commit` — leave your modifications in the working tree so `git diff` captures the complete patch."
  ].join("\n");
}

/**
 * Invokes official `swebench.harness.run_evaluation` in Docker on a predictions JSONL file.
 */
function runOfficialSweBenchGrading({ pythonBin, predictionsPath, instanceIds, runId, evalDir }) {
  fs.mkdirSync(evalDir, { recursive: true });
  const pyEval = `
import json, sys
from pathlib import Path
import docker
from swebench.harness import run_evaluation as reval
from swebench.harness.utils import get_predictions_from_file, load_swebench_dataset

preds_path = sys.argv[1]
run_id = sys.argv[2]
instance_ids = json.loads(sys.argv[3])
report_dir = Path(sys.argv[4])

client = docker.from_env()
local_images = set()
for img in client.images.list():
    for tag in (img.tags or []):
        local_images.add(tag)

orig_make = reval.make_test_spec
def smart_make_test_spec(instance):
    inst = dict(instance)
    raw = inst.get("image", "")
    arm = raw.replace(".x86_64.", ".arm64.") if ".x86_64." in raw else raw
    if arm in local_images:
        inst["image"] = arm
    elif raw in local_images:
        inst["image"] = raw
    else:
        inst["image"] = arm
    return orig_make(inst)
reval.make_test_spec = smart_make_test_spec

preds_list = get_predictions_from_file(preds_path, "SWE-bench/SWE-bench_Verified", "test")
preds = {p["instance_id"]: p for p in preds_list}
dataset = load_swebench_dataset("SWE-bench/SWE-bench_Verified", "test", instance_ids)

non_empty_ds = [d for d in dataset if preds.get(d["instance_id"], {}).get("model_patch", "").strip()]
if non_empty_ds:
    reval.run_instances(preds, non_empty_ds, max_workers=2, run_id=run_id, timeout=600, rewrite_reports=False)
report_path = reval.make_run_report(preds, dataset, run_id, report_dir=report_dir)
print("OFFICIAL_REPORT_PATH=" + str(report_path))
`;

  const stdout = execFileSync(
    pythonBin,
    ["-c", pyEval, predictionsPath, runId, JSON.stringify(instanceIds), evalDir],
    {
      cwd: evalDir,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 3_600_000
    }
  );
  const match = /OFFICIAL_REPORT_PATH=(.+)/.exec(stdout);
  if (!match?.[1]) {
    throw new Error(`Failed to locate official swebench report path in output:\n${stdout}`);
  }
  const report = JSON.parse(fs.readFileSync(match[1].trim(), "utf8"));
  if (report.submitted_ids?.length !== instanceIds.length ||
      instanceIds.some(id => !report.submitted_ids.includes(id))) {
    throw new Error("Official report does not match the submitted sample.");
  }
  return report;
}

function summarizeSweArm(armRows, officialReport) {
  const resolvedSet = new Set(officialReport?.resolved_ids ?? []);
  const walls = armRows.map((r) => r.wallMs);
  const hostSum = sumCanonicalUsages(armRows.map((r) => r.hostUsage));
  const subSum = sumCanonicalUsages(armRows.map((r) => r.subagentUsage));
  const combinedSum = sumCanonicalUsages(armRows.map((r) => r.combinedUsage));

  return {
    resolvedBeforeHostTimeout: armRows.filter(r => r.resolved && !r.timedOut).length,
    incompleteUsageCount: armRows.filter(r => r.usageIncomplete ?? (r.timedOut ||
      r.subagentRuns?.some(child => !child.usage?.totalTokens))).length,
    resolvedCount: resolvedSet.size,
    totalInstances: armRows.length,
    resolveRate: Number((resolvedSet.size / Math.max(1, armRows.length)).toFixed(4)),
    resolvedIds: [...resolvedSet],
    nonEmptyPatchCount: armRows.filter((r) => r.patchBytes > 0).length,
    timeouts: armRows.filter((r) => r.timedOut).length,
    totalWallMs: walls.reduce((s, v) => s + v, 0),
    meanWallMs: Math.round(mean(walls)),
    medianWallMs: Math.round(median(walls)),
    totalDelegatedRuns: armRows.reduce((s, r) => s + r.delegatedRunCount, 0),
    tasksDelegated: armRows.filter((r) => r.delegatedRunCount > 0).length,
    tasksWithPlan: armRows.filter((r) => r.plans.length > 0).length,
    hostUsage: hostSum,
    subagentUsage: subSum,
    combinedUsage: combinedSum,
    officialHarnessReport: officialReport
  };
}

function harnessVersion(pythonBin) {
  return execFileSync(pythonBin, ["-c", "from importlib.metadata import version; print(version('swebench'))"],
    { encoding: "utf8", timeout: 15000 }).trim();
}

function gradeSaved(opts) {
  const source = fs.existsSync(opts.out) ? opts.out : opts.out + ".partial.json";
  const { tasks, submuxVersion, settings, generatedAt, config, buildSha256 } = loadPairs(source);
  const instanceIds = tasks.map(t => t.instanceId);
  console.log(`Loaded ${tasks.length} saved pairs for grading only.`);
  if (opts.dryRun) return;
  const original = config ?? settings;
  const gradedConfig = { ...original, subagentBackend: original?.subagentBackend ?? "codex-only" };
  if (original?.protocol) {
    gradedConfig.protocol = { ...original.protocol, ids: instanceIds, harnessVersion: harnessVersion(opts.pythonBin) };
  }
  const evalDir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-regrade-"));
  const summary = {};
  for (const arm of ["control", "treatment"]) {
    const predictionsPath = path.join(evalDir, arm + ".jsonl");
    writePredictions(predictionsPath, tasks, arm);
    const report = runOfficialSweBenchGrading({
      pythonBin: opts.pythonBin, predictionsPath, instanceIds, runId: "regrade_" + arm, evalDir
    });
    const resolved = new Set(report.resolved_ids);
    for (const row of tasks) row[arm].resolved = resolved.has(row.instanceId);
    summary[arm] = summarizeSweArm(tasks.map(row => row[arm]), report);
  }
  const out = opts.out + ".regrade.json";
  writeReport(out, {
    suite: "isolated-swebench-verified", config: gradedConfig, buildSha256: buildSha256 ?? settings?.buildSha256,
    tasks: tasks.map(({ instanceId, executionOrder, control, treatment }) => ({
      instanceId, executionOrder, control: { ...control, modelPatch: undefined, modelPatchPreview: undefined },
      treatment: { ...treatment, modelPatch: undefined, modelPatchPreview: undefined }
    })),
    submuxVersion: submuxVersion ?? settings?.submuxVersion, generatedAt, regradedAt: new Date().toISOString(), instanceIds, summary
  });
  console.log(`Saved independent grade to ${out}`);
}

export async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.gradeOnly) return gradeSaved(opts);
  validateOptions(opts);
  if (!Number.isSafeInteger(opts.seed) || !Number.isSafeInteger(opts.count) || opts.count < 1 ||
      (opts.instances && new Set(opts.instances).size !== opts.instances.length)) throw new Error("Invalid seed, count or duplicate IDs.");
  const instances = selectStratifiedInstances({
    pythonBin: opts.pythonBin,
    seed: opts.seed,
    count: opts.count,
    explicitIds: opts.instances
  });

  if (instances.length !== (opts.instances?.length ?? opts.count) || !instances.length) {
    throw new Error("The dataset does not contain the requested sample under the selection rules.");
  }
  console.log(`\n=== Isolated SWE-bench Verified Benchmark (seed=${opts.seed}, N=${instances.length}) ===`);
  console.log(`Host Model (pinned identically): ${opts.hostModel}`);
  for (const inst of instances) {
    console.log(
      `  - ${inst.instance_id.padEnd(28)} | ${inst.stratum.padEnd(20)} | repo=${inst.repo} (gold: ${inst.gold_files}f / ${inst.gold_changed_lines}L)`
    );
  }

  if (opts.dryRun) {
    return;
  }

  if (fs.existsSync(opts.out)) throw new Error("Report exists. Use --grade-only or choose a new --out.");
  const resultsDir = path.dirname(opts.out);
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.mkdirSync(opts.workRoot, { recursive: true });
  const evalDir = fs.mkdtempSync(path.join(opts.workRoot, "eval-"));

  const predsControlPath = opts.out + ".control.jsonl";
  const predsTreatmentPath = opts.out + ".treatment.jsonl";
  const checkpointPath = `${opts.out}.partial.json`;

  const buildSha256 = buildDigest();
  const measurement = { ...protocol("swebench", opts, instances.map(i => i.instance_id)),
    datasetSha256: patchDigest(JSON.stringify(instances)), harnessVersion: harnessVersion(opts.pythonBin) };
  const settings = { protocol: measurement, submuxVersion: SUBMUX_VERSION, buildSha256, seed: opts.seed,
    ids: instances.map(i => i.instance_id), hostModel: opts.hostModel, strategy: opts.strategy,
    hostRole: opts.hostRole, maxConcurrent: opts.maxConcurrent, timeoutMs: opts.timeoutMs };
  // Keep completed pairs if the harness is interrupted before grading.
  let pairedRows = [];
  const completedIds = new Set();
  if (fs.existsSync(checkpointPath)) {
    const prev = loadPairs(checkpointPath);
    if (JSON.stringify(prev.settings) !== JSON.stringify(settings) ||
        prev.tasks.some((row, i) => row.instanceId !== settings.ids[i])) {
      throw new Error("Checkpoint differs from this run. Keep it for --grade-only and use another --out.");
    }
    pairedRows = prev.tasks;
    for (const t of pairedRows) completedIds.add(t.instanceId);
    console.log(`Resuming with ${completedIds.size} completed pairs.`);
  }

  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i];
    if (completedIds.has(inst.instance_id)) {
      continue;
    }

    const order = i % 2 === 0 ? ["control", "treatment"] : ["treatment", "control"];
    console.log(
      `\n[${i + 1}/${instances.length}] ${inst.instance_id} (${inst.stratum}, order: ${order.join(" -> ")})`
    );

    const { image, isArm64 } = ensureInstanceDockerImage(inst);
    const prompt = buildSweBenchPrompt(inst);
    const byArm = {};

    for (const armMode of order) {
      if (buildDigest() !== buildSha256) throw new Error("Build changed during the run.");
      const sandbox = createIsolatedSandbox({
        mode: armMode, macosKeychain: opts.macosKeychain,
        label: `sweb-${i}-${armMode}`,
        strategy: opts.strategy,
        hostRole: opts.hostRole,
        maxConcurrent: opts.maxConcurrent
      });
      let workDir, baseSha, cleaned = false;
      try {
        ({ workDir, baseSha } = materializeTestbed(image, `${i}-${armMode}`));
        verifySandboxPurity(sandbox);
        console.log(`  -> Running [${armMode.toUpperCase()}] on ${inst.instance_id}...`);
        const run = await runIsolatedAgyTask({
          prompt,
          cwd: workDir,
          sandbox,
          hostModel: opts.hostModel,
          timeoutMs: opts.timeoutMs
        });
        await sandbox.cleanup();
        cleaned = true;
        const patch = captureModelPatch(workDir, baseSha);
        const patchBytes = Buffer.byteLength(patch, "utf8");

        console.log(
          `     [${armMode.toUpperCase()}] status=${run.resultStatus}` +
            ` | wall=${(run.wallMs / 1000).toFixed(1)}s` +
            ` | patch=${patchBytes}B` +
            ` | subRuns=${run.delegatedRunCount}` +
            ` | tok=${run.combinedUsage.totalTokens.toLocaleString()}` +
            ` | est=$${run.combinedUsage.estimatedUsd?.toFixed(4) ?? "n/a"} (${run.combinedUsage.equalRateUnits}u)`
        );

        byArm[armMode] = {
          arm: armMode,
          patchBytes, modelPatch: patch, patchSha256: patchDigest(patch),
          ...observations(run)
        };
      } finally {
        if (!cleaned) await sandbox.cleanup();
        if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
      }
    }

    pairedRows.push({
      instanceId: inst.instance_id,
      repo: inst.repo,
      baseCommit: inst.base_commit,
      stratum: inst.stratum,
      goldFiles: inst.gold_files,
      goldChangedLines: inst.gold_changed_lines,
      dockerImage: image,
      nativeArm64Image: isArm64,
      executionOrder: order,
      control: byArm.control,
      treatment: byArm.treatment
    });

    // Save incremental checkpoint after every paired instance
    writeReport(checkpointPath, { settings, tasks: pairedRows });
  }

  // Write official SWE-bench predictions JSONL files
  writePredictions(predsControlPath, pairedRows, "control");
  writePredictions(predsTreatmentPath, pairedRows, "treatment");

  const instanceIds = pairedRows.map((r) => r.instanceId);
  console.log(`\n[Official Grading] Running swebench.harness.run_evaluation in Docker for CONTROL...`);
  const ctrlOfficial = runOfficialSweBenchGrading({
    pythonBin: opts.pythonBin,
    predictionsPath: predsControlPath,
    instanceIds,
    runId: "submux_control",
    evalDir
  });

  console.log(`[Official Grading] Running swebench.harness.run_evaluation in Docker for TREATMENT...`);
  const treatOfficial = runOfficialSweBenchGrading({
    pythonBin: opts.pythonBin,
    predictionsPath: predsTreatmentPath,
    instanceIds,
    runId: "submux_treatment",
    evalDir
  });

  const ctrlResolvedSet = new Set(ctrlOfficial.resolved_ids ?? []);
  const treatResolvedSet = new Set(treatOfficial.resolved_ids ?? []);

  for (const row of pairedRows) {
    row.control.resolved = ctrlResolvedSet.has(row.instanceId);
    row.treatment.resolved = treatResolvedSet.has(row.instanceId);
    row.deltas = {
      resolvedDelta: Number(row.treatment.resolved) - Number(row.control.resolved),
      wallMsDelta: row.treatment.wallMs - row.control.wallMs,
      wallPctChange: Number(
        (((row.treatment.wallMs - row.control.wallMs) / Math.max(1, row.control.wallMs)) * 100).toFixed(2)
      ),
      estimatedUsdDelta: row.control.combinedUsage.estimatedUsd == null || row.treatment.combinedUsage.estimatedUsd == null ? null : Number(
        (row.treatment.combinedUsage.estimatedUsd - row.control.combinedUsage.estimatedUsd).toFixed(6)
      ),
      estimatedUsdPctChange: !row.control.combinedUsage.estimatedUsd || row.treatment.combinedUsage.estimatedUsd == null ? null : Number(
        (
          ((row.treatment.combinedUsage.estimatedUsd - row.control.combinedUsage.estimatedUsd) /
            Math.max(0.000001, row.control.combinedUsage.estimatedUsd)) *
          100
        ).toFixed(2)
      ),
      equalRateUnitsDelta: Number(
        (row.treatment.combinedUsage.equalRateUnits - row.control.combinedUsage.equalRateUnits).toFixed(3)
      )
    };
  }

  const controlSummary = summarizeSweArm(
    pairedRows.map((r) => r.control),
    ctrlOfficial
  );
  const treatmentSummary = summarizeSweArm(
    pairedRows.map((r) => r.treatment),
    treatOfficial
  );

  // Don't bloat final JSON report with giant raw patch strings when already saved in JSONL
  const slimTasks = pairedRows.map((r) => ({
    ...r,
    control: { ...r.control, patchSha256: patchDigest(r.control.modelPatch), modelPatch: undefined },
    treatment: { ...r.treatment, patchSha256: patchDigest(r.treatment.modelPatch), modelPatch: undefined }
  }));

  const finalReport = {
    suite: "isolated-swebench-verified",
    dataset: "SWE-bench/SWE-bench_Verified (test split)",
    submuxVersion: SUBMUX_VERSION,
    buildSha256,
    generatedAt: new Date().toISOString(),
    config: {
      protocol: measurement,
      seed: opts.seed,
      sampleSize: pairedRows.length,
      hostModel: opts.hostModel,
      subagentBackend: "codex-only",
      strategy: opts.strategy,
      hostRole: opts.hostRole,
      maxConcurrent: opts.maxConcurrent,
      timeoutMs: opts.timeoutMs,
      isolation:
        "Docker /testbed snapshot with stripped .git history + clean HOME (0 personal rules/skills/hooks/MCPs)"
    },
    artifacts: {
      predictionsControlJsonl: path.basename(predsControlPath),
      predictionsTreatmentJsonl: path.basename(predsTreatmentPath)
    },
    summary: {
      control: controlSummary,
      treatment: treatmentSummary,
      comparison: {
        resolvedCountDelta: treatmentSummary.resolvedCount - controlSummary.resolvedCount,
        resolveRateDelta: Number((treatmentSummary.resolveRate - controlSummary.resolveRate).toFixed(4)),
        totalWallPctChange: Number(
          (
            ((treatmentSummary.totalWallMs - controlSummary.totalWallMs) /
              Math.max(1, controlSummary.totalWallMs)) *
            100
          ).toFixed(2)
        ),
        medianWallPctChange: Number(
          (
            ((treatmentSummary.medianWallMs - controlSummary.medianWallMs) /
              Math.max(1, controlSummary.medianWallMs)) *
            100
          ).toFixed(2)
        ),
        estimatedUsdPctChange: !controlSummary.combinedUsage.estimatedUsd || treatmentSummary.combinedUsage.estimatedUsd == null ? null : Number(
          (
            ((treatmentSummary.combinedUsage.estimatedUsd - controlSummary.combinedUsage.estimatedUsd) /
              Math.max(0.000001, controlSummary.combinedUsage.estimatedUsd)) *
            100
          ).toFixed(2)
        ),
        equalRateUnitsPctChange: Number(
          (
            ((treatmentSummary.combinedUsage.equalRateUnits - controlSummary.combinedUsage.equalRateUnits) /
              Math.max(0.001, controlSummary.combinedUsage.equalRateUnits)) *
            100
          ).toFixed(2)
        )
      }
    },
    tasks: slimTasks
  };

  writeReport(opts.out, finalReport);
  if (fs.existsSync(checkpointPath)) {
    fs.rmSync(checkpointPath, { force: true });
  }
  console.log(`\nSaved official SWE-bench Verified report to: ${opts.out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch((err) => {
  console.error(err);
  process.exit(1);
});
