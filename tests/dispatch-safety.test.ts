import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDaemonServer, type DaemonServer } from "../src/daemon/server.js";
import { ensureDaemonRunning, readDaemonLock, writeDaemonLock } from "../src/daemon/lifecycle.js";
import { RunStore } from "../src/daemon/store.js";
import { DaemonClient } from "../src/mcp/daemon-client.js";
import { createDefaultConfig, RoutingDecisionSchema } from "../src/shared/schema.js";
import type { RunExecutionContext, RunExecutionResult } from "../src/shared/types.js";

const roots: string[] = [];
const servers: DaemonServer[] = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-dispatch-"));
  roots.push(dir);
  return dir;
}
function daemon(dataDir: string, executor?: (ctx: RunExecutionContext) => Promise<RunExecutionResult>) {
  const server = createDaemonServer({ dataDir, version: "1.0.0", executor });
  servers.push(server);
  return server;
}
const input = {
  prompt: "check", backend: "codex", model: "test", reasoningEffort: "high",
  permission: "workspace-write" as const
};
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("daemon ownership", () => {
  it("shares overlapping connection attempts and retries a failed warmup", async () => {
    const dataDir = tempDir();
    const lock = await daemon(dataDir).start();
    const ensureDaemon = vi.fn(async () => lock).mockRejectedValueOnce(new Error("starting"));
    const client = new DaemonClient({ dataDir, ensureDaemon });
    try {
      await expect(Promise.all([client.connect(), client.connect()])).rejects.toThrow("starting");
      expect(ensureDaemon).toHaveBeenCalledTimes(1);
      expect(await Promise.all([client.connect(), client.connect()])).toEqual([lock, lock]);
      expect(ensureDaemon).toHaveBeenCalledTimes(2);
    } finally { client.close(); }
  });

  it("keeps ownership while an authenticated request is still uploading", async () => {
    const dataDir = tempDir();
    const server = daemon(dataDir);
    const lock = await server.start();
    const base = `http://127.0.0.1:${lock.port}`;
    const headers = { Authorization: `Bearer ${lock.token}` };
    const req = http.request(base + "/api/runs", { method: "POST", headers });
    req.on("error", () => {});
    try {
      req.write("{");
      await vi.waitFor(() => expect(server["pendingRequests"]).toBe(1));
      const stop = await fetch(base + "/api/shutdown", { method: "POST", headers });
      expect(stop.status).toBe(409);
      expect(readDaemonLock(dataDir)).toEqual(lock);
    } finally {
      req.destroy();
    }
  });

  it("recognizes a retried submission after a restart until its run is cleared", async () => {
    const cwd = tempDir();
    const executor = vi.fn(async () => ({ resultText: "ok" }));
    const submit = async (server: DaemonServer) => {
      const lock = await server.start();
      const res = await fetch(`http://127.0.0.1:${lock.port}/api/runs`, {
        method: "POST", headers: { Authorization: `Bearer ${lock.token}` },
        body: JSON.stringify({ cwd, prompt: "update", requestId: "task-1", profile: "coding" })
      });
      expect(res.ok).toBe(true);
      return res.json() as Promise<{ run: { runId: string }, deduplicated?: boolean }>;
    };
    const first = daemon(cwd, executor);
    const second = daemon(cwd, executor);
    const { run } = await submit(first);
    await first.scheduler.wait({ runIds: [run.runId], waitMs: 1000 });
    first.store.saveConfig({ ...first.scheduler.getConfig(), enabled: false });
    await first.stop();
    expect(await submit(second)).toMatchObject({ run: { runId: run.runId }, deduplicated: true });
    expect(second.scheduler.getConfig().enabled).toBe(false);
    expect(executor).toHaveBeenCalledTimes(1);
  });

  it("does not keep an older daemon alive and reconnects to the new owner", async () => {
    const dataDir = tempDir();
    const old = createDaemonServer({ dataDir, version: "0.8.1" });
    servers.push(old);
    await old.start();
    const config = old.scheduler.getConfig();
    old.scheduler.updateConfig({ ...config, enabled: false });
    const { run } = old.scheduler.enqueue({ ...input, cwd: dataDir });
    const client = new DaemonClient({ dataDir, keepAliveSse: true });
    try {
      await client.connect();
      expect(client.upgradeDeferred).toBe(true);
      expect((await client.getHealth()).version).toBe("0.8.1");
      expect(old.getActiveConnectionCount()).toBe(0);
      await expect(client.saveConfig(config)).rejects.toThrow(/upgrade pending/);
      await old.scheduler.cancel(run.runId);
      await old.stop();
      const next = daemon(dataDir);
      await next.start();
      expect((await client.getHealth()).version).toBe("1.0.0");
      expect(client.upgradeDeferred).toBe(false);
      await client.saveConfig(config);
    } finally {
      client.close();
    }
  });

  it("holds the lock until an interrupted executor finishes and never starts the waiting turn", async () => {
    const dataDir = tempDir();
    const starts: string[] = [];
    let release!: () => void;
    const server = daemon(dataDir, async ctx => {
      starts.push(ctx.runId);
      await new Promise<void>(resolve => { release = resolve; });
      return {};
    });
    const lock = await server.start();
    const first = server.scheduler.enqueue({ ...input, cwd: dataDir });
    const second = server.scheduler.enqueue({ ...input, cwd: dataDir });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    const stopping = server.stop("signal");
    await vi.waitFor(() => expect(server.scheduler.getRun(second.run.runId)?.status).toBe("cancelled"));
    expect(readDaemonLock(dataDir)).toEqual(lock);
    release();
    await stopping;
    expect(readDaemonLock(dataDir)).toBeUndefined();
    expect(starts).toEqual([first.run.runId]);
    expect(server.scheduler.getRun(first.run.runId)?.status).toBe("cancelled");
  });

  it("never reaps a live owner just because the health probe failed", async () => {
    const dataDir = tempDir();
    const owner = writeDaemonLock(dataDir, {
      pid: process.pid, port: 1, token: "1".repeat(64), version: "1.0.0", startedAt: new Date().toISOString()
    });
    const spawnDaemon = vi.fn();
    await expect(ensureDaemonRunning({
      dataDir, spawnDaemon, startupTimeoutMs: 100, pollIntervalMs: 10
    })).rejects.toThrow();
    expect(spawnDaemon).not.toHaveBeenCalled();
    expect(readDaemonLock(dataDir)).toEqual(owner);
  });

  it("defers replacement for a paused queue even with zero running slots", async () => {
    const dataDir = tempDir();
    const server = daemon(dataDir, async () => ({ resultText: "ok" }));
    const owner = await server.start();
    const config = server.scheduler.getConfig();
    server.scheduler.updateConfig({ ...config, enabled: false });
    const queued = server.scheduler.enqueue({ ...input, cwd: dataDir });
    const spawnDaemon = vi.fn();
    const result = await ensureDaemonRunning({ dataDir, version: "2.0.0", spawnDaemon, startupTimeoutMs: 250 });
    expect(result).toMatchObject({ lock: owner, hotSwapped: false, spawned: false, upgradeDeferred: true });
    expect(spawnDaemon).not.toHaveBeenCalled();
    server.scheduler.updateConfig(config);
    const waited = await server.scheduler.wait({ runIds: [queued.run.runId], waitMs: 1_000 });
    expect(waited.runs[0]?.status).toBe("completed");
  });

  it("refuses a second direct daemon start before recovering any running records", async () => {
    const dataDir = tempDir();
    let finish!: (result: RunExecutionResult) => void;
    const gate = new Promise<RunExecutionResult>(resolve => { finish = resolve; });
    const active = daemon(dataDir, () => gate);
    const lock = await active.start();
    const { run } = active.scheduler.enqueue({ ...input, cwd: dataDir });
    try {
      await expect(daemon(dataDir).start()).rejects.toThrow();
      expect(readDaemonLock(dataDir)).toEqual(lock);
      expect(new RunStore({ dataDir, recoverOnLoad: false }).getRun(run.runId)?.status).toBe("running");
      const res = await fetch(`http://127.0.0.1:${lock.port}/api/shutdown`, {
        method: "POST", headers: { Authorization: `Bearer ${lock.token}` }
      });
      expect(res.status).toBe(409);
      expect(readDaemonLock(dataDir)).toEqual(lock);
    } finally {
      finish({ resultText: "ok" });
      await active.scheduler.wait({ runIds: [run.runId], waitMs: 1000 });
    }
  });
});

describe("dispatch-time authority", () => {
  it("rechecks the base model when an OpenCode variant was queued", async () => {
    const cwd = tempDir();
    const executor = vi.fn(async () => ({ resultText: "ok" }));
    const server = daemon(cwd, executor);
    await server.start();
    const config = server.scheduler.getConfig();
    server.scheduler.updateConfig({ ...config, enabled: false });
    const { run } = server.scheduler.enqueue({
      ...input, cwd, backend: "opencode", model: "test/code#high",
      routingDecision: RoutingDecisionSchema.parse({
        triggerMode: "auto", source: "auto_rules", reason: "test", permissionClampedTo: "workspace-write"
      })
    });
    config.routing.modelOverrides["test/code"] = { disabledForAuto: true };
    server.scheduler.updateConfig(config);
    const result = await server.scheduler.wait({ runIds: [run.runId], waitMs: 1000 });
    expect(result.runs[0]).toMatchObject({ status: "failed", errorCode: "INVALID_MODEL" });
    expect(executor).not.toHaveBeenCalled();
  });

  it("rechecks ceiling and disabled profiles before acquiring locks or starting the CLI", async () => {
    const cwd = tempDir();
    const launches: string[] = [];
    const server = daemon(cwd, async ctx => {
      launches.push(ctx.permission);
      return { resultText: "ok" };
    });
    await server.start();
    const config = createDefaultConfig();
    server.scheduler.updateConfig({ ...config, enabled: false });
    const first = server.scheduler.enqueue({ ...input, cwd, profileId: "coding" });
    const second = server.scheduler.enqueue({ ...input, cwd });
    config.defaults.permissionCeiling = "read-only";
    config.profiles.find(p => p.id === "coding")!.enabled = false;
    server.scheduler.updateConfig(config);
    const { runs } = await server.scheduler.wait({ runIds: [first.run.runId, second.run.runId], waitMs: 1000 });
    expect(runs[0]).toMatchObject({ status: "failed", errorCode: "PROFILE_DISABLED" });
    expect(runs[0]?.startedAt).toBeUndefined();
    expect(runs[1]).toMatchObject({ permission: "read-only", lockMode: "read-only", status: "completed" });
    expect(launches).toEqual(["read-only"]);
    expect(server.scheduler.getActiveCount()).toBe(0);
  });

  it("keeps native resume IDs with the backend and workspace that issued them across queued turns", async () => {
    const cwd = tempDir();
    const other = tempDir();
    const seen: Array<string | undefined> = [];
    const server = daemon(cwd, async ctx => {
      seen.push(ctx.backendThreadId);
      return { backendThreadId: ctx.backendThreadId ?? ctx.backend + "-" + ctx.turnIndex };
    });
    await server.start();
    const { session } = server.scheduler.enqueue({ ...input, cwd });
    const follow = { ...input, cwd, sessionId: session.sessionId };
    const last = [
      server.scheduler.enqueue({ ...follow, backend: "pi" }),
      server.scheduler.enqueue({ ...follow, backend: "codex" }),
      server.scheduler.enqueue({ ...follow, backend: "codex", cwd: other })
    ].at(-1)!;
    const result = await server.scheduler.wait({ runIds: [last.run.runId], waitMs: 1000 });
    expect(result.done).toBe(true);
    expect(seen).toEqual([undefined, undefined, "codex-1", undefined]);
  });
});
