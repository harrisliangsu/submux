import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdapterRegistry, type BackendAdapter } from "../src/adapters/types.js";
import { createDaemonServer, type DaemonServer } from "../src/daemon/server.js";
import { DaemonClient } from "../src/mcp/daemon-client.js";
import {
  MAX_TOOL_RESULT_BYTES,
  SUBMUX_APP_RESOURCE_URI,
  compactSnapshotForMcp,
  createSubmuxMcpServer
} from "../src/mcp/server.js";
import { createDefaultConfig } from "../src/shared/schema.js";
import type { BackendProbeResult, DaemonSnapshot, RunExecutionResult } from "../src/shared/types.js";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix = "submux-mcp-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseToolJson<T = Record<string, unknown>>(result: unknown): T {
  const res = result as { content: Array<{ type: string; text?: string }> };
  const text = res.content.find((c) => c.type === "text")?.text ?? "{}";
  return JSON.parse(text) as T;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function setupMcpHarness(options: {
  hostDeadlineMs?: number;
  signedOut?: () => boolean;
  probeGate?: Promise<void>;
  additionalProbe?: BackendAdapter["probe"];
  executor?: (prompt: string) => Promise<RunExecutionResult>;
  uiHtmlPath?: string;
} = {}) {
  const dataDir = makeTempDir();
  const gates = new Map<string, ReturnType<typeof createDeferred<RunExecutionResult>>>();

  const mockAdapter: BackendAdapter = {
    id: "codex",
    supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
    async probe(): Promise<BackendProbeResult> {
      await options.probeGate;
      if (options.signedOut?.()) return {
        backend:"codex", available:false, status:"unauthenticated", models:[], supportedPermissions:[],
        probedAt:new Date().toISOString()
      };
      return {
        backend: "codex",
        available: true,
        binaryPath: "/mock/codex",
        version: "0.42.0-mock",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
        models: [
          { slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high"] },
          { slug: "gpt-6.2-astra", supportedReasoningEfforts: ["medium", "high", "max"] }
        ],
        probedAt: new Date().toISOString()
      };
    },
    async run(req, onEvent) {
      onEvent({ type: "phase", message: `started:${req.prompt}` });
      if (options.executor) {
        return options.executor(req.prompt);
      }
      const gate = gates.get(req.prompt);
      if (gate) {
        return gate.promise;
      }
      return {
        resultText: `result:${req.prompt}`,
        backendThreadId: "thread_mcp_1",
        diffSummary: "update: demo.ts"
      };
    }
  };

  const adapters = new AdapterRegistry();
  adapters.register(mockAdapter);
  if (options.additionalProbe) adapters.register({ ...mockAdapter, id: "pi", probe: options.additionalProbe });

  const daemon: DaemonServer = createDaemonServer({
    dataDir,
    adapters,
    idleExitMsOverride: 60_000
  });
  const lock = await daemon.start();

  const daemonClient = new DaemonClient({ dataDir, lock, keepAliveSse: true });
  await daemonClient.connect();

  const mcpServer = createSubmuxMcpServer({
    daemonClient,
    hostDeadlineMs: options.hostDeadlineMs,
    ...(options.uiHtmlPath ? { uiHtmlPath: options.uiHtmlPath } : {})
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-host", version: "1.0.0" });

  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);

  cleanups.push(async () => {
    await client.close();
    await mcpServer.close();
    daemonClient.close();
    await daemon.stop("manual");
  });

  return { dataDir, daemon, daemonClient, client, gates, adapters };
}

describe("Submux Thin MCP Server (SEP-1865 + Invariants 5 & 9)", () => {
  it("can collect a compact read-only assist directly and reuse its original ID", async () => {
    const executor = vi.fn(async (_prompt: string) => ({ resultText: "See src/a.ts:7", backendThreadId: "internal" }));
    const { client, daemonClient, dataDir } = await setupMcpHarness({ executor });
    const args = { op: "assist", prompt: "Check the alternate input", cwd: dataDir, requestId: "probe-a" };
    const status = vi.spyOn(daemonClient, "getSnapshot");
    const call = () => client.callTool({ name: "submux_run", arguments: args });
    const first = parseToolJson<{ run: { runId: string } }>(await call());
    expect(first).toMatchObject({ run: { permission: "read-only", runId: expect.any(String) } });
    expect(JSON.stringify(first)).not.toContain(args.prompt);
    expect(parseToolJson(await call())).toMatchObject({ deduplicated: true, run: { runId: first.run.runId } });
    expect(status).not.toHaveBeenCalled();
    const result = parseToolJson(await client.callTool({
      name: "submux_wait", arguments: { runIds: [first.run.runId], waitMs: 5000 }
    }));
    expect(result).toMatchObject({ done: true, runs: [{ runId: first.run.runId, permission: "read-only",
      resultText: "See src/a.ts:7", nextAction: "verify_result", timing: expect.any(Object) }] });
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor.mock.calls[0]![0]).toMatch(/^Read-only check.*evidence.*\n\nCheck the alternate input$/);
    expect(JSON.stringify(result)).not.toMatch(/prompt|workspaceKey|routingDecision|cwd|requestFingerprint|backendThreadId/);
    expect((await daemonClient.getSnapshot()).runs[0]).toMatchObject({ assist: true, prompt: args.prompt,
      cwd: dataDir, backendThreadId: "internal", requestFingerprint: expect.any(Object) });
    await expect(daemonClient.enqueueRun({ ...args, op: "run", permission: "read-only" }))
      .rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("compares optional quotes only on the complete assist receipt without endorsing conclusions", async () => {
    const resultText = "One passes.\nlib.ts:1 | return n > 1;";
    const executor = vi.fn(async (_prompt: string) => ({ resultText }));
    const { client, daemonClient, dataDir } = await setupMcpHarness({ executor });
    fs.writeFileSync(path.join(dataDir, "lib.ts"), "return n > 1;");
    const enqueue = async (op: "run" | "assist") => (await daemonClient.enqueueRun({
      op, cwd: dataDir, prompt: "Check the guard", permission: "read-only"
    })).run.runId;
    const wait = async (runIds: string[], resultOffset?: number) =>
      parseToolJson<{ runs: Array<Record<string, unknown>> }>(await client.callTool({
        name: "submux_wait", arguments: { runIds, resultOffset, waitMs: 5000 }
      })).runs;
    const config = await daemonClient.getConfig();
    expect(config.supervision.checkSourceLines).toBeFalsy();
    const old = await enqueue("assist");
    expect((await wait([old]))[0]).not.toHaveProperty("sourceCheck");
    expect(executor.mock.calls[0]?.[0]).toContain("Once supported, return concise findings");
    expect(executor.mock.calls[0]?.[0]).not.toContain("exact code");
    config.supervision.checkSourceLines = true;
    await daemonClient.saveConfig(config);
    expect((await wait([old]))[0]).not.toHaveProperty("sourceCheck");
    const id = await enqueue("assist");
    expect(await wait([id])).toMatchObject([{ resultText, nextAction: "verify_result",
      sourceCheck: { matched: ["lib.ts:1"], mismatched: [] } }]);
    expect(executor.mock.calls[1]?.[0]).toContain("relative/path:line | exact code");
    fs.writeFileSync(path.join(dataDir, "lib.ts"), "return n <= 1;");
    expect(await wait([id], 0)).toMatchObject([{ resultText, sourceCheck: { mismatched: ["lib.ts:1"] } }]);
    const ordinary = await enqueue("run");
    for (const item of [...await wait([id], 1), ...await wait([ordinary]), ...await wait([id, ordinary])]) {
      expect(item).not.toHaveProperty("sourceCheck");
    }
    const stored = (await daemonClient.getSnapshot()).runs.find(r => r.runId === id);
    expect(stored).toMatchObject({ sourceCheckRequested: true, resultText });
    expect(stored).not.toHaveProperty("sourceCheck");
    config.supervision.checkSourceLines = false;
    await daemonClient.saveConfig(config);
    expect((await wait([id]))[0]).not.toHaveProperty("sourceCheck");
  });

  it("keeps assist cursors, failures and ordinary read-only results distinct across mixed waits", async () => {
    const text = "x".repeat(32767) + "🌍";
    const { client, dataDir, daemonClient } = await setupMcpHarness({ executor: async prompt => {
      if (prompt.endsWith("fail")) throw new Error("check failed");
      return { resultText: prompt === "plain" ? prompt : text };
    } });
    const launch = async (prompt: string, assist = true) =>
      (await daemonClient.enqueueRun({ cwd: dataDir, prompt, op: assist ? "assist" : "run",
        async: true, permission: "read-only" })).run.runId;
    const wait = async (runIds: string[], resultOffset?: number) => parseToolJson(await client.callTool({
      name: "submux_wait", arguments: { runIds, resultOffset, waitMs: 5000 }
    }));
    const check = await launch("evidence");
    expect(await wait([check])).toMatchObject({ done: true, runs: [{ resultText: text.slice(0, 32767),
      nextResultOffset: 32767, nextAction: "verify_result" }] });
    expect(await wait([check], 32767)).toMatchObject({ runs: [{ resultText: "🌍" }] });
    const failed = await launch("fail");
    const plain = await launch("plain", false);
    expect(await wait([failed, plain])).toMatchObject({ done: true, runs: [
      { runId: failed, errorCode: expect.any(String), errorMessage: expect.stringContaining("check failed"),
        nextAction: "inspect_failure" },
      { runId: plain, cwd: dataDir, prompt: "plain", resultText: "plain" }
    ] });
  });

  it("leaves a pending assist live and collectible after a short wait", async () => {
    const gate = createDeferred<RunExecutionResult>();
    const { client, dataDir, daemonClient } = await setupMcpHarness({ executor: () => gate.promise });
    const { run } = await daemonClient.enqueueRun({ cwd: dataDir, op: "assist", prompt: "pending" });
    const wait = async (waitMs: number, watch = false) => parseToolJson(await client.callTool({
      name: "submux_wait", arguments: { runIds: [run.runId], waitMs, watch }
    }));
    try {
      const active = await wait(50);
      expect(active).toMatchObject({ done: false, timedOut: true, runs: [{ nextAction: "wait" }] });
      expect(JSON.stringify(active)).not.toMatch(/prompt|workspaceKey|routingDecision|cwd/);
      expect(await wait(0, true)).toMatchObject({ done: false, runs: [{ eventCount: expect.any(Number) }] });
      vi.spyOn(daemonClient, "waitRuns").mockRejectedValueOnce(new DOMException("interrupted", "AbortError"));
      const interrupted = await wait(5000);
      expect(interrupted).toMatchObject({ aborted: true, timedOut: false, runs: [{ runId: run.runId, nextAction: "wait" }] });
      expect(JSON.stringify(interrupted)).not.toMatch(/prompt|workspaceKey|routingDecision|cwd/);
    } finally { gate.resolve({ resultText: "still here" }); }
    expect(await wait(5000, true)).toMatchObject({ done: true, runs: [{ resultText: "still here" }] });
  });

  it("keeps optional checks out of the queue and ordinary requests usable in explicit mode", async () => {
    const { client, daemonClient, dataDir, gates } = await setupMcpHarness();
    const args = { op: "assist", cwd: dataDir, prompt: "Check evidence" };
    const config = await daemonClient.getConfig();
    config.concurrency.maxConcurrent = 2;
    config.concurrency.backendLimits = { codex: 1 };
    await daemonClient.saveConfig(config);
    const gate = createDeferred<RunExecutionResult>();
    gates.set("hold", gate);
    const call = async () => parseToolJson(await client.callTool({ name: "submux_run", arguments: args }));
    const start = await daemonClient.enqueueRun({ cwd: dataDir, prompt: "hold", async: true });
    try {
      expect(await call()).toMatchObject({ skipped: true, reason: "capacity" });
      expect((await daemonClient.getSnapshot()).runs).toHaveLength(1);
    } finally { gate.resolve({ resultText: "done" }); }
    await daemonClient.waitRuns({ runIds: [start.run.runId], waitMs: 5000, until: "all" });
    config.triggerMode = "explicit";
    await daemonClient.saveConfig(config);
    expect(await call()).toMatchObject({ skipped: true, reason: "explicit_required" });
    expect((await daemonClient.enqueueRun({ cwd: dataDir, prompt: "explicit run" })).run.permission).toBe("workspace-write");
  });

  it("admits at most one optional check into the last slot and permits a replay while busy", async () => {
    const hold = createDeferred<RunExecutionResult>();
    const { daemonClient, dataDir } = await setupMcpHarness({ executor: () => hold.promise });
    const config = await daemonClient.getConfig();
    config.concurrency.maxConcurrent = 1;
    await daemonClient.saveConfig(config);
    const request = { op: "assist" as const, prompt: "Inspect the other input", cwd: dataDir };
    const submit = (requestId: string) => daemonClient.enqueueRun({ ...request, requestId });
    try {
      const ids = ["left-assist", "right-assist"];
      const results = await Promise.allSettled(ids.map(submit));
      const index = results.findIndex(r => r.status === "fulfilled");
      expect(index).toBeGreaterThanOrEqual(0);
      expect(results[1 - index]).toMatchObject({
        status: "rejected", reason: { code: "ASSIST_SKIPPED", details: { reason: "capacity" } }
      });
      const replay = await submit(ids[index]!);
      expect(replay.deduplicated).toBe(true);
      const snapshot = await daemonClient.getSnapshot();
      expect(snapshot.runs.map(r => r.runId)).toEqual([replay.run.runId]);
    } finally { hold.resolve({ resultText: "ok" }); }
  });

  it("leaves room for an earlier queued write even with a spare global slot", async () => {
    const { daemonClient, dataDir, gates } = await setupMcpHarness();
    const config = await daemonClient.getConfig();
    config.concurrency.maxConcurrent = 3;
    config.concurrency.serializeSameWorkspaceWrites = true;
    await daemonClient.saveConfig(config);
    const hold = createDeferred<RunExecutionResult>();
    gates.set("earlier", hold);
    const write = { cwd: dataDir, permission: "workspace-write" as const, async: true };
    try {
      await daemonClient.enqueueRun({ ...write, prompt: "earlier" });
      const queued = await daemonClient.enqueueRun({ ...write, prompt: "following" });
      expect(queued.run.status).toBe("queued");
      await expect(daemonClient.enqueueRun({ op: "assist", cwd: dataDir, prompt: "Check evidence" }))
        .rejects.toMatchObject({ code: "ASSIST_SKIPPED", details: { reason: "capacity" } });
      expect((await daemonClient.getSnapshot()).runs).toHaveLength(2);
      hold.resolve({ resultText: "ok" });
      await daemonClient.waitRuns({ runIds: [queued.run.runId], waitMs: 5000, until: "all" });
    } finally { hold.resolve({ resultText: "ok" }); }
  });

  it("rejects write scope, session reuse and plan mutation on both assist boundaries", async () => {
    const { client, daemonClient, dataDir } = await setupMcpHarness();
    const req = { op: "assist" as const, cwd: dataDir, prompt: "Check the second path" };
    for (const extra of [{ permission: "workspace-write" as const }, { writePaths: ["a"] },
      { sessionId: "previous" }, { planId: "other" }, { waitMs: 1000 }, { async: false }]) {
      const args = { ...req, ...extra };
      expect((await client.callTool({ name: "submux_run", arguments: args })).isError).toBe(true);
      await expect(daemonClient.enqueueRun(args)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    }
    const config = await daemonClient.getConfig();
    config.enabled = false;
    await daemonClient.saveConfig(config);
    await expect(daemonClient.enqueueRun(req)).rejects.toMatchObject({ code: "SUBMUX_DISABLED" });
    expect((await daemonClient.getSnapshot()).runs).toHaveLength(0);
  });

  it("scopes host time to one MCP request without inferring a deadline or changing policy", async () => {
    const { client } = await setupMcpHarness();
    const key = "io.github.harrisliangsu/hostDeadlineMs";
    const status = async (value?: unknown) => parseToolJson(await client.callTool({
      name: "submux_status", arguments: { brief: true },
      ...(value === undefined ? {} : { _meta: { [key]: value } })
    }));
    const [known, expired, normal] = await Promise.all([
      status(Date.now() + 60_000), status(Date.now() - 1), status()
    ]);
    expect(known).toHaveProperty("hostBudget.remainingMs", expect.any(Number));
    expect(expired).toHaveProperty("hostBudget.remainingMs", 0);
    expect(normal).not.toHaveProperty("hostBudget");
    expect(known.delegationGuide).toEqual(normal.delegationGuide);
    for (const value of [null, Math.floor(Date.now() / 1000), "x", 1e13, Date.now() + 0.25]) {
      expect(await status(value)).not.toHaveProperty("hostBudget");
    }
  });

  it("samples after waiting, permits work after expiry and never writes the host clock to a run", async () => {
    const { client, dataDir, gates, daemonClient } = await setupMcpHarness({ hostDeadlineMs: Date.now() - 1 });
    const gate = createDeferred<RunExecutionResult>();
    gates.set("clock", gate);
    const launched = parseToolJson<{ run: { runId: string } }>(await client.callTool({
      name: "submux_run", arguments: { cwd: dataDir, profile: "research", prompt: "clock", async: true }
    }));
    expect(launched).toHaveProperty("hostBudget.remainingMs", 0);
    const runIds = [launched.run.runId];
    try {
      const until = Date.now() + 60_000;
      const watched = parseToolJson<{hostBudget: {remainingMs: number}}>(await client.callTool({
        name: "submux_wait", arguments: { runIds, waitMs: 100, watch: true },
        _meta: { "io.github.harrisliangsu/hostDeadlineMs": until }
      }));
      expect(watched).toHaveProperty("done", false);
      expect(watched.hostBudget.remainingMs).toBeGreaterThan(0);
      expect(watched.hostBudget.remainingMs).toBeLessThan(59_950);
    } finally {
      gate.resolve({ resultText: "done" });
    }
    const final = parseToolJson(await client.callTool({ name: "submux_wait", arguments: { runIds, waitMs: 3000 } }));
    expect(final).toMatchObject({ done: true, hostBudget: { remainingMs: 0 } });
    expect(JSON.stringify(await daemonClient.getSnapshot())).not.toContain("hostBudget");
    expect(parseToolJson(await client.callTool({ name: "app_get_snapshot", arguments: { cached: true } })))
      .not.toHaveProperty("hostBudget");
  });

  it("does not loop on an empty fresh catalog and can recover immediately after sign-in", async () => {
    const probe = vi.fn(() => true);
    const { client } = await setupMcpHarness({ signedOut:probe });
    const snapshot = async () => parseToolJson<DaemonSnapshot>(
      await client.callTool({name:"app_get_snapshot", arguments:{cached:true}}));
    await snapshot();
    await vi.waitFor(async () => expect((await snapshot()).catalogRefresh).toBeUndefined());
    expect((await snapshot()).backends?.codex?.available).toBe(false);
    expect(probe).toHaveBeenCalledTimes(1);
    probe.mockReturnValue(false);
    await client.callTool({name:"app_probe_backends",arguments:{incremental:true}});
    await vi.waitFor(async () => expect((await snapshot()).backends?.codex?.available).toBe(true));
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("refreshes only due entries and joins a slow retry without waiting for it", async () => {
    const { adapters, client, daemonClient } = await setupMcpHarness();
    const cfg = await daemonClient.getConfig();
    cfg.ui.catalogRefreshSeconds = 300;
    await daemonClient.saveConfig(cfg);
    const codex = vi.spyOn(adapters.get("codex")!, "probe");
    const gate = createDeferred();
    const slow = vi.fn(async (): Promise<BackendProbeResult> => {
      await gate.promise;
      return { backend:"pi", available:true, status:"ready", models:[], supportedPermissions:["read-only"],
        probedAt:new Date().toISOString() };
    });
    adapters.register({ ...adapters.get("codex")!, id:"pi", probe:slow });
    const refresh = async () => parseToolJson<{pending:string[],backends:DaemonSnapshot["backends"]}>(
      await client.callTool({name:"app_probe_backends", arguments:{incremental:true}}));
    try {
      expect(await refresh()).toMatchObject({pending:["pi"],backends:{codex:{available:true}}});
      expect((await refresh()).pending).toEqual(["pi"]);
      expect(slow).toHaveBeenCalledTimes(1);
      expect(codex).not.toHaveBeenCalled();
    } finally { gate.resolve(); }
    await adapters.probe("pi");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now+90_000);
    try {
      expect((await refresh()).pending).toEqual([]);
      expect(codex).not.toHaveBeenCalled();
      clock.mockReturnValue(now+301_000);
      expect((await refresh()).pending.sort()).toEqual(["codex","pi"]);
      expect(codex).toHaveBeenCalledTimes(1);
      expect(slow).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(now+450_000);
      await daemonClient.probeBackends({force:true,backend:"codex"});
      clock.mockReturnValue(now+602_000);
      expect((await refresh()).pending).toEqual(["pi"]);
      expect(codex).toHaveBeenCalledTimes(2);
      expect(slow).toHaveBeenCalledTimes(3);
    } finally { clock.mockRestore(); }
    await daemonClient.probeBackends({force:true});
    expect(codex).toHaveBeenCalledTimes(3);
    expect(slow).toHaveBeenCalledTimes(4);
  });

  it("keeps committed plan decisions separate from ratings and invalidates broken dependencies", async () => {
    const { client, daemonClient, dataDir:cwd, daemon } = await setupMcpHarness();
    const cfg = await daemonClient.getConfig();
    cfg.evolution.enabled = true;
    await daemonClient.saveConfig(cfg);
    const planId = "private-plan";
    const submit = async (args:Record<string, unknown>) => {
      const res = await client.callTool({ name:"submux_run", arguments:{ cwd, planId, ...args } });
      expect(res.isError).toBeFalsy();
      return parseToolJson<{run:{runId:string}}>(res);
    };
    const stepId = "write";
    const sync = (status:string) => submit({op:"sync_plan", planPatch:{updateSteps:[{stepId,status}]}});
    const {run} = await submit({prompt:"private work", profile:"research",stepId,waitMs:3000,
      plan:{planId,title:"private title",steps:[{stepId:"inputs",title:"Verify",executor:"host",status:"accepted"},
        {stepId, title:"Edit", dependsOnSteps:["inputs"]}]}});
    await daemonClient.waitRuns({runIds:[run.runId],until:"all",waitMs:3000});
    const latest = () => daemon.telemetry.listRecent()[0]!;
    expect(latest().planVerdict).toBeUndefined();
    await sync("accepted");
    await sync("accepted");
    expect(latest().planVerdict?.status).toBe("accepted");
    expect((await daemonClient.getPerformance(50)).recent[0]?.planVerdict?.status).toBe("accepted");
    expect(daemon.telemetry.getSummary()).toMatchObject({totalRuns:1,positiveFeedback:0,negativeFeedback:0});
    await sync("failed");
    await daemonClient.submitFeedback(run.runId,{ rating:"positive", tags:[] });
    expect(daemon.scheduler.getPlan(planId)?.steps[1]?.status).toBe("failed");
    expect(latest()).toMatchObject({kind:"run_outcome",feedback:{rating:"positive"},planVerdict:{status:"failed"}});
    await sync("accepted");
    await submit({op:"sync_plan",planPatch:{supersedeStepIds:["inputs"]}});
    expect(latest().planVerdict?.status).toBe("withdrawn");
    await sync("accepted");
    expect(latest().planVerdict?.status).toBe("withdrawn");
    expect(daemon.telemetry.getSummary()).toMatchObject({totalRuns:1,positiveFeedback:1,negativeFeedback:0});
    await vi.waitFor(() => expect(daemon.telemetry.readAllEntries().filter(r => r.kind === "plan_verdict")
      .map(r => r.planVerdict?.status)).toEqual(["accepted","failed","accepted","withdrawn"]));
    expect(JSON.stringify(daemon.telemetry.readAllEntries())).not.toContain("private");
    await daemonClient.resetTelemetry();
    await sync("failed");
    expect(daemon.telemetry.listRecent()).toEqual([]);
  });

  it("streams fast catalog entries and refreshes a single agent without waiting for the rest", async () => {
    const gate = createDeferred();
    const fast = vi.fn(async (): Promise<BackendProbeResult> => ({
      backend:"pi", available:true, status:"ready", models:[], supportedPermissions:["read-only"],
      probedAt:new Date().toISOString()
    }));
    const { client, adapters } = await setupMcpHarness({ probeGate: gate.promise, additionalProbe: fast });
    const slow = vi.spyOn(adapters.get("codex")!, "probe");
    const snapshot = async () => parseToolJson<DaemonSnapshot>(
      await client.callTool({name:"app_get_snapshot", arguments:{cached:true}}));
    try {
      await snapshot();
      const partial = await snapshot();
      expect(partial.catalogPending).toEqual(["codex"]);
      expect(partial.backends?.pi).toMatchObject({available:true, probeMs:expect.any(Number)});
      expect(partial.backends?.codex).toBeUndefined();
      const updated = parseToolJson<DaemonSnapshot>(await client.callTool({
        name:"app_probe_backends", arguments:{backend:"pi", force:true}
      }));
      expect(Object.keys(updated.backends!)).toEqual(["pi"]);
      expect(fast).toHaveBeenCalledTimes(2);
      // Startup began the slow probe before this spy was attached.
      expect(slow).not.toHaveBeenCalled();
      expect(adapters.pendingIds()).toEqual(["codex"]);
    } finally { gate.resolve(); }
    const full = parseToolJson<DaemonSnapshot>(await client.callTool({name:"app_get_snapshot",arguments:{}}));
    expect(Object.keys(full.backends!).sort()).toEqual(["codex","pi"]);
    expect(full.catalogPending).toBeUndefined();
  });

  it("serves the open panel while discovery is pending and keeps first-run seeding on preference saves", async () => {
    const gate = createDeferred();
    const { client, daemon, daemonClient } = await setupMcpHarness({ probeGate: gate.promise });
    const get = async (panel: string) => parseToolJson<DaemonSnapshot>(await client.callTool({
      name: "app_get_snapshot", arguments: { cached: true, panel }
    }));
    try {
      for (const panel of ["queue", "performance"]) {
        const core = await get(panel);
        expect(core.runs).toEqual([]);
        for (const key of ["catalogPending", "catalogRefresh", "backends", "capabilities", "decisionTools"]) {
          expect(core).not.toHaveProperty(key);
        }
      }
      const agents = await get("agents");
      expect(agents).toMatchObject({ catalogPending: ["codex"], backends: {}, catalogRefresh: "initializing" });
      expect(agents.capabilities).toBeDefined();
      expect(agents.decisionTools).toBeUndefined();
      expect((await get("profiles")).decisionTools).toBeDefined();
      const settings = await get("settings");
      expect(settings.capabilities).toBeUndefined();
      expect(settings.decisionTools).toBeUndefined();
      settings.config.ui.catalogRefreshSeconds = 300;
      await daemonClient.saveConfig(settings.config, settings.configRevision);
      expect(daemon.store.isFreshConfigPendingSeed()).toBe(true);
    } finally { gate.resolve(); }
    const ready = await daemonClient.getSnapshot();
    expect(ready.config.ui.catalogRefreshSeconds).toBe(300);
    expect(ready.backends?.codex?.available).toBe(true);
    expect(daemon.store.isFreshConfigPendingSeed()).toBe(false);
  });

  it("keeps explicit routing edits made before the first probe completes", async () => {
    const gate = createDeferred();
    const { daemon, daemonClient } = await setupMcpHarness({ probeGate: gate.promise });
    try {
      const initial = await daemonClient.getSnapshot({ view: "console", panel: "settings" });
      initial.config.defaults.model = "chosen-model";
      await daemonClient.saveConfig(initial.config, initial.configRevision);
      expect(daemon.store.isFreshConfigPendingSeed()).toBe(false);
    } finally { gate.resolve(); }
    expect((await daemonClient.getSnapshot()).config.defaults.model).toBe("chosen-model");
  });

  it("opens a queue before initial discovery, joins in-flight probes and later returns the catalog", async () => {
    const gate = createDeferred();
    const { client, adapters, daemonClient } = await setupMcpHarness({ probeGate: gate.promise });
    const probe = vi.spyOn(adapters, "probeAll");
    const app = async () => parseToolJson<DaemonSnapshot>(
      await client.callTool({ name:"app_get_snapshot", arguments:{cached:true} }));
    try {
      const pending = await app();
      expect(pending).toMatchObject({ runs:[], sessions:[], backends:{}, catalogRefresh:"initializing" });
      expect((await app()).catalogRefresh).toBe("initializing");
      // The startup pass owns the work. Opening the app must not restart it.
      expect(probe).not.toHaveBeenCalled();
    } finally { gate.resolve(); }
    const full = await daemonClient.getSnapshot();
    const ready = await app();
    expect(ready.catalogRefresh).toBeUndefined();
    expect(ready.configRevision).toBe(full.configRevision);
    expect(ready.backends?.codex?.available).toBe(true);
    expect(ready.runs).toEqual([]);
  });

  it("loads output on expansion without changing full snapshots or queue metadata", async () => {
    const { client, daemonClient, dataDir } = await setupMcpHarness();
    await client.callTool({ name: "submux_run", arguments: { cwd: dataDir, prompt: "summary", permission: "read-only" } });
    const full = (await daemonClient.getSnapshot()).runs[0]!;
    expect(full).toMatchObject({ resultText: "result:summary", diffSummary: "update: demo.ts" });
    const { resultText, diffSummary, ...summary } = full;
    const panel = await daemonClient.getSnapshot({ view: "console", panel: "queue" });
    expect(panel.runs).toEqual([summary]);
    const detail = parseToolJson(await client.callTool({ name: "app_get_run_detail", arguments: { runId: full.runId } }));
    expect(detail).toMatchObject({ run: { resultText, diffSummary } });
  });

  it("exposes exact 5 model-visible tools, 14 app-only tools (visibility: ['app']), and ui://submux/app.html resource", async () => {
    const customUiDir = makeTempDir();
    const customHtml = path.join(customUiDir, "app.html");
    fs.writeFileSync(customHtml, "<!doctype html><html><body>Submux App Bundle</body></html>", "utf8");

    const { client } = await setupMcpHarness({ uiHtmlPath: customHtml });

    const { tools } = await client.listTools();

    const modelVisible = tools.filter((t) => {
      const ui = (t._meta as { ui?: { visibility?: string[] } } | undefined)?.ui;
      if (!ui?.visibility) return true;
      return ui.visibility.includes("model");
    });

    const appOnly = tools.filter((t) => {
      const ui = (t._meta as { ui?: { visibility?: string[] } } | undefined)?.ui;
      return Array.isArray(ui?.visibility) && !ui.visibility.includes("model") && ui.visibility.includes("app");
    });

    expect(modelVisible.map((t) => t.name).sort()).toEqual([
      "submux_cancel",
      "submux_open_ui",
      "submux_run",
      "submux_status",
      "submux_wait"
    ]);

    expect(appOnly.map((t) => t.name).sort()).toEqual([
      "app_cancel_run",
      "app_clear_finished",
      "app_get_capabilities",
      "app_get_run_detail",
      "app_get_snapshot",
      "app_get_telemetry",
      "app_open_web_ui",
      "app_preview_routing",
      "app_probe_backends",
      "app_replay_routing",
      "app_reset_telemetry",
      "app_save_config",
      "app_submit_feedback",
      "app_sync_benchmarks"
    ]);

    // Verify submux_open_ui entrypoints & empty `{}` invocation (Invariant 9).
    const openUiTool = tools.find((t) => t.name === "submux_open_ui")!;
    const openUiRawMeta = openUiTool._meta as {
      ui?: { resourceUri?: string; visibility?: string[] };
      "ui/resourceUri"?: string;
      "com.google.antigravity/ui"?: { entrypoints?: Array<{ type: string; title: string }> };
    };
    expect(openUiRawMeta?.ui?.resourceUri).toBe(SUBMUX_APP_RESOURCE_URI);
    expect(openUiRawMeta?.["ui/resourceUri"]).toBe(SUBMUX_APP_RESOURCE_URI);
    expect(openUiRawMeta?.["com.google.antigravity/ui"]?.entrypoints).toEqual([
      { type: "aux_pane", title: "Submux" },
      { type: "global", title: "Submux" }
    ]);

    const openUiResult = await client.callTool({ name: "submux_open_ui", arguments: {} });
    expect(openUiResult.isError).not.toBe(true);
    const openPayload = parseToolJson<{ view: string; snapshot?: unknown; decisionTools?: unknown }>(
      openUiResult
    );
    expect(openPayload.view).toBe("queue");
    // Model-visible submux_open_ui must not leak runs or local skill inventory into LLM context.
    expect(openPayload.snapshot).toBeUndefined();
    expect(openPayload.decisionTools).toBeUndefined();

    // Verify ui://submux/app.html resource MIME type & self-contained CSP (Invariant 9).
    const { resources } = await client.listResources();
    const appRes = resources.find((r) => r.uri === SUBMUX_APP_RESOURCE_URI);
    expect(appRes).toBeDefined();
    expect(appRes?.mimeType).toBe(RESOURCE_MIME_TYPE);

    const readRes = await client.readResource({ uri: SUBMUX_APP_RESOURCE_URI });
    const content = readRes.contents[0] as {
      uri: string;
      mimeType?: string;
      text?: string;
      _meta?: { ui?: { csp?: Record<string, unknown> } };
    };
    expect(content.mimeType).toBe("text/html;profile=mcp-app");
    expect(content.text).toContain("Submux App Bundle");
    expect(content._meta?.ui?.csp).toEqual({});
  });

  it("protects full config edits from stale application snapshots", async () => {
    const { client, daemonClient } = await setupMcpHarness();
    const snapshot = parseToolJson<{ config: ReturnType<typeof createDefaultConfig>; configRevision: string }>(
      await client.callTool({ name: "app_get_snapshot", arguments: {} })
    );
    expect(snapshot.configRevision).toMatch(/^[a-f0-9]{64}$/);
    const save = (enabled: boolean) => client.callTool({
      name: "app_save_config",
      arguments: { config: { ...snapshot.config, enabled }, configRevision: snapshot.configRevision }
    });
    expect((await save(false)).isError).not.toBe(true);
    const stale = await save(true);
    expect(stale.isError).toBe(true);
    expect(parseToolJson<{ error: { code: string } }>(stale).error.code).toBe("CONFIG_CONFLICT");
    expect((await daemonClient.getConfig()).enabled).toBe(false);
  });

  it("uses a caller key per run across concurrent copies, independently of batch grouping", async () => {
    const { client, dataDir, daemon } = await setupMcpHarness();
    const submit = (requestId: string, prompt = "check") => client.callTool({
      name: "submux_run",
      arguments: { requestId, prompt, cwd: dataDir, batchId: "wave", async: true }
    });
    const [first, retry] = await Promise.all([submit("item-1"), submit("item-1")]);
    const runId = (value: unknown) => parseToolJson<{ run: { runId: string } }>(value).run.runId;
    expect(runId(first)).toBe(runId(retry));
    expect([first, retry].filter(res => parseToolJson<{ deduplicated?: boolean }>(res).deduplicated)).toHaveLength(1);
    expect(runId(await submit("item-2"))).not.toBe(runId(first));
    const mismatch = await submit("item-1", "different work");
    expect(mismatch.isError).toBe(true);
    expect(daemon.scheduler.listRuns()).toHaveLength(2);
  });

  it("recovers a partially acknowledged wave without reapplying its plan or running twice", async () => {
    const started: string[] = [];
    const { client, daemonClient, daemon, dataDir } = await setupMcpHarness({
      executor: async prompt => { started.push(prompt); return { resultText: prompt }; }
    });
    const enqueue = daemonClient.enqueueRun.bind(daemonClient);
    const spy = vi.spyOn(daemonClient, "enqueueRun");
    spy.mockImplementationOnce(enqueue).mockImplementationOnce(async req => {
      await enqueue(req);
      throw new Error("lost second receipt");
    });
    const steps = ["one", "two", "three"].map(stepId => ({ stepId, title: stepId, wave: 1 }));
    const args = {
      batchId: "stable", cwd: dataDir, permission: "read-only",
      plan: { title: "Read", steps }, runs: steps.map(({ stepId }) => ({ stepId, prompt: stepId }))
    };
    const first = await client.callTool({ name: "submux_run", arguments: args });
    expect(first.isError).toBe(true);
    const partial = parseToolJson<{ planId: string; runs: { runId: string }[] }>(first);
    expect(partial).toMatchObject({ phase: "enqueue", failedIndex: 1, batchId: args.batchId });
    expect(partial.runs).toHaveLength(1);
    const wait = vi.spyOn(daemonClient, "waitRuns");
    const retry = parseToolJson(await client.callTool({ name: "submux_run", arguments: args }));
    expect(retry).toMatchObject({
      planId: partial.planId, waited: { done: true }, deduplicatedRunIds: [partial.runs[0]!.runId, expect.any(String)],
      runs: steps.map(({ stepId }) => ({ stepId, resultText: stepId, planId: partial.planId }))
    });
    expect(wait).toHaveBeenCalledTimes(1);
    expect(wait.mock.calls[0]![0]).toMatchObject({ waitMs: 120000 });
    expect(daemon.scheduler.listRuns()).toHaveLength(3);
    expect(started.sort()).toEqual(["one", "three", "two"]);
    const conflict = await client.callTool({
      name: "submux_run", arguments: { ...args, runs: [{ stepId: "one", prompt: "changed" }] }
    });
    expect(conflict.isError).toBe(true);
    expect(daemon.scheduler.listRuns()).toHaveLength(3);
  });

  it("validates the wave before submission and keeps async and wait failures observable", async () => {
    const { client, daemonClient, daemon, dataDir } = await setupMcpHarness();
    const run = (args: Record<string, unknown>) => client.callTool({ name: "submux_run", arguments: args });
    expect((await run({ runs: [{ prompt: "a", cwd: dataDir }, { prompt: "b" }] })).isError).toBe(true);
    expect(daemon.scheduler.listRuns()).toHaveLength(0);
    const wait = vi.spyOn(daemonClient, "waitRuns");
    const args = { requestId: "test", cwd: dataDir, runs: [{ prompt: "a" }, { prompt: "b" }] };
    const first = parseToolJson<{ batchId: string; runs: { runId: string }[] }>(await run({ ...args, async: true }));
    expect(first.runs).toHaveLength(2);
    expect(wait).not.toHaveBeenCalled();
    wait.mockRejectedValueOnce(new Error("transport unavailable"));
    const next = await run(args);
    expect(next.isError).toBe(true);
    expect(parseToolJson(next)).toMatchObject({
      phase: "wait", batchId: first.batchId, deduplicatedRunIds: first.runs.map(r => r.runId)
    });
    expect(daemon.scheduler.listRuns()).toHaveLength(2);
    wait.mockRejectedValueOnce(new DOMException("interrupted", "AbortError"));
    expect(parseToolJson(await run(args))).toMatchObject({ waited: { aborted: true } });
  });

  it("keeps an accepted single receipt on a wait failure, including a compact retry", async () => {
    let executions = 0;
    const { client, daemonClient, dataDir } = await setupMcpHarness({
      executor: async () => {
        executions++;
        return { resultText: "done" };
      }
    });
    const wait = vi.spyOn(daemonClient, "waitRuns");
    const args = { cwd: dataDir, requestId: "lost-wait", prompt: "read" + " x".repeat(270000), waitMs: 5000 };
    let id: string | undefined;
    for (const retry of [false, true]) {
      wait.mockRejectedValueOnce(new Error("transport unavailable"));
      const result = await client.callTool({ name: "submux_run", arguments: args });
      const data = parseToolJson<{ run: { runId: string } }>(result);
      expect(result.isError).toBe(true);
      expect(data).toMatchObject({ phase: "wait", truncated: true,
        error: { code: "INTERNAL_ERROR", message: "transport unavailable" },
        run: { runId: expect.any(String), sessionId: expect.any(String) }
      });
      if (retry) expect(data).toMatchObject({ deduplicated: true, run: { runId: id } });
      id = data.run.runId;
      const recovered = await client.callTool({ name: "submux_wait", arguments: { runIds: [id], waitMs: 5000 } });
      expect(parseToolJson(recovered)).toMatchObject({
        done: true, runs: [{ runId: id, status: "completed", timing: { processStartMs: null } }]
      });
    }
    expect(executions).toBe(1);
  });

  it("keeps receipts for large waves and reads complete Unicode output through model-visible pages", async () => {
    const output = "测".repeat(32767) + "🌐" + "z".repeat(40000);
    const { client, dataDir } = await setupMcpHarness({ executor: async () => ({ resultText: output }) });
    const res = await client.callTool({
      name: "submux_run", arguments: {
        cwd: dataDir, permission: "read-only", waitMs: 10000,
        runs: Array.from({ length: 6 }, (_, i) => ({ prompt: "read " + i }))
      }
    });
    const reply = parseToolJson<{ runs: { runId: string }[] }>(res);
    expect(reply).toMatchObject({ truncated: true, waited: { done: true },
      execution: { runs: 6, completed: 6, tokenRuns: 0, queueToFinishMs: expect.any(Number) } });
    expect(reply.runs).toHaveLength(6);
    for (const run of reply.runs) expect(run).toMatchObject({ nextAction: "verify_result" });
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThan(MAX_TOOL_RESULT_BYTES);
    const ids = reply.runs.map(r => r.runId);
    expect(parseToolJson(await client.callTool({ name: "submux_wait", arguments: { runIds: ids } })))
      .toMatchObject({ truncated: true, done: true, execution: { runs: 6, completed: 6, tokenRuns: 0 },
        runs: ids.map(runId => ({ runId, status: "completed", nextAction: "verify_result" })) });
    const read = (runIds: string[], resultOffset: number) =>
      client.callTool({ name: "submux_wait", arguments: { runIds, resultOffset } });
    expect((await read(ids, 0)).isError).toBe(true);
    let text = "";
    for (const offset of [0, 32767, 65535]) {
      const page = parseToolJson<{ runs: { resultText: string; nextResultOffset?: number }[] }>(
        await read([ids[0]!], offset)
      ).runs[0]!;
      expect(page).toMatchObject({ nextAction: "verify_result" });
      text += page.resultText;
      expect(page.nextResultOffset).toBe(text.length < output.length ? text.length : undefined);
    }
    expect(text).toBe(output);
  });

  it("limits workspace advice to local run, plan and lock details while retaining load totals", async () => {
    const { client, dataDir, gates, daemonClient } = await setupMcpHarness();
    const gate = createDeferred<RunExecutionResult>();
    gates.set("unrelated assignment", gate);
    const launch = parseToolJson<{ run: { runId: string }; plan: { planId: string } }>(await client.callTool({
      name: "submux_run", arguments: { prompt: "unrelated assignment", cwd: dataDir, async: true,
        stepId: "edit", plan: { title: "unrelated plan", steps: [{ stepId: "edit", title: "edit" }] } }
    }));
    try {
      const status = async (cwd?: string) => parseToolJson(await client.callTool({
        name: "submux_status", arguments: { cwd, planId: launch.plan.planId, includeModels: false }
      }));
      const other = await status(makeTempDir());
      expect(other).toMatchObject({ activeRuns: [], concurrency: { running: 1, activeLocks: [] },
        checkpoint: { action: "not_found" } });
      expect(JSON.stringify(other)).not.toContain("unrelated");
      for (const cwd of [dataDir, undefined]) {
        expect(await status(cwd)).toMatchObject({ activeRuns: [{ runId: launch.run.runId }],
          activePlans: [{ title: "unrelated plan" }] });
      }
    } finally {
      gate.resolve({ resultText: "ok" });
      await daemonClient.waitRuns({ runIds: [launch.run.runId], until: "all", waitMs: 3000 });
    }
  });

  it("skips backend discovery for advice and checkpoints and fetches requested catalogs once", async () => {
    const { client, daemonClient, adapters } = await setupMcpHarness();
    await daemonClient.getConfig(); // Finish first-run profile seeding before counting requests.
    const probe = vi.spyOn(adapters, "probeAll");
    const status = async (args: Record<string, unknown>) =>
      parseToolJson(await client.callTool({ name: "submux_status", arguments: args }));
    const task = { prompt: "Find a function definition", permission: "read-only" };
    expect(await status({ includeModels: false })).not.toHaveProperty("backends");
    expect(await status({ task })).toHaveProperty("recommendation");
    expect(await status({ planId: "missing" })).toHaveProperty("checkpoint.action", "not_found");
    expect(probe).not.toHaveBeenCalled();
    expect(await status({})).toHaveProperty("backends.codex.available", true);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(await status({ task, includeModels: true })).toHaveProperty("backends.codex.available", true);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("previews host steps without persistence or probes and follows the live graph after a revision", async () => {
    const { client, daemonClient, adapters, dataDir: cwd } = await setupMcpHarness();
    await daemonClient.getConfig();
    const probe = vi.spyOn(adapters, "probeAll");
    const call = async (name: string, args: Record<string, unknown>) =>
      parseToolJson(await client.callTool({ name, arguments: { cwd, ...args } }));
    const planId = "owned";
    const task = { prompt: "private request", independentPaths: true, explicit: true };
    const plan = {
      planId, title: "private title", source: "workflow", externalRef: "private reference", horizon: "rolling",
      steps: [
        { stepId: "a", title: "Input", status: "accepted", stage: "discovery", executor: "host" },
        { stepId: "b", title: "Change", status: "accepted", dependsOnSteps: ["a"], outcomeSummary: "private finding" },
        { stepId: "c", title: "Combine", dependsOnSteps: ["b"], writePaths: ["private.ts"] }
      ]
    };
    const status = (args: Record<string, unknown>) => call("submux_status", { task, brief: true, ...args });
    const draft = await status({ plan });
    expect(draft).toMatchObject({ activeRuns: [], checkpoint: {
      preview: true, stepIds: ["a", "b", "c"], action: "dispatch", dispatch: [{ stepId: "c" }]
    } });
    expect(draft).not.toHaveProperty("recommendation");
    expect(JSON.stringify(draft)).not.toContain("private");
    expect(await status({ planId, plan })).toHaveProperty("checkpoint.action", "not_found");
    expect(await call("submux_status", { plan })).not.toHaveProperty("backends");
    expect(probe).not.toHaveBeenCalled();
    const sync = (args: Record<string, unknown>) => call("submux_run", { op: "sync_plan", ...args });
    await sync({ plan });
    await sync({ planId, planPatch: { supersedeStepIds: ["a"] } });
    for (const query of [{ plan }, { planId }, { planId, plan }]) {
      const live = await status(query);
      expect(live).not.toHaveProperty("recommendation");
      expect(live).toMatchObject({ checkpoint: {
        revision: 2, action: "revalidate", dispatch: [], handoff: [],
        revalidate: [{ stepId: "b", status: "accepted", unmet: ["a"] }], blocked: [{ stepId: "c", unmet: ["b"] }]
      } });
    }
    await sync({ planId, planPatch: {
      appendSteps: [{ stepId: "replacement", title: "New input", executor: "host", status: "accepted" }],
      updateSteps: [{ stepId: "b", dependsOnSteps: ["replacement"], status: "completed" }]
    } });
    expect(await status({ planId })).toHaveProperty("checkpoint.action", "verify");
    await sync({ planId, planPatch: { updateSteps: [{ stepId: "b", status: "accepted" }] } });
    expect(await status({ planId })).toMatchObject({ activeRuns: [], checkpoint: {
      revision: 4, action: "dispatch", revalidate: [], dispatch: [{ stepId: "c" }], handoff: [{ stepId: "b" }]
    } });
    expect((await daemonClient.getSnapshot()).runs).toHaveLength(0);
  });

  it("returns the same decisions without prompts, catalogs or redundant history in brief mode", async () => {
    const { client, daemonClient, dataDir, gates } = await setupMcpHarness();
    const status = async (args: Record<string, unknown>) => parseToolJson(await client.callTool({
      name: "submux_status", arguments: { cwd: dataDir, ...args }
    }));
    const gate = createDeferred<RunExecutionResult>();
    gates.set("unrelated task body", gate);
    try {
      const accepted = parseToolJson<{ run: { runId: string } }>(await client.callTool({
        name: "submux_run", arguments: { prompt: "unrelated task body", async: true, cwd: dataDir, profile: "research" }
      }));
      const probe = vi.spyOn(daemonClient, "probeBackends");
      const task = { prompt: "Find the entry point", permission: "read-only" };
      const full = await status({ task });
      const brief = await status({ task, brief: true, planId: "absent" });
      expect(brief).toMatchObject({
        recommendation: full.recommendation, permissionCeiling: full.permissionCeiling,
        checkpoint: { action: "not_found" }, activeRuns: [{ runId: accepted.run.runId }]
      });
      expect(brief).not.toHaveProperty("enabledProfiles");
      expect(JSON.stringify(brief)).not.toContain("unrelated task body");
      expect(await status({ brief: true })).not.toHaveProperty("backends");
      expect(probe).not.toHaveBeenCalled();
      expect(await status({ brief: true, includeModels: true })).toHaveProperty("backends.codex.available", true);
    } finally {
      gate.resolve({ resultText: "done" });
    }
  });

  it("keeps queued and running work in status while leaving finished history in the UI", async () => {
    const { client, daemonClient, dataDir, gates } = await setupMcpHarness();
    const config = await daemonClient.getConfig();
    config.concurrency.maxConcurrent = 1;
    await daemonClient.saveConfig(config);
    const launch = async (prompt: string) => parseToolJson<{ run: { runId: string } }>(await client.callTool({
      name: "submux_run", arguments: { prompt, cwd: dataDir, profile: "research", async: true }
    })).run.runId;
    const finished = await launch("finished");
    expect((await daemonClient.waitRuns({ runIds: [finished], until: "all", waitMs: 3000 })).done).toBe(true);
    const gate = createDeferred<RunExecutionResult>();
    gates.set("active", gate);
    const running = await launch("active");
    const queued = await launch("queued");
    try {
      const light = await daemonClient.getSnapshot({ view: "status", includeModels: false });
      expect(light.runs.map(r => r.runId).sort()).toEqual([running, queued].sort());
      expect(light.concurrency).toMatchObject({ running: 1, queued: 1 });
      expect(light.sessions).toEqual([]);
      for (const field of ["backends", "capabilities", "decisionTools"]) expect(light).not.toHaveProperty(field);
      const full = await daemonClient.getSnapshot();
      expect(full.runs).toHaveLength(3);
      expect(full.sessions).toHaveLength(3);
      expect(full.backends?.codex?.available).toBe(true);
      expect(full.capabilities).toBeDefined();
      expect(full.decisionTools).toBeDefined();
    } finally {
      gate.resolve({ resultText: "ok" });
      await daemonClient.waitRuns({ runIds: [running, queued], until: "all", waitMs: 3000 });
    }
  });

  it("supports submux_status, submux_run, submux_wait (until: any | all), and submux_cancel", async () => {
    const { client, dataDir, gates } = await setupMcpHarness();

    const statusRes = await client.callTool({
      name: "submux_status",
      arguments: { includeModels: true, cwd: dataDir }
    });
    const status = parseToolJson<{
      enabled: boolean;
      triggerMode: string;
      routing: { mode: string; unmatchedPolicy: string };
      enabledProfiles: Array<{ id: string }>;
      backends: Record<string, { available: boolean }>;
      workspace: { workspaceKey: string };
    }>(statusRes);
    expect(status.enabled).toBe(true);
    expect(status.triggerMode).toBe("auto");
    expect(status.routing.mode).toBe("smart");
    expect(status.routing.unmatchedPolicy).toBe("smart");
    expect(status.enabledProfiles.map((p) => p.id)).toContain("coding");
    expect(status.backends.codex?.available).toBe(true);
    expect(status.workspace.workspaceKey).toBe(fs.realpathSync(dataDir));

    // Launch two batched read-only runs: fast completes quickly, slow waits on gate.
    const slowGate = createDeferred<RunExecutionResult>();
    gates.set("slow-task", slowGate);

    const rFast = parseToolJson<{ run: { runId: string } }>(
      await client.callTool({
        name: "submux_run",
        arguments: {
          prompt: "fast-task",
          cwd: dataDir,
          profile: "research",
          batchId: "b_mcp_1",
          async: true
        }
      })
    );
    const rSlow = parseToolJson<{ run: { runId: string } }>(
      await client.callTool({
        name: "submux_run",
        arguments: {
          prompt: "slow-task",
          cwd: dataDir,
          profile: "research",
          batchId: "b_mcp_1",
          async: true
        }
      })
    );

    // until: "any" resolves as soon as fast finishes while slow is still running.
    const waitAny = parseToolJson<{
      done: boolean;
      runs: Array<{ runId: string; status: string }>;
    }>(
      await client.callTool({
        name: "submux_wait",
        arguments: { batchId: "b_mcp_1", until: "any", waitMs: 3_000 }
      })
    );
    expect(waitAny.done).toBe(true);
    expect(waitAny.runs.find(r => r.runId === rFast.run.runId)).toMatchObject({
      status: "completed", nextAction: "verify_result"
    });
    expect(waitAny.runs.find(r => r.runId === rSlow.run.runId)).toMatchObject({
      status: "running", nextAction: "wait"
    });

    // wait timeout returns observed running status without cancelling slow-task.
    const waitShort = parseToolJson<{
      done: boolean;
      timedOut: boolean;
      runs: Array<{ runId: string; status: string }>;
    }>(
      await client.callTool({
        name: "submux_wait",
        arguments: { runIds: [rSlow.run.runId], until: "all", waitMs: 60 }
      })
    );
    expect(waitShort.done).toBe(false);
    expect(waitShort.timedOut).toBe(true);
    expect(waitShort.runs[0]?.status).toBe("running");

    // Finish slow-task and confirm until: "all" succeeds.
    slowGate.resolve({ resultText: "slow-done" });
    const waitAll = parseToolJson<{
      done: boolean;
      runs: Array<{ runId: string; status: string }>;
    }>(
      await client.callTool({
        name: "submux_wait",
        arguments: { batchId: "b_mcp_1", until: "all", waitMs: 3_000 }
      })
    );
    expect(waitAll.done).toBe(true);
    expect(waitAll.runs.every((r) => r.status === "completed")).toBe(true);

    // Explicit submux_cancel cancels a queued run.
    const blockerGate = createDeferred<RunExecutionResult>();
    gates.set("blocker", blockerGate);
    const cfg = createDefaultConfig();
    cfg.concurrency.maxConcurrent = 1;
    cfg.concurrency.backendLimits = { codex: 1 };
    await client.callTool({ name: "app_save_config", arguments: { config: cfg } });

    const rBlock = parseToolJson<{ run: { runId: string } }>(
      await client.callTool({
        name: "submux_run",
        arguments: { prompt: "blocker", cwd: dataDir, profile: "coding", async: true }
      })
    );
    const rQueued = parseToolJson<{ run: { runId: string; status: string } }>(
      await client.callTool({
        name: "submux_run",
        arguments: { prompt: "to-cancel", cwd: dataDir, profile: "coding", async: true }
      })
    );
    expect(rQueued.run.status).toBe("queued");

    const cancelled = parseToolJson<{ cancelled: boolean; run: { status: string } }>(
      await client.callTool({
        name: "submux_cancel",
        arguments: { runId: rQueued.run.runId }
      })
    );
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.run.status).toBe("cancelled");

    blockerGate.resolve({ resultText: "unblocked" });
    await client.callTool({
      name: "submux_wait",
      arguments: { runIds: [rBlock.run.runId], waitMs: 2_000 }
    });
  });

  it("aborts ONLY caller wait on MCP notifications/cancelled while keeping background run alive (Invariant 5)", async () => {
    const { client, dataDir, gates, daemon } = await setupMcpHarness();

    const gate = createDeferred<RunExecutionResult>();
    gates.set("long-bg-task", gate);

    const enqueued = parseToolJson<{ run: { runId: string } }>(
      await client.callTool({
        name: "submux_run",
        arguments: { prompt: "long-bg-task", cwd: dataDir, profile: "coding", async: true }
      })
    );

    // Send an MCP request cancellation (`notifications/cancelled`) via Client request signal.
    const ac = new AbortController();
    setTimeout(() => ac.abort("client-cancelled-wait"), 50);

    await expect(
      client.callTool(
        {
          name: "submux_wait",
          arguments: { runIds: [enqueued.run.runId], waitMs: 10_000 }
        },
        undefined,
        { signal: ac.signal }
      )
    ).rejects.toThrow();

    await sleep(40);
    // Background run MUST still be running in the daemon!
    expect(daemon.scheduler.getRun(enqueued.run.runId)?.status).toBe("running");

    // Completing the background task succeeds cleanly.
    gate.resolve({ resultText: "background-survived" });
    const afterRes = parseToolJson<{
      done: boolean;
      runs: Array<{ status: string; resultText?: string }>;
    }>(
      await client.callTool({
        name: "submux_wait",
        arguments: { runIds: [enqueued.run.runId], waitMs: 2_000 }
      })
    );
    expect(afterRes.done).toBe(true);
    expect(afterRes.runs[0]?.status).toBe("completed");
    expect(afterRes.runs[0]?.resultText).toBe("background-survived");
  });

  it("supports app-only tools for eager config persistence, on-demand run details, probe refresh, and clearFinished", async () => {
    const { client, dataDir } = await setupMcpHarness();

    // Run a task to populate logs & diff.
    const ran = parseToolJson<{ run: { runId: string; status: string } }>(
      await client.callTool({
        name: "submux_run",
        arguments: { prompt: "inspect-me", cwd: dataDir, profile: "coding", waitMs: 2_000 }
      })
    );
    expect(ran.run.status).toBe("completed");

    // app_get_run_detail fetches events and diffSummary on demand.
    const detail = parseToolJson<{
      run: { runId: string; diffSummary?: string };
      events: Array<{ type: string; seq: number }>;
    }>(
      await client.callTool({
        name: "app_get_run_detail",
        arguments: { runId: ran.run.runId }
      })
    );
    expect(detail.run.diffSummary).toBe("update: demo.ts");
    expect(detail.events.some((e) => e.type === "phase")).toBe(true);

    // app_probe_backends refreshes catalog.
    const probed = parseToolJson<{ backends: Record<string, { available: boolean }> }>(
      await client.callTool({
        name: "app_probe_backends",
        arguments: { force: true }
      })
    );
    expect(probed.backends.codex?.available).toBe(true);

    // app_save_config persists edits eagerly.
    const snap1 = parseToolJson<{ config: ReturnType<typeof createDefaultConfig> }>(
      await client.callTool({ name: "app_get_snapshot", arguments: {} })
    );
    snap1.config.concurrency.maxConcurrent = 5;
    const saved = parseToolJson<{ config: { concurrency: { maxConcurrent: number } } }>(
      await client.callTool({ name: "app_save_config", arguments: { config: snap1.config } })
    );
    expect(saved.config.concurrency.maxConcurrent).toBe(5);

    // app_open_web_ui returns authenticated loopback URL (without launching a browser in tests).
    const webUi = parseToolJson<{ url: string; port: number; launched: boolean }>(
      await client.callTool({
        name: "app_open_web_ui",
        arguments: { launchBrowser: false }
      })
    );
    expect(webUi.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#token=[a-f0-9]{64}$/i);
    expect(webUi.port).toBeGreaterThan(0);
    expect(webUi.launched).toBe(false);

    // app_submit_feedback & app_get_telemetry persist feedback and survive app_clear_finished.
    const fb = parseToolJson<{
      run: { runId: string; feedback?: { rating: string; tags: string[] } };
      telemetry: { totalRuns: number; positiveFeedback: number };
    }>(
      await client.callTool({
        name: "app_submit_feedback",
        arguments: { runId: ran.run.runId, rating: "positive", tags: ["accurate"] }
      })
    );
    expect(fb.run.feedback?.rating).toBe("positive");
    expect(fb.telemetry.totalRuns).toBe(1);
    expect(fb.telemetry.positiveFeedback).toBe(1);

    // submux_status surfaces compact empirical telemetry summary once runs exist.
    const statusWithTel = parseToolJson<{ telemetry?: { totalRuns: number; positiveFeedback: number } }>(
      await client.callTool({ name: "submux_status", arguments: { includeModels: false } })
    );
    expect(statusWithTel.telemetry?.totalRuns).toBe(1);
    expect(statusWithTel.telemetry?.positiveFeedback).toBe(1);

    // app_clear_finished removes completed runs while preserving telemetry ledger.
    const cleared = parseToolJson<{ removedRunIds: string[] }>(
      await client.callTool({ name: "app_clear_finished", arguments: {} })
    );
    expect(cleared.removedRunIds).toContain(ran.run.runId);

    const telAfterClear = parseToolJson<{
      summary: { totalRuns: number; positiveFeedback: number };
      recent: Array<{ runId: string }>;
    }>(await client.callTool({ name: "app_get_telemetry", arguments: { limit: 10 } }));
    expect(telAfterClear.summary.totalRuns).toBe(1);
    expect(telAfterClear.recent[0]?.runId).toBe(ran.run.runId);
    const performance = parseToolJson<{ recent: Array<{runId:string;timing:{admissionMs:number}}> }>(
      await client.callTool({ name: "app_get_telemetry", arguments: { performance:true } }));
    expect(performance.recent[0]?.timing.admissionMs).toBeGreaterThanOrEqual(0);
    expect(performance.recent[0]?.timing).toMatchObject({ probeMs:expect.any(Number), routingMs:expect.any(Number) });
    expect(performance.recent[0]).not.toHaveProperty("scopeKeys");
    expect(performance.recent[0]).not.toHaveProperty("prompt");
    expect(performance.recent[0]).not.toHaveProperty("routingDecision");

    // app_reset_telemetry clears the ledger cleanly.
    const resetTel = parseToolJson<{
      clearedEntries: number;
      telemetry: { totalRuns: number };
    }>(await client.callTool({ name: "app_reset_telemetry", arguments: {} }));
    expect(resetTel.clearedEntries).toBeGreaterThanOrEqual(2);
    expect(resetTel.telemetry.totalRuns).toBe(0);

    // app_get_capabilities & app_replay_routing work cleanly over MCP App transport.
    const caps = parseToolJson<{ capabilities: { entries: Array<{ model: string }> } }>(
      await client.callTool({ name: "app_get_capabilities", arguments: {} })
    );
    expect(caps.capabilities.entries.length).toBeGreaterThan(0);

    const replay = parseToolJson<{
      report: {
        golden: {
          totalCases: number;
          before: { scenarioMatchRate: number };
          after: { scenarioMatchRate: number; invalidModelRate: number };
        };
      };
    }>(await client.callTool({ name: "app_replay_routing", arguments: { strategy: "balanced" } }));
    expect(replay.report.golden.totalCases).toBe(16);
    expect(replay.report.golden.after.scenarioMatchRate).toBeGreaterThan(
      replay.report.golden.before.scenarioMatchRate
    );
    expect(replay.report.golden.after.invalidModelRate).toBe(0);

    // app_preview_routing dry-runs auto routing and preserves host-delegated complexity without mutating queue state.
    const previewRes = parseToolJson<{
      preview: {
        classification: { scenario: string; complexity: string };
        selected: { backend: string; model: string; reasoningEffort: string; permission: string };
      };
    }>(
      await client.callTool({
        name: "app_preview_routing",
        arguments: {
          prompt: "Perform a strict read-only security audit of the scheduler",
          taskComplexity: "extreme"
        }
      })
    );
    expect(previewRes.preview.classification.scenario).toBe("review");
    expect(previewRes.preview.classification.complexity).toBe("extreme");
    expect(previewRes.preview.selected.permission).toBe("read-only");
    expect(previewRes.preview.selected.model).toBeTruthy();
  });

  it("compacts oversized snapshots structurally below 512 KiB while preserving active runs and valid DaemonSnapshot shape", () => {
    const hugeText = "x".repeat(40_000);
    const runs = Array.from({ length: 30 }, (_, idx) => ({
      runId: `run_big_${idx}`,
      sessionId: `sess_big_${idx}`,
      turnIndex: 1,
      status: idx === 0 ? ("running" as const) : ("completed" as const),
      prompt: `prompt-${idx}-${"p".repeat(1_000)}`,
      cwd: "/tmp/repo",
      workspaceKey: "/tmp/repo",
      profileId: "coding",
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "workspace-write" as const,
      enqueuedAt: new Date(Date.now() + idx * 1000).toISOString(),
      resultText: hugeText,
      diffSummary: hugeText,
      eventCount: 10
    }));

    const oversized: DaemonSnapshot = {
      config: createDefaultConfig(),
      concurrency: {
        running: 1,
        queued: 0,
        maxConcurrent: 2,
        serializeSameWorkspaceWrites: true,
        activeLocks: [{ runId: "run_big_0", workspaceKey: "/tmp/repo" }]
      },
      runs,
      sessions: runs.map((r) => ({
        sessionId: r.sessionId,
        createdAt: r.enqueuedAt,
        updatedAt: r.enqueuedAt,
        cwd: r.cwd,
        workspaceKey: r.workspaceKey,
        backend: r.backend,
        runIds: [r.runId],
        latestRunId: r.runId
      })),
      telemetry: {
        totalRuns: 30,
        completedRuns: 29,
        successRate: 29 / 30,
        positiveFeedback: 5,
        negativeFeedback: 1,
        byModelEffort: []
      },
      capabilities: {
        syncedModelCount: 1400,
        entries: [],
        leaderboard: Array.from({ length: 1400 }, (_, i) => ({
          rank: i + 1,
          model: `model-${i}`,
          displayName: `Model Display Name ${i} ${"z".repeat(40)}`,
          agent: "Agent",
          headlineScore: 90,
          headlineUnit: "%",
          scores: { coding: 90, review: 90, research: 90, testing: 90, speed: 80, costEfficiency: 80 },
          sourceLabel: "LargeBoard"
        }))
      },
      decisionTools: Array.from({ length: 150 }, (_, i) => ({
        id: `skill-${i}`,
        name: `skill-${i}`,
        description: `Long description ${"d".repeat(220)}`,
        hosts: ["antigravity", "codex"],
        skillDir: `/home/user/.codex/skills/skill-${i}`,
        recommended: i < 3
      }))
    };

    expect(Buffer.byteLength(JSON.stringify(oversized), "utf8")).toBeGreaterThan(
      MAX_TOOL_RESULT_BYTES
    );

    const compacted = compactSnapshotForMcp(oversized);
    expect(Buffer.byteLength(JSON.stringify(compacted), "utf8")).toBeLessThanOrEqual(
      MAX_TOOL_RESULT_BYTES
    );
    expect(Array.isArray(compacted.runs)).toBe(true);
    expect(compacted.runs.some((r) => r.runId === "run_big_0" && r.status === "running")).toBe(
      true
    );
    expect(compacted.config.schemaVersion).toBe(1);
    expect(compacted.telemetry?.totalRuns).toBe(30);
  });
});
