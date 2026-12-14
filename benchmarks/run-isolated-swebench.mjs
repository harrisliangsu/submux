#!/usr/bin/env node
// Paired SWE-bench Verified runs with isolated CLI settings and Docker scoring.
// Generation runs on the host. See benchmarks/README.md for the trust boundary.
import { loadPairs, patchDigest, writePredictions } from "./lib/saved-pairs.mjs";
import { discoveryBaseline, discoveryOrder, finishBaseline, finishPins, modulePins, modulePrompt,
  observeFinish, readModuleTests } from "./lib/module-cases.mjs";
import { armOrder, arms, cueCondition, cueIssues, holdout, promptFor, repositoryStudy } from "./lib/repository-study.mjs";
import { observations, protocol, readCatalog, validateOptions, writeReport } from "./lib/protocol.mjs";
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
    if (!["--grade-only", "--dry-run", "--macos-keychain", "--study", "--with-explicit", "--allow-submux-tools"].includes(a) && argv[i + 1]?.startsWith("--")) {
      throw new Error("Expected a value for " + a);
    }
    if (a === "--macos-keychain") opts.macosKeychain = true;
    else if (a === "--allow-submux-tools") opts.allowSubmuxTools = true;
    else if (a === "--with-explicit") opts.withExplicit = true;
    else if (a === "--study") {
      if (opts.study) throw new Error("Select one study cohort.");
      opts.study = repositoryStudy;
      if (argv[i + 1] === "holdout") { opts.study = holdout; i++; }
      else if (["modules", "discovery", "finish"].includes(argv[i + 1])) {
        const panel = argv[++i];
        opts.finish = panel === "finish";
        opts.study = opts.finish ? finishPins : modulePins;
        opts.moduleStudy = true;
        opts.discovery = panel !== "modules";
      } else if (["cues-a", "cues-b"].includes(argv[i + 1])) {
        opts.study = cueIssues;
        opts.cuePanel = argv[++i].slice(-1);
      }
    }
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
    else if (a === "--baseline" && argv[i + 1]) opts.baseline = path.resolve(argv[++i]);
    else if (a === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else throw new Error(`Unknown or incomplete option: ${a}`);
  }
  if (opts.study) {
    if (opts.instances || argv.includes("--count") || argv.includes("--seed")) {
      throw new Error("--study uses a fixed sample. Use --with-explicit for custom selections.");
    }
    opts.instances = Object.keys(opts.study);
    opts.seed = opts.cuePanel || opts.moduleStudy ? 20261214 : 20261213;
    if (opts.discovery && opts.withExplicit) throw new Error("Discovery compares two automatic plugin arms.");
    opts.withExplicit = !opts.discovery;
    if (!argv.includes("--timeout-ms")) opts.timeoutMs = opts.cuePanel || opts.moduleStudy ? 900000 : 300000;
  }
  if (opts.baseline && !opts.discovery) throw new Error("--baseline requires --study discovery or finish.");
  if (opts.discovery) opts.previous = opts.finish ? finishBaseline : discoveryBaseline;
  if (opts.discovery && !opts.dryRun && !opts.baseline) {
    throw new Error("Supply --baseline with a trusted submux " + opts.previous.version + " package directory.");
  }
  return opts;
}

function checkBaseline(root, expected) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  if (pkg.name !== "submux" || pkg.version !== expected.version || buildDigest(root) !== expected.buildSha256) {
    throw new Error("Expected the published submux " + expected.version + " baseline.");
  }
}

/**
 * Loads `SWE-bench/SWE-bench_Verified` and deterministically selects `N` stratified instances
 * using fixed `seed` in Python.
 */
function selectStratifiedInstances({ pythonBin, seed, count, explicitIds, moduleStudy }) {
  const pyScript = `
import hashlib, json, random, re, sys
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
        **({key + "Sha256": hashlib.sha256(item[key].encode()).hexdigest()
            for key in ["patch", "test_patch"]} if sys.argv[4] == "modules" else {}),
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
    ["-c", pyScript, String(seed), String(count), JSON.stringify(explicitIds ?? null), moduleStudy ? "modules" : ""],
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

export function ensureInstanceDockerImage(instance) {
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
export function runOfficialSweBenchGrading({ pythonBin, predictionsPath, instanceIds, runId, evalDir }) {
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

export function harnessVersion(pythonBin) {
  return execFileSync(pythonBin, ["-c", "from importlib.metadata import version; print(version('swebench'))"],
    { encoding: "utf8", timeout: 15000 }).trim();
}

function recordGrades(tasks, arm, report, evalDir, runId, moduleStudy) {
  const resolved = new Set(report.resolved_ids);
  for (const row of tasks) {
    row[arm].resolved = resolved.has(row.instanceId);
    if (moduleStudy) {
      row[arm].moduleTests = readModuleTests(evalDir, runId, "agy_" + arm, row.instanceId);
    }
  }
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
  if (gradedConfig.protocol?.moduleInputs) {
    const fixed = selectStratifiedInstances({ pythonBin: opts.pythonBin, explicitIds: instanceIds,
      moduleStudy: true, seed: original.seed, count: instanceIds.length });
    if (fixed.length !== tasks.length) throw new Error("Missing module case for regrading.");
    for (const [i, row] of tasks.entries()) {
      const check = fixed[i], [source, tests] = gradedConfig.protocol.moduleInputs[i];
      if (check.instance_id !== row.instanceId || check.base_commit !== modulePins[row.instanceId] ||
          source !== check.patchSha256 || tests !== check.test_patchSha256) {
        throw new Error("Module reference or tests changed before regrading.");
      }
      const { image } = ensureInstanceDockerImage(check);
      const imageId = execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", image],
        { encoding: "utf8" }).trim();
      if (row.imageId !== imageId) throw new Error("Module image changed before regrading.");
    }
  }
  const evalDir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-regrade-"));
  const summary = {};
  for (const arm of arms.slice(0, gradedConfig.withExplicit ? 3 : 2)) {
    const predictionsPath = path.join(evalDir, arm + ".jsonl");
    writePredictions(predictionsPath, tasks, arm);
    const report = runOfficialSweBenchGrading({
      pythonBin: opts.pythonBin, predictionsPath, instanceIds, runId: "regrade_" + arm, evalDir
    });
    recordGrades(tasks, arm, report, evalDir, "regrade_" + arm, gradedConfig.protocol?.moduleInputs);
    summary[arm] = summarizeSweArm(tasks.map(row => row[arm]), report);
  }
  const out = opts.out + ".regrade.json";
  writeReport(out, {
    suite: "isolated-swebench-verified", config: gradedConfig, buildSha256: buildSha256 ?? settings?.buildSha256,
    tasks: tasks.map(({ instanceId, executionOrder, control, treatment, explicit, tree, imageId }) => ({
      tree, imageId,
      instanceId, executionOrder, control: { ...control, modelPatch: undefined, modelPatchPreview: undefined },
      treatment: { ...treatment, modelPatch: undefined, modelPatchPreview: undefined },
      ...(explicit ? { explicit: { ...explicit, modelPatch: undefined, modelPatchPreview: undefined } } : {})
    })),
    submuxVersion: submuxVersion ?? settings?.submuxVersion, generatedAt, regradedAt: new Date().toISOString(), instanceIds, summary
  });
  console.log(`Saved independent grade to ${out}`);
}

export async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.gradeOnly) return gradeSaved(opts);
  validateOptions(opts);
  if (opts.baseline) checkBaseline(opts.baseline, opts.previous);
  if (!Number.isSafeInteger(opts.seed) || !Number.isSafeInteger(opts.count) || opts.count < 1 ||
      (opts.instances && new Set(opts.instances).size !== opts.instances.length)) throw new Error("Invalid seed, count or duplicate IDs.");
  const instances = selectStratifiedInstances({
    pythonBin: opts.pythonBin,
    seed: opts.seed,
    count: opts.count,
    explicitIds: opts.instances, moduleStudy: opts.moduleStudy
  });

  if (instances.length !== (opts.instances?.length ?? opts.count) || !instances.length) {
    throw new Error("The dataset does not contain the requested sample under the selection rules.");
  }
  if (opts.study && instances.some((item, i) => opts.instances[i] !== item.instance_id ||
      opts.study[item.instance_id] !== item.base_commit)) {
    throw new Error("Study base commits have changed.");
  }
  const names = arms.slice(0, opts.withExplicit ? 3 : 2);
  const orderFor = index => opts.discovery ? discoveryOrder(index) : armOrder(index, opts.withExplicit);
  const observed = opts.withExplicit || opts.discovery;
  if (opts.discovery) console.log("Automatic delegation, control = " + opts.previous.version + ", treatment = " + SUBMUX_VERSION);
  console.log(instances.length * names.length, "host runs, budget per run (ms)", opts.timeoutMs,
    "| plugin MCP grants", !!opts.allowSubmuxTools, "| automatic retries", observed ? 0 : 2);
  console.log(`\n=== Isolated SWE-bench Verified Benchmark (seed=${opts.seed}, N=${instances.length}) ===`);
  console.log(`Host Model (pinned identically): ${opts.hostModel}`);
  for (const [index, inst] of instances.entries()) {
    console.log(" ", orderFor(index).join(" -> "));
    if (opts.moduleStudy) console.log(" ", modulePrompt(inst.instance_id, "").trim());
    if (opts.cuePanel) console.log(cueCondition(opts.cuePanel, inst.instance_id, "treatment").candidate
      ? "  Auto: short rule. Explicit: original rule with host clock."
      : "  Original rule, no clock.");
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

  const checkpointPath = `${opts.out}.partial.json`;

  const buildSha256 = buildDigest();
  // Only its digest enters the report. Keep absence stable too.
  const catalog = observed ? readCatalog() : undefined;
  const measurement = { ...protocol("swebench", opts, instances.map(i => i.instance_id), catalog),
    ...(opts.discovery ? { baseline: opts.previous } : {}),
    ...(opts.finish ? { revision: "swebench-finish-v1" } : {}),
    ...(opts.moduleStudy ? { moduleInputs: instances.map(i => [i.patchSha256, i.test_patchSha256]) } : {}),
    datasetSha256: patchDigest(JSON.stringify(instances)), harnessVersion: harnessVersion(opts.pythonBin) };
  const settings = { protocol: measurement, submuxVersion: SUBMUX_VERSION, buildSha256, seed: opts.seed,
    withExplicit: !!opts.withExplicit,
    ids: instances.map(i => i.instance_id), hostModel: opts.hostModel, strategy: opts.strategy,
    hostRole: opts.hostRole, maxConcurrent: opts.maxConcurrent, timeoutMs: opts.timeoutMs };
  // Commit each returned arm before starting the next host process.
  let pairedRows = [];
  let pending;
  const completedIds = new Set();
  if (fs.existsSync(checkpointPath)) {
    const prev = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
    if (JSON.stringify(prev.settings) !== JSON.stringify(settings) ||
        prev.tasks.some((row, i) => row.instanceId !== settings.ids[i])) {
      throw new Error("Checkpoint differs from this run. Keep it for --grade-only and use another --out.");
    }
    pairedRows = prev.tasks.length ? loadPairs(checkpointPath).tasks : [];
    pending = prev.pending;
    if (pending && (pending.instanceId !== settings.ids[pairedRows.length] ||
        JSON.stringify(pending.executionOrder) !== JSON.stringify(orderFor(pairedRows.length)))) {
      throw new Error("Incorrect pending issue or arm order.");
    }
    for (const t of pairedRows) completedIds.add(t.instanceId);
    console.log(`Resuming with ${completedIds.size} completed pairs.`);
  }

  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i];
    if (completedIds.has(inst.instance_id)) {
      continue;
    }

    const order = orderFor(i);
    console.log(
      `\n[${i + 1}/${instances.length}] ${inst.instance_id} (${inst.stratum}, order: ${order.join(" -> ")})`
    );

    const { image, isArm64 } = ensureInstanceDockerImage(inst);
    const issuePrompt = buildSweBenchPrompt(inst);
    const prompt = opts.moduleStudy ? modulePrompt(inst.instance_id, issuePrompt) : issuePrompt;
    const imageId = execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", image],
      { encoding: "utf8" }).trim();
    if (pending && pending.imageId !== imageId) throw new Error("Docker image changed during this issue.");
    const byArm = pending?.byArm ?? {};
    let tree = pending?.tree;

    for (const armMode of order) {
      const saved = byArm[armMode];
      if (saved) {
        if (saved.arm !== armMode || saved.patchSha256 !== patchDigest(saved.modelPatch) ||
            saved.patchBytes !== Buffer.byteLength(saved.modelPatch)) throw new Error("Invalid pending prediction.");
        continue;
      }
      if (buildDigest() !== buildSha256) throw new Error("Build changed during the run.");
      const baseline = opts.discovery && armMode === "control";
      if (baseline) checkBaseline(opts.baseline, opts.previous);
      const cues = opts.cuePanel && cueCondition(opts.cuePanel, inst.instance_id, armMode);
      const sandbox = createIsolatedSandbox({
        mode: armMode === "control" && !baseline ? "control" : "treatment", macosKeychain: opts.macosKeychain,
        ...(baseline ? { pluginRoot: opts.baseline } : {}),
        traceMcp: !!observed, catalog,
        label: "sweb",
        strategy: opts.strategy,
        hostRole: opts.hostRole,
        maxConcurrent: opts.maxConcurrent
      });
      let workDir, baseSha, cleaned = false;
      try {
        if (cues?.legacyRule) {
          fs.copyFileSync(new URL("./fixtures/antigravity-v0.24.0.md", import.meta.url),
            path.join(sandbox.homeDir, ".gemini/config/plugins/submux/rules/AGENTS.md"));
        }
        ({ workDir, baseSha } = materializeTestbed(imageId, "issue"));
        const snapshot = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: workDir, encoding: "utf8" }).trim();
        if (tree && tree !== snapshot) throw new Error("Initial worktrees differ across arms.");
        tree = snapshot;
        verifySandboxPurity(sandbox);
        console.log(`  -> Running [${armMode.toUpperCase()}] on ${inst.instance_id}...`);
        const finish = opts.finish ? observeFinish() : null;
        const run = await runIsolatedAgyTask({
          onObservation: finish?.observe,
          prompt: promptFor(armMode, prompt),
          shareHostDeadline: cues?.deadline,
          allowSubmuxTools: opts.allowSubmuxTools,
          ...(observed ? { maxZeroTokenRetries: 0 } : {}),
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
          ...(finish ? { finish: finish.summary(run) } : {}),
          ...observations(run)
        };
        writeReport(checkpointPath, { settings, tasks: pairedRows,
          pending: { instanceId: inst.instance_id, executionOrder: order, tree, imageId, byArm } });
      } finally {
        if (!cleaned) await sandbox.cleanup();
        if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
      }
    }

    pairedRows.push({
      instanceId: inst.instance_id,
      tree, imageId,
      repo: inst.repo,
      baseCommit: inst.base_commit,
      stratum: inst.stratum,
      goldFiles: inst.gold_files,
      goldChangedLines: inst.gold_changed_lines,
      dockerImage: image,
      nativeArm64Image: isArm64,
      executionOrder: order,
      ...byArm
    });

    pending = undefined;
    writeReport(checkpointPath, { settings, tasks: pairedRows });
  }

  const instanceIds = pairedRows.map(r => r.instanceId);
  const summaries = {}, artifacts = {};
  for (const arm of names) {
    const predictionsPath = opts.out + "." + arm + ".jsonl";
    writePredictions(predictionsPath, pairedRows, arm);
    artifacts["predictions" + arm[0].toUpperCase() + arm.slice(1) + "Jsonl"] = path.basename(predictionsPath);
    console.log("[Official Grading] Running Docker for", arm);
    const official = runOfficialSweBenchGrading({
      pythonBin: opts.pythonBin, predictionsPath, instanceIds, runId: "submux_" + arm, evalDir
    });
    recordGrades(pairedRows, arm, official, evalDir, "submux_" + arm, opts.moduleStudy);
    summaries[arm] = summarizeSweArm(pairedRows.map(row => row[arm]), official);
  }
  const { control: controlSummary, treatment: treatmentSummary } = summaries;
  for (const row of pairedRows) {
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

  const slimTasks = pairedRows.map(r => {
    const row = { ...r };
    for (const arm of names) row[arm] = { ...r[arm], modelPatch: undefined };
    return row;
  });

  const finalReport = {
    suite: "isolated-swebench-verified",
    dataset: "SWE-bench/SWE-bench_Verified (test split)",
    submuxVersion: SUBMUX_VERSION,
    buildSha256,
    generatedAt: new Date().toISOString(),
    config: {
      protocol: measurement,
      withExplicit: !!opts.withExplicit,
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
    artifacts,
    summary: {
      ...summaries,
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
