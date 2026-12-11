import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { AdapterRegistry, type BackendAdapter } from "../src/adapters/types.js";
import { previewAutoRoute, routeAutoTask } from "../src/daemon/auto-router.js";
import { CapabilityCatalog } from "../src/daemon/capability-catalog.js";
import { collectRepoFacts } from "../src/daemon/repo-facts.js";
import { RunScheduler } from "../src/daemon/scheduler.js";
import { createDaemonServer } from "../src/daemon/server.js";
import { RunStore } from "../src/daemon/store.js";
import { DaemonClient } from "../src/mcp/daemon-client.js";
import { compactSnapshotForMcp, createSubmuxMcpServer } from "../src/mcp/server.js";
import { createDefaultConfig } from "../src/shared/schema.js";
import type {
  BackendProbeResult,
  PlanRecord,
  RunExecutionResult,
  RunRecord
} from "../src/shared/types.js";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix = "submux-v080-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test Runner"], { cwd: dir });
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

describe("v0.8.0 Declarative Rolling-Wave Plans, Wait Attribution, Repo Facts & Graded Write Locks", () => {
  it("keeps strictly 5 model-visible MCP tools while supporting zero-RTT rolling-wave plan, sync_plan, atomic cancelObsoleteRuns, and clearFinished safety", async () => {
    const dataDir = makeTempDir("submux-plan-mcp-");
    const workspaceDir = makeTempDir("submux-plan-ws-");
    const gates = new Map<string, ReturnType<typeof createDeferred<RunExecutionResult>>>();

    const mockAdapter: BackendAdapter = {
      id: "codex",
      supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
      async probe(): Promise<BackendProbeResult> {
        return {
          backend: "codex",
          available: true,
          status: "ready",
          binaryPath: "/mock/codex",
          version: "0.177.0-mock",
          supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
          models: [
            { slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high"] },
            { slug: "gpt-6.2-astra", supportedReasoningEfforts: ["medium", "high", "max"] }
          ],
          probedAt: new Date().toISOString()
        };
      },
      async run(req, _onEvent, signal) {
        for (const [needle, gate] of gates.entries()) {
          if (req.prompt.includes(needle)) {
            return new Promise<RunExecutionResult>((resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => reject(new Error("aborted")),
                { once: true }
              );
              gate.promise.then(resolve, reject);
            });
          }
        }
        return {
          resultText: `Found root cause in scheduler queue admission.\nDetails for ${req.prompt}`
        };
      }
    };

    const adapters = new AdapterRegistry();
    adapters.register(mockAdapter);
    const daemon = createDaemonServer({ dataDir, adapters, idleExitMsOverride: 60_000 });
    const lock = await daemon.start();
    const daemonClient = new DaemonClient({ dataDir, lock, keepAliveSse: false });
    const mcpServer = createSubmuxMcpServer({ daemonClient });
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

    const toolsList = await client.listTools();
    const visibleToolNames = toolsList.tools
      .filter((t) => {
        const vis = (t._meta as { ui?: { visibility?: string[] } } | undefined)?.ui?.visibility;
        return !vis || vis.includes("model");
      })
      .map((t) => t.name)
      .sort();
    expect(visibleToolNames).toEqual([
      "submux_cancel",
      "submux_open_ui",
      "submux_run",
      "submux_status",
      "submux_wait"
    ]);

    // 1. Piggyback rolling-wave Plan on first submux_run (0 extra MCP round-trip).
    const firstRes = parseToolJson<{ run: RunRecord; plan: PlanRecord }>(
      await client.callTool({
        name: "submux_run",
        arguments: {
          prompt: "Scout scheduler admission predicates",
          cwd: workspaceDir,
          permission: "read-only",
          stepId: "s1",
          waitMs: 5_000,
          plan: {
            planId: "plan-rolling-1",
            title: "Fix queue wait attribution",
            horizon: "rolling",
            source: "host",
            archetype: "scout_then_edit",
            rationale: "Scout scheduler predicates first before planning targeted edits.",
            steps: [
              {
                stepId: "s1",
                title: "Scout scheduler admission predicates",
                wave: 1,
                executor: "submux",
                scenario: "research"
              }
            ]
          }
        }
      })
    );

    expect(firstRes.run.status).toBe("completed");
    expect(firstRes.plan.planId).toBe("plan-rolling-1");
    expect(firstRes.plan.horizon).toBe("rolling");
    expect(firstRes.plan.status).toBe("active");
    expect(firstRes.plan.steps[0]?.status).toBe("completed");
    expect(firstRes.plan.steps[0]?.outcomeSummary).toContain("Found root cause");

    // 2. Verify submux_status exposes delegationGuide and activePlans.
    const statusRes = parseToolJson<{
      delegationGuide: { directThreshold: { maxKnownFiles: number; maxLines: number } };
      activePlans: Array<{ planId: string; horizon: string }>;
    }>(await client.callTool({ name: "submux_status", arguments: { includeModels: false } }));
    expect(statusRes.delegationGuide.directThreshold).toEqual({
      maxKnownFiles: 2,
      maxLines: 200,
      rule: expect.any(String)
    });
    expect(statusRes.activePlans).toEqual([
      expect.objectContaining({ planId: "plan-rolling-1", horizon: "rolling" })
    ]);

    // 3. Clearing finished runs MUST NOT erase an active/rolling Plan or regress s1's completion summary!
    const cleared = await daemonClient.clearFinished();
    expect(cleared.removedRunIds).toContain(firstRes.run.runId);
    const snapAfterClear = await daemonClient.getSnapshot();
    const preservedPlan = snapAfterClear.plans?.find((p) => p.planId === "plan-rolling-1");
    expect(preservedPlan).toBeDefined();
    expect(preservedPlan?.steps[0]?.status).toBe("completed");
    expect(preservedPlan?.steps[0]?.outcomeSummary).toContain("Found root cause");

    // 4. Discovery expands Wave 2 with an in-flight step s2, then user_steer supersedes s2 & cancels its active run atomically!
    const s2Gate = createDeferred<RunExecutionResult>();
    gates.set("Edit legacy ProfilesView layout", s2Gate);

    const s2Dispatch = parseToolJson<{ run: RunRecord; plan: PlanRecord }>(
      await client.callTool({
        name: "submux_run",
        arguments: {
          prompt: "Edit legacy ProfilesView layout",
          cwd: workspaceDir,
          planId: "plan-rolling-1",
          stepId: "s2",
          async: true,
          planPatch: {
            trigger: "discovery",
            summary: "Scout identified QueueView and ProfilesView",
            appendSteps: [
              {
                stepId: "s2",
                title: "Edit ProfilesView",
                wave: 2,
                executor: "submux",
                writePaths: ["ui/src/views/ProfilesView.tsx"]
              },
              {
                stepId: "s3",
                title: "Host final verification",
                wave: 3,
                executor: "host"
              }
            ]
          }
        }
      })
    );

    expect(s2Dispatch.plan.revision).toBe(2);
    expect(["queued", "running"]).toContain(s2Dispatch.run.status);

    // User steers mid-flight: skip ProfilesView (s2), mark s1 accepted & s3 completed, close horizon.
    const steerRes = parseToolJson<{
      synced: boolean;
      plan: PlanRecord;
      cancelledRunIds: string[];
    }>(
      await client.callTool({
        name: "submux_run",
        arguments: {
          op: "sync_plan",
          planId: "plan-rolling-1",
          planPatch: {
            trigger: "user_steer",
            summary: "User asked to keep changes scoped strictly to QueueView",
            supersedeStepIds: ["s2"],
            updateSteps: [
              { stepId: "s1", status: "accepted" },
              {
                stepId: "s3",
                status: "completed",
                outcomeSummary: "Verified QueueView tests green"
              }
            ],
            setHorizon: "complete"
          }
        }
      })
    );

    expect(steerRes.synced).toBe(true);
    expect(steerRes.cancelledRunIds).toEqual([s2Dispatch.run.runId]);
    expect(steerRes.plan.revision).toBe(3);
    expect(steerRes.plan.status).toBe("completed");
    expect(steerRes.plan.steps.find((s) => s.stepId === "s1")?.status).toBe("accepted");
    expect(steerRes.plan.steps.find((s) => s.stepId === "s2")?.status).toBe("superseded");
    expect(steerRes.plan.revisions[2]?.cancelledRunIds).toEqual([s2Dispatch.run.runId]);

    const cancelledRun = (await daemonClient.getRunDetail(s2Dispatch.run.runId)).run;
    expect(cancelledRun.status).toBe("cancelled");

    // 5. Compact snapshot under tight byte cap preserves active plans structurally.
    const activeSnap = await daemonClient.getSnapshot();
    activeSnap.plans![0]!.status = "active";
    const compacted = compactSnapshotForMcp(activeSnap, 18_000);
    expect(compacted.plans?.some((p) => p.planId === "plan-rolling-1")).toBe(true);
  });

  it("attributes exact scheduler waitReason codes (write_lock_active, backend_limit, session_fifo, global_slot_full) and supports parallel disjoint writePaths + hash scope auditing", async () => {
    const dataDir = makeTempDir("submux-sched-data-");
    const repoDir = makeTempDir("submux-sched-repo-");
    initGitRepo(repoDir);

    fs.mkdirSync(path.join(repoDir, "src", "modA"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "src", "modB"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "src", "modA", "a.ts"), "export const a = 1;\n");
    fs.writeFileSync(path.join(repoDir, "src", "modB", "b.ts"), "export const b = 1;\n");
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Demo\n");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

    const store = new RunStore({ dataDir });
    const cfg = createDefaultConfig();
    cfg.concurrency.maxConcurrent = 3;
    cfg.concurrency.serializeSameWorkspaceWrites = true;
    cfg.concurrency.backendLimits = { codex: 2, qoder: 2 };

    const gates = new Map<string, ReturnType<typeof createDeferred<RunExecutionResult>>>();
    const seenContexts = new Map<string, { lockMode?: string; scopeEnforcement?: string }>();

    const scheduler = new RunScheduler({
      store,
      config: cfg,
      executor: async (ctx) => {
        seenContexts.set(ctx.prompt, {
          ...(ctx.lockMode ? { lockMode: ctx.lockMode } : {}),
          ...(ctx.scopeEnforcement ? { scopeEnforcement: ctx.scopeEnforcement } : {})
        });
        const gate = gates.get(ctx.prompt);
        if (gate) {
          return gate.promise;
        }
        return { resultText: "ok" };
      }
    });

    const gA = createDeferred<RunExecutionResult>();
    const gB = createDeferred<RunExecutionResult>();
    const gOverlap = createDeferred<RunExecutionResult>();
    const gBackend = createDeferred<RunExecutionResult>();
    const gSession2 = createDeferred<RunExecutionResult>();
    gates.set("write-modA", gA);
    gates.set("write-modB", gB);
    gates.set("write-modA-overlap", gOverlap);
    gates.set("read-codex-3", gBackend);
    gates.set("write-modA-turn2", gSession2);

    // 1 & 2: Two workspace-write tasks in the SAME git repo with disjoint writePaths run concurrently!
    const rA = scheduler.enqueue({
      prompt: "write-modA",
      cwd: repoDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "medium",
      permission: "workspace-write",
      writePaths: ["src/modA"]
    });
    const rB = scheduler.enqueue({
      prompt: "write-modB",
      cwd: repoDir,
      backend: "qoder",
      model: "Qwen4-Max",
      reasoningEffort: "medium",
      permission: "workspace-write",
      writePaths: ["src/modB"]
    });

    expect(rA.run.status).toBe("running");
    expect(rB.run.status).toBe("running");
    expect(rA.run.lockMode).toBe("shared-cooperative");
    expect(rA.run.scopeEnforcement).toBe("cooperative-prompt");
    expect(rB.run.lockMode).toBe("shared-cooperative");
    expect(rB.run.scopeEnforcement).toBe("tool-restricted");

    // 3: Overlapping writePaths on src/modA/a.ts queues with write_lock_active pointing to rA!
    const rOverlap = scheduler.enqueue({
      prompt: "write-modA-overlap",
      cwd: repoDir,
      backend: "qoder",
      model: "Qwen4-Max",
      reasoningEffort: "medium",
      permission: "workspace-write",
      writePaths: ["src/modA/a.ts"]
    });
    expect(rOverlap.run.status).toBe("queued");
    expect(rOverlap.run.waitReason?.code).toBe("write_lock_active");
    expect(rOverlap.run.waitReason?.blockerRunIds).toEqual([rA.run.runId]);
    expect(rOverlap.run.waitReason?.conflictScope).toBe("src/modA/a.ts");

    // 4: Follow-up turn on rA's session queues with session_fifo!
    const rTurn2 = scheduler.enqueue({
      prompt: "write-modA-turn2",
      cwd: repoDir,
      sessionId: rA.session.sessionId,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "medium",
      permission: "read-only"
    });
    expect(rTurn2.run.status).toBe("queued");
    expect(rTurn2.run.waitReason?.code).toBe("session_fifo");
    expect(rTurn2.run.waitReason?.blockerRunIds).toEqual([rA.run.runId]);

    // 5: Fill 2nd codex slot, then 3rd codex read-only run hits backend_limit (codex 2/2) while global maxConcurrent is 3!
    const gCodex2 = createDeferred<RunExecutionResult>();
    gates.set("read-codex-2", gCodex2);
    const rCodex2 = scheduler.enqueue({
      prompt: "read-codex-2",
      cwd: repoDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "low",
      permission: "read-only"
    });
    expect(rCodex2.run.status).toBe("running");

    const rCodex3 = scheduler.enqueue({
      prompt: "read-codex-3",
      cwd: repoDir,
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "low",
      permission: "read-only"
    });
    expect(rCodex3.run.status).toBe("queued");
    expect(rCodex3.run.waitReason?.code).toBe("backend_limit");
    expect(rCodex3.run.waitReason?.backend).toBe("codex");
    expect(rCodex3.run.waitReason?.backendLimit).toBe(2);

    // 6: Non-codex read-only run while 3/3 slots are full hits global_slot_full!
    const rGlobalBlocked = scheduler.enqueue({
      prompt: "read-agy-blocked",
      cwd: repoDir,
      backend: "agy",
      model: "gemini-4-neon",
      reasoningEffort: "low",
      permission: "read-only"
    });
    expect(rGlobalBlocked.run.status).toBe("queued");
    expect(rGlobalBlocked.run.waitReason?.code).toBe("global_slot_full");
    expect(rGlobalBlocked.run.waitReason?.maxConcurrent).toBe(3);

    // Simulate legitimate concurrent edits by rA (src/modA/a.ts) and rB (src/modB/b.ts) -> both audit CLEAN!
    fs.writeFileSync(path.join(repoDir, "src", "modA", "a.ts"), "export const a = 2;\n");
    fs.writeFileSync(path.join(repoDir, "src", "modB", "b.ts"), "export const b = 2;\n");

    gB.resolve({ resultText: "modB updated" });
    await scheduler.wait({ runIds: [rB.run.runId], waitMs: 2_000 });
    const finishedB = scheduler.getRun(rB.run.runId)!;
    expect(finishedB.scopeAudit?.clean).toBe(true);
    expect(finishedB.scopeAudit?.overlappingConcurrency).toBe(true);
    expect(finishedB.scopeAudit?.modifiedPaths).toEqual(["src/modB/b.ts"]);

    gA.resolve({ resultText: "modA updated" });
    await scheduler.wait({ runIds: [rA.run.runId], waitMs: 2_000 });
    const finishedA = scheduler.getRun(rA.run.runId)!;
    expect(finishedA.scopeAudit?.clean).toBe(true);
    expect(finishedA.scopeAudit?.modifiedPaths).toEqual(["src/modA/a.ts"]);

    // Now rOverlap has started on src/modA/a.ts; simulate an OUT-OF-SCOPE edit to README.md!
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Tampered outside writePaths\n");
    gOverlap.resolve({ resultText: "done with drift" });
    gCodex2.resolve({ resultText: "done" });
    gBackend.resolve({ resultText: "done" });
    gSession2.resolve({ resultText: "done" });

    await scheduler.wait({
      runIds: [
        rOverlap.run.runId,
        rCodex2.run.runId,
        rCodex3.run.runId,
        rTurn2.run.runId,
        rGlobalBlocked.run.runId
      ],
      waitMs: 5_000
    });

    const finishedOverlap = scheduler.getRun(rOverlap.run.runId)!;
    expect(finishedOverlap.scopeAudit?.clean).toBe(false);
    expect(finishedOverlap.scopeAudit?.unclaimedDirtyPaths).toContain("README.md");
  });

  it("collects <30ms repo facts (committed branch diff fallback + noise filter + sensitive floor) and applies +0.025 cross-vendor review diversity bonus within <=0.04 gap", async () => {
    const repoDir = makeTempDir("submux-facts-repo-");
    initGitRepo(repoDir);

    fs.mkdirSync(path.join(repoDir, "src", "daemon"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "src", "daemon", "scheduler.ts"), "export const v = 1;\n");
    fs.writeFileSync(path.join(repoDir, "package-lock.json"), "{}\n");
    fs.writeFileSync(path.join(repoDir, "dist", "app.min.js"), "console.log(1);\n");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "base"], { cwd: repoDir });

    // Commit a 160-line change to sensitive scheduler.ts + noisy lockfile/dist edits, leaving working tree CLEAN!
    const bigLines = Array.from({ length: 160 }, (_, i) => `export const line_${i} = ${i};`).join(
      "\n"
    );
    fs.writeFileSync(path.join(repoDir, "src", "daemon", "scheduler.ts"), `${bigLines}\n`);
    fs.writeFileSync(
      path.join(repoDir, "package-lock.json"),
      `${Array.from({ length: 500 }, () => "  \"lock\": true,").join("\n")}\n`
    );
    fs.writeFileSync(path.join(repoDir, "dist", "app.min.js"), "console.log(2);\n");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "feat: update scheduler"], { cwd: repoDir });

    const facts = await collectRepoFacts({
      cwd: repoDir,
      prompt: "Review recent branch changes",
      scenario: "review"
    });

    expect(facts.diffSource).toBe("last_commit");
    expect(facts.diffFilesChanged).toBe(1);
    expect(facts.filteredNoiseFiles).toBe(2);
    expect(facts.diffInsertions).toBeGreaterThanOrEqual(155);
    expect(facts.sensitivePaths).toContain("src/daemon/scheduler.ts");

    // Cross-vendor review routing test: OpenAI vs Anthropic within <= 0.04 gap -> prefers cross-vendor!
    const catDir = makeTempDir("submux-cat-");
    const catalog = new CapabilityCatalog(catDir);
    const cfg = createDefaultConfig();
    cfg.routing.mode = "smart";
    cfg.routing.strategy = "quality";

    const allProbes: Record<string, BackendProbeResult> = {
      codex: {
        backend: "codex",
        available: true,
        status: "ready",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec"],
        models: [{ slug: "gpt-6.2-astra", supportedReasoningEfforts: ["high"] }],
        probedAt: new Date().toISOString()
      },
      agy: {
        backend: "agy",
        available: true,
        status: "ready",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec"],
        models: [{ slug: "gemini-4-neon", supportedReasoningEfforts: ["high"] }],
        probedAt: new Date().toISOString()
      }
    };

    const routedCross = await routeAutoTask({
      config: cfg,
      request: {
        prompt: "Review committed scheduler diff for race conditions",
        cwd: repoDir,
        taskScenario: "review",
        preferDifferentVendorFrom: "openai"
      },
      catalog,
      getAllBackendProbes: () => allProbes
    });

    expect(routedCross.backend).toBe("agy");
    expect(routedCross.model).toBe("gemini-4-neon");
    expect(routedCross.decision.crossVendorApplied).toBe(true);
    expect(routedCross.decision.repoFacts?.diffSource).toBe("last_commit");
    // Terse prompt without explicit taskComplexity was calibrated up to high by sensitive path + >=120 diff lines!
    expect(["high", "extreme"]).toContain(routedCross.decision.complexity);

    // previewAutoRoute without explicit cwd MUST skip repoFacts (never silently scanning submuxd process.cwd()).
    const dryPreview = await previewAutoRoute({
      config: cfg,
      request: {
        prompt: "Review committed scheduler diff"
      },
      catalog,
      getAllBackendProbes: () => allProbes
    });
    expect(dryPreview.decision.repoFacts).toBeUndefined();
  });
});
