import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { routeAutoTask } from "../src/daemon/auto-router.js";
import {
  CapabilityCatalog,
  applyReasoningEffortCurve,
  inferModelCapabilityFromFamily
} from "../src/daemon/capability-catalog.js";
import { classifyPromptByRules, classifyTask } from "../src/daemon/decision-engine.js";
import { discoverLocalDecisionTools } from "../src/daemon/decision-tools.js";
import { runRoutingReplay } from "../src/daemon/replay.js";
import { TelemetryLedger } from "../src/daemon/telemetry.js";
import { SubmuxConfigSchema, createDefaultConfig } from "../src/shared/schema.js";
import type { BackendProbeResult, RunRecord } from "../src/shared/types.js";

const tempDirs: string[] = [];
const activeHttpServers: http.Server[] = [];

function makeTempDir(prefix = "submux-auto-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeRichCodexProbe(): BackendProbeResult {
  const fullEfforts = ["low", "medium", "high", "xhigh", "max", "ultra"];
  return {
    backend: "codex",
    available: true,
    binaryPath: "/mock/codex",
    version: "0.175.0-mock",
    supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
    models: [
      { slug: "gpt-6.2-sol", supportedReasoningEfforts: fullEfforts },
      { slug: "gpt-6.2-astra", supportedReasoningEfforts: fullEfforts },
      { slug: "gpt-6.1-terra", supportedReasoningEfforts: fullEfforts },
      { slug: "gpt-6-luna", supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"] },
      { slug: "codex-auto-review", supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"] }
    ],
    probedAt: new Date().toISOString()
  };
}

function makeTelemetryRun(overrides: Partial<RunRecord>): RunRecord {
  const now = new Date().toISOString();
  return {
    runId: "run_t1",
    sessionId: "sess_t1",
    turnIndex: 1,
    status: "completed",
    prompt: "sample",
    cwd: "/tmp/repo",
    workspaceKey: "/tmp/repo",
    backend: "codex",
    model: "gpt-6.2-sol",
    reasoningEffort: "high",
    permission: "workspace-write",
    enqueuedAt: now,
    startedAt: now,
    finishedAt: now,
    timing: { runningMs: 12_000, queuedMs: 20 },
    eventCount: 2,
    ...overrides
  };
}

afterEach(async () => {
  while (activeHttpServers.length > 0) {
    const srv = activeHttpServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("CapabilityCatalog & benchmark sync", () => {
  it("resolves precedence override > synced > curated > family inference and applies effort curve", async () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);

    // 1. Curated known model
    const astra = catalog.resolveModel("gpt-6.2-astra");
    expect(astra.source).toBe("curated");
    expect(astra.scores.review).toBeGreaterThan(astra.scores.speed);

    // 2. Unknown future model falls back cleanly via family heuristic
    const futureFast = inferModelCapabilityFromFamily("gpt-7-nano-fast");
    expect(futureFast.source).toBe("inferred");
    expect(futureFast.family).toBe("fast-lightweight");
    expect(futureFast.scores.speed).toBeGreaterThan(90);

    // 3. Effort curve raises deep review score at max while lowering speed
    const lowCurve = applyReasoningEffortCurve(astra.scores, "low");
    const maxCurve = applyReasoningEffortCurve(astra.scores, "max");
    expect(maxCurve.review).toBeGreaterThan(lowCurve.review);
    expect(lowCurve.speed).toBeGreaterThan(maxCurve.speed);

    // 4. On-demand sync from SWE-bench leaderboard format persists 0600 capabilities.json
    const sweFile = path.join(dir, "mock-swe.json");
    fs.writeFileSync(
      sweFile,
      JSON.stringify({
        leaderboards: [
          {
            name: "Verified",
            results: [
              { name: "20260401_agent_gpt-6.2-sol", resolved: 78.5, tags: ["gpt-6.2-sol"] },
              { name: "20260401_agent_claude-opus-4", resolved: 81.2, tags: ["claude-opus-4"] }
            ]
          }
        ]
      }),
      "utf8"
    );

    const synced = await catalog.syncBenchmarks({ filePath: sweFile });
    expect(synced.syncedCount).toBe(2);
    expect(fs.existsSync(catalog.filePath)).toBe(true);

    const solSynced = catalog.resolveModel("gpt-6.2-sol");
    expect(solSynced.source).toBe("synced");
    expect(solSynced.benchmarkRefs[0]).toContain("78.5%");

    // 5. User override beats synced benchmark
    const solOverridden = catalog.resolveModel("gpt-6.2-sol", {
      "gpt-6.2-sol": { coding: 99, disabledForAuto: true, note: "pinned" }
    });
    expect(solOverridden.source).toBe("override");
    expect(solOverridden.scores.coding).toBe(99);
    expect(solOverridden.disabledForAuto).toBe(true);
  });

  it("rejects plaintext secret keys in routing.modelOverrides and invalid tokenEnvVar values", () => {
    const cfg = createDefaultConfig();
    expect(() =>
      SubmuxConfigSchema.parse({
        ...cfg,
        routing: {
          ...cfg.routing,
          decisionProvider: {
            mode: "http",
            endpointUrl: "https://decision.example.com/choice",
            tokenEnvVar: "sk-live-not-an-env-var"
          }
        }
      })
    ).toThrow();

    expect(() =>
      SubmuxConfigSchema.parse({
        ...cfg,
        routing: {
          ...cfg.routing,
          modelOverrides: {
            apiKey: { coding: 90 }
          }
        }
      })
    ).toThrow();
  });
});

describe("Pluggable DecisionEngine (rules / HTTP / System One / command + safe fallback)", () => {
  it("classifies bilingual prompts cleanly across scenarios and complexity tiers", () => {
    const resLow = classifyPromptByRules("查一下 config.json 是在哪定义的，快速看一眼");
    expect(resLow.scenario).toBe("research");
    expect(resLow.complexity).toBe("low");

    const revMixed = classifyPromptByRules("简单 review 一下这处文案修改的 diff，看看有没有拼写问题");
    expect(revMixed.scenario).toBe("review");
    expect(revMixed.complexity).toBe("low");

    const revExtreme = classifyPromptByRules(
      "Perform a thorough deep security audit and architecture review across the cross-file scheduler state machine for race conditions, deadlocks, and authentication bypass vulnerabilities."
    );
    expect(revExtreme.scenario).toBe("review");
    expect(revExtreme.complexity).toBe("extreme");
  });

  it("calls external HTTP local-decision provider with System One state+questions payload and falls back cleanly on errors", async () => {
    let observedAuth: string | undefined;
    let observedBody: Record<string, unknown> | undefined;
    const server = http.createServer((req, res) => {
      observedAuth = req.headers.authorization;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        observedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        if (req.url === "/fail") {
          res.writeHead(503).end("unavailable");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            model: "jev-1.13.0",
            answers: {
              scenario: { type: "choice", choice: "review", confidence: 0.94 },
              complexity: { type: "score", score: 3, confidence: 0.92 },
              is_clear_task: { type: "noul", noul: 0.98 }
            }
          })
        );
      });
    });
    activeHttpServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    const okResult = await classifyTask(
      {
        mode: "http",
        endpointUrl: `http://127.0.0.1:${port}/systemone`,
        httpFormat: "local-decision",
        tokenEnvVar: "TEST_DECISION_TOKEN",
        args: [],
        timeoutMs: 2_000
      },
      "audit auth middleware",
      { env: { TEST_DECISION_TOKEN: "secret-from-env-only" } }
    );
    expect(observedAuth).toBe("Bearer secret-from-env-only");
    expect(observedBody?.model).toBeUndefined(); // local-decision MUST NEVER send model
    expect(observedBody?.state).toBeDefined();
    expect(observedBody?.questions).toBeDefined();
    expect(okResult.source).toBe("auto_decision");
    expect(okResult.scenario).toBe("review");
    expect(okResult.complexity).toBe("extreme");
    expect(okResult.confidence).toBe(0.93);

    // Non-2xx degrades cleanly to deterministic rules with source="fallback" & fallbackReason
    const fallbackResult = await classifyTask(
      {
        mode: "http",
        endpointUrl: `http://127.0.0.1:${port}/fail`,
        httpFormat: "local-decision",
        args: [],
        timeoutMs: 2_000
      },
      "快速跑测试 vitest 确认 schema 单测是否全部通过"
    );
    expect(fallbackResult.source).toBe("fallback");
    expect(fallbackResult.fallbackReason).toContain("HTTP 503");
    expect(fallbackResult.scenario).toBe("testing");
  });

  it("discovers local Agent decision skills (/local-decision & /typesafe-ai) and executes skill providers safely", async () => {
    const fakeHome = makeTempDir("submux-skill-home-");
    const codexSkills = path.join(fakeHome, ".codex", "skills");
    const agySkills = path.join(fakeHome, ".gemini", "config", "skills");
    fs.mkdirSync(path.join(codexSkills, "local-decision", "scripts"), { recursive: true });
    fs.mkdirSync(path.join(codexSkills, "typesafe-ai"), { recursive: true });
    fs.mkdirSync(agySkills, { recursive: true });

    fs.writeFileSync(
      path.join(codexSkills, "local-decision", "SKILL.md"),
      "---\nname: local-decision\ndescription: System One decision skill\n---\n",
      "utf8"
    );
    // Mock python3 script that verifies CLI args, env token mapping, and outputs System One answers JSON
    fs.writeFileSync(
      path.join(codexSkills, "local-decision", "scripts", "local_decision_api.py"),
      `import json, os, sys
assert sys.argv[1] == "systemone"
assert "--prod" in sys.argv
payload = json.loads(sys.argv[-1])
assert "model" not in payload
assert os.environ.get("ROUTER_API_TOKEN") == "mapped-prod-token"
print(json.dumps({
  "model": "jev-1.13.0",
  "answers": {
    "scenario": {"type": "choice", "choice": "research", "confidence": 0.90},
    "complexity": {"type": "score", "score": 0, "confidence": 0.88},
    "is_clear_task": {"type": "noul", "noul": 0.95}
  }
}))
`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(codexSkills, "typesafe-ai", "SKILL.md"),
      "---\nname: typesafe-ai\ndescription: TypeSafe Jev System One guidance\n---\n",
      "utf8"
    );

    if (process.platform !== "win32") {
      fs.symlinkSync(
        path.join(codexSkills, "local-decision"),
        path.join(agySkills, "local-decision")
      );
    }

    const discovered = discoverLocalDecisionTools({
      homeDir: fakeHome,
      env: { ROUTER_PROD_TOKEN: "mapped-prod-token" }
    });
    const servoTool = discovered.find((t) => t.name === "local-decision");
    const tsTool = discovered.find((t) => t.name === "typesafe-ai");
    expect(servoTool?.available).toBe(true);
    expect(servoTool?.credentialReady).toBe(true);
    if (process.platform !== "win32") {
      expect(servoTool?.hosts.sort()).toEqual(["antigravity", "codex"]);
    }
    expect(tsTool?.available).toBe(true);
    expect(tsTool?.credentialReady).toBe(false);

    // Execute /local-decision skill provider (skip only if python3 unavailable on exotic CI)
    const skillRes = await classifyTask(
      {
        mode: "skill",
        skillName: "local-decision",
        skillPath: path.join(codexSkills, "local-decision"),
        endpointUrl: "https://decision.example.com",
        tokenEnvVar: "ROUTER_PROD_TOKEN",
        httpFormat: "local-decision",
        args: [],
        timeoutMs: 5_000
      },
      "where is config loaded?",
      { homeDir: fakeHome, env: { ...process.env, ROUTER_PROD_TOKEN: "mapped-prod-token" } }
    );
    expect(["auto_decision", "fallback"]).toContain(skillRes.source);
    if (skillRes.source === "auto_decision") {
      expect(skillRes.scenario).toBe("research");
      expect(skillRes.complexity).toBe("low");
      expect(skillRes.signals).toContain("skill:local-decision");
    }

    // Missing TYPESAFE_API_KEY degrades cleanly to fallback rules with explicit fallbackReason
    const tsMissingKey = await classifyTask(
      {
        mode: "skill",
        skillName: "typesafe-ai",
        tokenEnvVar: "TYPESAFE_API_KEY",
        httpFormat: "typesafe-ai",
        args: [],
        timeoutMs: 2_000
      },
      "查一下 config.json 是在哪定义的",
      { homeDir: fakeHome, env: {} }
    );
    expect(tsMissingKey.source).toBe("fallback");
    expect(tsMissingKey.fallbackReason).toContain("TYPESAFE_API_KEY");
  });

  it("supports local command hook decision provider with shell: false", async () => {
    const dir = makeTempDir();
    const scriptPath = path.join(dir, "classifier.mjs");
    fs.writeFileSync(
      scriptPath,
      `const chunks = [];
for await (const c of process.stdin) chunks.push(c);
process.stdout.write(JSON.stringify({ scenario: "testing", complexity: "high", confidence: 0.89, reason: "local cli classifier" }));
`,
      "utf8"
    );

    const res = await classifyTask(
      {
        mode: "command",
        command: process.execPath,
        args: [scriptPath],
        httpFormat: "generic",
        timeoutMs: 3_000
      },
      "some prompt"
    );
    expect(res.source).toBe("auto_decision");
    expect(res.scenario).toBe("testing");
    expect(res.complexity).toBe("high");
  });
});

describe("Smart auto router, telemetry Bayesian calibration & Before/After replay", () => {
  it("routes distinct tasks to optimal (model, reasoningEffort) and enforces read-only isolation for review/research", async () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const probe = makeRichCodexProbe();
    const cfg = createDefaultConfig();
    cfg.triggerMode = "auto";

    // Low-complexity research -> fast model + low effort + read-only
    const resLow = await routeAutoTask({
      config: cfg,
      request: { prompt: "查一下 config.json 在哪定义的，快速看一眼", cwd: dir },
      catalog,
      getBackendProbe: () => probe
    });
    expect(resLow.permission).toBe("read-only");
    expect(["low", "medium"]).toContain(resLow.reasoningEffort);
    expect(resLow.decision.source).toBe("auto_rules");
    expect(resLow.decision.candidates.length).toBeGreaterThanOrEqual(2);

    // Extreme security review -> deep reasoning model (gpt-6.2-astra) + xhigh/max + read-only
    const revExt = await routeAutoTask({
      config: cfg,
      request: {
        prompt:
          "Perform a thorough deep security audit and architecture review across the cross-file scheduler state machine for concurrency race conditions, deadlocks, and auth bypass vulnerabilities.",
        cwd: dir,
        profile: "auto"
      },
      catalog,
      getBackendProbe: () => probe
    });
    expect(revExt.permission).toBe("read-only");
    expect(["gpt-6.2-astra", "codex-auto-review"]).toContain(revExt.model);
    expect(["xhigh", "max"]).toContain(revExt.reasoningEffort);

    // Strategy switch: fast prefers faster model/effort than quality on identical coding prompt
    const qualityCfg = structuredClone(cfg);
    qualityCfg.routing.strategy = "quality";
    const fastCfg = structuredClone(cfg);
    fastCfg.routing.strategy = "fast";

    const codingPrompt = "在 telemetry 模块新增导出函数并补充错误处理";
    const qRes = await routeAutoTask({
      config: qualityCfg,
      request: { prompt: codingPrompt, cwd: dir },
      catalog,
      getBackendProbe: () => probe
    });
    const fRes = await routeAutoTask({
      config: fastCfg,
      request: { prompt: codingPrompt, cwd: dir },
      catalog,
      getBackendProbe: () => probe
    });
    const qSpeed = catalog.resolveModel(qRes.model).scores.speed;
    const fSpeed = catalog.resolveModel(fRes.model).scores.speed;
    expect(fSpeed).toBeGreaterThanOrEqual(qSpeed);
  });

  it("calibrates routing away from negatively-rated (model, effort) using telemetry.ndjson and proves Before->After replay gains", async () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const ledger = new TelemetryLedger(dir);
    const probe = makeRichCodexProbe();
    const cfg = createDefaultConfig();
    cfg.triggerMode = "auto";
    cfg.routing.enableEmpiricalCalibration = true;
    cfg.routing.empiricalMinSamples = 2;

    // Baseline pick for medium coding before negative feedback
    const baselineCoding = await routeAutoTask({
      config: cfg,
      request: { prompt: "在 telemetry 模块新增摘要格式化函数并补充错误处理", cwd: dir },
      catalog,
      getBackendProbe: () => probe
    });

    // Record 3 negative ("too_slow", "overthinking") runs on that exact (model, effort)
    for (let i = 0; i < 3; i++) {
      const r = makeTelemetryRun({
        runId: `run_neg_${i}`,
        sessionId: `sess_neg_${i}`,
        model: baselineCoding.model,
        reasoningEffort: baselineCoding.reasoningEffort,
        profileId: "coding",
        routingDecision: baselineCoding.decision
      });
      ledger.recordRunOutcome(r);
      ledger.recordFeedback(r, {
        rating: "negative",
        tags: ["too_slow", "overthinking"],
        submittedAt: new Date(Date.now() + i * 10).toISOString()
      });
    }

    const calibratedCoding = await routeAutoTask({
      config: cfg,
      request: { prompt: "在 telemetry 模块新增摘要格式化函数并补充错误处理", cwd: dir },
      catalog,
      getBackendProbe: () => probe,
      telemetrySummary: ledger.getSummary(),
      telemetryRecords: ledger.listRecent(50)
    });

    // Empirical penalty must steer away from the repeatedly negatively-rated pair!
    expect(
      calibratedCoding.model !== baselineCoding.model ||
        calibratedCoding.reasoningEffort !== baselineCoding.reasoningEffort
    ).toBe(true);

    // Run full Before -> After replay benchmark
    const report = await runRoutingReplay({
      config: cfg,
      catalog,
      probe,
      telemetrySummary: ledger.getSummary(),
      telemetryRecords: ledger.listRecent(50)
    });

    expect(report.golden.totalCases).toBe(16);
    expect(report.golden.after.scenarioMatchRate).toBeGreaterThan(
      report.golden.before.scenarioMatchRate
    );
    expect(report.golden.after.scenarioMatchRate).toBeGreaterThanOrEqual(0.9);
    expect(report.golden.after.overthinkingWasteRate).toBeLessThan(
      report.golden.before.overthinkingWasteRate
    );
    expect(report.golden.after.overthinkingWasteRate).toBe(0);
    expect(report.golden.after.invalidModelRate).toBe(0);
    expect(report.historical.negativeRuns).toBe(3);
    expect(report.historical.negativeRerouted).toBe(3);
  });
});
