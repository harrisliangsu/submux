import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { AdapterRegistry, type BackendAdapter } from "../src/adapters/types.js";
import { runInterruptible } from "../src/adapters/interrupt-resume.js";
import { runStreamingCliProcess } from "../src/adapters/process-utils.js";
import { createDaemonServer } from "../src/daemon/server.js";
import { DaemonClient } from "../src/mcp/daemon-client.js";
import { createDefaultConfig, SubmuxConfigSchema } from "../src/shared/schema.js";
import type { SteerHandler } from "../src/shared/types.js";

const roots: string[] = [];
function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-steer-"));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("supervision policy", () => {
  it("keeps existing installs opt-in and validates the watch interval", () => {
    const { supervision, ...old } = createDefaultConfig();
    expect(SubmuxConfigSchema.parse(old).supervision).toEqual({
      steering: "on_request", allowInterruptResume: true, watchIntervalMs: 30000, includeWorkerText: true
    });
    expect(SubmuxConfigSchema.safeParse({ ...old, supervision: { ...supervision, watchIntervalMs: 1 } }).success).toBe(false);
  });

  it("uses adapter capabilities, live settings and explicit opt-out without changing ordinary waits", async () => {
    const dataDir = temp();
    const config = createDefaultConfig();
    config.routing.mode = "rules";
    const profile = config.profiles.find(p => p.id === "research")!;
    profile.backend = "example";
    Object.assign(config.supervision, { steering: "always", watchIntervalMs: 1000 });
    fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(config));
    const adapters = new AdapterRegistry();
    let deliveries = 0;
    adapters.register({
      id: profile.backend, supportedPermissions: ["read-only"],
      steeringMethod: () => "interrupt_resume",
      async probe() {
        return { backend: profile.backend, available: true, status: "ready", supportedPermissions: ["read-only"],
          models: [{ slug: profile.model, supportedReasoningEfforts: [profile.reasoningEffort] }], probedAt: new Date().toISOString() };
      },
      async run(req, emit, signal) {
        req.registerSteer?.(async () => { deliveries++; return "accepted"; });
        emit({ type: "delta", message: "milestone" });
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        return {};
      }
    });
    const server = createDaemonServer({ dataDir, adapters });
    const client = new DaemonClient({ dataDir, lock: await server.start() });
    try {
      const request = { cwd: temp(), profile: profile.id, prompt: "review", async: true };
      const { run } = await client.enqueueRun(request);
      const ids = { runIds: [run.runId], until: "all" as const };
      expect((await client.waitRuns(ids)).runs[0]).not.toHaveProperty("progress");
      const start = Date.now();
      const watch = await client.waitRuns({ ...ids, watch: true });
      expect(Date.now() - start).toBeGreaterThanOrEqual(950);
      expect(watch.runs[0]?.progress).toMatchObject({
        steering: "ready", steeringMethod: "interrupt_resume", untrustedWorkerText: "milestone"
      });
      expect(await client.steerRun(run.runId, "go", "review second file")).toMatchObject({
        steeringMethod: "interrupt_resume", delivery: "accepted"
      });
      Object.assign(config.supervision, { allowInterruptResume: false, includeWorkerText: false, watchIntervalMs: 0 });
      await client.saveConfig(config);
      const manual = await client.waitRuns({ ...ids, watch: true });
      expect(manual.watchIntervalMs).toBe(0);
      expect(manual.runs[0]?.progress?.steering).toBe("unsupported");
      expect(manual.runs[0]?.progress).not.toHaveProperty("untrustedWorkerText");
      await expect(client.steerRun(run.runId, "blocked", "later")).rejects.toThrow(/steering/i);
      await expect(client.enqueueRun({ ...request, steerable: true })).rejects.toThrow(/steering/i);
      expect((await client.getSnapshot()).runs).toHaveLength(1);
      await client.cancelRun(run.runId);
      config.supervision.allowInterruptResume = true;
      await client.saveConfig(config);
      const other = await client.enqueueRun({ ...request, steerable: false });
      await expect(client.steerRun(other.run.runId, "disabled", "again")).rejects.toThrow(/steering/i);
      expect(deliveries).toBe(1);
      await client.cancelRun(other.run.runId);
    } finally {
      client.close();
      await server.stop("manual");
    }
  }, 10000);
});

describe("interrupt and resume in a single run", () => {
  it.each(["cancel", "policy", "wrong_session", "complete"] as const)("handles %s during handoff", async scenario => {
    const cwd = temp();
    let steer: SteerHandler | undefined;
    const abort = new AbortController();
    const attempts: string[] = [];
    const pids = new Set<number>();
    const run: BackendAdapter["run"] = async (req, emit, signal) => {
      attempts.push(req.prompt);
      const resumed = !!req.backendThreadId;
      if (resumed) {
        expect(req.backendThreadId).toBe("session");
        expect(pids.size).toBe(0);
      }
      const outcome = await runStreamingCliProcess({
        binaryPath: process.execPath, cwd, signal, registerChildPid: req.registerChildPid,
        args: ["-e", "console.log('started');setInterval(()=>{}, 1000)"],
        onLine: () => {
          req.observeSession!(resumed ? "other" : "session");
          emit({ type: "usage", data: { inputTokens: 3 } });
        }
      });
      if (scenario === "complete") return { resultText: "finished" };
      throw new Error("interrupted " + outcome.signal);
    };
    const execution = runInterruptible({
      cwd, runId: "run", sessionId: "one", turnIndex: 1, prompt: "original", model: "example",
      permission: "read-only", reasoningEffort: "low", registerSteer: handler => { steer = handler; },
      registerChildPid: pid => { pids.add(pid); }, releaseChildPid: pid => { pids.delete(pid); },
      checkSteering: () => { if (scenario === "policy") throw new Error("blocked"); }
    }, () => {}, abort.signal, run).catch((err: Error) => err.message);
    try {
      for (let i = 0; i < 300 && !steer; ++i) await sleep(10);
      const delivery = steer!("updated");
      expect(steer).toBeUndefined();
      if (scenario === "cancel") abort.abort();
      const result = await execution;
      expect(attempts).toHaveLength(scenario === "wrong_session" ? 2 : 1);
      expect(await delivery).toBe(scenario === "complete" ? "rejected" : "uncertain");
      if (scenario === "cancel") expect(result).toMatch(/cancel/i);
      if (scenario === "policy") expect(result).toBe("blocked");
      if (scenario === "wrong_session") expect(result).toMatch(/session changed/);
      if (scenario === "complete") expect(result).toMatchObject({ resultText: "finished" });
      expect(pids.size).toBe(0);
    } finally {
      abort.abort();
    }
  }, 15000);
});
