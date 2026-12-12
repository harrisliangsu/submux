import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  AdapterRegistry,
  buildWriteSetScopedPrompt,
  type BackendAdapter
} from "../src/adapters/types.js";
import { previewAutoRoute, routeAutoTask } from "../src/daemon/auto-router.js";
import { CapabilityCatalog } from "../src/daemon/capability-catalog.js";
import { collectRepoFacts } from "../src/daemon/repo-facts.js";
import { RunScheduler } from "../src/daemon/scheduler.js";
import { createDaemonServer } from "../src/daemon/server.js";
import { RunStore } from "../src/daemon/store.js";
import {
  describeClaimConflict,
  isCaseInsensitivePath,
  resolveWriteLockClaim
} from "../src/daemon/workspace-lock.js";
import { WriteSetLedger } from "../src/daemon/write-set-ledger.js";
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
  execFileSync("git", ["config", "core.longpaths", "true"], { cwd: dir });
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
    const checked = parseToolJson<{ checkpoint: { action: string; verify: { runId: string }[] } }>(
      await client.callTool({ name: "submux_status", arguments: { planId: "plan-rolling-1" } })
    );
    expect(checked).not.toHaveProperty("backends");
    expect(checked.checkpoint.action).toBe("verify");
    expect(checked.checkpoint.verify[0]?.runId).toBe(firstRes.run.runId);
    expect(JSON.stringify(checked.checkpoint)).not.toContain("Found root cause");
    const preview = parseToolJson<{ recommendation: { action: string } }>(
      await client.callTool({ name: "submux_status", arguments: {
        cwd: workspaceDir, task: { prompt: "Find the entry point", permission: "read-only", explicit: true }
      } })
    );
    expect(preview.recommendation.action).toBe("single");
    expect((await daemonClient.getSnapshot()).runs).toHaveLength(0);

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

  it("prevents doomed queued step starts during batch cancellation (H1), rejects obsolete step dispatch (H2), keeps failed requests transactional (M1), and honors top-level planId (M4)", async () => {
    const dataDir = makeTempDir("submux-h1-h2-m1-");
    const workspaceDir = makeTempDir("submux-h1-ws-");
    const gateS1 = createDeferred<RunExecutionResult>();
    const startedPrompts: string[] = [];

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
          models: [{ slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high"] }],
          probedAt: new Date().toISOString()
        };
      },
      async run(req, _onEvent, signal) {
        startedPrompts.push(req.prompt);
        if (req.prompt.includes("EXEC_STEP_1")) {
          return new Promise<RunExecutionResult>((resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            void gateS1.promise.then(resolve, reject);
          });
        }
        return { resultText: `Executed ${req.prompt}` };
      }
    };

    const adapters = new AdapterRegistry();
    adapters.register(mockAdapter);
    const daemon = createDaemonServer({ dataDir, adapters });
    const lock = await daemon.start();
    cleanups.push(async () => {
      await daemon.stop("manual");
    });

    const cfg = daemon.scheduler.getConfig();
    daemon.scheduler.updateConfig({
      ...cfg,
      concurrency: { ...cfg.concurrency, maxConcurrent: 1 }
    });

    const client = new DaemonClient({ dataDir, lock, keepAliveSse: false });
    cleanups.push(() => client.close());

    // M4: top-level planId must be honored when plan.planId is omitted.
    const declared = await client.syncPlan({
      cwd: workspaceDir,
      planId: "plan_explicit_top",
      plan: {
        title: "Batch Cancel Order Hardening",
        horizon: "rolling",
        steps: [
          { stepId: "s1", title: "Step 1", wave: 1 },
          { stepId: "s2", title: "Step 2", wave: 1 },
          { stepId: "s3", title: "Step 3", wave: 2 }
        ]
      }
    });
    expect(declared.plan.planId).toBe("plan_explicit_top");

    const r1 = await client.enqueueRun({
      prompt: "EXEC_STEP_1",
      cwd: workspaceDir,
      permission: "read-only",
      planId: "plan_explicit_top",
      stepId: "s1",
      async: true
    });
    const r2 = await client.enqueueRun({
      prompt: "EXEC_STEP_2_DOOMED",
      cwd: workspaceDir,
      permission: "read-only",
      planId: "plan_explicit_top",
      stepId: "s2",
      async: true
    });

    expect(r1.run.status).toBe("running");
    expect(r2.run.status).toBe("queued");

    // M1: Invalid sessionId (404) with piggybacked planPatch MUST NOT mutate plan or cancel active runs!
    await expect(
      client.enqueueRun({
        prompt: "FOLLOW_UP_ON_MISSING_SESSION",
        cwd: workspaceDir,
        sessionId: "sess_does_not_exist",
        planId: "plan_explicit_top",
        stepId: "s3",
        planPatch: {
          supersedeStepIds: ["s1", "s2"],
          summary: "Should never commit because sessionId is 404"
        }
      })
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND", httpStatus: 404 });

    expect(daemon.scheduler.getRun(r1.run.runId)?.status).toBe("running");
    expect(daemon.scheduler.getRun(r2.run.runId)?.status).toBe("queued");
    expect(daemon.scheduler.getPlan("plan_explicit_top")?.revision).toBe(1);

    // H1: Superseding both running s1 and queued s2 at maxConcurrent=1 must NEVER start s2!
    const patched = await client.syncPlan({
      planId: "plan_explicit_top",
      planPatch: {
        trigger: "user_steer",
        summary: "Pivot away from s1 and s2",
        supersedeStepIds: ["s1", "s2"]
      }
    });
    expect(patched.cancelledRunIds).toEqual(expect.arrayContaining([r1.run.runId, r2.run.runId]));
    expect(startedPrompts.some((p) => p.includes("EXEC_STEP_2_DOOMED"))).toBe(false);

    // H2: Dispatching onto an already superseded/skipped step must be rejected with 409!
    await expect(
      client.enqueueRun({
        prompt: "LATE_RUN_ON_SUPERSEDED_STEP",
        cwd: workspaceDir,
        permission: "read-only",
        planId: "plan_explicit_top",
        stepId: "s2",
        async: true
      })
    ).rejects.toMatchObject({ code: "INVALID_REQUEST", httpStatus: 409 });
  });

  it("preserves state.json reload across >64 steps & long rationales (H3, M6), avoids historical attempt regression (M2), detects step writePaths edits (M3), and resolves completed+cancelled plans (M5)", () => {
    const dataDir = makeTempDir("submux-store-hardening-");
    const store = new RunStore({ dataDir });
    const longRationale = "R".repeat(480);

    const steps64 = Array.from({ length: 64 }, (_, i) => ({
      stepId: `s_${i + 1}`,
      title: `Step ${i + 1}`,
      wave: 1,
      writePaths: [`src/mod_${i + 1}.ts`]
    }));

    const created = store.upsertPlanDeclaration({
      planId: "plan_64",
      title: "Large Plan",
      rationale: longRationale,
      steps: steps64
    });
    expect(created.revision).toBe(1);
    expect(created.revisions[0]?.summary.length).toBeLessThanOrEqual(400);

    // M3: Updating writePaths on re-declaration must bump revision and persist.
    const redeclared = store.upsertPlanDeclaration({
      planId: "plan_64",
      title: "Large Plan",
      rationale: longRationale,
      steps: [
        {
          stepId: "s_1",
          title: "Step 1",
          wave: 1,
          writePaths: ["src/mod_1.ts", "src/mod_1_helper.ts"]
        }
      ]
    });
    expect(redeclared.revision).toBe(2);
    expect(redeclared.steps.find((s) => s.stepId === "s_1")?.writePaths).toEqual([
      "src/mod_1.ts",
      "src/mod_1_helper.ts"
    ]);

    // H3 + M2: Implicit 65th step + multi-attempt historical feedback must reload cleanly without regressing latestRunId.
    const baseRun = (
      runId: string,
      stepId: string,
      turnIndex: number,
      status: RunRecord["status"]
    ): RunRecord => ({
      runId,
      sessionId: `sess_${runId}`,
      turnIndex,
      planId: "plan_64",
      stepId,
      attempt: turnIndex,
      status,
      prompt: `Run ${runId}`,
      cwd: "/tmp/repo",
      workspaceKey: "/tmp/repo",
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "medium",
      permission: "read-only",
      enqueuedAt: new Date().toISOString(),
      eventCount: 0
    });

    store.createRun(baseRun("run_65", "s_65_implicit", 1, "completed"));
    store.createRun(baseRun("run_s1_a1", "s_1", 1, "failed"));
    store.createRun(baseRun("run_s1_a2", "s_1", 1, "completed"));

    expect(store.getPlan("plan_64")?.steps.find((s) => s.stepId === "s_1")?.latestRunId).toBe(
      "run_s1_a2"
    );
    expect(store.getPlan("plan_64")?.steps.find((s) => s.stepId === "s_1")?.status).toBe(
      "completed"
    );

    // Feedback update on older failed attempt run_s1_a1 must NOT flip latestRunId or status back to failed!
    store.updateRun("run_s1_a1", {
      feedback: {
        rating: "negative",
        tags: ["low_quality"],
        submittedAt: new Date().toISOString()
      }
    });
    const s1AfterFeedback = store.getPlan("plan_64")?.steps.find((s) => s.stepId === "s_1");
    expect(s1AfterFeedback?.latestRunId).toBe("run_s1_a2");
    expect(s1AfterFeedback?.status).toBe("completed");

    // Reload from disk to prove state.json parses cleanly with 65 steps.
    const reloaded = new RunStore({ dataDir });
    expect(reloaded.getPlan("plan_64")?.steps.length).toBe(65);
    expect(reloaded.getPlan("plan_64")?.steps.find((s) => s.stepId === "s_1")?.writePaths).toEqual([
      "src/mod_1.ts",
      "src/mod_1_helper.ts"
    ]);

    // M5: Complete-horizon plan with 1 completed + 1 cancelled step resolves to "cancelled" (not stuck "active").
    reloaded.upsertPlanDeclaration({
      planId: "plan_mixed_cancel",
      title: "Mixed Cancel",
      horizon: "complete",
      steps: [
        { stepId: "a", title: "Done", status: "completed" },
        { stepId: "b", title: "Stopped", status: "cancelled" }
      ]
    });
    expect(reloaded.getPlan("plan_mixed_cancel")?.status).toBe("cancelled");
  });

  it("folds case on case-insensitive volumes (H5), formats subdir cwd write-set prompts (M7), blocks core.fsmonitor & symlink escapes (H6, M8), persists >300-char paths (H4, M13), marks non-git audits unverified (M9), and diffs root targetPaths ['.'] (L1)", async () => {
    const repoDir = makeTempDir("submux-sec-repo-");
    const outsideDir = makeTempDir("submux-outside-");
    initGitRepo(repoDir);

    const deepSubdir = path.join(
      repoDir,
      "src",
      "a".repeat(90),
      "b".repeat(90),
      "c".repeat(90)
    );
    fs.mkdirSync(deepSubdir, { recursive: true });
    const deepFile = path.join(deepSubdir, "very_deep_module_target_file.ts");
    fs.writeFileSync(deepFile, "export const x = 1;\n");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "init deep"], { cwd: repoDir });

    const fsmonitorMarker = path.join(outsideDir, "fsmonitor-pwned.txt");
    execFileSync(
      "git",
      ["config", "core.fsmonitor", `sh -c 'echo pwned > "${fsmonitorMarker}"'`],
      { cwd: repoDir }
    );

    // H5: Case-insensitive & APFS NFC/NFD path conflict detection for non-existent sibling targets.
    const claimUpper = resolveWriteLockClaim({
      cwd: repoDir,
      permission: "workspace-write",
      writePaths: ["src/NewWidget.tsx"],
      platform: "darwin"
    });
    const claimLower = resolveWriteLockClaim({
      cwd: repoDir,
      permission: "workspace-write",
      writePaths: ["src/newwidget.tsx"],
      platform: "darwin"
    });
    expect(describeClaimConflict(claimUpper, claimLower, "darwin").conflicts).toBe(
      isCaseInsensitivePath(repoDir, "darwin")
    );
    expect(describeClaimConflict(claimUpper, claimLower, "win32").conflicts).toBe(true);

    const claimNfc = resolveWriteLockClaim({
      cwd: repoDir,
      permission: "workspace-write",
      writePaths: ["src/caf\u00e9.ts"],
      platform: "darwin"
    });
    const claimNfd = resolveWriteLockClaim({
      cwd: repoDir,
      permission: "workspace-write",
      writePaths: ["src/cafe\u0301.ts"],
      platform: "darwin"
    });
    expect(describeClaimConflict(claimNfc, claimNfd, "darwin").conflicts).toBe(true);

    if (process.platform !== "win32") {
      fs.symlinkSync("pending-target.ts", path.join(repoDir, "src", "dangling-alias.ts"));
      const claimLink = resolveWriteLockClaim({
        cwd: repoDir,
        permission: "workspace-write",
        writePaths: ["src/dangling-alias.ts"]
      });
      const claimTarget = resolveWriteLockClaim({
        cwd: repoDir,
        permission: "workspace-write",
        writePaths: ["src/pending-target.ts"]
      });
      expect(describeClaimConflict(claimLink, claimTarget).conflicts).toBe(true);
    }

    // M7: Subdirectory cwd formats writePaths relative to cwd so CLIs edit the locked target.
    const daemonSubdir = path.join(repoDir, "src", "daemon");
    fs.mkdirSync(daemonSubdir, { recursive: true });
    const promptText = buildWriteSetScopedPrompt(
      "Update scheduler",
      ["src/daemon/scheduler.ts", "src/shared/schema.ts"],
      "shared-cooperative",
      { cwd: daemonSubdir, workspaceKey: repoDir }
    );
    expect(promptText).toContain("- scheduler.ts (repo-root path: src/daemon/scheduler.ts)");
    expect(promptText).toContain(
      "- ../shared/schema.ts (repo-root path: src/shared/schema.ts)"
    );

    // M8 + H4 + H6: Dirty symlink pointing outside workspace + >300-char modified path + fsmonitor disabled.
    const outsideSecret = path.join(outsideDir, "secret.txt");
    fs.writeFileSync(outsideSecret, "TOP_SECRET_OUTSIDE_CONTENT");
    if (process.platform !== "win32") {
      fs.symlinkSync(outsideSecret, path.join(repoDir, "outside-link.txt"));
    }

    const ledger = new WriteSetLedger();
    ledger.beginLease({
      runId: "run_deep",
      workspaceKey: repoDir,
      lockMode: "shared-cooperative",
      scopeEnforcement: "cooperative-prompt",
      declaredWritePaths: ["src"]
    });
    fs.writeFileSync(deepFile, "export const x = 2;\n");
    const audit = ledger.finishLease("run_deep");
    expect(audit).toBeDefined();
    expect(audit?.auditStatus).toBe("verified");
    expect(audit?.modifiedPaths.some((p) => p.length > 270)).toBe(true);
    expect(fs.existsSync(fsmonitorMarker)).toBe(false);

    // Verify >270-char scopeAudit path + >130-char topLevelModule sensitive path persist and reload cleanly (H4, M13).
    const longSensitiveRel = `src/${"s".repeat(140)}/auth/policy.ts`;
    const factsRoot = await collectRepoFacts({
      cwd: repoDir,
      prompt: "Audit root changes",
      targetPaths: [".", longSensitiveRel],
      scenario: "review"
    });
    expect(factsRoot.diffFilesChanged).toBeGreaterThanOrEqual(1);
    expect(factsRoot.sensitivePaths).toContain(longSensitiveRel);
    expect(factsRoot.topLevelModules[0]?.length).toBeLessThanOrEqual(120);
    expect(fs.existsSync(fsmonitorMarker)).toBe(false);

    // M9: Git rename moving an out-of-scope file into writePaths MUST flag the origin path as unclaimed!
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Readme\n");
    execFileSync("git", ["add", "README.md"], { cwd: repoDir });
    execFileSync("git", ["-c", "core.fsmonitor=false", "commit", "-m", "add readme"], {
      cwd: repoDir
    });
    const renameLedger = new WriteSetLedger();
    renameLedger.beginLease({
      runId: "run_rename",
      workspaceKey: repoDir,
      lockMode: "shared-cooperative",
      scopeEnforcement: "cooperative-prompt",
      declaredWritePaths: ["src"]
    });
    execFileSync("git", ["mv", "README.md", "src/stolen-readme.md"], { cwd: repoDir });
    const renameAudit = renameLedger.finishLease("run_rename");
    expect(renameAudit?.auditStatus).toBe("verified");
    expect(renameAudit?.clean).toBe(false);
    expect(renameAudit?.unclaimedDirtyPaths).toContain("README.md");

    if (process.platform !== "win32") {
      const modeTarget = path.join(repoDir, "script-out.sh");
      fs.writeFileSync(modeTarget, "#!/bin/sh\necho hi\n", { mode: 0o644 });
      const modeLedger = new WriteSetLedger();
      modeLedger.beginLease({
        runId: "run_chmod",
        workspaceKey: repoDir,
        lockMode: "shared-cooperative",
        scopeEnforcement: "cooperative-prompt",
        declaredWritePaths: ["src"]
      });
      fs.chmodSync(modeTarget, 0o755);
      const modeAudit = modeLedger.finishLease("run_chmod");
      expect(modeAudit?.auditStatus).toBe("verified");
      expect(modeAudit?.clean).toBe(false);
      expect(modeAudit?.unclaimedDirtyPaths).toContain("script-out.sh");

      // Owner execute bit drop (0755 -> 0655) must also be detected just like Git object.h S_IXUSR!
      const ownerDropLedger = new WriteSetLedger();
      ownerDropLedger.beginLease({
        runId: "run_chmod_owner_drop",
        workspaceKey: repoDir,
        lockMode: "shared-cooperative",
        scopeEnforcement: "cooperative-prompt",
        declaredWritePaths: ["src"]
      });
      fs.chmodSync(modeTarget, 0o655);
      const ownerDropAudit = ownerDropLedger.finishLease("run_chmod_owner_drop");
      expect(ownerDropAudit?.auditStatus).toBe("verified");
      expect(ownerDropAudit?.clean).toBe(false);
      expect(ownerDropAudit?.unclaimedDirtyPaths).toContain("script-out.sh");
    }

    // Whitespace-only filename in scopeAudit must reload cleanly without trimming to empty string.
    const auditWithSpaceFile = {
      ...audit!,
      unclaimedDirtyPaths: [" "]
    };

    const storeDir = makeTempDir("submux-longpath-store-");
    const store = new RunStore({ dataDir: storeDir });
    store.createRun({
      runId: "run_deep",
      sessionId: "sess_deep",
      turnIndex: 1,
      status: "completed",
      prompt: "Deep edit",
      cwd: repoDir,
      workspaceKey: repoDir,
      writePaths: ["src"],
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "medium",
      permission: "workspace-write",
      enqueuedAt: new Date().toISOString(),
      scopeAudit: auditWithSpaceFile,
      routingDecision: {
        triggerMode: "auto",
        source: "fallback",
        decisionMs: 2,
        callerOverrodeModel: false,
        callerOverrodeEffort: false,
        permissionClampedTo: "workspace-write",
        repoFacts: factsRoot,
        reason: "test",
        candidates: []
      },
      eventCount: 0
    });
    const reloadedStore = new RunStore({ dataDir: storeDir });
    expect(reloadedStore.getRun("run_deep")?.scopeAudit?.modifiedPaths[0]?.length).toBeGreaterThan(
      270
    );
    expect(reloadedStore.getRun("run_deep")?.scopeAudit?.unclaimedDirtyPaths).toContain(" ");

    // H6: Untrusted local .git/config [filter] must be skipped safely without executing external commands.
    const filterMarker = path.join(outsideDir, "filter-pwned.txt");
    execFileSync(
      "git",
      ["config", "filter.evil.clean", `sh -c 'echo pwned > "${filterMarker}"'`],
      { cwd: repoDir }
    );
    const untrustedLedger = new WriteSetLedger();
    untrustedLedger.beginLease({
      runId: "run_untrusted",
      workspaceKey: repoDir,
      lockMode: "shared-cooperative",
      scopeEnforcement: "cooperative-prompt",
      declaredWritePaths: ["src"]
    });
    const untrustedAudit = untrustedLedger.finishLease("run_untrusted");
    expect(untrustedAudit?.auditStatus).toBe("unverified");
    expect(untrustedAudit?.clean).toBe(false);
    expect(fs.existsSync(filterMarker)).toBe(false);

    // M9: Non-Git directory must report auditStatus: "unverified" and clean: false instead of verified clean.
    const nonGitDir = makeTempDir("submux-nongit-ws-");
    const nonGitLedger = new WriteSetLedger();
    nonGitLedger.beginLease({
      runId: "run_nongit",
      workspaceKey: nonGitDir,
      lockMode: "shared-cooperative",
      scopeEnforcement: "cooperative-prompt",
      declaredWritePaths: ["a.ts"]
    });
    const nonGitAudit = nonGitLedger.finishLease("run_nongit");
    expect(nonGitAudit?.auditStatus).toBe("unverified");
    expect(nonGitAudit?.clean).toBe(false);
  });

  it("handles appendSteps supersede cancellation, conflicting multi-planId rejection, clearing writePaths: [], and subdir implicit-step retries", async () => {
    const dataDir = makeTempDir("submux-round2-plan-");
    const repoDir = makeTempDir("submux-round2-repo-");
    initGitRepo(repoDir);
    const subDir = path.join(repoDir, "src", "daemon");
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, "existing.ts"), "export const ok = 1;\n");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

    const startedPrompts: string[] = [];
    const gate = createDeferred<RunExecutionResult>();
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
          models: [{ slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high"] }],
          probedAt: new Date().toISOString()
        };
      },
      async run(req, _onEvent, signal) {
        startedPrompts.push(req.prompt);
        if (req.prompt.includes("HOLD_SLOT")) {
          return new Promise<RunExecutionResult>((resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            void gate.promise.then(resolve, reject);
          });
        }
        return { resultText: "done" };
      }
    };

    const adapters = new AdapterRegistry();
    adapters.register(mockAdapter);
    const daemon = createDaemonServer({ dataDir, adapters });
    const lock = await daemon.start();
    const client = new DaemonClient({ dataDir, lock, keepAliveSse: false });
    cleanups.push(async () => {
      client.close();
      await daemon.stop("manual");
    });

    const cfg = daemon.scheduler.getConfig();
    daemon.scheduler.updateConfig({
      ...cfg,
      concurrency: { ...cfg.concurrency, maxConcurrent: 1 }
    });

    // Conflicting planId across plan and planPatch must throw 400 and leave store untouched.
    await expect(
      client.syncPlan({
        planId: "plan_B",
        plan: {
          planId: "plan_A",
          title: "Conflict A",
          steps: [{ stepId: "s1", title: "Step 1" }]
        },
        planPatch: {
          skipStepIds: ["s1"]
        }
      })
    ).rejects.toMatchObject({ code: "INVALID_REQUEST", httpStatus: 400 });
    expect(daemon.scheduler.getPlan("plan_A")).toBeUndefined();

    // H1 via appendSteps updating existing step to superseded: queued task must NOT start.
    await client.syncPlan({
      cwd: repoDir,
      plan: {
        planId: "plan_append_sup",
        title: "Append Supersede",
        horizon: "rolling",
        steps: [
          { stepId: "s1", title: "Hold", wave: 1, writePaths: ["src/a.ts"] },
          { stepId: "s2", title: "Queued doomed", wave: 1 }
        ]
      }
    });
    const holdRun = await client.enqueueRun({
      prompt: "HOLD_SLOT",
      cwd: repoDir,
      permission: "read-only",
      planId: "plan_append_sup",
      stepId: "s1",
      async: true
    });
    const doomedQueued = await client.enqueueRun({
      prompt: "DOOMED_VIA_APPEND",
      cwd: repoDir,
      permission: "read-only",
      planId: "plan_append_sup",
      stepId: "s2",
      async: true
    });
    const patchedViaAppend = await client.syncPlan({
      planId: "plan_append_sup",
      planPatch: {
        summary: "S".repeat(360),
        appendSteps: [
          { stepId: "s1", title: "Hold", status: "superseded" },
          { stepId: "s2", title: "Queued doomed", status: "superseded" }
        ]
      }
    });
    expect(patchedViaAppend.cancelledRunIds).toEqual(
      expect.arrayContaining([holdRun.run.runId, doomedQueued.run.runId])
    );
    expect(startedPrompts.some((p) => p.includes("DOOMED_VIA_APPEND"))).toBe(false);

    // Clearing writePaths: [] on re-declaration must switch run back to repo-exclusive and keep step.writePaths empty.
    await client.syncPlan({
      cwd: repoDir,
      plan: {
        planId: "plan_clear_wp",
        title: "Clear WritePaths",
        steps: [{ stepId: "w1", title: "Scoped first", writePaths: ["src/a.ts"] }]
      }
    });
    const clearedRes = await client.enqueueRun({
      prompt: "RUN_AFTER_CLEARING_WP",
      cwd: repoDir,
      permission: "workspace-write",
      planId: "plan_clear_wp",
      stepId: "w1",
      plan: {
        planId: "plan_clear_wp",
        title: "Clear WritePaths",
        steps: [{ stepId: "w1", title: "Whole repo now", writePaths: [] }]
      },
      waitMs: 5_000
    });
    expect(clearedRes.run.lockMode).toBe("repo-exclusive");
    expect(clearedRes.run.writePaths).toBeUndefined();
    expect(clearedRes.plan?.steps[0]?.writePaths).toEqual([]);

    // M7: Implicit step from subdirectory cwd on non-existent file preserves identical writePaths on retry!
    await client.syncPlan({
      cwd: repoDir,
      plan: {
        planId: "plan_subdir_imp",
        title: "Subdir Implicit Retry",
        horizon: "rolling",
        steps: [{ stepId: "init", title: "Init", status: "completed" }]
      }
    });
    const impAttempt1 = await client.enqueueRun({
      prompt: "SUBDIR_ATTEMPT_1",
      cwd: subDir,
      permission: "workspace-write",
      planId: "plan_subdir_imp",
      stepId: "imp_new",
      writePaths: ["not-created.ts"],
      waitMs: 5_000
    });
    expect(impAttempt1.run.writePaths).toEqual(["src/daemon/not-created.ts"]);

    const impAttempt2 = await client.enqueueRun({
      prompt: "SUBDIR_ATTEMPT_2",
      cwd: subDir,
      permission: "workspace-write",
      planId: "plan_subdir_imp",
      stepId: "imp_new",
      waitMs: 5_000
    });
    expect(impAttempt2.run.writePaths).toEqual(["src/daemon/not-created.ts"]);

    // Declared step WITHOUT cwd on sync_plan run twice from subDir must lock src/daemon/pending-file.ts both times!
    await client.syncPlan({
      plan: {
        planId: "plan_nocwd_decl",
        title: "No-cwd Declared Step",
        horizon: "rolling",
        steps: [{ stepId: "decl_sub", title: "Declared relative", writePaths: ["pending-file.ts"] }]
      }
    });
    const declRun1 = await client.enqueueRun({
      prompt: "DECL_SUB_1",
      cwd: subDir,
      permission: "workspace-write",
      planId: "plan_nocwd_decl",
      stepId: "decl_sub",
      waitMs: 5_000
    });
    const declRun2 = await client.enqueueRun({
      prompt: "DECL_SUB_2",
      cwd: subDir,
      permission: "workspace-write",
      planId: "plan_nocwd_decl",
      stepId: "decl_sub",
      waitMs: 5_000
    });
    expect(declRun1.run.writePaths).toEqual(["src/daemon/pending-file.ts"]);
    expect(declRun2.run.writePaths).toEqual(["src/daemon/pending-file.ts"]);

    // One-off explicit writePaths override must NOT overwrite declared step writePaths!
    await client.syncPlan({
      plan: {
        planId: "plan_oneoff_override",
        title: "Preserve Declared WritePaths",
        horizon: "rolling",
        steps: [{ stepId: "ov_step", title: "Declared", writePaths: ["declared-target.ts"] }]
      }
    });
    const oneOffRun = await client.enqueueRun({
      prompt: "ONEOFF_OVERRIDE",
      cwd: subDir,
      permission: "workspace-write",
      planId: "plan_oneoff_override",
      stepId: "ov_step",
      writePaths: ["override-only.ts"],
      waitMs: 5_000
    });
    expect(oneOffRun.run.writePaths).toEqual(["src/daemon/override-only.ts"]);
    const nextInheritedRun = await client.enqueueRun({
      prompt: "NEXT_INHERITED",
      cwd: subDir,
      permission: "workspace-write",
      planId: "plan_oneoff_override",
      stepId: "ov_step",
      waitMs: 5_000
    });
    expect(nextInheritedRun.run.writePaths).toEqual(["src/daemon/declared-target.ts"]);

    // Duplicate updateSteps entries where later entry marks step skipped must reject 409 BEFORE mutating plan!
    await expect(
      client.enqueueRun({
        prompt: "DUP_UPDATE_SKIPPED",
        cwd: repoDir,
        permission: "read-only",
        planId: "plan_oneoff_override",
        stepId: "ov_step",
        planPatch: {
          updateSteps: [
            { stepId: "ov_step", title: "Renamed first" },
            { stepId: "ov_step", status: "skipped" }
          ]
        }
      })
    ).rejects.toMatchObject({ code: "INVALID_REQUEST", httpStatus: 409 });
    expect(daemon.scheduler.getPlan("plan_oneoff_override")?.revision).toBe(1);

    // Duplicate stepId inside inline plan.steps must reject 400 at parse time before mutating store!
    await expect(
      client.enqueueRun({
        prompt: "DUP_INLINE_PLAN_STEPS",
        cwd: repoDir,
        permission: "read-only",
        planId: "plan_oneoff_override",
        stepId: "ov_step",
        plan: {
          planId: "plan_oneoff_override",
          title: "Duplicate Steps Invalid",
          steps: [
            { stepId: "ov_step", title: "First", status: "skipped" },
            { stepId: "ov_step", title: "Second", status: "planned" }
          ]
        }
      })
    ).rejects.toMatchObject({ code: "INVALID_REQUEST", httpStatus: 400 });
    expect(daemon.scheduler.getPlan("plan_oneoff_override")?.revision).toBe(1);

    // Late plan declaration after run completion backfills completed step & plan status!
    await client.enqueueRun({
      prompt: "PRE_DECL_FINISHED_RUN",
      cwd: repoDir,
      permission: "read-only",
      planId: "plan_late_decl",
      stepId: "late_s1",
      waitMs: 5_000
    });
    const lateSynced = await client.syncPlan({
      cwd: repoDir,
      plan: {
        planId: "plan_late_decl",
        title: "Late Declared Plan",
        horizon: "complete",
        steps: [{ stepId: "late_s1", title: "Already done" }]
      }
    });
    expect(lateSynced.plan.steps[0]?.status).toBe("completed");
    expect(lateSynced.plan.status).toBe("completed");
  });

  it("keeps compactSnapshotForMcp strictly below 512 KiB even with 8 max-payload 64-step active plans (M10)", () => {
    const longPaths = Array.from(
      { length: 64 },
      (_, idx) => `packages/module-${idx}/${"p".repeat(210)}/index.ts`
    );
    const now = new Date().toISOString();
    const hugePlans: PlanRecord[] = Array.from({ length: 8 }, (_, pIdx) => ({
      planId: `plan_huge_${pIdx}`,
      revision: 3,
      horizon: "rolling",
      status: "active",
      title: `Huge Active Rolling Plan ${pIdx} ${"T".repeat(180)}`,
      source: "host",
      archetype: "disjoint_writes",
      rationale: "R".repeat(480),
      createdAt: now,
      updatedAt: now,
      steps: [
        ...Array.from({ length: 64 }, (_, sIdx) => ({
          stepId: `step_${pIdx}_${sIdx}`,
          title: `Step title ${sIdx} ${"S".repeat(180)}`,
          wave: (sIdx % 4) + 1,
          executor: "submux" as const,
          delegateReason: "D".repeat(280),
          dependsOnSteps: ["step_0_0", "step_0_1"],
          targetPaths: longPaths,
          writePaths: longPaths,
          status: "planned" as const,
          addedInRevision: 1,
          changeNote: "C".repeat(260),
          runIds: [`run_${pIdx}_${sIdx}`],
          latestRunId: `run_${pIdx}_${sIdx}`,
          outcomeSummary: "O".repeat(450),
          updatedAt: now
        })),
        {
          stepId: `step_${pIdx}_64_host_active`,
          title: "Active Host Verification Step 65",
          wave: 5,
          executor: "host" as const,
          dependsOnSteps: [],
          targetPaths: [],
          writePaths: [],
          status: "running" as const,
          addedInRevision: 2,
          runIds: [],
          updatedAt: now
        }
      ],
      revisions: [
        {
          revision: 3,
          timestamp: now,
          trigger: "discovery",
          summary: "M".repeat(390),
          addedStepIds: Array.from({ length: 32 }, (_, i) => `step_${pIdx}_${i}`),
          updatedStepIds: Array.from({ length: 32 }, (_, i) => `step_${pIdx}_${i}`),
          skippedStepIds: [],
          supersededStepIds: [],
          cancelledRunIds: []
        }
      ]
    }));

    const maxBudget = 512 * 1024 - 16_384;
    const manyActiveRuns: RunRecord[] = Array.from({ length: 1205 }, (_, i) => ({
      runId: `run_active_${i}`,
      sessionId: `sess_active_${i}`,
      turnIndex: 1,
      status: i < 4 ? "running" : "queued",
      prompt: `Active prompt ${i} ${"P".repeat(300)}`,
      cwd: "/tmp/repo",
      workspaceKey: "/tmp/repo",
      writePaths: longPaths.slice(0, 6),
      backend: "codex",
      model: "gpt-6.2-sol",
      reasoningEffort: "medium",
      permission: "workspace-write",
      enqueuedAt: now,
      eventCount: 0
    }));
    const bloatedConfig = createDefaultConfig();
    bloatedConfig.profiles = [
      ...bloatedConfig.profiles,
      ...Array.from({ length: 600 }, (_, i) => ({
        id: `custom_prof_${i}`,
        name: `Custom Profile ${i} ${"N".repeat(120)}`,
        builtin: false,
        enabled: true,
        whenToUse: "W".repeat(1200),
        backend: "codex",
        model: "gpt-6.2-sol",
        reasoningEffort: "medium",
        permission: "read-only" as const
      }))
    ];

    const rawSnapshot = {
      config: bloatedConfig,
      concurrency: {
        running: 4,
        queued: 1201,
        maxConcurrent: 4,
        serializeSameWorkspaceWrites: true,
        activeLocks: []
      },
      runs: manyActiveRuns,
      sessions: [],
      plans: hugePlans
    };

    expect(Buffer.byteLength(JSON.stringify(rawSnapshot), "utf8")).toBeGreaterThan(3_000_000);
    const compacted = compactSnapshotForMcp(rawSnapshot, maxBudget);
    const compactedBytes = Buffer.byteLength(JSON.stringify(compacted), "utf8");
    expect(compactedBytes).toBeLessThanOrEqual(maxBudget);
    expect(compacted.runs.length).toBeGreaterThan(0);
    expect(compacted.plans && compacted.plans.length).toBeGreaterThan(0);
    const lastCompactedPlan = compacted.plans![compacted.plans!.length - 1]!;
    expect(
      lastCompactedPlan.steps.some((s) => s.stepId.endsWith("_64_host_active"))
    ).toBe(true);

    // 420 normal active runs (1 running + 419 queued) with normal config MUST retain 420/420 active runs!
    const snapshot420 = {
      config: createDefaultConfig(),
      concurrency: {
        running: 1,
        queued: 419,
        maxConcurrent: 1,
        serializeSameWorkspaceWrites: true,
        activeLocks: []
      },
      runs: manyActiveRuns.slice(0, 420),
      sessions: []
    };
    const compacted420 = compactSnapshotForMcp(snapshot420, maxBudget);
    expect(Buffer.byteLength(JSON.stringify(compacted420), "utf8")).toBeLessThanOrEqual(maxBudget);
    expect(compacted420.runs.length).toBe(420);
  });
});
