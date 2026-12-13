// Run the same driver against 0.17.0 to isolate the effect of paired observations.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSubmuxMcpServer } from "../../dist/mcp/server.js";
import { createDefaultConfig, SUBMUX_VERSION } from "../../dist/shared/schema.js";

const groups = [[0, 1], [2, 3]];
const paths = ["a.ts", "a.test.ts", "b.ts", "b.test.ts"];
function pair(id, direct = {}, delegated = {}) {
  return { id, direct: { wallMs: 8000, totalTokens: 100, accepted: true, ...direct },
    delegated: { wallMs: 5000, totalTokens: 200, accepted: true, ...delegated } };
}
const tradeoff = [pair("a"), pair("b")];
const both = ["a", "b"].map(id => pair(id, {}, { totalTokens: 80 }));
const overhead = ["a", "b"].map(id => pair(id, {}, { wallMs: 10000 }));
const failed = ["a", "b"].map(id => pair(id, {}, { accepted: false }));
const repair = ["a", "b"].map(id => pair(id, { reworked: false }, { reworked: true }));
const parallel = "0,1|2,3";
const tests = [
  // Controls should not change with or without comparison support.
  ["no_history", "fast", null, "direct"],
  ["balanced_conflict", "balanced", tradeoff, "direct"],
  ["disabled", "fast", tradeoff, "direct", { disabled: true }],
  ["too_few", "fast", tradeoff, "direct", { minimum: 3 }],
  ["duplicate", "fast", [pair("a"),pair("a")], "direct"],
  ["wrong_paths", "fast", tradeoff, "direct", { groups: [[0,2],[1,3]] }],
  ["single", "fast", tradeoff, "single", { task: { assignment: "single" } }],
  ["host", "fast", tradeoff, "direct", { task: { assignment: "host" } }],
  ["review", "fast", tradeoff, "single", { task: { independentReview: true } }],
  ["explicit", "economy", tradeoff, parallel, { task: { explicit: true } }],
  ["current_estimate", "fast", tradeoff, "direct", { task: { estimates: { directMs: 1, workerMs: 2, coordinationMs: 1 } } }],
  ["two_directions", "fast", [pair("a"), overhead[1]], "direct"],
  ["no_usage", "economy", [pair("a"),pair("b", { totalTokens: undefined })], parallel, { large: true }],
  // Each change requires independent, aligned comparisons.
  ["fast_tradeoff", "fast", tradeoff, parallel],
  ["economy_tradeoff", "economy", tradeoff, "direct", { large: true }],
  ["fast_loss", "fast", overhead, "direct", { large: true }],
  ["both_win", "balanced", both, parallel],
  ["both_lose", "balanced", overhead, "direct", { large: true }],
  ["rejected", "fast", failed, "direct", { large: true }],
  ["rework", "quality", repair, "direct", { large: true }],
  ["usage_win", "economy", both, parallel]
];

export async function benefitTrial() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "submux-benefit-"));
  const config = createDefaultConfig();
  const snapshot = { config, runs: [], sessions: [], plans: [],
    concurrency: { running: 0, queued: 0, maxConcurrent: 4, activeLocks: [] } };
  const server = createSubmuxMcpServer({ daemonClient: { getSnapshot: async () => snapshot } });
  const client = new Client({ name: "benefit", version: "1" });
  try {
    const [a,b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const status = (await client.listTools()).tools.find(t => t.name === "submux_status");
    const supported = !!status.inputSchema.properties.task.properties.comparison;
    const cases = [];
    for (const [name, strategy, pairs, expected, options = {}] of tests) {
      for (const file of paths) fs.writeFileSync(path.join(cwd, file), "// code\n".repeat(options.large ? 100 : 5));
      Object.assign(config.routing, { strategy, enableEmpiricalCalibration: !options.disabled,
        empiricalMinSamples: options.minimum ?? 2 });
      const task = { prompt: "Implement changes", permission: "workspace-write", independentPaths: true,
        writePaths: paths, ...options.task };
      if (pairs && supported) task.comparison = { groups: options.groups ?? groups, pairs };
      const reply = await client.callTool({ name: "submux_status", arguments: { cwd, task, brief: true } });
      if (reply.isError) throw new Error("Advice failed for " + name);
      const { recommendation: r } = JSON.parse(reply.content[0].text);
      const observed = r.split?.groups?.map(group => group.join(",")).join("|") ?? r.split?.decision ?? r.action;
      cases.push({ name, expected, observed, correct: observed === expected });
    }
    return { version: SUBMUX_VERSION, supported, cases, correct: cases.filter(c => c.correct).length, total: cases.length };
  } finally {
    await client.close();
    await server.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await benefitTrial(), null, 2));
}
