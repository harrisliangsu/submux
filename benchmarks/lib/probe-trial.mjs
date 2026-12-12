// Cold smart dispatch over real loopback HTTP. All adapter I/O is simulated.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { AdapterRegistry } from "../../dist/adapters/types.js";
import { createDaemonServer } from "../../dist/daemon/server.js";
import { DaemonClient } from "../../dist/mcp/daemon-client.js";
import { createDefaultConfig, KNOWN_BACKENDS, SUBMUX_VERSION } from "../../dist/shared/schema.js";
import { buildDigest, median } from "./isolated-sandbox.mjs";

const delaysMs = { codex: 10, others: 120 };

async function sample(oneEnabled) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-probes-"));
  const config = createDefaultConfig();
  config.enabled = true;
  config.routing.enableEmpiricalCalibration = false;
  config.routing.disabledBackends = oneEnabled ? KNOWN_BACKENDS.map(b => b.id).filter(id => id !== "codex") : [];
  const adapters = new AdapterRegistry();
  const probes = [];
  let starts = 0;
  for (const { id } of KNOWN_BACKENDS) {
    const supportedPermissions = ["read-only"];
    adapters.register({
      id, supportedPermissions,
      async probe() {
        probes.push(id);
        const available = id === "codex";
        await sleep(available ? delaysMs.codex : delaysMs.others);
        return {
          backend: id, available, supportedPermissions, probedAt: new Date().toISOString(),
          models: available ? [{ slug: "gpt-6.2-sol", supportedReasoningEfforts: ["medium"] }] : []
        };
      },
      async run() { starts++; return { resultText: "ok" }; }
    });
  }
  let daemon, client;
  try {
    fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(config));
    daemon = createDaemonServer({ dataDir, adapters });
    const start = performance.now();
    const lock = await daemon.start();
    client = new DaemonClient({ dataDir, lock, ensureDaemon: async () => { throw new Error("Daemon exited"); } });
    const request = { cwd: dataDir, prompt: "Summarize the project", permission: "read-only",
      profile: "auto", requestId: "bench-probe", async: true };
    const { run } = await client.enqueueRun(request);
    const receiptMs = Math.round(performance.now() - start);
    const calls = probes.length;
    const again = await client.enqueueRun(request);
    const { runs } = await client.waitRuns({ runIds: [run.runId], until: "all", waitMs: 2000 });
    const inventory = Object.keys(await client.probeBackends()).length;
    return {
      receiptMs, calls, starts, inventory,
      valid: run.backend === "codex" && run.model === "gpt-6.2-sol" && run.permission === "read-only" &&
        starts === 1 && again.deduplicated === true && again.run.runId === run.runId &&
        runs[0]?.status === "completed" && inventory === KNOWN_BACKENDS.length
    };
  } finally {
    client?.close();
    await daemon?.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

export async function probeTrial(rounds = 10) {
  const scenarios = { oneEnabled: [], allEnabled: [] };
  for (let i = 0; i < rounds; i++) {
    for (const one of [i % 2 === 0, i % 2 !== 0]) {
      scenarios[one ? "oneEnabled" : "allEnabled"].push(await sample(one));
    }
  }
  const metrics = {};
  for (const [id, rows] of Object.entries(scenarios)) {
    metrics[id] = {
      calls: rows.reduce((n, row) => n + row.calls, 0),
      medianReceiptMs: median(rows.map(row => row.receiptMs)),
      valid: rows.filter(row => row.valid).length
    };
  }
  return { version: SUBMUX_VERSION, buildSha256: buildDigest(), simulatedAdapters: true, rounds,
    delaysMs, metrics, scenarios };
}
