// Run this script from each built checkout. No host, CLI, credentials or model calls.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { createDaemonServer } = await import(pathToFileURL(path.resolve("dist/daemon/server.js")));
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "submux-scale-"));
const output = { scale: [] };
let daemon, lock, starts = 0;

async function start() {
  daemon = createDaemonServer({
    dataDir: cwd, version: "1.0.0",
    executor: async () => {
      starts++;
      return { resultText: "s".repeat(4096) };
    }
  });
  lock = await daemon.start();
}

async function call(api, body) {
  const res = await fetch("http://127.0.0.1:" + lock.port + "/api/" + api, {
    method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + lock.token },
    body: body && JSON.stringify(body)
  });
  assert(res.ok, api + " " + res.status);
  return JSON.parse(await res.text());
}

async function submit() {
  const result = await call("runs", { cwd, requestId: "task-1", profile: "coding", prompt: "update" });
  await daemon.scheduler.wait({ runIds: [result.run.runId], waitMs: 2000 });
  return result;
}

async function measure(n, endpoint) {
  const times = [];
  let bytes;
  for (let i = 0; i < 8; i++) {
    const t = performance.now();
    const res = await fetch("http://127.0.0.1:" + lock.port + "/api/" + endpoint,
      { headers: { Authorization: "Bearer " + lock.token } });
    const raw = await res.text(), snap = JSON.parse(raw);
    if (i) times.push(+(performance.now() - t).toFixed(2));
    assert.equal(snap.runs.length, endpoint.endsWith("status") ? 0 : n);
    bytes = Buffer.byteLength(raw);
  }
  return { n, endpoint, bytes, times, medianMs: times.slice().sort((a, b) => a - b)[3] };
}

try {
  await start();
  const first = await submit();
  await daemon.stop();
  await start();
  const retry = await submit();
  assert(retry.deduplicated);
  assert.equal(retry.run.runId, first.run.runId);
  output.afterRestart = starts;
  await call("runs/clear-finished", {});
  const { run } = await submit();
  output.afterClear = starts;
  output.changedId = first.run.runId !== run.runId;
  await daemon.stop();

  // Derive valid terminal records from this checkout's own persisted schema.
  const file = path.join(cwd, "state.json");
  const old = JSON.parse(fs.readFileSync(file, "utf8"));
  const session = old.sessions[run.sessionId], record = old.runs[run.runId];
  assert.equal(record.status, "completed");
  for (const n of [0, 200, 1000]) {
    const state = { schemaVersion: 1, runs: {}, sessions: {}, plans: {} };
    for (let j = 0; j < n; j++) {
      const sessionId = randomUUID(), runId = randomUUID();
      state.runs[runId] = { ...record, sessionId, runId, requestFingerprint: undefined };
      state.sessions[sessionId] = { ...session, sessionId, runIds: [runId], latestRunId: runId };
    }
    fs.writeFileSync(file, JSON.stringify(state));
    await start();
    output.scale.push(await measure(n, "snapshot?view=console&panel=queue"), await measure(n, "snapshot?view=status"));
    await daemon.stop();
  }
  console.log(JSON.stringify(output, null, 2));
} finally {
  await daemon?.stop();
  fs.rmSync(cwd, { recursive: true, force: true });
}
