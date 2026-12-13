import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createDaemonServer } from "../../dist/daemon/server.js";
import { SUBMUX_VERSION } from "../../dist/shared/schema.js";

function stats(values) {
  values.sort((a, b) => a - b);
  const quantile = p => +values[Math.ceil(values.length * p) - 1].toFixed(4);
  return { n: values.length, p50: quantile(.5), p95: quantile(.95) };
}

async function measure(count, work) {
  const samples = [];
  for (let i = 0; i < count; ++i) {
    const start = performance.now();
    await work(i);
    samples.push(performance.now() - start);
  }
  return stats(samples);
}

async function fixture(size) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-history-"));
  const record = i => ({
    schemaVersion: 1, kind: "run_outcome", executionStarted: true, runId: "r" + i,
    recordedAt: new Date(1700000000000 + i).toISOString(), sessionId: "s" + i, turnIndex: 1,
    status: "completed", backend: "codex", model: "sample-" + (i % 4), reasoningEffort: "medium",
    permission: "workspace-write", timing: { queuedMs: i % 80, runningMs: 1000 + i % 500, totalMs: 1000 + i % 500 + i % 80 },
    usage: { inputTokens: 10000, cachedInputTokens: 8000, outputTokens: 100, totalTokens: 10100 }
  });
  const server = createDaemonServer({ dataDir });
  try {
    fs.writeFileSync(path.join(dataDir, "telemetry.ndjson"),
      Array.from({ length: size }, (_, i) => JSON.stringify(record(i)) + "\n").join(""), { mode: 0o600 });
    const start = performance.now();
    const { port, token } = await server.start();
    const ledger = server.telemetry;
    function read(expected) {
      if (ledger.getSummary().totalRuns !== expected ||
          ledger.listRecent(200, { executedOnly: true }).length !== Math.min(200, expected)) throw Error("Invalid history");
    }
    read(size);
    const coldMs = +(performance.now() - start).toFixed(3);
    async function status() {
      const r = await fetch("http://127.0.0.1:" + port + "/api/snapshot?view=status", {
        headers: { authorization: "Bearer " + token }
      });
      if (!r.ok || (await r.json()).telemetry.totalRuns !== size) throw Error("Status mismatch");
    }
    await status();
    const readMs = await measure(30, () => read(size));
    const statusMs = await measure(30, status);
    const appendReadMs = await measure(20, i => {
      const row = record(size + i);
      ledger.recordRunOutcome({ ...row, startedAt: row.recordedAt, finishedAt: row.recordedAt });
      read(size + i + 1);
    });
    const drainStart = performance.now();
    await server.stop();
    const stopMs = +(performance.now() - drainStart).toFixed(3);
    const health = ledger.health?.();
    const restart = createDaemonServer({ dataDir });
    try {
      await restart.start();
      const restored = restart.telemetry.getSummary().totalRuns;
      if (restored !== size + 20) throw Error("Shutdown lost outcomes");
      return { size, coldMs, readMs, statusMs, appendReadMs, restored, stopMs, health };
    } finally {
      await restart.stop();
    }
  } finally {
    await server.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

export async function historyTrial() {
  const trials = [];
  for (const size of [0, 200, 10000]) trials.push(await fixture(size));
  return { version: SUBMUX_VERSION, runtime: process.version, unit: "ms", trials };
}
