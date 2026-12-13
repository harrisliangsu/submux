// Source-only real-model check. The driver accepts the candidate grouping
// unless --host explicitly gives the choice to a real Codex host.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CodexCliAdapter } from "../dist/adapters/codex-cli.js";
import { SUBMUX_VERSION } from "../dist/shared/schema.js";
import { buildDigest, createIsolatedSandbox } from "./lib/isolated-sandbox.mjs";

const entries = [
  ["minutes", "convert seconds to whole minutes, rounding down even for negative seconds", "seconds", "seconds / 60"],
  ["pages", "count pages of ten items, rounding up and returning zero for nonpositive counts", "items", "items / 10"]
];
const files = entries.flatMap(([name]) => [name + ".mjs", name + ".test.mjs"]);
const prompt = (indices) => [
  "Fix these functions. Edit only their matching .mjs and .test.mjs files.",
  "For each, add tests for both rounding and the boundary case. Run your own tests with node --test and report briefly.",
  ...entries.flatMap(([name, goal], i) => indices.includes(2 * i) ? [name + ".mjs: " + goal + "."] : [])
].join("\n");
const [flag, model, ...extra] = process.argv.slice(2);
const learning = extra.at(-1) === "--learning";
if (learning) extra.pop();
const existing = learning || extra.at(-1) === "--existing-tests";
if (!learning && existing) extra.pop();
const direct = extra.at(-1) === "--direct";
if (direct) extra.pop();
const hostChoice = extra.at(-1) === "--host";
if (hostChoice) extra.pop();
const feedback = extra.length === 3 && extra[0] === "--feedback" &&
  ["fast", "economy", "balanced", "quality", "flagship"].includes(extra[1]);
if (flag !== "--run" || !model || model.startsWith("-") || (extra.length && (!feedback || learning)) || (hostChoice && direct)) {
  console.log("Preview only. --run MODEL spends real Codex quota and executes generated code in a temporary project.");
  console.log(prompt([0, 1, 2, 3]));
  process.exitCode = flag && flag !== "--dry-run" ? 1 : 0;
} else {
  console.log(JSON.stringify(await trial(), null, 2));
}

function setup(cwd, env) {
  for (const [name, , arg, expr] of entries) {
    fs.writeFileSync(path.join(cwd, name + ".mjs"), "export function " + name + "(" + arg + ") { return " + expr + "; }\n");
    fs.writeFileSync(path.join(cwd, name + ".test.mjs"), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { " + name + " } from './" + name + ".mjs';\n");
    if (existing) {
      const scale = name === "minutes" ? 60 : 10;
      const checks = Array.from({ length: 40 }, (_, i) =>
        'test("exact multiple ' + i + '", () => {\n  assert.equal(' + name + '(' + i * scale + '), ' + i + ');\n});\n');
      fs.appendFileSync(path.join(cwd, name + ".test.mjs"), checks.join(""));
    }
  }
  const git = (...args) => execFileSync("git", args, { cwd, env, shell: false, encoding: "utf8", stdio: "pipe" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=bench", "-c", "user.email=bench@submux.local", "commit", "-qm", "fixture");
}

function grade(cwd) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "submux-checks-"));
  try {
    const env = { HOME: home, USERPROFILE: home, TMPDIR: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
    const opts = { cwd, env, shell: false, timeout: 30000, encoding: "utf8", stdio: "pipe" };
    const changed = execFileSync("git", ["diff", "--name-only", "HEAD"], opts).trim().split("\n");
    const checks = execFileSync(process.execPath, ["--input-type=module", "-e", [
      "import {minutes} from './minutes.mjs'; import {pages} from './pages.mjs';",
      "console.log(JSON.stringify([minutes(-1),minutes(0),minutes(61),minutes(120),pages(-1),pages(0),pages(10),pages(11)]));"
    ].join("\n")], opts).trim();
    const scores = JSON.parse(checks);
    const expected = [-1, 0, 1, 2, 0, 0, 1, 2];
    const passed = expected.filter((value, i) => scores[i] === value).length;
    const tests = entries.map(([name]) => {
      const output = execFileSync(process.execPath, ["--test", name + ".test.mjs"], opts);
      return Number(output.match(/# pass (\d+)/)?.[1] ?? 0);
    });
    return { passed, total: expected.length, tests, filesChanged: files.filter(f => changed.includes(f)).length };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

async function trial() {
  const iso = createIsolatedSandbox({ mode: "treatment", maxConcurrent: 2 });
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "submux-grain-"));
  const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
  const client = new Client({ name: "granularity-check", version: SUBMUX_VERSION });
  let stopped = false;
  try {
    const config = path.join(iso.submuxHome, "config.json");
    const cfg = read(config);
    const options = { model, reasoningEffort: "medium", permission: "workspace-write" };
    Object.assign(cfg.profiles.find(p => p.id === "coding"), options);
    cfg.routing.mode = "rules";
    if (hostChoice) cfg.defaults.permissionCeiling = options.permission;
    if (feedback) {
      cfg.routing.strategy = extra[1];
      cfg.routing.enableEmpiricalCalibration = true;
    }
    if (learning) {
      cfg.routing.strategy = "economy";
      if (cfg.evolution) cfg.evolution = { enabled: true, intervalSeconds: 10, minBatches: 2 };
    }
    fs.writeFileSync(config, JSON.stringify(cfg));
    setup(cwd, iso.env);
    const { command, args } = read(path.join(iso.homeDir, ".gemini/config/plugins/submux/mcp_config.json")).mcpServers.submux;
    const start = Date.now(), deadline = start + 480000;
    const call = async (name, input) => {
      const reply = await client.callTool({ name, arguments: input }, undefined, { timeout: Math.max(1, Math.min(deadline - Date.now(), 60000)) });
      if (reply.isError) throw new Error(name + " failed");
      return JSON.parse(reply.content[0].text);
    };
    await client.connect(new StdioClientTransport({ command, args, cwd, env: iso.env, stderr: "ignore" }));
    const task = { prompt: prompt([0,1,2,3]), permission: options.permission, independentPaths: true, writePaths: files };
    if (direct) task.assignment = "host";
    if (feedback) {
      const status = (await client.listTools()).tools.find(t => t.name === "submux_status");
      if (status.inputSchema.properties.task.properties.comparison) {
        const { ComparisonSchema } = await import("../dist/mcp/comparison.js");
        const parsed = ComparisonSchema.safeParse(read(extra[2]));
        if (!parsed.success) throw new Error("Expected paired measurements for the fixture.");
        task.comparison = parsed.data;
        // Keep experiment labels out of the prompt and preserve any duplicate IDs.
        const ids = new Map();
        for (const pair of task.comparison.pairs) {
          if (!ids.has(pair.id)) ids.set(pair.id, String(ids.size + 1));
          pair.id = ids.get(pair.id);
        }
      }
    }
    if (hostChoice) {
      await client.close();
      const { observeHost } = await import("./granularity-host.mjs");
      const outcome = await observeHost({ cwd, iso, task, options, start, deadline, command, args, strategy: cfg.routing.strategy });
      await iso.cleanup();
      stopped = true;
      const verifyStart = Date.now();
      return { version: SUBMUX_VERSION, build: buildDigest(), existing, ...options, ...outcome,
        grade: grade(cwd), verifyMs: Date.now() - verifyStart };
    }
    if (learning) return await repeatedTrial({ client, task, iso, cwd, options });
    const { recommendation } = await call("submux_status", { cwd, brief: true, task });
    const groups = recommendation.split?.groups;
    const result = { version: SUBMUX_VERSION, build: buildDigest(), ...options,
      existing, direct, strategy: cfg.routing.strategy, comparisonSent: !!task.comparison, comparison: recommendation.comparison,
      reason: recommendation.reason, adviceMs: Date.now() - start, groups, workers: [] };
    if (groups) {
      const wave = await call("submux_run", { cwd, requestId: "pairs", async: true, profile: "coding",
        runs: groups.map(indices => ({ writePaths: indices.map(i => files[i]), prompt: prompt(indices), timeoutMs: 480000 })) });
      const runIds = wave.runs.map(run => run.runId);
      while (deadline - Date.now() > 100) {
        const wait = await call("submux_wait", { runIds, waitMs: Math.min(30000, deadline - Date.now() - 50) });
        if (wait.done) {
          result.execution = wait.execution;
          break;
        }
      }
      const state = read(path.join(iso.submuxHome, "state.json"));
      result.workers = Object.values(state.runs).map(r => ({
        paths: r.writePaths?.map(file => files.indexOf(file)),
        status: r.status, model: r.model, effort: r.reasoningEffort, permission: r.permission,
        startMs: r.timing?.processStartMs, usage: r.usage
      }));
    } else if (recommendation.action === "direct" && !recommendation.split) {
      const host = new CodexCliAdapter({ env: iso.env, enableLoginShellFallback: false });
      const turn = await host.run({ ...options, cwd, runId: "local", sessionId: "local", turnIndex: 1,
        prompt: task.prompt }, () => {}, AbortSignal.timeout(Math.max(1, deadline - Date.now())));
      result.host = { answered: !!turn.resultText, usage: turn.usage };
    } else throw new Error("No actionable comparison for this build.");
    result.wallMs = Date.now() - start;
    await client.close();
    await iso.cleanup();
    stopped = true;
    const verifyStart = Date.now();
    return { ...result, grade: grade(cwd), verifyMs: Date.now() - verifyStart };
  } finally {
    if (!stopped) {
      await client.close();
      await iso.cleanup();
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

// Four real trials in a disposable workspace. Only the first two are training inputs.
async function repeatedTrial({ client, task, iso, cwd, options }) {
  const trials = [];
  const originals = files.map(file => fs.readFileSync(path.join(cwd, file)));
  for (let round = 1; round <= 4; round++) {
    if (round > 1) {
      await new Promise(resolve => setTimeout(resolve, 11000));
      files.forEach((file, i) => fs.writeFileSync(path.join(cwd, file), originals[i]));
    }
    const start = Date.now(), deadline = start + 480000;
    async function call(name, args) {
      const remaining = deadline - Date.now();
      if (remaining < 1) throw Error("Deadline exceeded");
      const res = await client.callTool({ name, arguments: args }, undefined, { timeout: Math.min(60000, remaining) });
      if (res.isError) throw Error(name + " failed");
      return JSON.parse(res.content[0].text);
    }
    const { recommendation } = await call("submux_status", { cwd, brief: true, task });
    const groups = recommendation.action === "single" ? [[0,1,2,3]] : recommendation.split?.groups;
    if (!groups) throw Error("Expected a scoped assignment");
    const input = groups.map(indices => ({
      prompt: prompt(indices), writePaths: indices.map(i => files[i]), timeoutMs: 480000
    }));
    const wave = await call("submux_run", { cwd, async: true, profile: "coding", requestId: "round-" + round,
      ...(input.length === 1 ? input[0] : { runs: input }) });
    const runIds = (wave.runs ?? [wave.run]).map(r => r.runId);
    while (!(await call("submux_wait", { runIds, waitMs: Math.max(1, Math.min(30000, deadline - Date.now() - 50)) })).done) {}
    const wallMs = Date.now() - start;
    const state = JSON.parse(fs.readFileSync(path.join(iso.submuxHome, "state.json"), "utf8"));
    const workers = runIds.map(id => {
      const r = state.runs[id];
      return { paths: r.writePaths?.map(f => files.indexOf(f)), status: r.status, model: r.model,
        effort: r.reasoningEffort, permission: r.permission, timing: r.timing, usage: r.usage };
    });
    const verifyStart = Date.now();
    const result = { round, training: round <= 2, reason: recommendation.reason, evidence: recommendation.evolution,
      groups, workers, wallMs, grade: grade(cwd), verifyMs: Date.now() - verifyStart };
    trials.push(result);
    console.error(JSON.stringify(result));
  }
  return { version: SUBMUX_VERSION, build: buildDigest(), ...options, strategy: "economy", trials };
}
