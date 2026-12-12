import { HOST_ROLES, AUTO_ROUTING_STRATEGIES } from "../../dist/shared/schema.js";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const digest = value => createHash("sha256").update(value).digest("hex");

export function writeReport(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const dir = fs.mkdtempSync(path.join(path.dirname(file), ".bench-"));
  try {
    const tmp = path.join(dir, "report");
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function cliVersion(binary) {
  try {
    const text = execFileSync(binary, ["--version"], { encoding: "utf8", timeout: 15000, stdio: "pipe" });
    return text.match(/\b\d+\.\d+\.\d+\b/)?.[0] ?? null;
  } catch { return null; }
}

export function validateOptions(opts) {
  if (!Number.isSafeInteger(opts.timeoutMs) || opts.timeoutMs < 1 || opts.timeoutMs > 2147483647 ||
      !Number.isInteger(opts.maxConcurrent) || opts.maxConcurrent < 1 || opts.maxConcurrent > 32 ||
      !HOST_ROLES.includes(opts.hostRole) || !AUTO_ROUTING_STRATEGIES.includes(opts.strategy)) {
    throw new Error("Invalid timeout, concurrency, host role or routing strategy.");
  }
}

function catalogHash(cache) {
  if (!fs.existsSync(cache)) return null;
  const raw = fs.readFileSync(cache, "utf8");
  try {
    // Refresh timestamps change even when the provider catalog has not.
    return digest(JSON.stringify(JSON.parse(raw).models ?? raw));
  } catch { return digest(raw); }
}

export function protocol(suite, opts, ids) {
  const fixture = suite === "composite" ? "fixtures/order-engine-builder.mjs" : "lib/saved-pairs.mjs";
  const files = [fixture, "lib/isolated-sandbox.mjs", "lib/protocol.mjs", "run-isolated-" + suite + ".mjs"];
  if (suite === "composite") files.push("lib/grade-composite.mjs");
  files.push("lib/mcp-observer.mjs");
  const cache = path.join(os.homedir(), ".codex", "models_cache.json");
  return {
    revision: suite === "composite" ? "composite-api-v2" : "swebench-verified-v1",
    harnessSha256: digest(JSON.stringify(files.map(f => [f, digest(fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n"))]))),
    platform: process.platform, arch: process.arch, node: process.versions.node,
    agy: cliVersion("agy"), codex: cliVersion("codex"),
    catalogSha256: catalogHash(cache),
    ...(suite === "composite" ? { allowSubmuxTools: !!opts.allowSubmuxTools } : {}),
    macosKeychain: !!opts.macosKeychain, empiricalCalibration: false,
    ids
  };
}

export function observations(run) {
  return {
    wallMs: run.wallMs, timedOut: run.timedOut, resultStatus: run.resultStatus,
    hostCompleted: run.hostCompleted, agentTurns: run.agentTurns, hostToolCalls: run.hostToolCalls,
    toolEvents: run.toolEvents, hostOutcome: run.hostOutcome, mcpStages: run.mcpStages,
    delegatedRunCount: run.delegatedRunCount, usageIncomplete: run.usageIncomplete,
    zeroTokenRetries: run.zeroTokenRetries, retryMs: run.retryMs,
    hostUsage: run.hostUsage, subagentUsage: run.subagentUsage, combinedUsage: run.combinedUsage,
    subagentRuns: run.subagentRuns, plans: run.plans
  };
}
