// Offline. Real MCP, HTTP daemon, queue and Git workspaces; only the backend is scripted.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AdapterRegistry } from "../../dist/adapters/types.js";
import { classifyPromptByRules } from "../../dist/daemon/decision-engine.js";
import { GOLDEN_ROUTING_EVAL_CASES } from "../../dist/daemon/replay.js";
import { createDaemonServer } from "../../dist/daemon/server.js";
import { DaemonClient } from "../../dist/mcp/daemon-client.js";
import { createSubmuxMcpServer } from "../../dist/mcp/server.js";
import { createDefaultConfig, SUBMUX_VERSION } from "../../dist/shared/schema.js";
import { COMPOSITE_TASKS } from "../fixtures/order-engine-builder.mjs";

function classification() {
  const cases = [
    ...COMPOSITE_TASKS.map(({ id, prompt }) => [prompt, id === "C1" ? "research" : "coding"]),
    ["Read the modules. Do not edit any files. List their functions.", "research"],
    ["读一下接口，不要改动任何文件，汇总模块清单。", "research"],
    ["Checkout is broken. Investigate the cause, fix the bug and run tests.", "coding"],
    ["订单金额偶尔有误。定位根因，修复问题并补充测试。", "coding"],
    ["Review the change and suggest fixes. Do not change files.", "review"],
    ["Investigate the test failures. Do not implement fixes.", "research"],
    ["Write regression tests for the parser and run them.", "testing"],
    ["Run the tests. Do not edit the fixtures.", "testing"],
    ["检查结果有误。请补充单元测试。", "testing"]
  ];
  const score = rows => ({
    correct: rows.filter(([prompt, expected]) => classifyPromptByRules(prompt).scenario === expected).length,
    total: rows.length
  });
  return {
    intent: score(cases),
    golden: score(GOLDEN_ROUTING_EVAL_CASES.map(c => [c.prompt, c.expectedScenario]))
  };
}

async function exercise(root, slots, receipts) {
  const cwd = path.join(root, "work");
  const dataDir = path.join(root, "state");
  fs.mkdirSync(cwd);
  fs.mkdirSync(dataDir);
  const scopes = Array.from({ length: 32 }, (_, i) => "part-" + i + ".ts");
  const file = name => path.join(cwd, name);
  for (const name of scopes) fs.writeFileSync(file(name), "");
  // A calling Git hook may supply a repository or index outside this fixture.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe", shell: false, env });
  git("init", "-q");
  git("add", "--", ...scopes);
  const config = createDefaultConfig();
  config.routing.mode = "rules";
  config.concurrency.maxConcurrent = config.concurrency.backendLimits.codex = slots;
  fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(config));
  const supportedPermissions = ["workspace-write", "read-only"];
  const adapters = new AdapterRegistry();
  let starts = 0;
  adapters.register({
    id: "codex", supportedPermissions,
    async probe() {
      return {
        backend: "codex", available: true, supportedPermissions, probedAt: new Date().toISOString(),
        models: [{ slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high"] }]
      };
    },
    async run({ prompt, writePaths }) {
      starts++;
      if (prompt.includes("trial-outside")) fs.appendFileSync(file("extra.ts"), "x");
      else if (!prompt.includes("trial-skip")) {
        for (const name of writePaths) {
          assert(scopes.includes(name));
          fs.appendFileSync(file(name), "x");
        }
      }
      return { resultText: "Finished" };
    }
  });
  const daemon = createDaemonServer({ dataDir, adapters });
  const client = new Client({ name: "delivery-trial", version: "1" });
  let http, server;
  try {
    const lock = await daemon.start();
    http = new DaemonClient({ dataDir, lock, ensureDaemon: async () => { throw new Error("Daemon exited"); } });
    await http.connect();
    server = createSubmuxMcpServer({ daemonClient: http });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const call = async (name, args) => {
      const r = await client.callTool({ name, arguments: { cwd, ...args } });
      if (r.isError) throw new Error(r.content[0].text.slice(0, 180));
      return JSON.parse(r.content[0].text);
    };
    // Fixed host assignments across every capacity. The worker inherits each scope by stepId.
    const steps = Array.from({ length: 12 }, (_, i) => {
      const start = i < 8 ? i * 3 : 24 + (i - 8) * 2;
      return { stepId: "edit-" + i, title: "Edit group " + i, writePaths: scopes.slice(start, start + (i < 8 ? 3 : 2)) };
    });
    const plan = { planId: "delivery", title: "Independent edits", steps };
    let { checkpoint } = await call("submux_status", { plan });
    const width = checkpoint.dispatch.length;
    const submitted = [];
    let batches = 0;
    while (checkpoint.action === "dispatch") {
      const runs = checkpoint.dispatch.map(({ stepId }) => ({ stepId, prompt: "Edit group " + stepId }));
      assert(runs.length > 0 && submitted.length + runs.length <= steps.length);
      const wave = {
        runs, ...(batches ? { planId: plan.planId } : { plan }),
        permission: "workspace-write", profile: "coding", requestId: "batch-" + batches++, waitMs: 30000
      };
      const response = await call("submux_run", wave);
      assert(response.waited.done && response.runs.every(r => r.status === "completed"));
      for (const run of response.runs) {
        const step = steps.find(s => s.stepId === run.stepId);
        assert.deepEqual(run.writePaths, step.writePaths);
        submitted.push(run.stepId);
      }
      const retry = await call("submux_run", wave);
      assert.deepEqual(retry.runs.map(r => r.runId), response.runs.map(r => r.runId));
      assert.equal(starts, submitted.length);
      for (const run of response.runs) {
        for (const name of run.writePaths) assert.equal(fs.readFileSync(file(name), "utf8"), "x");
      }
      const updateSteps = runs.map(({ stepId }) => ({ stepId, status: "accepted" }));
      await call("submux_run", { op: "sync_plan", planId: plan.planId, planPatch: { updateSteps } });
      ({ checkpoint } = await call("submux_status", { planId: plan.planId }));
    }
    assert.equal(checkpoint.action, "done");
    assert.deepEqual(submitted, steps.map(s => s.stepId));
    const filesOnce = scopes.filter(n => fs.readFileSync(file(n), "utf8") === "x").length;
    assert.equal(filesOnce, scopes.length);
    const row = { slots, width, batches, starts, filesOnce, outcome: "completed" };
    if (slots === 2) receipts.push(...await checkReceipts(call, file, scopes));
    return row;
  } finally {
    await client.close();
    await server?.close();
    http?.close();
    await daemon.stop("manual");
  }
}

async function checkReceipts(call, file, scopes) {
  const cases = [
    ["edit", "verify_changes"],
    ["skip", "inspect_missing_changes"],
    ["outside", "inspect_scope"]
  ];
  const receipts = [];
  const permission = "workspace-write";
  for (const large of [false, true]) {
    for (const [kind, expected] of cases) {
      const name = kind === "outside" ? "extra.ts" : scopes[0];
      const length = () => fs.existsSync(file(name)) ? fs.statSync(file(name)).size : 0;
      const before = length();
      const r = await call("submux_run", {
        prompt: "trial-" + kind + (large ? " x".repeat(270000) : ""), profile: "coding",
        writePaths: [scopes[0]], permission, waitMs: 10000
      });
      assert.equal(r.run.status, "completed");
      assert.equal(length() - before, kind === "skip" ? 0 : 1);
      assert.equal(!!r.truncated, large);
      const { scopeAudit: audit, nextAction } = r.run;
      // Allow a client to infer the same evidence from older full receipts.
      const observed = nextAction ?? (audit?.auditStatus === "verified" ?
        audit.unclaimedDirtyPaths.length ? "inspect_scope" :
        audit.modifiedPaths.length ? "verify_changes" : "inspect_missing_changes" : "unknown");
      receipts.push({ kind, compact: !!r.truncated, observed, correct: observed === expected });
    }
  }
  return receipts;
}

export async function deliveryTrial() {
  const waves = [], receipts = [];
  for (const slots of [2, 4, 8, 12, 13, 16, 24, 32]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "submux-delivery-"));
    try {
      waves.push(await exercise(root, slots, receipts));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  return { version: SUBMUX_VERSION, ...classification(), waves, receipts };
}
