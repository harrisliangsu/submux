import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RunStore } from "../src/daemon/store.js";
import type { RunRecord } from "../src/shared/types.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-store-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeRun(overrides: Partial<RunRecord>): RunRecord {
  return {
    runId: "run_1",
    sessionId: "sess_1",
    turnIndex: 1,
    status: "queued",
    prompt: "do work",
    cwd: "/tmp/repo",
    workspaceKey: "/tmp/repo",
    profileId: "coding",
    backend: "codex",
    model: "gpt-6.2-sol",
    reasoningEffort: "high",
    permission: "workspace-write",
    enqueuedAt: new Date().toISOString(),
    eventCount: 0,
    ...overrides
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("RunStore", () => {
  it("loads or initializes default config and persists updates atomically", () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });
    const cfg = store.loadOrCreateConfig();
    expect(cfg.profiles).toHaveLength(4);
    expect(fs.existsSync(store.configPath)).toBe(true);

    cfg.concurrency.maxConcurrent = 4;
    store.saveConfig(cfg);

    const reloaded = new RunStore({ dataDir }).loadOrCreateConfig();
    expect(reloaded.concurrency.maxConcurrent).toBe(4);
  });

  it("marks leftover queued and running runs as stale on restart after crash (Invariant 5)", () => {
    const dataDir = makeTempDir();
    const firstStore = new RunStore({ dataDir });

    firstStore.createRun(makeRun({ runId: "run_queued", sessionId: "sess_q", status: "queued" }));
    firstStore.createRun(
      makeRun({
        runId: "run_running",
        sessionId: "sess_r",
        status: "running",
        startedAt: new Date().toISOString()
      })
    );
    firstStore.createRun(
      makeRun({
        runId: "run_done",
        sessionId: "sess_d",
        status: "completed",
        resultText: "already finished",
        finishedAt: new Date().toISOString()
      })
    );

    // Simulate process crash and fresh daemon startup.
    const restarted = new RunStore({ dataDir });
    expect(restarted.getRecoveredStaleRunIds().sort()).toEqual(["run_queued", "run_running"]);

    const staleQueued = restarted.getRun("run_queued")!;
    const staleRunning = restarted.getRun("run_running")!;
    const stillDone = restarted.getRun("run_done")!;

    expect(staleQueued.status).toBe("stale");
    expect(staleQueued.errorCode).toBe("STALE_AFTER_CRASH");
    expect(staleQueued.finishedAt).toBeDefined();

    expect(staleRunning.status).toBe("stale");
    expect(staleRunning.errorCode).toBe("STALE_AFTER_CRASH");
    expect(staleRunning.finishedAt).toBeDefined();

    expect(stillDone.status).toBe("completed");
    expect(stillDone.resultText).toBe("already finished");

    // Verify stale state persisted to disk across another restart.
    const thirdBoot = new RunStore({ dataDir });
    expect(thirdBoot.getRecoveredStaleRunIds()).toEqual([]);
    expect(thirdBoot.getRun("run_queued")?.status).toBe("stale");
    expect(thirdBoot.getRun("run_running")?.status).toBe("stale");
  });

  it("preserves prior turn history when a queued follow-up is added and never leaks old results (Invariant 3)", () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });

    store.createRun(
      makeRun({
        runId: "run_turn1",
        sessionId: "sess_multi",
        turnIndex: 1,
        status: "completed",
        resultText: "turn 1 result",
        finishedAt: new Date().toISOString()
      })
    );

    store.createRun(
      makeRun({
        runId: "run_turn2",
        sessionId: "sess_multi",
        turnIndex: 2,
        status: "queued",
        prompt: "follow up"
      })
    );

    const session = store.getSession("sess_multi")!;
    expect(session.runIds).toEqual(["run_turn1", "run_turn2"]);
    expect(session.latestRunId).toBe("run_turn2");

    const turn2 = store.getRun("run_turn2")!;
    expect(turn2.status).toBe("queued");
    expect(turn2.resultText).toBeUndefined();

    const turn1 = store.getRun("run_turn1")!;
    expect(turn1.status).toBe("completed");
    expect(turn1.resultText).toBe("turn 1 result");
  });

  it("protects queued and running sessions during clearFinished while removing terminal sessions (Invariant 3)", () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });

    // Finished standalone session -> should be cleared.
    store.createRun(
      makeRun({
        runId: "run_finished",
        sessionId: "sess_finished",
        status: "completed",
        finishedAt: new Date().toISOString()
      })
    );
    store.appendEvent("run_finished", { type: "delta", message: "hello" });

    // Active session with prior completed turn + currently queued follow-up -> MUST be preserved intact.
    store.createRun(
      makeRun({
        runId: "run_active_t1",
        sessionId: "sess_active_q",
        turnIndex: 1,
        status: "completed",
        resultText: "prior turn",
        finishedAt: new Date().toISOString()
      })
    );
    store.createRun(
      makeRun({
        runId: "run_active_t2",
        sessionId: "sess_active_q",
        turnIndex: 2,
        status: "queued"
      })
    );

    // Running session -> MUST be preserved.
    store.createRun(
      makeRun({
        runId: "run_running",
        sessionId: "sess_running",
        status: "running"
      })
    );

    const cleared = store.clearFinished();
    expect(cleared.removedSessionIds).toEqual(["sess_finished"]);
    expect(cleared.removedRunIds).toEqual(["run_finished"]);

    expect(store.getRun("run_finished")).toBeUndefined();
    expect(store.getEvents("run_finished")).toEqual([]);
    expect(store.getRun("run_active_t1")).toBeDefined();
    expect(store.getRun("run_active_t2")?.status).toBe("queued");
    expect(store.getRun("run_running")?.status).toBe("running");
  });

  it("stores NDJSON events with monotonic seq and tolerates truncated trailing lines", () => {
    const dataDir = makeTempDir();
    const store = new RunStore({ dataDir });
    store.createRun(makeRun({ runId: "run_ev", sessionId: "sess_ev", status: "running" }));

    const ev0 = store.appendEvent("run_ev", { type: "phase", message: "starting" });
    const ev1 = store.appendEvent("run_ev", { type: "delta", message: "chunk 1" });
    expect(ev0.seq).toBe(0);
    expect(ev1.seq).toBe(1);
    expect(ev1.runId).toBe("run_ev");

    // Simulate a torn line at end of file.
    fs.appendFileSync(path.join(store.eventsDir, "run_ev.ndjson"), "{\"seq\":2,\"broken");

    const all = store.getEvents("run_ev");
    expect(all).toHaveLength(2);
    expect(store.getEvents("run_ev", { afterSeq: 0 })).toHaveLength(1);
    expect(store.getEvents("run_ev", { limit: 1 })).toHaveLength(1);
  });
});
