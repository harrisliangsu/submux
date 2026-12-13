// The driver also runs from a 0.16 checkout. Omit only fields the older MCP schema cannot accept.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSubmuxMcpServer } from "../../dist/mcp/server.js";
import { createDefaultConfig, SUBMUX_VERSION } from "../../dist/shared/schema.js";

const pair = ["a.ts", "a.test.ts", "b.ts", "b.spec.ts"];
const mirrors = ["src/a/index.ts", "src/b/index.ts", "tests/b/index.test.ts", "tests/a/index.test.ts"];
const small = pair.map(name => "tiny/" + name);
const shared = ["io.ts", "codec.ts", "cli.ts", "format.ts"];
const edits = { prompt: "Implement changes", permission: "workspace-write", independentPaths: true };
const estimate = { directMs: 60000, workerMs: 45000, coordinationMs: 20000 };

// Label the desired boundary, not the wording of a particular implementation.
const cases = [
  ["two_owners", pair, {}, [[0,1],[2,3]]],
  ["edit_and_verify", pair, { prompt: "Implement and run tests for both modules" }, [[0,1],[2,3]]],
  ["mirrored_tests", mirrors, {}, [[0,3],[1,2]]],
  ["nearby_tests", ["a/x.py","b/x.py","b/test_x.py","a/test_x.py"], {}, [[0,3],[1,2]]],
  ["cheap_pairs", small, {}, "direct"],
  ["cheap_explicit", small, { explicit: true }, [[0,1],[2,3]]],
  ["ambiguous_checks", ["a/x.py","b/x.py","test_x.py"], {}, "clarify"],
  ["one_change", ["a.ts","a.test.ts"], {}, "single"],
  ["one_owner_request", pair, { assignment: "single" }, "single"],
  ["host_request", pair, { assignment: "host" }, "direct"],
  ["review_request", pair, { independentReview: true }, "single"],
  ["unknown_independence", pair, { independentPaths: false }, "single"],
  ["overlap", ["lib", "lib/x.ts", "b.ts"], {}, [[0,1],[2]]],
  ["one_check", shared, { keepTogether: [[0,1],[1,2]] }, [[0,1,2],[3]]],
  ["two_checks", shared, { keepTogether: [[0,3],[1,2]] }, [[0,3],[1,2]]],
  ["one_outcome", shared, { keepTogether: [[0,1,2,3]] }, "single"],
  ["alias_and_owner", ["a.ts","./a.ts","codec.ts","io.ts"], { keepTogether: [[1,2]] }, [[0,1,2],[3]]],
  ["host_knows_test", ["a/x.py","b/x.py","test_x.py"], { keepTogether: [[1,2]] }, [[0],[1,2]]],
  ["expensive_handoff", pair.slice(0,2), { estimates: estimate }, "direct"],
  ["equal_handoff", pair.slice(0,2), { estimates: { ...estimate, coordinationMs: 15000 } }, "direct"],
  ["single_precedes_cost", pair, { assignment: "single", estimates: estimate }, "single"],
  ["low_overhead", pair.slice(0,2), { estimates: { ...estimate, coordinationMs: 4000 } }, "single"],
  ["coordination_cost", ["a.ts"], { estimates: estimate }, "direct"],
  ["break_even", ["a.ts"], { estimates: { ...estimate, coordinationMs: 15000 } }, "direct"],
  ["net_saving", ["a.ts"], { estimates: { ...estimate, coordinationMs: 4000 } }, "single"],
  ["explicit_first", ["a.ts"], { estimates: estimate, explicit: true }, "single"],
  ["review_first", ["a.ts"], { estimates: estimate, independentReview: true }, "single"]
];

const canonical = groups => groups.map(g => [...g].sort().join(",")).sort().join("|");
export async function granularityTrial() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "submux-granularity-"));
  const concurrency = { running: 0, queued: 0, maxConcurrent: 4, serializeSameWorkspaceWrites: true, activeLocks: [] };
  const snapshot = { config: createDefaultConfig(), concurrency, plans: [], runs: [], sessions: [] };
  const server = createSubmuxMcpServer({ daemonClient: { getSnapshot: async () => snapshot } });
  const client = new Client({ name: "granularity", version: "1" });
  try {
    for (const file of [...pair,...small,...mirrors,...shared]) {
      fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      fs.writeFileSync(path.join(cwd, file), "// sample\n".repeat(small.includes(file) ? 10 : 110));
    }
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const tool = (await client.listTools()).tools.find(t => t.name === "submux_status");
    const fields = tool.inputSchema.properties.task.properties;
    const results = [];
    for (const [name, paths, hints, expected] of cases) {
      const outcomes = new Set();
      for (const free of [0, 1, 4]) for (const reversed of [false, true]) {
        concurrency.running = 4 - free;
        const mapIndex = i => reversed ? paths.length - 1 - i : i;
        const task = { ...edits, ...hints, writePaths: paths.map((_, i) => paths[mapIndex(i)]) };
        if (hints.keepTogether) task.keepTogether = hints.keepTogether.map(group => group.map(mapIndex));
        for (const key of ["keepTogether", "estimates"]) if (!fields[key]) delete task[key];
        const reply = await client.callTool({ name: "submux_status", arguments: { cwd, brief: true, task } });
        if (reply.isError) throw new Error("Advice failed for " + name);
        const { recommendation: r } = JSON.parse(reply.content[0].text);
        const split = r.split;
        const result = split?.groups ? canonical(split.groups.map(g => g.map(mapIndex))) :
          split?.decision === "clarify" ? "clarify" : r.action;
        outcomes.add(result);
      }
      const target = Array.isArray(expected) ? canonical(expected) : expected;
      results.push({ name, hints: !!(hints.keepTogether || hints.estimates), expected: target,
        observed: [...outcomes].join(" / "), stable: outcomes.size === 1, correct: outcomes.size === 1 && outcomes.has(target) });
    }
    return { version: SUBMUX_VERSION, cases: results, variantsPerCase: 6,
      correct: results.filter(r => r.correct).length, total: results.length,
      unstable: results.filter(r => !r.stable).length };
  } finally {
    await client.close();
    await server.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await granularityTrial(), null, 2));
}
