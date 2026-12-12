// Offline MCP replay. Only the daemon snapshot is simulated. Also runs against the v0.14.0 build.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSubmuxMcpServer } from "../../dist/mcp/server.js";
import { createDefaultConfig, PlanRecordSchema, SUBMUX_VERSION } from "../../dist/shared/schema.js";

const record = plan => PlanRecordSchema.parse({
  ...plan, createdAt: "now", updatedAt: "now", steps: plan.steps.map(s => ({ ...s, updatedAt: "now" }))
});
const ids = checkpoint => checkpoint.dispatch.map(s => s.stepId);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function planningTrial() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "submux-planning-"));
  const concurrency = { running: 0, queued: 0, maxConcurrent: 4, serializeSameWorkspaceWrites: true, activeLocks: [] };
  const snapshot = { config: createDefaultConfig(), concurrency, plans: [], runs: [], sessions: [] };
  const server = createSubmuxMcpServer({ daemonClient: { getSnapshot: async () => snapshot } });
  const client = new Client({ name: "planning-trial", version: "1" });
  try {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const status = async args => {
      const result = await client.callTool({ name: "submux_status", arguments: { brief: true, ...args } });
      if (result.isError) throw new Error(result.content[0].text.slice(0, 180));
      return JSON.parse(result.content[0].text);
    };
    const tool = (await client.listTools()).tools.find(t => t.name === "submux_status");
    const supportsDraft = !!tool.inputSchema.properties.plan;
    const steps = ["a", "b", "c", "d"].map(stepId => ({
      stepId, title: "Fix and test " + stepId, stage: "implementation", writePaths: [stepId + ".ts", stepId + ".test.ts"]
    }));
    const plan = { title: "Four independent fixes", source: "host", steps };
    const pairs = steps.map(s => s.writePaths);
    const all = steps.map(s => s.stepId);
    for (const name of pairs.flat()) fs.writeFileSync(path.join(cwd, name), "export {};\n");
    const layouts = { adjacent: pairs.flat(), grouped: [...pairs.map(p => p[0]), ...pairs.map(p => p[1])] };
    const previews = [];
    snapshot.plans = [record({ ...plan, planId: "registered" })];
    for (const [order, writePaths] of Object.entries(layouts)) {
      const task = {
        prompt: "Implement four independent fixes. Keep each module and its matching tests under the same owner.",
        permission: "workspace-write", independentPaths: true, explicit: true, writePaths
      };
      for (const free of [0, 1, 2, 3, 4]) {
        concurrency.running = 4 - free;
        const flat = (await status({ cwd, task })).recommendation;
        const { checkpoint } = supportsDraft ? await status({ cwd, task, plan }) : {};
        const groups = flat.split?.groups?.map(indices => indices.map(i => writePaths[i])) ??
          flat.plan?.steps.filter(s => s.executor !== "host").map(s => s.writePaths);
        const canonical = groups => groups?.map(g => [...g].sort().join("|")).sort();
        const paired = equal(canonical(groups), canonical(pairs));
        const expected = all.slice(0, free);
        // Legacy previews generated groups from flat paths. Drafts refer back to host-owned IDs.
        const exact = supportsDraft
          ? checkpoint?.preview === true && equal(checkpoint.stepIds, all) && equal(ids(checkpoint), expected)
          : paired;
        const control = await status({ planId: "registered", task });
        previews.push({ order, free, paired, exact, registered: equal(ids(control.checkpoint), expected) });
      }
    }

    // Negative controls and partial independence. A split can be a suggestion only.
    const scopes = [];
    for (const [name, writePaths, overrides, expected] of [
      ["one_change", pairs[0], {}, 1],
      ["overlap", ["dir", "dir/file.ts"], {}, 1],
      ["alias", ["a.ts", "./a.ts"], {}, 1],
      ["unclear_test", ["a.ts", "lib/a.ts", "a.test.ts"], {}, 1],
      ["undeclared", ["a.ts", "b.ts"], { independentPaths: false }, 1],
      ["exclusive", ["a.ts", "b.ts"], { permission: "workspace-exec" }, 1],
      ["mixed", ["dir", "dir/file.ts", "other.ts"], {}, 2],
      ["separate", ["a.ts", "b.ts"], {}, 2]
    ]) {
      const { recommendation } = await status({ cwd, task: {
        prompt: "Implement these edits", explicit: true, permission: "workspace-write", independentPaths: true,
        writePaths, ...overrides
      } });
      const observed = recommendation.split?.groups?.length ??
        recommendation.plan?.steps.filter(s => s.executor !== "host").length ?? 1;
      scopes.push({ name, expected, observed, correct: observed === expected });
    }

    const dependencies = [];
    for (const state of ["accepted", "superseded", "skipped", "missing", "cycle"]) {
      const step = (stepId, status, dependsOnSteps = []) => ({ stepId, title: stepId, status, dependsOnSteps });
      const root = state === "cycle" ? step("a", "accepted", ["b"]) : step("a", state);
      const planId = "chain";
      snapshot.plans = [record({ planId, title: "Chain and independent work", steps: [
        ...(state === "missing" ? [] : [root]), step("b", "accepted", ["a"]),
        step("c", "planned", ["b"]), step("d", "planned")
      ] })];
      const { checkpoint } = await status({ planId });
      const dispatch = ids(checkpoint);
      dependencies.push({
        state, dispatch, revalidate: checkpoint.revalidate?.map(s => s.stepId) ?? [],
        correct: equal(dispatch, state === "accepted" ? ["c", "d"] : ["d"]),
        independentReady: dispatch.includes("d")
      });
    }
    return { version: SUBMUX_VERSION, supportsDraft, previews, scopes, dependencies };
  } finally {
    await client.close();
    await server.close();
    fs.rmSync(cwd, { force: true, recursive: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await planningTrial(), null, 2));
}
