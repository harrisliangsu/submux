// Measure one JSON representation per reply, separating launch from collection.
// Load each entire implementation from its package. No agent logins or CLI probes.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { fileURLToPath, pathToFileURL } from "node:url";
import { finishBaseline } from "./module-cases.mjs";
import { buildDigest, median } from "./isolated-sandbox.mjs";

export async function receiptTrial(baseline) {
  const root = baseline ? path.resolve(baseline) : fileURLToPath(new URL("../../", import.meta.url));
  const buildSha256 = buildDigest(root);
  if (baseline && buildSha256 !== finishBaseline.buildSha256) throw new Error("Expected the published 0.27.0 build.");
  const load = file => import(pathToFileURL(path.join(root, "dist", file)).href);
  const { AdapterRegistry } = await load("adapters/types.js");
  const { createDaemonServer } = await load("daemon/server.js");
  const { DaemonClient } = await load("mcp/daemon-client.js");
  const { createSubmuxMcpServer } = await load("mcp/server.js");
  const { createDefaultConfig, KNOWN_BACKENDS, SUBMUX_VERSION } = await load("shared/schema.js");
  const config = createDefaultConfig();
  config.enabled = true;
  config.triggerMode = "auto";
  config.routing.mode = "smart";
  config.routing.enableEmpiricalCalibration = false;
  config.routing.disabledBackends = KNOWN_BACKENDS.map(b => b.id).filter(id => id !== "codex");
  const adapters = new AdapterRegistry();
  let starts = 0;
  const supportedPermissions = ["read-only"];
  adapters.register({
    id: "codex", supportedPermissions,
    async probe() {
      return { backend: "codex", available: true, supportedPermissions, probedAt: new Date().toISOString(),
        models: [{ slug: "gpt-6.2-sol", supportedReasoningEfforts: ["medium"] }] };
    },
    async run() { starts++; return { resultText: "ok" }; }
  });
  const client = new Client({ name: "receipt-trial", version: "1" });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-receipts-"));
  let daemon, link, server;
  try {
    fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(config));
    daemon = createDaemonServer({ dataDir, adapters });
    link = new DaemonClient({ dataDir, lock: await daemon.start(), ensureDaemon: async () => { throw new Error("Daemon exited"); } });
    server = createSubmuxMcpServer({ daemonClient: link });
    const [host, mcp] = InMemoryTransport.createLinkedPair();
    await server.connect(mcp);
    await client.connect(host);
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) throw new Error("Receipt trial failed at " + name);
      return result.structuredContent ?? JSON.parse(result.content[0].text);
    };
    const bytes = value => Buffer.byteLength(JSON.stringify(value));
    const routes = {};
    const prompt = "Independently inspect one.ts for conflicting exports. Return file and line evidence.";
    const cwd = path.join(dataDir, "project");
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd, "one.ts"), "export const n = 1;\n");
    for (const route of ["preview", "direct", "assist"]) {
      const lengths = [], waits = [], totals = [];
      for (let i = 0; i <= 12; i++) {
        const input = { prompt, cwd, requestId: route.padEnd(7, "0") + String(i).padStart(2, "0") };
        const preview = route === "preview" ? await call("submux_status", {
          cwd, brief: true, task: { prompt, permission: "read-only", independentReview: true }
        }) : null;
        const receipt = await call("submux_run", route === "assist" ? { ...input, op: "assist" } :
          { ...input, async: true, permission: "read-only" });
        if (receipt.run?.permission !== "read-only") throw new Error("Expected a read-only launch.");
        const result = await call("submux_wait", { runIds: [receipt.run.runId], waitMs: 5000 });
        if (!result.done || result.runs[0]?.status !== "completed") throw new Error("Worker incomplete.");
        if (result.runs[0].resultText !== "ok" || result.runs[0].nextAction !== "verify_result") {
          throw new Error("Missing or altered evidence.");
        }
        if (i) {
          const launch = bytes(receipt) + (preview ? bytes(preview) : 0);
          lengths.push(launch);
          waits.push(bytes(result));
          totals.push(launch + bytes(result));
        }
      }
      routes[route] = { samples: lengths.length, requests: route === "preview" ? 2 : 1,
        medianWaitBytes: median(waits), medianTotalBytes: median(totals),
        medianBytes: median(lengths), minBytes: Math.min(...lengths), maxBytes: Math.max(...lengths) };
    }
    if (starts !== 39) throw new Error("Unexpected worker count.");
    return { version: SUBMUX_VERSION, buildSha256, simulated: true, warmupsPerRoute: 1, starts, routes };
  } finally {
    await client.close().catch(() => {});
    await server?.close().catch(() => {});
    link?.close();
    await daemon?.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
