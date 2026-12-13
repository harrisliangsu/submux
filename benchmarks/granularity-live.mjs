// Source-only real-model check. The driver accepts the candidate grouping to
// isolate the effect of granularity from the host's independent choice.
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
if (flag !== "--run" || !model || extra.length) {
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
    const { recommendation } = await call("submux_status", { cwd, brief: true, task });
    const groups = recommendation.split?.groups;
    const result = { version: SUBMUX_VERSION, build: buildDigest(), ...options,
      reason: recommendation.reason, adviceMs: Date.now() - start, groups, workers: [] };
    if (groups) {
      const wave = await call("submux_run", { cwd, requestId: "pairs", async: true, profile: "coding",
        runs: groups.map(indices => ({ writePaths: indices.map(i => files[i]), prompt: prompt(indices), timeoutMs: 480000 })) });
      const runIds = wave.runs.map(run => run.runId);
      while (deadline - Date.now() > 100) {
        const wait = await call("submux_wait", { runIds, waitMs: Math.min(30000, deadline - Date.now() - 50) });
        if (wait.done) break;
      }
      const state = read(path.join(iso.submuxHome, "state.json"));
      result.workers = Object.values(state.runs).map(r => ({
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
    return { ...result, grade: grade(cwd) };
  } finally {
    if (!stopped) {
      await client.close();
      await iso.cleanup();
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
