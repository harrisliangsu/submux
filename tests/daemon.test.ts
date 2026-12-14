import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DaemonClient } from "../src/mcp/daemon-client.js";
import { AdapterRegistry } from "../src/adapters/types.js";
import {
  ensureDaemonRunning,
  getDaemonLockPath,
  isDaemonVersionCompatible,
  probeDaemonHealth,
  readDaemonLock,
  writeDaemonLock
} from "../src/daemon/lifecycle.js";
import {
  DaemonServer,
  createDaemonServer,
  type DaemonShutdownReason
} from "../src/daemon/server.js";
import { RunStore } from "../src/daemon/store.js";
import { createDefaultConfig } from "../src/shared/schema.js";
import { SubmuxError, type RunExecutionResult } from "../src/shared/types.js";

const tempDirs: string[] = [];
const activeServers: DaemonServer[] = [];

function makeTempDir(prefix = "submux-daemon-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function openSseConnection(port: number, token: string): Promise<{
  events: string[];
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    const events: string[] = [];
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/events",
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`
        }
      },
      (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`Unexpected SSE status: ${res.statusCode}`));
          return;
        }
        let settled = false;
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          events.push(chunk);
          if (!settled) {
            settled = true;
            resolve({
              events,
              close: () => {
                req.destroy();
                res.destroy();
              }
            });
          }
        });
      }
    );
    req.once("error", (err) => {
      reject(err);
    });
    req.end();
  });
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.stop("manual");
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("smart backend discovery", () => {
  async function configured(beforeProbe?: (id: string) => Promise<void>) {
    const dataDir = makeTempDir();
    const config = createDefaultConfig();
    config.enabled = true;
    config.routing.disabledBackends = ["pi"];
    config.profiles.find(p => p.id === "research")!.backend = "pi";
    fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(config));
    const probes: string[] = [];
    const adapters = new AdapterRegistry();
    for (const id of ["codex", "pi"]) {
      adapters.register({
        id, supportedPermissions: ["read-only"],
        async probe() {
          probes.push(id);
          await beforeProbe?.(id);
          return {
            backend: id, available: true, status: "ready", supportedPermissions: ["read-only"],
            models: [{ slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high"] }],
            probedAt: new Date().toISOString()
          };
        },
        async run() { return { resultText: "ok" }; }
      });
    }
    const daemon = createDaemonServer({ dataDir, adapters });
    activeServers.push(daemon);
    const lock = await daemon.start();
    const client = new DaemonClient({ dataDir, lock });
    return { client, probes, config, req: { cwd: dataDir, prompt: "Check this file", permission: "read-only" as const } };
  }

  it("skips disabled agents during warmup, preview and dispatch, preserves static profiles and inventory", async () => {
    const { client, probes, config, req } = await configured();
    try {
      expect((await client.previewRouting(req)).preview.selected.backend).toBe("codex");
      expect((await client.enqueueRun(req)).run.backend).toBe("codex");
      expect(new Set(probes)).toEqual(new Set(["codex"]));
      const manual = await client.enqueueRun({ ...req, profile: "research" });
      expect(manual.run.backend).toBe("pi");
      expect(probes).toContain("pi");
      expect(Object.keys(await client.probeBackends()).sort()).toEqual(["codex", "pi"]);
      config.routing.disabledBackends = ["pi", "codex"];
      await client.saveConfig(config);
      probes.length = 0;
      await expect(client.enqueueRun(req)).rejects.toMatchObject({ code: "BACKEND_UNAVAILABLE" });
      expect(probes).toHaveLength(0);
      expect(Object.keys((await client.getSnapshot()).backends!).sort()).toEqual(["codex", "pi"]);
    } finally { client.close(); }
  });

  it("rechecks automatic intent after a probe before committing any optional work", async () => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    let block = false;
    const { client, config, req } = await configured(async id => {
      if (block && id === "codex") {
        entered.resolve();
        await release.promise;
      }
    });
    try {
      await client.previewRouting(req);
      block = true;
      const pending = client.enqueueRun({ ...req, op: "assist" });
      await entered.promise;
      config.triggerMode = "explicit";
      await client.saveConfig(config);
      release.resolve();
      await expect(pending).rejects.toMatchObject({ code: "ASSIST_SKIPPED", details: { reason: "explicit_required" } });
      expect((await client.getSnapshot()).runs).toHaveLength(0);
    } finally { release.resolve(); client.close(); }
  });

  it("discovers an agent enabled while a smart dispatch is waiting for another probe", async () => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    let block = false;
    const { client, config, probes, req } = await configured(async id => {
      if (block && id === "codex") {
        entered.resolve();
        await release.promise;
      }
    });
    try {
      await client.previewRouting(req);
      block = true;
      const pending = client.enqueueRun(req);
      await entered.promise;
      config.routing.disabledBackends = ["codex"];
      await client.saveConfig(config);
      release.resolve();
      expect((await pending).run.backend).toBe("pi");
      expect(probes).toContain("pi");
    } finally {
      release.resolve();
      client.close();
    }
  });
});

describe("DaemonServer security, API, SSE, and lifecycle", () => {
  it("refuses non-loopback hosts, writes 0600 daemon.lock, and requires Bearer auth (Invariant 8)", async () => {
    const dataDir = makeTempDir();

    expect(() =>
      createDaemonServer({
        dataDir,
        host: "0.0.0.0"
      })
    ).toThrow(SubmuxError);

    const daemon = createDaemonServer({ dataDir, idleExitMsOverride: 60_000 });
    activeServers.push(daemon);
    const lock = await daemon.start();

    expect(lock.port).toBeGreaterThan(0);
    expect(lock.token).toMatch(/^[a-f0-9]{64}$/);

    const lockPath = getDaemonLockPath(dataDir);
    expect(fs.existsSync(lockPath)).toBe(true);
    if (process.platform !== "win32") {
      const mode = fs.statSync(lockPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Unauthenticated & wrong-token requests MUST fail with 401.
    const noAuth = await fetch(`http://127.0.0.1:${lock.port}/health`);
    expect(noAuth.status).toBe(401);

    const wrongAuth = await fetch(`http://127.0.0.1:${lock.port}/api/snapshot`, {
      headers: { Authorization: `Bearer ${"0".repeat(64)}` }
    });
    expect(wrongAuth.status).toBe(401);

    // Valid Bearer token succeeds.
    const okAuth = await fetch(`http://127.0.0.1:${lock.port}/health`, {
      headers: { Authorization: `Bearer ${lock.token}` }
    });
    expect(okAuth.status).toBe(200);
    const body = (await okAuth.json()) as { ok: boolean; port: number };
    expect(body.ok).toBe(true);
    expect(body.port).toBe(lock.port);
  });

  it("enforces policy over HTTP, streams SSE events, and isolates wait disconnect from background runs", async () => {
    const dataDir = makeTempDir();
    const runGate = createDeferred<RunExecutionResult>();

    const daemon = createDaemonServer({
      dataDir,
      idleExitMsOverride: 60_000,
      executor: async (ctx) => {
        ctx.emitEvent({ type: "phase", message: "executing" });
        return runGate.promise;
      }
    });
    activeServers.push(daemon);
    const lock = await daemon.start();
    const authHeaders = {
      Authorization: `Bearer ${lock.token}`,
      "Content-Type": "application/json"
    };

    // Disable `review` profile via PUT /api/config and verify hard rejection.
    const cfg = createDefaultConfig();
    cfg.profiles.find((p) => p.id === "review")!.enabled = false;

    const putRes = await fetch(`http://127.0.0.1:${lock.port}/api/config`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify(cfg)
    });
    expect(putRes.status).toBe(200);

    // Secret fields in config MUST be rejected.
    const badCfgRes = await fetch(`http://127.0.0.1:${lock.port}/api/config`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ ...cfg, apiKey: "sk-leaked" })
    });
    expect(badCfgRes.status).toBe(400);

    // Calling disabled profile returns 403 PROFILE_DISABLED.
    const disabledRes = await fetch(`http://127.0.0.1:${lock.port}/api/runs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        prompt: "review code",
        cwd: dataDir,
        profile: "review"
      })
    });
    expect(disabledRes.status).toBe(403);
    const disabledBody = (await disabledRes.json()) as { error: { code: string } };
    expect(disabledBody.error.code).toBe("PROFILE_DISABLED");

    // Open SSE stream to receive live notifications.
    const sse = await openSseConnection(lock.port, lock.token);

    // Enqueue a valid run under `coding`.
    const runRes = await fetch(`http://127.0.0.1:${lock.port}/api/runs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        prompt: "implement feature",
        cwd: dataDir,
        profile: "coding",
        async: true
      })
    });
    expect(runRes.status).toBe(201);
    const enqueued = (await runRes.json()) as { run: { runId: string; status: string } };
    expect(enqueued.run.status).toBe("running");

    // Start /api/runs/wait and abort the HTTP request early -> background run MUST keep running!
    const waitAbort = new AbortController();
    setTimeout(() => waitAbort.abort(), 40);
    await expect(
      fetch(`http://127.0.0.1:${lock.port}/api/runs/wait`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ runIds: [enqueued.run.runId], waitMs: 5_000 }),
        signal: waitAbort.signal
      })
    ).rejects.toThrow();

    await sleep(30);
    const detailWhileRunning = await fetch(
      `http://127.0.0.1:${lock.port}/api/runs/${enqueued.run.runId}?includeEvents=true`,
      { headers: { Authorization: `Bearer ${lock.token}` } }
    );
    const detailJson = (await detailWhileRunning.json()) as {
      run: { status: string };
      events: Array<{ type: string }>;
    };
    expect(detailJson.run.status).toBe("running");
    expect(detailJson.events.some((e) => e.type === "phase")).toBe(true);

    // Finish the run and verify completion + SSE event delivery.
    runGate.resolve({ resultText: "feature implemented" });
    const waitDoneRes = await fetch(`http://127.0.0.1:${lock.port}/api/runs/wait`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ runIds: [enqueued.run.runId], waitMs: 2_000 })
    });
    const waitDone = (await waitDoneRes.json()) as {
      done: boolean;
      runs: Array<{ status: string; resultText?: string }>;
    };
    expect(waitDone.done).toBe(true);
    expect(waitDone.runs[0]?.status).toBe("completed");
    expect(waitDone.runs[0]?.resultText).toBe("feature implemented");

    await sleep(25);
    const sseText = sse.events.join("");
    expect(sseText).toContain("event: ready");
    expect(sseText).toContain("event: run_enqueued");
    expect(sseText).toContain("event: run_finished");
    sse.close();
  });

  it("exits cleanly after idleExitMs only when no active/queued runs or SSE sessions remain (Invariant 8)", async () => {
    const dataDir = makeTempDir();
    const runGate = createDeferred<RunExecutionResult>();
    const shutdownReasons: DaemonShutdownReason[] = [];
    const idleExited = createDeferred<void>();

    const daemon = createDaemonServer({
      dataDir,
      idleExitMsOverride: 160,
      executor: async () => runGate.promise,
      onShutdown: (reason) => {
        shutdownReasons.push(reason);
        if (reason === "idle") {
          idleExited.resolve();
        }
      }
    });
    activeServers.push(daemon);
    const lock = await daemon.start();

    // 1. Keep an active run alive past idleExitMs (240ms > 160ms): daemon MUST stay up.
    const run = daemon.scheduler.enqueue({
      prompt: "long task",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    expect(run.run.status).toBe("running");

    await sleep(240);
    expect(shutdownReasons).toEqual([]);
    expect(await probeDaemonHealth(lock)).toBeDefined();

    // 2. Open an SSE connection, then finish the run. While SSE is open (240ms > 160ms), daemon MUST stay up.
    const sse = await openSseConnection(lock.port, lock.token);
    runGate.resolve({ resultText: "done" });
    await daemon.scheduler.wait({ runIds: [run.run.runId], waitMs: 1_000 });

    await sleep(240);
    expect(shutdownReasons).toEqual([]);
    const healthDuringSse = await probeDaemonHealth(lock);
    expect(healthDuringSse?.activeRuns).toBe(0);
    expect(healthDuringSse?.activeConnections).toBe(1);

    // 3. Close the SSE connection -> daemon MUST auto-exit after ~160ms and remove daemon.lock!
    sse.close();

    await Promise.race([
      idleExited.promise,
      sleep(1_500).then(() => {
        throw new Error("Daemon did not auto-exit after becoming idle");
      })
    ]);

    expect(shutdownReasons).toEqual(["idle"]);
    expect(readDaemonLock(dataDir)).toBeUndefined();
    expect(await probeDaemonHealth(lock, 300)).toBeUndefined();
  });

  it("recovers crashed queued/running records as stale on daemon startup without replaying them (Invariant 5)", async () => {
    const dataDir = makeTempDir();
    // Seed persisted active records directly as if a previous daemon crashed mid-flight.
    const preCrashStore = new RunStore({ dataDir, recoverOnLoad: false });
    preCrashStore.createRun({
      runId: "run_crashed_running",
      sessionId: "sess_crashed",
      turnIndex: 1,
      status: "running",
      prompt: "write files",
      cwd: dataDir,
      workspaceKey: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write",
      enqueuedAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      eventCount: 0
    });
    preCrashStore.createRun({
      runId: "run_crashed_queued",
      sessionId: "sess_crashed_2",
      turnIndex: 1,
      status: "queued",
      prompt: "queued write",
      cwd: dataDir,
      workspaceKey: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write",
      enqueuedAt: new Date().toISOString(),
      eventCount: 0
    });

    let replayCalls = 0;
    const daemon = createDaemonServer({
      dataDir,
      idleExitMsOverride: 60_000,
      executor: async () => {
        replayCalls++;
        return { resultText: "must-not-run" };
      }
    });
    activeServers.push(daemon);
    const lock = await daemon.start();

    const health = await probeDaemonHealth(lock);
    expect(health?.recoveredStaleRunIds.sort()).toEqual([
      "run_crashed_queued",
      "run_crashed_running"
    ]);
    expect(health?.activeRuns).toBe(0);
    expect(daemon.scheduler.getRun("run_crashed_running")?.status).toBe("stale");
    expect(daemon.scheduler.getRun("run_crashed_queued")?.status).toBe("stale");
    expect(replayCalls).toBe(0);
  });

  it("supports ensureDaemonRunning auto-spawn, reuse, stale lock cleanup, and version hot-swap", async () => {
    const dataDir = makeTempDir();

    // Seed a stale lock pointing to an unreachable port.
    writeDaemonLock(dataDir, {
      pid: 999999,
      port: 1,
      token: "f".repeat(64),
      version: "0.0.1",
      startedAt: new Date().toISOString()
    });

    const spawnInProcess = (version: string): (() => void) => {
      return () => {
        const srv = createDaemonServer({
          dataDir,
          version,
          idleExitMsOverride: 60_000
        });
        activeServers.push(srv);
        void srv.start();
      };
    };

    // 1. Stale lock -> cleans up and spawns v0.1.0.
    const first = await ensureDaemonRunning({
      dataDir,
      version: "0.1.0",
      spawnDaemon: spawnInProcess("0.1.0"),
      pollIntervalMs: 25
    });
    expect(first.spawned).toBe(true);
    expect(first.hotSwapped).toBe(false);
    expect(first.health.version).toBe("0.1.0");

    // 2. Second call with same version -> reuses existing instance without spawning.
    let secondSpawnCalled = false;
    const second = await ensureDaemonRunning({
      dataDir,
      version: "0.1.0",
      spawnDaemon: () => {
        secondSpawnCalled = true;
      }
    });
    expect(secondSpawnCalled).toBe(false);
    expect(second.spawned).toBe(false);
    expect(second.lock.port).toBe(first.lock.port);
    expect(second.lock.token).toBe(first.lock.token);

    // 3. Version upgrade -> shuts down v0.1.0 and hot-swaps to v0.2.0!
    const upgraded = await ensureDaemonRunning({
      dataDir,
      version: "0.2.0",
      spawnDaemon: spawnInProcess("0.2.0"),
      pollIntervalMs: 25
    });
    expect(upgraded.spawned).toBe(true);
    expect(upgraded.hotSwapped).toBe(true);
    expect(upgraded.health.version).toBe("0.2.0");
    expect(upgraded.lock.token).not.toBe(first.lock.token);
    expect(await probeDaemonHealth(first.lock, 300)).toBeUndefined();
  });

  it("handles HTTP queued cancellation (0 starts), clear-finished protection, and session resume inheriting profileId", async () => {
    const dataDir = makeTempDir();
    const gates = new Map<string, ReturnType<typeof createDeferred<RunExecutionResult>>>();
    const starts = new Map<string, number>();

    const daemon = createDaemonServer({
      dataDir,
      idleExitMsOverride: 60_000,
      executor: async (ctx) => {
        starts.set(ctx.runId, (starts.get(ctx.runId) ?? 0) + 1);
        const gate = gates.get(ctx.prompt);
        return gate ? gate.promise : { resultText: `done:${ctx.prompt}:${ctx.turnIndex}` };
      }
    });
    activeServers.push(daemon);
    const lock = await daemon.start();
    const headers = {
      Authorization: `Bearer ${lock.token}`,
      "Content-Type": "application/json"
    };

    // Set maxConcurrent = 1 via PUT /api/config.
    const cfg = createDefaultConfig();
    cfg.concurrency.maxConcurrent = 1;
    cfg.concurrency.backendLimits = { codex: 1 };
    await fetch(`http://127.0.0.1:${lock.port}/api/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify(cfg)
    });

    // Turn 1 runs and blocks.
    const g1 = createDeferred<RunExecutionResult>();
    gates.set("turn-1", g1);
    const r1Res = await fetch(`http://127.0.0.1:${lock.port}/api/runs`, {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt: "turn-1", cwd: dataDir, profile: "coding", async: true })
    });
    const r1 = (await r1Res.json()) as {
      run: { runId: string; status: string };
      session: { sessionId: string };
    };
    expect(r1.run.status).toBe("running");

    // Enqueue a second run -> queued.
    const r2Res = await fetch(`http://127.0.0.1:${lock.port}/api/runs`, {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt: "queued-cancel", cwd: dataDir, profile: "coding", async: true })
    });
    const r2 = (await r2Res.json()) as { run: { runId: string; status: string } };
    expect(r2.run.status).toBe("queued");

    // clear-finished MUST NOT delete running or queued runs.
    const clearDuringActive = await fetch(
      `http://127.0.0.1:${lock.port}/api/runs/clear-finished`,
      { method: "POST", headers }
    );
    const cleared1 = (await clearDuringActive.json()) as { removedRunIds: string[] };
    expect(cleared1.removedRunIds).toEqual([]);

    // Cancel queued run r2 -> guaranteed 0 starts.
    const cancelRes = await fetch(
      `http://127.0.0.1:${lock.port}/api/runs/${r2.run.runId}/cancel`,
      { method: "POST", headers }
    );
    const cancelJson = (await cancelRes.json()) as {
      cancelled: boolean;
      run: { status: string };
    };
    expect(cancelJson.cancelled).toBe(true);
    expect(cancelJson.run.status).toBe("cancelled");

    // Complete r1, then resume r1's session WITHOUT repeating `profile` (inherits `coding`) at maxConcurrent=1.
    g1.resolve({ resultText: "turn-1-ok" });
    await fetch(`http://127.0.0.1:${lock.port}/api/runs/wait`, {
      method: "POST",
      headers,
      body: JSON.stringify({ runIds: [r1.run.runId], waitMs: 2_000 })
    });

    const resumeRes = await fetch(`http://127.0.0.1:${lock.port}/api/runs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt: "turn-2",
        cwd: dataDir,
        sessionId: r1.session.sessionId,
        waitMs: 2_000
      })
    });
    expect(resumeRes.status).toBe(201);
    const resumed = (await resumeRes.json()) as {
      run: { runId: string; status: string; turnIndex: number; resultText?: string; profileId?: string };
    };
    expect(resumed.run.status).toBe("completed");
    expect(resumed.run.turnIndex).toBe(2);
    expect(resumed.run.profileId).toBe("coding");
    expect(resumed.run.resultText).toBe("done:turn-2:2");
    expect(starts.get(r2.run.runId) ?? 0).toBe(0);

    // Now clear-finished removes all terminal sessions.
    const clearAfter = await fetch(`http://127.0.0.1:${lock.port}/api/runs/clear-finished`, {
      method: "POST",
      headers
    });
    const cleared2 = (await clearAfter.json()) as { removedRunIds: string[] };
    expect(cleared2.removedRunIds.sort()).toEqual(
      [r1.run.runId, r2.run.runId, resumed.run.runId].sort()
    );
  });

  it("returns 400 on malformed request URLs without crashing daemon and re-reads config after slow adapter probe", async () => {
    const dataDir = makeTempDir();
    const probeStarted = createDeferred<void>();
    const probeRelease = createDeferred<void>();

    const registry = new AdapterRegistry();
    registry.register({
      id: "codex",
      supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
      async probe() {
        probeStarted.resolve();
        await probeRelease.promise;
        return {
          backend: "codex",
          available: true,
          binaryPath: "/mock/codex",
          version: "0.175.0-mock",
          supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
          models: [{ slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high"] }],
          probedAt: new Date().toISOString()
        };
      },
      async run(req) {
        return { resultText: `ran:${req.permission}` };
      }
    });

    const daemon = createDaemonServer({
      dataDir,
      adapters: registry,
      idleExitMsOverride: 60_000
    });
    activeServers.push(daemon);
    const lock = await daemon.start();

    // 1. Send a malformed request target (`http://[bad`) directly over TCP; daemon must answer 400 and stay alive.
    const rawResponse = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(lock.port, "127.0.0.1", () => {
        socket.write("GET http://[bad HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
      });
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        data += chunk;
      });
      socket.once("end", () => resolve(data));
      socket.once("error", reject);
    });
    expect(rawResponse).toContain("400");
    expect(await probeDaemonHealth(lock)).toBeDefined();

    // 2. Start POST /api/runs while permissionCeiling is workspace-write, then tighten to read-only during probe().
    const headers = {
      Authorization: `Bearer ${lock.token}`,
      "Content-Type": "application/json"
    };
    const inFlightRunPromise = fetch(`http://127.0.0.1:${lock.port}/api/runs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt: "write task during config tightening",
        cwd: dataDir,
        profile: "coding",
        waitMs: 2_000
      })
    });

    await probeStarted.promise;

    const tightened = createDefaultConfig();
    tightened.defaults.permissionCeiling = "read-only";
    const putRes = await fetch(`http://127.0.0.1:${lock.port}/api/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify(tightened)
    });
    expect(putRes.status).toBe(200);

    probeRelease.resolve();

    const runRes = await inFlightRunPromise;
    expect(runRes.status).toBe(201);
    const body = (await runRes.json()) as { run: { permission: string; resultText?: string } };
    expect(body.run.permission).toBe("read-only");
    expect(body.run.resultText).toBe("ran:read-only");
  });

  it("records routingDecision, timing, activity, and feedback into telemetry surviving clear-finished", async () => {
    const dataDir = makeTempDir();
    const daemon = createDaemonServer({
      dataDir,
      idleExitMsOverride: 60_000,
      executor: async (ctx) => {
        ctx.emitEvent({ type: "thinking", message: "planning" });
        ctx.emitEvent({ type: "tool_start", message: "rg" });
        ctx.emitEvent({
          type: "diff_summary",
          message: "update: a.ts\nupdate: b.ts",
          data: { changes: [{ path: "a.ts" }, { path: "b.ts" }] }
        });
        return {
          resultText: "done",
          usage: {
            inputTokens: 2000,
            cachedInputTokens: 1500,
            outputTokens: 300,
            totalTokens: 2300
          }
        };
      }
    });
    activeServers.push(daemon);
    const lock = await daemon.start();
    const headers = {
      Authorization: `Bearer ${lock.token}`,
      "Content-Type": "application/json"
    };

    // Unauthenticated telemetry access MUST return 401.
    const unauth = await fetch(`http://127.0.0.1:${lock.port}/api/telemetry`);
    expect(unauth.status).toBe(401);

    const runRes = await fetch(`http://127.0.0.1:${lock.port}/api/runs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt: "sensitive prompt text",
        cwd: dataDir,
        profile: "testing",
        waitMs: 2_000
      })
    });
    expect(runRes.status).toBe(201);
    const created = (await runRes.json()) as {
      run: {
        runId: string;
        routingDecision?: { source: string; permissionClampedFrom?: string; permissionClampedTo: string };
        timing?: { queuedMs?: number; firstEventMs?: number; runningMs?: number; totalMs?: number };
        activity?: { thinkingEvents: number; toolCalls: number; fileChanges: number };
      };
    };
    expect(created.run.routingDecision?.source).toBe("profile");
    expect(created.run.routingDecision?.permissionClampedFrom).toBe("workspace-exec");
    expect(created.run.routingDecision?.permissionClampedTo).toBe("workspace-write");
    expect(created.run.timing?.runningMs).toBeGreaterThanOrEqual(0);
    expect(created.run.timing?.firstEventMs).toBeGreaterThanOrEqual(0);
    expect(created.run.activity).toEqual({
      thinkingEvents: 1,
      toolCalls: 1,
      fileChanges: 2
    });

    // Submit user feedback on the completed run.
    const fbRes = await fetch(
      `http://127.0.0.1:${lock.port}/api/runs/${created.run.runId}/feedback`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ rating: "positive", tags: ["accurate"] })
      }
    );
    expect(fbRes.status).toBe(200);
    const fbJson = (await fbRes.json()) as {
      run: { feedback?: { rating: string; tags: string[] } };
      telemetry: { totalRuns: number; positiveFeedback: number; avgCacheHitRate?: number };
    };
    expect(fbJson.run.feedback?.rating).toBe("positive");
    expect(fbJson.telemetry.totalRuns).toBe(1);
    expect(fbJson.telemetry.positiveFeedback).toBe(1);
    expect(fbJson.telemetry.avgCacheHitRate).toBe(0.75);

    // Clear finished runs -> GET /api/telemetry & /api/snapshot MUST retain empirical summary.
    await fetch(`http://127.0.0.1:${lock.port}/api/runs/clear-finished`, {
      method: "POST",
      headers
    });

    const telRes = await fetch(`http://127.0.0.1:${lock.port}/api/telemetry?limit=10`, {
      headers: { Authorization: `Bearer ${lock.token}` }
    });
    expect(telRes.status).toBe(200);
    const tel = (await telRes.json()) as {
      summary: { totalRuns: number; positiveFeedback: number };
      recent: Array<{ runId: string; feedback?: { rating: string } }>;
    };
    expect(tel.summary.totalRuns).toBe(1);
    expect(tel.summary.positiveFeedback).toBe(1);
    expect(tel.recent[0]?.runId).toBe(created.run.runId);
    expect(tel.recent[0]?.feedback?.rating).toBe("positive");

    // Reset telemetry ledger cleanly.
    const resetRes = await fetch(`http://127.0.0.1:${lock.port}/api/telemetry/reset`, {
      method: "POST",
      headers
    });
    expect(resetRes.status).toBe(200);
    const resetJson = (await resetRes.json()) as {
      clearedEntries: number;
      telemetry: { totalRuns: number };
    };
    expect(resetJson.clearedEntries).toBe(2); // outcome + feedback entries
    expect(resetJson.telemetry.totalRuns).toBe(0);
  });

  it("never downgrades a newer running daemon when an older client checks compatibility", () => {
    expect(isDaemonVersionCompatible("0.4.0", "0.4.0")).toBe(true);
    expect(isDaemonVersionCompatible("0.4.0", "0.3.2")).toBe(true);
    expect(isDaemonVersionCompatible("1.0.0", "0.9.9")).toBe(true);
    expect(isDaemonVersionCompatible("0.3.2", "0.4.0")).toBe(false);
    expect(isDaemonVersionCompatible("0.4.0", "0.4.1")).toBe(false);
  });
});
