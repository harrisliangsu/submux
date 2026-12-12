import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RunScheduler } from "../src/daemon/scheduler.js";
import { RunStore } from "../src/daemon/store.js";
import { createDefaultConfig } from "../src/shared/schema.js";
import type { RunExecutionContext, RunExecutionResult, SubmuxConfig } from "../src/shared/types.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "submux-sched-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeConfig(overrides: {
  maxConcurrent?: number;
  serializeSameWorkspaceWrites?: boolean;
  backendLimits?: Record<string, number>;
  cancelGraceMs?: number;
  defaultTimeoutMs?: number;
  defaultIdleTimeoutMs?: number;
} = {}): SubmuxConfig {
  const cfg = createDefaultConfig();
  cfg.concurrency.maxConcurrent = overrides.maxConcurrent ?? 2;
  cfg.concurrency.serializeSameWorkspaceWrites =
    overrides.serializeSameWorkspaceWrites ?? true;
  cfg.concurrency.backendLimits = overrides.backendLimits ?? {
    codex: overrides.maxConcurrent ?? 2
  };
  cfg.daemon.cancelGraceMs = overrides.cancelGraceMs ?? 150;
  cfg.daemon.defaultTimeoutMs = overrides.defaultTimeoutMs ?? 10_000;
  cfg.daemon.defaultIdleTimeoutMs = overrides.defaultIdleTimeoutMs ?? 10_000;
  return cfg;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("RunScheduler invariants", () => {
  it("observes progress and targets only the live turn without consuming another slot", async () => {
    const cwd = makeTempDir();
    const gate = createDeferred();
    const ready = createDeferred<RunExecutionContext>();
    const delivery = createDeferred<"accepted">();
    let sends = 0, starts = 0;
    const scheduler = new RunScheduler({
      config: makeConfig({ maxConcurrent: 1 }), store: new RunStore({ dataDir: makeTempDir() }),
      executor: async ctx => {
        starts++;
        ctx.registerSteer?.(async text => {
          sends++;
          if (text === "timeout") throw new Error("response lost");
          return delivery.promise;
        });
        ctx.emitEvent({ type: "thinking", message: "private reasoning" });
        ctx.emitEvent({ type: "usage", data: { inputTokens: 10 } });
        ready.resolve(ctx);
        await gate.promise;
        return { resultText: "final" };
      }
    });
    const request = { prompt: "review", cwd, backend: "codex", model: "gpt-6.2-sol", reasoningEffort: "low",
      permission: "workspace-write" as const, writePaths: ["src"], steerable: true };
    const { run } = scheduler.enqueue(request);
    const ctx = await ready.promise;
    const queued = scheduler.enqueue({ ...request, sessionId: run.sessionId }).run;
    const watch = () => scheduler.wait({ runIds: [run.runId], watch: true, waitMs: 0 });
    try {
      expect((await watch()).runs[0]?.progress).toMatchObject({ observedProgress: false, steering: "ready" });
      await expect(scheduler.steer(queued.runId, "q", "later")).rejects.toThrow(/running/);
      ctx.emitEvent({ type: "tool_start", message: "private command" });
      ctx.emitEvent({ type: "delta", message: "x".repeat(512) + " milestone" });
      ctx.emitEvent({ type: "diff_summary", data: { changes: [{ path: "src/lib.ts" }] } });
      const current = (await watch()).runs[0]!;
      expect(current.activity).toMatchObject({ toolCalls: 1, fileChanges: 1 });
      expect(current.progress?.untrustedWorkerText).toHaveLength(480);
      expect(current.progress?.untrustedWorkerText).toMatch(/milestone$/);
      expect(current.progress?.outsideScope).toBeUndefined();
      expect(JSON.stringify(current)).not.toContain("private command");
      expect(JSON.stringify(current)).not.toContain("private reasoning");
      ctx.emitEvent({ type: "diff_summary", data: { changes: [{ path: "src2/lib.ts" }] } });
      expect((await watch()).runs[0]?.progress?.outsideScope).toBe(true);
      expect((await scheduler.wait({ runIds: [run.runId] })).runs[0]).not.toHaveProperty("progress");
      const first = scheduler.steer(run.runId, "one", "focus");
      const second = scheduler.steer(run.runId, "one", "focus");
      await expect(scheduler.steer(run.runId, "one", "different")).rejects.toThrow(/Conflicting/);
      delivery.resolve("accepted");
      expect(await first).toMatchObject({ delivery: "accepted", deduplicated: false });
      expect(await second).toMatchObject({ delivery: "accepted", deduplicated: true });
      for (const deduplicated of [false, true]) {
        expect(await scheduler.steer(run.runId, "two", "timeout")).toMatchObject({ delivery: "uncertain", deduplicated });
      }
      expect([starts, sends, scheduler.getRunningCount()]).toEqual([1, 2, 1]);
    } finally {
      await scheduler.cancel(queued.runId);
      gate.resolve();
      await scheduler.wait({ runIds: [run.runId], waitMs: 2000 });
    }
    await expect(scheduler.steer(run.runId, "late", "next")).rejects.toThrow(/running/);
    expect(scheduler.getRunningCount()).toBe(0);
  });

  it("keeps (sessionId, runId) immutable on enqueue and ignores spoofed ids in progress events (Invariant 1)", async () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });
    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 2 }),
      executor: async (ctx) => {
        ctx.emitEvent({
          type: "delta",
          message: "progress chunk",
          runId: "spoofed_run_id",
          sessionId: "spoofed_session_id"
        });
        return { resultText: "ok" };
      }
    });

    const enqueued = scheduler.enqueue({
      prompt: "test immutability",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "read-only"
    });

    const waited = await scheduler.wait({ runIds: [enqueued.run.runId], waitMs: 2_000 });
    expect(waited.done).toBe(true);
    expect(waited.runs[0]?.runId).toBe(enqueued.run.runId);
    expect(waited.runs[0]?.sessionId).toBe(enqueued.run.sessionId);

    const events = scheduler.getEvents(enqueued.run.runId);
    expect(events.length).toBeGreaterThanOrEqual(2);
    for (const ev of events) {
      expect(ev.runId).toBe(enqueued.run.runId);
      expect(ev.sessionId).toBe(enqueued.run.sessionId);
    }
  });

  it("resumes a finished session at maxConcurrent=1 without self-deadlock and never acquires slots for reads/waits (Invariant 2)", async () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });
    const observedThreads: Array<string | undefined> = [];

    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 1 }),
      executor: async (ctx) => {
        observedThreads.push(ctx.backendThreadId);
        await sleep(25);
        return {
          resultText: `turn-${ctx.turnIndex}-done`,
          backendThreadId: ctx.backendThreadId ?? "thread_codex_001"
        };
      }
    });

    // Turn 1
    const turn1 = scheduler.enqueue({
      prompt: "turn 1",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });

    // Status/snapshot reads and wait must never occupy slots.
    expect(scheduler.getSnapshot().concurrency.running).toBe(1);
    const wait1 = await scheduler.wait({ runIds: [turn1.run.runId], waitMs: 2_000 });
    expect(wait1.done).toBe(true);
    expect(wait1.runs[0]?.status).toBe("completed");
    expect(scheduler.getRunningCount()).toBe(0);

    // Turn 2: immediately resume the same session at maxConcurrent = 1.
    const turn2 = scheduler.enqueue({
      sessionId: turn1.session.sessionId,
      prompt: "turn 2 follow-up",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });

    expect(turn2.run.runId).not.toBe(turn1.run.runId);
    expect(turn2.run.sessionId).toBe(turn1.session.sessionId);
    expect(turn2.run.turnIndex).toBe(2);

    const wait2 = await scheduler.wait({ runIds: [turn2.run.runId], waitMs: 2_000 });
    expect(wait2.done).toBe(true);
    expect(wait2.runs[0]?.status).toBe("completed");
    expect(wait2.runs[0]?.resultText).toBe("turn-2-done");
    expect(observedThreads).toEqual([undefined, "thread_codex_001"]);

    const history = scheduler.getSessionRuns(turn1.session.sessionId);
    expect(history.map((r) => [r.runId, r.resultText])).toEqual([
      [turn1.run.runId, "turn-1-done"],
      [turn2.run.runId, "turn-2-done"]
    ]);
  });

  it("keeps queued follow-up isolated from prior completed turn and protects it from clearFinished (Invariant 3)", async () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });
    const gates = new Map<string, Deferred<RunExecutionResult>>();

    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 1 }),
      executor: async (ctx) => {
        const gate = gates.get(ctx.prompt);
        if (gate) {
          return gate.promise;
        }
        return { resultText: `auto:${ctx.prompt}` };
      }
    });

    // Turn 1 completes cleanly on Session A.
    const t1 = scheduler.enqueue({
      prompt: "turn-1",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    const w1 = await scheduler.wait({ runIds: [t1.run.runId], waitMs: 2_000 });
    expect(w1.done).toBe(true);
    expect(w1.runs[0]?.resultText).toBe("auto:turn-1");

    // Occupy the sole slot with an unrelated run on Session B.
    const blockerGate = createDeferred<RunExecutionResult>();
    gates.set("blocker", blockerGate);
    const blocker = scheduler.enqueue({
      prompt: "blocker",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    expect(blocker.run.status).toBe("running");

    // Enqueue Turn 2 on Session A -> MUST remain queued.
    const t2 = scheduler.enqueue({
      sessionId: t1.session.sessionId,
      prompt: "turn-2",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });

    expect(t2.run.status).toBe("queued");
    expect(t2.run.queuePosition).toBe(1);
    expect(t2.run.resultText).toBeUndefined();

    // Waiting on t2 MUST NOT leak turn 1's completed result.
    const w2Timeout = await scheduler.wait({ runIds: [t2.run.runId], waitMs: 60 });
    expect(w2Timeout.done).toBe(false);
    expect(w2Timeout.timedOut).toBe(true);
    expect(w2Timeout.runs).toHaveLength(1);
    expect(w2Timeout.runs[0]?.runId).toBe(t2.run.runId);
    expect(w2Timeout.runs[0]?.status).toBe("queued");
    expect(w2Timeout.runs[0]?.queuePosition).toBe(1);
    expect(w2Timeout.runs[0]?.resultText).toBeUndefined();

    // clearFinished() while t2 is queued MUST preserve Session A (including prior turn 1).
    const cleared = store.clearFinished();
    expect(cleared.removedSessionIds).not.toContain(t1.session.sessionId);
    expect(scheduler.getRun(t1.run.runId)?.resultText).toBe("auto:turn-1");
    expect(scheduler.getRun(t2.run.runId)?.status).toBe("queued");

    // Release blocker -> t2 runs and completes.
    blockerGate.resolve({ resultText: "blocker-done" });
    const w2Done = await scheduler.wait({ runIds: [t2.run.runId], waitMs: 2_000 });
    expect(w2Done.done).toBe(true);
    expect(w2Done.runs[0]?.status).toBe("completed");
    expect(w2Done.runs[0]?.resultText).toBe("auto:turn-2");
  });

  it("serializes parent/child directory writes without head-of-line blocking and never blocks read-only runs (Invariant 4)", async () => {
    const base = makeTempDir();
    const dataDir = path.join(base, "data");
    const monoDir = path.join(base, "mono");
    const pkgADir = path.join(monoDir, "packages", "a");
    const otherDir = path.join(base, "other-repo");
    fs.mkdirSync(pkgADir, { recursive: true });
    fs.mkdirSync(otherDir, { recursive: true });

    const store = new RunStore({ dataDir });
    const startedPrompts: string[] = [];
    const gates = new Map<string, Deferred<RunExecutionResult>>();

    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 4, serializeSameWorkspaceWrites: true }),
      executor: async (ctx) => {
        startedPrompts.push(ctx.prompt);
        const gate = gates.get(ctx.prompt);
        return gate ? gate.promise : { resultText: ctx.prompt };
      }
    });

    const gParent = createDeferred<RunExecutionResult>();
    const gChild = createDeferred<RunExecutionResult>();
    const gOther = createDeferred<RunExecutionResult>();
    const gReadParent = createDeferred<RunExecutionResult>();
    const gReadChild = createDeferred<RunExecutionResult>();
    gates.set("write-parent", gParent);
    gates.set("write-child", gChild);
    gates.set("write-other", gOther);
    gates.set("read-parent", gReadParent);
    gates.set("read-child", gReadChild);

    // 1. Acquire write lock on parent /mono
    const wParent = scheduler.enqueue({
      prompt: "write-parent",
      cwd: monoDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    expect(wParent.run.status).toBe("running");

    // 2. Write on child /mono/packages/a MUST block (queued)
    const wChild = scheduler.enqueue({
      prompt: "write-child",
      cwd: pkgADir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    expect(wChild.run.status).toBe("queued");

    // 3. Write on unrelated /other-repo MUST bypass wChild immediately (head-of-line-free)
    const wOther = scheduler.enqueue({
      prompt: "write-other",
      cwd: otherDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    expect(wOther.run.status).toBe("running");

    // 4. read-only runs on /mono and /mono/packages/a MUST start immediately without blocking
    const rParent = scheduler.enqueue({
      prompt: "read-parent",
      cwd: monoDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "low",
      permission: "read-only"
    });
    const rChild = scheduler.enqueue({
      prompt: "read-child",
      cwd: pkgADir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "low",
      permission: "read-only"
    });
    expect(rParent.run.status).toBe("running");
    expect(rChild.run.status).toBe("running");

    // Let microtasks run so all started executors record themselves.
    await sleep(20);
    expect(startedPrompts).toEqual([
      "write-parent",
      "write-other",
      "read-parent",
      "read-child"
    ]);
    expect(scheduler.getRun(wChild.run.runId)?.status).toBe("queued");
    expect(scheduler.getRunningCount()).toBe(4);

    // Finish write-parent -> frees both a slot and the /mono write lock -> write-child starts!
    gParent.resolve({ resultText: "parent-done" });
    await sleep(25);
    expect(scheduler.getRun(wChild.run.runId)?.status).toBe("running");
    expect(startedPrompts).toContain("write-child");

    // Cleanly finish remaining tasks.
    gChild.resolve({ resultText: "child-done" });
    gOther.resolve({ resultText: "other-done" });
    gReadParent.resolve({ resultText: "rparent-done" });
    gReadChild.resolve({ resultText: "rchild-done" });

    const allDone = await scheduler.wait({
      runIds: [
        wParent.run.runId,
        wChild.run.runId,
        wOther.run.runId,
        rParent.run.runId,
        rChild.run.runId
      ],
      waitMs: 2_000
    });
    expect(allDone.done).toBe(true);
    expect(scheduler.getActiveCount()).toBe(0);
  });

  it("preserves FIFO among conflicting write roots without starving parent writers and never holds slots while waiting for a lock (Invariant 4)", async () => {
    const base = makeTempDir();
    const dataDir = path.join(base, "data");
    const monoDir = path.join(base, "mono");
    const pkgA = path.join(monoDir, "packages", "a");
    const pkgB = path.join(monoDir, "packages", "b");
    const otherDir = path.join(base, "other");
    fs.mkdirSync(pkgA, { recursive: true });
    fs.mkdirSync(pkgB, { recursive: true });
    fs.mkdirSync(otherDir, { recursive: true });

    const store = new RunStore({ dataDir });
    const startOrder: string[] = [];
    const gates = new Map<string, Deferred<RunExecutionResult>>();

    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 2, serializeSameWorkspaceWrites: true }),
      executor: async (ctx) => {
        startOrder.push(ctx.prompt);
        const gate = gates.get(ctx.prompt);
        return gate ? gate.promise : { resultText: ctx.prompt };
      }
    });

    const gA = createDeferred<RunExecutionResult>();
    const gParent = createDeferred<RunExecutionResult>();
    const gB = createDeferred<RunExecutionResult>();
    const gOther = createDeferred<RunExecutionResult>();
    gates.set("write-a", gA);
    gates.set("write-parent", gParent);
    gates.set("write-b", gB);
    gates.set("write-other", gOther);

    // Slot 1: write on /mono/packages/a
    const wA = scheduler.enqueue({
      prompt: "write-a",
      cwd: pkgA,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    expect(wA.run.status).toBe("running");

    // Queued: write on /mono (blocked by /mono/packages/a). MUST NOT consume slot 2!
    const qParent = scheduler.enqueue({
      prompt: "write-parent",
      cwd: monoDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    expect(qParent.run.status).toBe("queued");

    // Queued: write on /mono/packages/b conflicts with earlier queued /mono, so must wait behind qParent!
    const qB = scheduler.enqueue({
      prompt: "write-b",
      cwd: pkgB,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    expect(qB.run.status).toBe("queued");

    // Slot 2: write on /other DOES NOT conflict with /mono -> runs immediately!
    const wOther = scheduler.enqueue({
      prompt: "write-other",
      cwd: otherDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    expect(wOther.run.status).toBe("running");

    // Finish write-a -> qParent MUST start before qB!
    gA.resolve({ resultText: "a-done" });
    await sleep(25);
    expect(scheduler.getRun(qParent.run.runId)?.status).toBe("running");
    expect(scheduler.getRun(qB.run.runId)?.status).toBe("queued");

    // Finish write-other and write-parent -> qB finally runs.
    gOther.resolve({ resultText: "other-done" });
    gParent.resolve({ resultText: "parent-done" });
    await sleep(25);
    expect(scheduler.getRun(qB.run.runId)?.status).toBe("running");

    gB.resolve({ resultText: "b-done" });
    await scheduler.wait({
      runIds: [wA.run.runId, qParent.run.runId, qB.run.runId, wOther.run.runId],
      waitMs: 2_000
    });

    expect(startOrder).toEqual(["write-a", "write-other", "write-parent", "write-b"]);
  });

  it("cancels a queued run atomically with guaranteed 0 execution starts (Invariant 5)", async () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });
    const startCounts = new Map<string, number>();
    const blockerGate = createDeferred<RunExecutionResult>();

    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 1 }),
      executor: async (ctx) => {
        startCounts.set(ctx.runId, (startCounts.get(ctx.runId) ?? 0) + 1);
        if (ctx.prompt === "blocker") {
          return blockerGate.promise;
        }
        return { resultText: "should-never-run" };
      }
    });

    const r1 = scheduler.enqueue({
      prompt: "blocker",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    const r2 = scheduler.enqueue({
      prompt: "queued-target",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });

    expect(r1.run.status).toBe("running");
    expect(r2.run.status).toBe("queued");

    const cancelRes = await scheduler.cancel(r2.run.runId);
    expect(cancelRes.cancelled).toBe(true);
    expect(cancelRes.alreadyTerminal).toBe(false);
    expect(cancelRes.run.status).toBe("cancelled");
    expect(cancelRes.run.errorCode).toBe("CANCELLED");

    // Release blocker and ensure r2 was NEVER started.
    blockerGate.resolve({ resultText: "blocker-ok" });
    await scheduler.wait({ runIds: [r1.run.runId], waitMs: 2_000 });
    await sleep(30);

    expect(startCounts.get(r1.run.runId)).toBe(1);
    expect(startCounts.get(r2.run.runId) ?? 0).toBe(0);
    expect(scheduler.getRun(r2.run.runId)?.status).toBe("cancelled");
  });

  it("terminates a running subprocess ignoring SIGTERM via grace period -> SIGKILL process group (Invariant 5)", async () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });
    let spawnedPid: number | undefined;
    const childReady = createDeferred<void>();

    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 1, cancelGraceMs: 120 }),
      executor: async (ctx: RunExecutionContext) => {
        return new Promise<RunExecutionResult>((resolve, reject) => {
          // Spawn a detached Node subprocess that explicitly ignores SIGTERM.
          const child = spawn(
            process.execPath,
            [
              "-e",
              "process.on('SIGTERM', () => {}); console.log('READY'); setInterval(() => {}, 1000);"
            ],
            {
              shell: false,
              detached: true,
              stdio: ["ignore", "pipe", "pipe"]
            }
          );
          if (child.pid) {
            spawnedPid = child.pid;
            ctx.registerChildPid(child.pid);
          }
          child.stdout.on("data", (chunk: Buffer) => {
            if (chunk.toString("utf8").includes("READY")) {
              childReady.resolve();
            }
          });
          child.once("error", reject);
          child.once("close", (code, signal) => {
            resolve({ resultText: `exit:${code}:${signal}` });
          });
        });
      }
    });

    const run = scheduler.enqueue({
      prompt: "stubborn-subprocess",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });

    await childReady.promise;
    expect(spawnedPid).toBeDefined();

    const cancelRes = await scheduler.cancel(run.run.runId);
    expect(cancelRes.cancelled).toBe(true);
    expect(cancelRes.run.status).toBe("cancelled");
    expect(scheduler.getRunningCount()).toBe(0);

    // Confirm OS process is truly gone after SIGKILL/taskkill escalation.
    let alive = true;
    const deadline = Date.now() + 600;
    while (Date.now() < deadline) {
      try {
        process.kill(spawnedPid!, 0);
        await sleep(25);
      } catch {
        alive = false;
        break;
      }
    }
    expect(alive).toBe(false);
  });

  it("starts timeoutMs and idleTimeoutMs on queued->running (not enqueue) and separates wait abort from background execution (Invariant 5)", async () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });
    const blockerGate = createDeferred<RunExecutionResult>();

    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 1, cancelGraceMs: 80 }),
      executor: async (ctx) => {
        if (ctx.prompt === "blocker") {
          return blockerGate.promise;
        }
        if (ctx.prompt === "short-after-long-queue") {
          await sleep(50);
          return { resultText: "survived-queue" };
        }
        if (ctx.prompt === "slow-hang") {
          return new Promise<RunExecutionResult>((resolve) => {
            ctx.signal.addEventListener("abort", () => resolve({ resultText: "aborted" }), {
              once: true
            });
          });
        }
        return { resultText: "ok" };
      }
    });

    // 1. Blocker occupies slot for 220ms.
    const rBlocker = scheduler.enqueue({
      prompt: "blocker",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });

    // 2. Enqueue rQueued with timeoutMs=150, idleTimeoutMs=150 while blocked.
    const rQueued = scheduler.enqueue({
      prompt: "short-after-long-queue",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write",
      timeoutMs: 150,
      idleTimeoutMs: 150
    });

    // Abort caller's wait after 40ms -> must NOT affect rBlocker or rQueued!
    const waitAbort = new AbortController();
    setTimeout(() => waitAbort.abort(), 40);
    const abortedWait = await scheduler.wait({
      runIds: [rBlocker.run.runId],
      waitMs: 5_000,
      signal: waitAbort.signal
    });
    expect(abortedWait.aborted).toBe(true);
    expect(abortedWait.done).toBe(false);
    expect(scheduler.getRun(rBlocker.run.runId)?.status).toBe("running");

    // Hold blocker for 220ms total (> rQueued's 150ms execution timeout).
    await sleep(180);
    expect(scheduler.getRun(rQueued.run.runId)?.status).toBe("queued");

    blockerGate.resolve({ resultText: "blocker-finished" });
    const wQueued = await scheduler.wait({ runIds: [rQueued.run.runId], waitMs: 2_000 });
    expect(wQueued.done).toBe(true);
    expect(wQueued.runs[0]?.status).toBe("completed");
    expect(wQueued.runs[0]?.resultText).toBe("survived-queue");

    // 3. A run that genuinely stalls after starting MUST transition to timed_out.
    const rTimeout = scheduler.enqueue({
      prompt: "slow-hang",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write",
      timeoutMs: 120,
      idleTimeoutMs: 500
    });
    const wTimeout = await scheduler.wait({ runIds: [rTimeout.run.runId], waitMs: 2_000 });
    expect(wTimeout.done).toBe(true);
    expect(wTimeout.runs[0]?.status).toBe("timed_out");
    expect(wTimeout.runs[0]?.errorCode).toBe("RUN_TIMED_OUT");
  });

  it("supports batch wait with until='any' and until='all'", async () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });
    const slowGate = createDeferred<RunExecutionResult>();

    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 2 }),
      executor: async (ctx) => {
        if (ctx.prompt === "fast") {
          await sleep(25);
          return { resultText: "fast-done" };
        }
        return slowGate.promise;
      }
    });

    const fast = scheduler.enqueue({
      prompt: "fast",
      cwd: dataDir,
      batchId: "batch_1",
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "read-only"
    });
    const slow = scheduler.enqueue({
      prompt: "slow",
      cwd: dataDir,
      batchId: "batch_1",
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "read-only"
    });

    const anyRes = await scheduler.wait({ batchId: "batch_1", until: "any", waitMs: 2_000 });
    expect(anyRes.done).toBe(true);
    expect(anyRes.runs.find((r) => r.runId === fast.run.runId)?.status).toBe("completed");
    expect(anyRes.runs.find((r) => r.runId === slow.run.runId)?.status).toBe("running");

    slowGate.resolve({ resultText: "slow-done" });
    const allRes = await scheduler.wait({ batchId: "batch_1", until: "all", waitMs: 2_000 });
    expect(allRes.done).toBe(true);
    expect(allRes.runs.every((r) => r.status === "completed")).toBe(true);
  });

  it("unblocks later conflicting writes when an earlier queued write is cancelled (Invariant 4 & 5)", async () => {
    const base = makeTempDir();
    const dataDir = path.join(base, "data");
    const monoDir = path.join(base, "mono");
    const pkgA = path.join(monoDir, "packages", "a");
    const pkgB = path.join(monoDir, "packages", "b");
    fs.mkdirSync(pkgA, { recursive: true });
    fs.mkdirSync(pkgB, { recursive: true });

    const store = new RunStore({ dataDir });
    const gA = createDeferred<RunExecutionResult>();
    const gB = createDeferred<RunExecutionResult>();

    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 2, serializeSameWorkspaceWrites: true }),
      executor: async (ctx) => {
        if (ctx.prompt === "write-a") return gA.promise;
        if (ctx.prompt === "write-b") return gB.promise;
        return { resultText: "parent-should-never-start" };
      }
    });

    const wA = scheduler.enqueue({
      prompt: "write-a",
      cwd: pkgA,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    const qParent = scheduler.enqueue({
      prompt: "write-parent",
      cwd: monoDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    const qB = scheduler.enqueue({
      prompt: "write-b",
      cwd: pkgB,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });

    expect(wA.run.status).toBe("running");
    expect(qParent.run.status).toBe("queued");
    expect(qB.run.status).toBe("queued");

    // Cancelling qParent frees qB to run concurrently with wA immediately!
    await scheduler.cancel(qParent.run.runId);
    expect(scheduler.getRun(qParent.run.runId)?.status).toBe("cancelled");
    expect(scheduler.getRun(qB.run.runId)?.status).toBe("running");

    gA.resolve({ resultText: "a-ok" });
    gB.resolve({ resultText: "b-ok" });
    await scheduler.wait({ runIds: [wA.run.runId, qB.run.runId], waitMs: 2_000 });
  });

  it("resets idleTimeoutMs on streaming events and times out when silent (Invariant 5)", async () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });

    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 2, cancelGraceMs: 80 }),
      executor: async (ctx) => {
        if (ctx.prompt === "chatty") {
          for (let i = 0; i < 4; i++) {
            await sleep(45);
            ctx.emitEvent({ type: "delta", message: `chunk-${i}` });
          }
          return { resultText: "chatty-finished" };
        }
        return new Promise<RunExecutionResult>((resolve) => {
          ctx.signal.addEventListener("abort", () => resolve({ resultText: "idle-aborted" }), {
            once: true
          });
        });
      }
    });

    // Chatty run emits every 45ms for 180ms total -> survives idleTimeoutMs=110.
    const chatty = scheduler.enqueue({
      prompt: "chatty",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "read-only",
      timeoutMs: 2_000,
      idleTimeoutMs: 110
    });

    // Silent run emits nothing -> hits RUN_IDLE_TIMED_OUT at 110ms.
    const silent = scheduler.enqueue({
      prompt: "silent",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "read-only",
      timeoutMs: 2_000,
      idleTimeoutMs: 110
    });

    const waited = await scheduler.wait({
      runIds: [chatty.run.runId, silent.run.runId],
      waitMs: 2_000
    });
    expect(waited.done).toBe(true);
    expect(scheduler.getRun(chatty.run.runId)?.status).toBe("completed");
    expect(scheduler.getRun(silent.run.runId)?.status).toBe("timed_out");
    expect(scheduler.getRun(silent.run.runId)?.errorCode).toBe("RUN_IDLE_TIMED_OUT");
  });

  it("marks crashed active/queued runs as stale on restart and never auto-replays write runs (Invariant 5)", async () => {
    const dataDir = makeTempDir();
    const crashedSnapshotDir = makeTempDir("submux-crashed-snapshot-");
    const firstStore = new RunStore({ dataDir });
    const neverResolves = createDeferred<RunExecutionResult>();

    const firstScheduler = new RunScheduler({
      store: firstStore,
      config: makeConfig({ maxConcurrent: 1 }),
      executor: async () => neverResolves.promise
    });

    const rRunning = firstScheduler.enqueue({
      prompt: "write-in-flight",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    const rQueued = firstScheduler.enqueue({
      prompt: "write-queued",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write"
    });
    expect(rRunning.run.status).toBe("running");
    expect(rQueued.run.status).toBe("queued");

    // Snapshot persisted disk state right before simulated crash.
    fs.cpSync(dataDir, crashedSnapshotDir, { recursive: true });

    // Cleanly tear down firstScheduler so no timers linger.
    neverResolves.resolve({ resultText: "cleanup" });
    await firstScheduler.cancelAllActive();

    // Fresh daemon startup against crashed disk state.
    let replayCount = 0;
    const restartedStore = new RunStore({ dataDir: crashedSnapshotDir });
    const restartedScheduler = new RunScheduler({
      store: restartedStore,
      config: makeConfig({ maxConcurrent: 1 }),
      executor: async () => {
        replayCount++;
        return { resultText: "should-not-replay" };
      }
    });

    await sleep(30);
    expect(replayCount).toBe(0);
    expect(restartedScheduler.getActiveCount()).toBe(0);
    expect(restartedScheduler.getRun(rRunning.run.runId)?.status).toBe("stale");
    expect(restartedScheduler.getRun(rQueued.run.runId)?.status).toBe("stale");
    expect(restartedStore.getRecoveredStaleRunIds().sort()).toEqual(
      [rRunning.run.runId, rQueued.run.runId].sort()
    );
  });

  it("preserves partial token usage emitted via usage events when a run times out", async () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });
    const scheduler = new RunScheduler({
      store,
      config: makeConfig({ maxConcurrent: 1, cancelGraceMs: 60 }),
      executor: async (ctx) => {
        ctx.emitEvent({
          type: "usage",
          data: { inputTokens: 12_500, cachedInputTokens: 8_000, outputTokens: 940 }
        });
        return new Promise<RunExecutionResult>((resolve) => {
          ctx.signal.addEventListener("abort", () => resolve({ resultText: "aborted" }), {
            once: true
          });
        });
      }
    });

    const enq = scheduler.enqueue({
      prompt: "long-running-with-usage",
      cwd: dataDir,
      backend: "codex",
      model: "gpt-6.2-astra",
      reasoningEffort: "high",
      permission: "read-only",
      timeoutMs: 90
    });

    const waited = await scheduler.wait({ runIds: [enq.run.runId], waitMs: 2_000 });
    expect(waited.done).toBe(true);
    const finished = scheduler.getRun(enq.run.runId);
    expect(finished?.status).toBe("timed_out");
    expect(finished?.usage).toEqual({
      inputTokens: 12_500,
      cachedInputTokens: 8_000,
      outputTokens: 940,
      totalTokens: 13_440
    });
  });
});
