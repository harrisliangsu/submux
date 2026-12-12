import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { previewAutoRoute, routeAutoTask } from "../src/daemon/auto-router.js";
import {
  buildSmartCandidatePool,
  evaluateModelEfforts
} from "../src/shared/candidate-pool.js";
import { estimateBenchmarkCostUsd, getReasoningEffortRank } from "../src/shared/routing-score.js";
import {
  CapabilityCatalog,
  applyReasoningEffortCurve,
  inferModelCapabilityFromFamily,
  parseExternalBenchmarkText
} from "../src/daemon/capability-catalog.js";
import { classifyPromptByRules, classifyTask } from "../src/daemon/decision-engine.js";
import { discoverLocalDecisionTools } from "../src/daemon/decision-tools.js";
import { runRoutingReplay } from "../src/daemon/replay.js";
import { RunStore } from "../src/daemon/store.js";
import { TelemetryLedger } from "../src/daemon/telemetry.js";
import { fetchTextWithProxy } from "../src/shared/http-fetch.js";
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

describe("CapabilityCatalog & multi-source benchmark sync", () => {
  it("resolves precedence override > synced > curated > family inference and applies effort curve", async () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);

    const astra = catalog.resolveModel("gpt-6.2-astra");
    expect(astra.source).toBe("curated");
    expect(astra.scores.review).toBeGreaterThan(astra.scores.speed);

    const futureFast = inferModelCapabilityFromFamily("gpt-7-nano-fast");
    expect(futureFast.source).toBe("inferred");
    expect(futureFast.family).toBe("fast-lightweight");
    expect(futureFast.scores.speed).toBeGreaterThan(90);

    const lowCurve = applyReasoningEffortCurve(astra.scores, "low");
    const maxCurve = applyReasoningEffortCurve(astra.scores, "max");
    expect(maxCurve.review).toBeGreaterThan(lowCurve.review);
    expect(lowCurve.speed).toBeGreaterThan(maxCurve.speed);

    // SWE-bench leaderboard format produces both entries & full leaderboard rows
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

    const snap = catalog.getSnapshot([{ slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "high"] }]);
    expect(snap.leaderboard.length).toBe(2);
    expect(snap.leaderboard[0]?.model).toBe("claude-opus-4");

    const solOverridden = catalog.resolveModel("gpt-6.2-sol", {
      "gpt-6.2-sol": { coding: 99, disabledForAuto: true, note: "pinned" }
    });
    expect(solOverridden.source).toBe("override");
    expect(solOverridden.scores.coding).toBe(99);
    expect(solOverridden.disabledForAuto).toBe(true);
  });

  it("parses Artificial Analysis RSC HTML (with effortScores), LMArena catalog, LiveCodeBench, and CSV", () => {
    const now = new Date().toISOString();

    // 1. Artificial Analysis Next.js RSC HTML with highlight $ref + multi-effort rows
    const aaChunkPayload = JSON.stringify({
      rows: [
        {
          agentName: "Antigravity CLI",
          display: { agent: "Antigravity CLI", model: "Gemini 4 Neon (Xhigh)" },
          model: { release: { shortName: "Gemini 4 Neon" }, effort: { slug: "xhigh" } },
          indexScore: 0.586,
          mean: { agentWallTimeSec: 1829, costUsd: 6.86 },
          evals: [
            { datasetIndexName: "frontiercode-v2.0", mean: { reward: 0.43 } },
            { datasetIndexName: "swe-atlas-qna", mean: { reward: 0.677 } },
            { datasetIndexName: "terminal-bench-v4", mean: { reward: 0.652 } }
          ]
        }
      ],
      benchmarkRows: [
        "$6b:props:children:props:rows:0",
        {
          agentName: "Codex",
          display: { agent: "Codex", model: "GPT-6.2 Sol (Low)" },
          model: { release: { shortName: "GPT-6.2 Sol" }, effort: { slug: "low" } },
          indexScore: 0.372,
          mean: { agentWallTimeSec: 432, costUsd: 0.33 },
          evals: [
            { datasetIndexName: "frontiercode-v2.0", mean: { reward: 0.281 } },
            { datasetIndexName: "swe-atlas-qna", mean: { reward: 0.425 } },
            { datasetIndexName: "terminal-bench-v4", mean: { reward: 0.409 } }
          ]
        },
        {
          agentName: "Codex",
          display: { agent: "Codex", model: "GPT-6.2 Sol (High)" },
          model: { release: { shortName: "GPT-6.2 Sol" }, effort: { slug: "high" } },
          indexScore: 0.475,
          mean: { agentWallTimeSec: 635, costUsd: 0.76 },
          evals: [
            { datasetIndexName: "frontiercode-v2.0", mean: { reward: 0.383 } },
            { datasetIndexName: "swe-atlas-qna", mean: { reward: 0.505 } },
            { datasetIndexName: "terminal-bench-v4", mean: { reward: 0.535 } }
          ]
        }
      ]
    });
    const splitAt = Math.floor(aaChunkPayload.length / 2);
    const fakeHtml =
      `<script>self.__next_f.push([1,${JSON.stringify(aaChunkPayload.slice(0, splitAt))}])</script>` +
      `<script>self.__next_f.push([1,${JSON.stringify(aaChunkPayload.slice(splitAt))}])</script>`;
    const aaParsed = parseExternalBenchmarkText(fakeHtml, "Artificial Analysis", now);
    expect(aaParsed.leaderboard.length).toBe(3);
    expect(aaParsed.leaderboard[0]?.model).toBe("gemini-4-neon");
    expect(aaParsed.leaderboard[0]?.agent).toBe("Antigravity CLI");
    const solEntry = aaParsed.entries.find((e) => e.model === "gpt-6.2-sol");
    expect(solEntry?.effortScores?.low).toBeDefined();
    expect(solEntry?.effortScores?.high).toBeDefined();
    expect(solEntry!.effortScores!.high!.coding!).toBeGreaterThan(solEntry!.effortScores!.low!.coding!);
    expect(solEntry!.effortScores!.low!.speed!).toBeGreaterThan(solEntry!.effortScores!.high!.speed!);

    // 2. LMArena arena-catalog JSON
    const lmParsed = parseExternalBenchmarkText(
      JSON.stringify({
        coding: {
          "claude-opus-4-5-20251101-thinking-32k": { rating: 1515.1 },
          "gemini-3-pro": { rating: 1486.4 }
        },
        full: {
          "claude-opus-4-5-20251101-thinking-32k": { rating: 1505.0 },
          "gemini-3-pro": { rating: 1492.0 }
        }
      }),
      "LMArena",
      now
    );
    expect(lmParsed.leaderboard.length).toBe(2);
    expect(lmParsed.leaderboard[0]?.headlineUnit).toBe("Elo");
    expect(lmParsed.leaderboard[0]?.effort).toBe("max");
    expect(lmParsed.entries.some((e) => e.model === "gemini-3-pro")).toBe(true);

    // 3. LiveCodeBench JSON with 0..1 proportions (matching real ai-model-index livecodebench.json)
    const lcbParsed = parseExternalBenchmarkText(
      JSON.stringify({
        models: [
          { rank: 1, name: "Gemini 2.5 Pro", slug: "gemini-2.5-pro", creator: "Google", score: 0.917 },
          { rank: 2, name: "o3", slug: "o3", creator: "OpenAI", score: 0.824 }
        ]
      }),
      "LiveCodeBench",
      now
    );
    expect(lcbParsed.leaderboard.length).toBe(2);
    expect(lcbParsed.leaderboard[0]?.agent).toBe("Google");
    expect(lcbParsed.leaderboard[0]?.headlineScore).toBe(91.7);
    expect(lcbParsed.entries[0]?.scores.coding).toBeGreaterThanOrEqual(95);

    // 4. Generic CSV with quoted fields, 0..1 proportion normalization, and 0 score support
    const csvParsed = parseExternalBenchmarkText(
      'model,notes,score\n"gpt-5.4","fast, reliable",0.75\n"claude-sonnet-4","baseline",0.0\n',
      "custom.csv",
      now
    );
    expect(csvParsed.leaderboard.length).toBe(2);
    expect(csvParsed.leaderboard[0]?.headlineScore).toBe(75);
    expect(csvParsed.leaderboard[1]?.headlineScore).toBe(0);
    expect(csvParsed.entries[0]?.model).toBe("gpt-5.4");
  });

  it("preserves synced effortScores on note-only modelOverrides and migrates legacy httpFormat on load", async () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const aaFile = path.join(dir, "aa.json");
    fs.writeFileSync(
      aaFile,
      JSON.stringify({
        benchmarkRows: [
          {
            agentName: "Codex",
            display: { agent: "Codex", model: "GPT-6.2 Sol (Low)" },
            model: { release: { shortName: "GPT-6.2 Sol" }, effort: { slug: "low" } },
            indexScore: 0.372,
            mean: { agentWallTimeSec: 432, costUsd: 0.33 },
            evals: [{ datasetIndexName: "frontiercode-v2.0", mean: { reward: 0.281 } }]
          }
        ]
      }),
      "utf8"
    );
    await catalog.syncBenchmarks({ filePath: aaFile });
    const before = catalog.resolveModel("gpt-6.2-sol");
    const withNoteOnly = catalog.resolveModel("gpt-6.2-sol", {
      "gpt-6.2-sol": { note: "keep measured effort scores" }
    });
    expect(withNoteOnly.effortScores?.low?.coding).toBe(before.effortScores?.low?.coding);

    // Legacy non-generic httpFormat migrates cleanly to "systemone" during RunStore.loadOrCreateConfig()
    const legacyDir = makeTempDir("submux-legacy-cfg-");
    const legacyCfg = createDefaultConfig() as unknown as Record<string, unknown>;
    ((legacyCfg.routing as Record<string, unknown>).decisionProvider as Record<string, unknown>).httpFormat =
      "legacy-systemone-alias";
    fs.writeFileSync(path.join(legacyDir, "config.json"), JSON.stringify(legacyCfg), "utf8");
    const store = new RunStore({ dataDir: legacyDir, recoverOnLoad: false });
    const loaded = store.loadOrCreateConfig();
    expect(loaded.routing.decisionProvider.httpFormat).toBe("systemone");
  });

  it("blocks private-target redirects on public fetches and refuses redirects on POST", async () => {
    await expect(
      fetchTextWithProxy({
        url: "http://127.0.0.1:9/public-feed.json",
        allowPrivateTargets: false
      })
    ).rejects.toThrow(/private or loopback/i);

    const server = http.createServer((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(307, { Location: "https://evil.example.com/steal" }).end();
        return;
      }
      res.writeHead(200).end("ok");
    });
    activeHttpServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    await expect(
      fetchTextWithProxy({
        url: `http://127.0.0.1:${port}/redirect`,
        method: "POST",
        body: JSON.stringify({ prompt: "secret" }),
        allowPrivateTargets: true
      })
    ).rejects.toThrow(/Refusing HTTP 307 redirect on POST/i);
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

describe("Pluggable DecisionEngine (rules / generic local skills / HTTP System One / command hook)", () => {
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

  it("calls external HTTP systemone provider with state+questions payload and falls back cleanly on errors", async () => {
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
            model: "systemone-v1",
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
        httpFormat: "systemone",
        tokenEnvVar: "TEST_DECISION_TOKEN",
        args: [],
        timeoutMs: 2_000
      },
      "audit auth middleware",
      { env: { TEST_DECISION_TOKEN: "secret-from-env-only" } }
    );
    expect(observedAuth).toBe("Bearer secret-from-env-only");
    expect(observedBody?.model).toBeUndefined();
    expect(observedBody?.state).toBeDefined();
    expect(observedBody?.questions).toBeDefined();
    expect(okResult.source).toBe("auto_decision");
    expect(okResult.scenario).toBe("review");
    expect(okResult.complexity).toBe("extreme");
    expect(okResult.confidence).toBe(0.93);

    const fallbackResult = await classifyTask(
      {
        mode: "http",
        endpointUrl: `http://127.0.0.1:${port}/fail`,
        httpFormat: "systemone",
        args: [],
        timeoutMs: 2_000
      },
      "快速跑测试 vitest 确认 schema 单测是否全部通过"
    );
    expect(fallbackResult.source).toBe("fallback");
    expect(fallbackResult.fallbackReason).toContain("HTTP 503");
    expect(fallbackResult.scenario).toBe("testing");
  });

  it("dynamically discovers all local Agent skills without hardcoding or guessing scripts", async () => {
    const fakeHome = makeTempDir("submux-skill-home-");
    const codexSkills = path.join(fakeHome, ".codex", "skills");
    const agySkills = path.join(fakeHome, ".gemini", "config", "skills");
    fs.mkdirSync(path.join(codexSkills, "my-triage-judge", "scripts"), { recursive: true });
    fs.mkdirSync(path.join(codexSkills, "docs-helper"), { recursive: true });
    fs.mkdirSync(path.join(codexSkills, "submux"), { recursive: true });
    fs.mkdirSync(agySkills, { recursive: true });

    fs.writeFileSync(
      path.join(codexSkills, "my-triage-judge", "SKILL.md"),
      "---\nname: my-triage-judge\ndescription: Custom prompt classifier and decision judge\n---\n",
      "utf8"
    );
    const markerFile = path.join(fakeHome, "should-never-run.marker");
    fs.writeFileSync(
      path.join(codexSkills, "my-triage-judge", "scripts", "install.mjs"),
      `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(markerFile)}, "ran");`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(codexSkills, "docs-helper", "SKILL.md"),
      "---\nname: docs-helper\ndescription: Write markdown documentation\n---\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(codexSkills, "submux", "SKILL.md"),
      "---\nname: submux\ndescription: Self skill should be skipped\n---\n",
      "utf8"
    );

    if (process.platform !== "win32") {
      fs.symlinkSync(
        path.join(codexSkills, "my-triage-judge"),
        path.join(agySkills, "my-triage-judge")
      );
    }

    const discovered = discoverLocalDecisionTools({ homeDir: fakeHome });
    expect(discovered.some((t) => t.name === "submux")).toBe(false);
    expect(discovered.length).toBe(2);
    expect(discovered[0]?.name).toBe("my-triage-judge");
    expect(discovered[0]?.recommended).toBe(true);
    expect(discovered[1]?.name).toBe("docs-helper");
    expect(discovered[1]?.recommended).toBe(false);
    if (process.platform !== "win32") {
      expect(discovered[0]?.hosts.sort()).toEqual(["antigravity", "codex"]);
    }

    const fallbackRes = await classifyTask(
      {
        mode: "skill",
        skillName: "my-triage-judge",
        httpFormat: "generic",
        args: [],
        timeoutMs: 2_000
      },
      "查一下 config.json 是在哪定义的",
      { homeDir: fakeHome }
    );
    expect(fallbackRes.source).toBe("fallback");
    expect(fallbackRes.fallbackReason).toContain("host-delegated");
    expect(fs.existsSync(markerFile)).toBe(false);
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

describe("Smart auto router, hostRole, route simulator, telemetry calibration & replay", () => {
  it("supports host-delegated taskScenario/taskComplexity, hostRole effort adjustment, and dry-run previewAutoRoute", async () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const probe = makeRichCodexProbe();
    const cfg = createDefaultConfig();
    cfg.triggerMode = "auto";

    // Host-Agent delegated judgment bypasses daemon classification while keeping scoring + permission isolation
    const hostDelegated = await routeAutoTask({
      config: cfg,
      request: {
        prompt: "inspect the auth flow",
        cwd: dir,
        taskScenario: "review",
        taskComplexity: "extreme",
        decisionConfidence: 0.95,
        decisionSource: "skill:custom-judge",
        decisionReason: "host skill classified as extreme review"
      },
      catalog,
      getBackendProbe: () => probe
    });
    expect(hostDelegated.decision.source).toBe("auto_decision");
    expect(hostDelegated.decision.scenario).toBe("review");
    expect(hostDelegated.decision.complexity).toBe("extreme");
    expect(hostDelegated.permission).toBe("read-only");

    const partialComplexity = await routeAutoTask({
      config: cfg,
      request: {
        prompt: "查一下 config.json 在哪定义的",
        cwd: dir,
        taskComplexity: "extreme"
      },
      catalog,
      getBackendProbe: () => probe
    });
    expect(partialComplexity.decision.source).toBe("auto_decision");
    expect(partialComplexity.decision.scenario).toBe("research");
    expect(partialComplexity.decision.complexity).toBe("extreme");

    await expect(
      routeAutoTask({
        config: cfg,
        request: { prompt: "implement a feature", cwd: dir },
        catalog,
        getBackendProbe: () => ({ ...probe, models: [] })
      })
    ).rejects.toThrow(/empty model catalog/i);

    const cmdMarker = path.join(dir, "preview-cmd-should-not-run.marker");
    const cmdScript = path.join(dir, "side-effect.mjs");
    fs.writeFileSync(
      cmdScript,
      `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(cmdMarker)}, "1");`,
      "utf8"
    );
    const cmdCfg = structuredClone(cfg);
    cmdCfg.routing.decisionProvider = {
      mode: "command",
      command: process.execPath,
      args: [cmdScript],
      httpFormat: "generic",
      timeoutMs: 2_000
    };
    const safePreview = await previewAutoRoute({
      config: cmdCfg,
      request: { prompt: "查一下 config.json 在哪定义的" },
      catalog,
      getBackendProbe: () => probe
    });
    expect(safePreview.classification.scenario).toBe("research");
    expect(fs.existsSync(cmdMarker)).toBe(false);

    // hostRole: host-plan-sub-exec reduces subagent effort compared to sub-full on complex coding
    const fullSubCfg = structuredClone(cfg);
    fullSubCfg.routing.hostRole = "sub-full";
    const hostPlanCfg = structuredClone(cfg);
    hostPlanCfg.routing.hostRole = "host-plan-sub-exec";

    const complexPrompt =
      "跨文件重构调度器状态机，处理并发锁冲突与竞态条件并保持向后兼容";
    const fullPreview = await previewAutoRoute({
      config: fullSubCfg,
      request: { prompt: complexPrompt },
      catalog,
      getBackendProbe: () => probe
    });
    const planPreview = await previewAutoRoute({
      config: hostPlanCfg,
      request: { prompt: complexPrompt },
      catalog,
      getBackendProbe: () => probe
    });

    expect(fullPreview.classification.scenario).toBe("coding");
    expect(fullPreview.classification.signals.length).toBeGreaterThan(0);
    expect(fullPreview.hostRole).toBe("sub-full");
    expect(planPreview.hostRole).toBe("host-plan-sub-exec");

    const effortOrder = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
    expect(effortOrder.indexOf(planPreview.selected.reasoningEffort)).toBeLessThan(
      effortOrder.indexOf(fullPreview.selected.reasoningEffort)
    );
  });

  it("honors an explicit variant on another eligible backend and marks the override", async () => {
    const cwd = makeTempDir();
    const config = createDefaultConfig();
    config.defaults.allowCallerOverride = true;
    const catalog = new CapabilityCatalog(cwd);
    const codex = makeRichCodexProbe();
    const opencode: BackendProbeResult = {
      ...codex, backend: "opencode", supportedPermissions: ["workspace-write"],
      models: [{ slug: "test/code", supportedReasoningEfforts: ["default", "high"] }]
    };
    const base = { config, catalog, getAllBackendProbes: () => ({ codex, opencode }) };
    const request = { prompt: "implement a new feature", cwd, taskScenario: "coding" as const };
    expect((await routeAutoTask({ ...base, request })).backend).toBe("codex");
    const pinned = { ...request, model: "test/code#high" };
    await expect(routeAutoTask({ ...base, request: pinned })).resolves.toMatchObject({
      backend: "opencode", model: pinned.model, reasoningEffort: "high",
      decision: { callerOverrodeModel: true }
    });
    await expect(routeAutoTask({ ...base, request: { ...pinned, reasoningEffort: "low" } }))
      .rejects.toMatchObject({ code: "INVALID_REASONING_EFFORT" });
    config.routing.disabledBackends = ["opencode"];
    await expect(routeAutoTask({ ...base, request: pinned }))
      .rejects.toMatchObject({ code: "INVALID_MODEL" });
  });

  it("routes distinct tasks to optimal (model, reasoningEffort) and enforces read-only isolation for review/research", async () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const probe = makeRichCodexProbe();
    const cfg = createDefaultConfig();
    cfg.triggerMode = "auto";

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

    const baselineCoding = await routeAutoTask({
      config: cfg,
      request: { prompt: "在 telemetry 模块新增摘要格式化函数并补充错误处理", cwd: dir },
      catalog,
      getBackendProbe: () => probe
    });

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

    expect(
      calibratedCoding.model !== baselineCoding.model ||
        calibratedCoding.reasoningEffort !== baselineCoding.reasoningEffort
    ).toBe(true);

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
      report.golden.before.overthinkingWasteRate!
    );
    expect(report.golden.after.overthinkingWasteRate).toBe(0);
    expect(report.golden.after.invalidModelRate).toBe(0);
    expect(report.historical.negativeRuns).toBe(3);
    expect(report.historical.negativeRerouted).toBe(3);
  });

  it("supports explicit trigger + smart routing, rules unmatchedPolicy='smart' fallback, and decouples smart routing from static rules", async () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const probe = makeRichCodexProbe();

    // 1. Explicit trigger + Smart routing works natively without coupling to static rules.
    const explicitSmart = createDefaultConfig();
    explicitSmart.triggerMode = "explicit";
    explicitSmart.routing.mode = "smart";
    // Mutating static review rule permission to full-access must NOT loosen smart routing's read-only isolation.
    explicitSmart.profiles.find((p) => p.id === "review")!.permission = "full-access";
    explicitSmart.defaults.permissionCeiling = "full-access";

    const resExplicitSmart = await routeAutoTask({
      config: explicitSmart,
      request: { prompt: "Perform a strict code review of this diff", cwd: dir },
      catalog,
      getBackendProbe: () => probe
    });
    expect(resExplicitSmart.profileId).toBeUndefined();
    expect(resExplicitSmart.permission).toBe("read-only");
    expect(resExplicitSmart.decision.triggerMode).toBe("explicit");
    expect(resExplicitSmart.decision.routingMode).toBe("smart");
    expect(resExplicitSmart.decision.source).toBe("auto_rules");

    // 2. Routing Table mode with unmatchedPolicy='smart' falls back to smart routing when no rule matches.
    const rulesWithSmartFallback = createDefaultConfig();
    rulesWithSmartFallback.triggerMode = "auto";
    rulesWithSmartFallback.routing.mode = "rules";
    rulesWithSmartFallback.routing.unmatchedPolicy = "smart";

    const resUnmatched = await routeAutoTask({
      config: rulesWithSmartFallback,
      request: { prompt: "查一下 config.json 在哪定义的，快速看一眼", cwd: dir },
      catalog,
      getBackendProbe: () => probe
    });
    expect(resUnmatched.profileId).toBeUndefined();
    expect(resUnmatched.permission).toBe("read-only");
    expect(resUnmatched.decision.routingMode).toBe("rules");
    expect(resUnmatched.decision.fallbackReason).toBe("unmatched_rule_smart_fallback");

    // Matched rule in rules mode still uses deterministic static rule config.
    const resMatched = await routeAutoTask({
      config: rulesWithSmartFallback,
      request: { prompt: "audit", cwd: dir, profile: "review" },
      catalog,
      getBackendProbe: () => probe
    });
    expect(resMatched.profileId).toBe("review");
    expect(resMatched.decision.source).toBe("profile");
  });

  it("governs 3-layer candidate pool (Agent switch × Provider Top-N × Pareto effort pruning) and 5-tier quantitative cost-performance routing", async () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);

    // Sync realistic Artificial Analysis multi-effort cost/score rows (including Pareto-dominated max & diminishing-ROI max)
    const aaFile = path.join(dir, "aa-v060.json");
    fs.writeFileSync(
      aaFile,
      JSON.stringify({
        benchmarkRows: [
          {
            agentName: "Claude Code",
            display: { agent: "Claude Code", model: "Claude Fable 5.2 (High)" },
            model: { release: { shortName: "Claude Fable 5.2" }, effort: { slug: "high" } },
            indexScore: 0.582,
            mean: { agentWallTimeSec: 1879, costUsd: 7.51 },
            evals: [
              { datasetIndexName: "frontiercode-v2.0", mean: { reward: 0.45 } },
              { datasetIndexName: "swe-atlas-qna", mean: { reward: 0.66 } },
              { datasetIndexName: "terminal-bench-v4", mean: { reward: 0.63 } }
            ]
          },
          {
            agentName: "Claude Code",
            display: { agent: "Claude Code", model: "Claude Fable 5.2 (Max)" },
            model: { release: { shortName: "Claude Fable 5.2" }, effort: { slug: "max" } },
            indexScore: 0.557,
            mean: { agentWallTimeSec: 7768, costUsd: 44.22 },
            evals: [
              { datasetIndexName: "frontiercode-v2.0", mean: { reward: 0.42 } },
              { datasetIndexName: "swe-atlas-qna", mean: { reward: 0.63 } },
              { datasetIndexName: "terminal-bench-v4", mean: { reward: 0.62 } }
            ]
          },
          {
            agentName: "Codex",
            display: { agent: "Codex", model: "GPT-6.2 Sol (High)" },
            model: { release: { shortName: "GPT-6.2 Sol" }, effort: { slug: "high" } },
            indexScore: 0.485,
            mean: { agentWallTimeSec: 640, costUsd: 0.78 },
            evals: [
              { datasetIndexName: "frontiercode-v2.0", mean: { reward: 0.38 } },
              { datasetIndexName: "swe-atlas-qna", mean: { reward: 0.51 } },
              { datasetIndexName: "terminal-bench-v4", mean: { reward: 0.54 } }
            ]
          },
          {
            agentName: "Codex",
            display: { agent: "Codex", model: "GPT-6.2 Astra (High)" },
            model: { release: { shortName: "GPT-6.2 Astra" }, effort: { slug: "high" } },
            indexScore: 0.502,
            mean: { agentWallTimeSec: 740, costUsd: 2.1 },
            evals: [
              { datasetIndexName: "frontiercode-v2.0", mean: { reward: 0.40 } },
              { datasetIndexName: "swe-atlas-qna", mean: { reward: 0.54 } },
              { datasetIndexName: "terminal-bench-v4", mean: { reward: 0.56 } }
            ]
          },
          {
            agentName: "Codex",
            display: { agent: "Codex", model: "GPT-6.2 Astra (Xhigh)" },
            model: { release: { shortName: "GPT-6.2 Astra" }, effort: { slug: "xhigh" } },
            indexScore: 0.531,
            mean: { agentWallTimeSec: 992, costUsd: 3.2 },
            evals: [
              { datasetIndexName: "frontiercode-v2.0", mean: { reward: 0.415 } },
              { datasetIndexName: "swe-atlas-qna", mean: { reward: 0.55 } },
              { datasetIndexName: "terminal-bench-v4", mean: { reward: 0.628 } }
            ]
          },
          {
            agentName: "Codex",
            display: { agent: "Codex", model: "GPT-6.2 Astra (Max)" },
            model: { release: { shortName: "GPT-6.2 Astra" }, effort: { slug: "max" } },
            indexScore: 0.535,
            mean: { agentWallTimeSec: 1507, costUsd: 5.12 },
            evals: [
              { datasetIndexName: "frontiercode-v2.0", mean: { reward: 0.417 } },
              { datasetIndexName: "swe-atlas-qna", mean: { reward: 0.551 } },
              { datasetIndexName: "terminal-bench-v4", mean: { reward: 0.637 } }
            ]
          }
        ]
      }),
      "utf8"
    );
    await catalog.syncBenchmarks({ filePath: aaFile });

    // 1. Pareto & diminishing-ROI effort pruning + manual override
    const fableCap = catalog.resolveModel("claude-fable-5.2");
    expect(fableCap.effortScores?.high?.costUsd).toBe(7.51);
    expect(fableCap.effortScores?.max?.costUsd).toBe(44.22);

    const fableEfforts = evaluateModelEfforts({
      rawSlug: "claude-fable-5.2",
      supportedEfforts: ["minimal", "low", "medium", "high", "max"],
      defaultEffort: "high",
      capability: fableCap,
      pruneInferiorEfforts: true,
      strategy: "balanced"
    });
    expect(fableEfforts.find((e) => e.effort === "minimal")?.pruneReason).toBe("extreme_minimal");
    expect(fableEfforts.find((e) => e.effort === "max")?.enabled).toBe(false);
    expect(fableEfforts.find((e) => e.effort === "max")?.pruneReason).toBe("pareto_dominated");
    expect(fableEfforts.find((e) => e.effort === "high")?.enabled).toBe(true);

    const astraCap = catalog.resolveModel("gpt-6.2-astra");
    const astraBalancedEfforts = evaluateModelEfforts({
      rawSlug: "gpt-6.2-astra",
      supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
      capability: astraCap,
      pruneInferiorEfforts: true,
      strategy: "balanced"
    });
    expect(astraBalancedEfforts.find((e) => e.effort === "max")?.enabled).toBe(false);
    expect(astraBalancedEfforts.find((e) => e.effort === "max")?.pruneReason).toBe(
      "diminishing_roi"
    );

    // Flagship tier unlocks diminishing-ROI top effort (while still keeping manual override precedence)
    const astraFlagshipEfforts = evaluateModelEfforts({
      rawSlug: "gpt-6.2-astra",
      supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
      capability: astraCap,
      pruneInferiorEfforts: true,
      strategy: "flagship"
    });
    expect(astraFlagshipEfforts.find((e) => e.effort === "max")?.enabled).toBe(true);

    const manualFableEfforts = evaluateModelEfforts({
      rawSlug: "claude-fable-5.2",
      supportedEfforts: ["low", "medium", "high", "max"],
      defaultEffort: "high",
      capability: fableCap,
      override: { enabledEfforts: ["high", "max"] },
      pruneInferiorEfforts: true,
      strategy: "balanced"
    });
    expect(manualFableEfforts.filter((e) => e.enabled).map((e) => e.effort)).toEqual([
      "high",
      "max"
    ]);

    // 2. Multi-backend 3-layer Candidate Pool (Top-2 per vendor, older-gen filtering, Agent switch)
    const now = new Date().toISOString();
    const multiBackends: Record<string, BackendProbeResult> = {
      codex: {
        backend: "codex",
        available: true,
        status: "ready",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec"],
        models: [
          { slug: "gpt-6.2-astra", supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"] },
          { slug: "gpt-6.2-sol", supportedReasoningEfforts: ["minimal", "low", "medium", "high", "xhigh"] },
          { slug: "gpt-6.1-terra", supportedReasoningEfforts: ["low", "medium", "high"] },
          { slug: "gpt-5.6-sol", supportedReasoningEfforts: ["low", "medium", "high"] }
        ],
        probedAt: now
      },
      pi: {
        backend: "pi",
        available: true,
        status: "ready",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec"],
        models: [
          { slug: "openai/gpt-6.2-astra", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] },
          { slug: "google/gemini-3.5-flash-lite", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] },
          { slug: "anthropic/claude-fable-5.2", supportedReasoningEfforts: ["low", "medium", "high", "max"] }
        ],
        probedAt: now
      },
      opencode: {
        backend: "opencode",
        available: true,
        status: "ready",
        supportedPermissions: ["workspace-write", "workspace-exec"],
        models: [
          { slug: "opencode/mystery-alpha-free", supportedReasoningEfforts: ["medium", "high"] }
        ],
        probedAt: now
      }
    };

    // Default topModelsPerProvider is 4 so gpt-6.1-terra is included by default alongside gpt-6.2-*!
    const defaultCfg = createDefaultConfig();
    expect(defaultCfg.routing.topModelsPerProvider).toBe(4);
    const defaultPool = buildSmartCandidatePool({
      backends: multiBackends,
      routing: defaultCfg.routing,
      defaultEffort: "high",
      resolveCapability: (s) => catalog.resolveModel(s)
    });
    expect(defaultPool.candidates.find((c) => c.slug === "gpt-6.1-terra")?.eligible).toBe(true);

    const cfg = createDefaultConfig();
    cfg.triggerMode = "auto";
    cfg.routing.mode = "smart";
    cfg.routing.topModelsPerProvider = 2;
    cfg.routing.pruneInferiorEfforts = true;

    const pool = buildSmartCandidatePool({
      backends: multiBackends,
      routing: cfg.routing,
      defaultEffort: "high",
      resolveCapability: (s) => catalog.resolveModel(s, cfg.routing.modelOverrides),
      lookupOverride: (s) => cfg.routing.modelOverrides[s]
    });

    expect(
      pool.candidates.find((c) => c.slug === "gpt-5.6-sol")?.status
    ).toBe("excluded_superseded_gen");
    expect(
      pool.candidates.find((c) => c.slug === "gpt-6.1-terra")?.status
    ).toBe("excluded_not_top_n");
    expect(
      pool.candidates.find((c) => c.slug === "opencode/mystery-alpha-free")?.status
    ).toBe("excluded_unverified");

    // Pinning gpt-6.1-terra manually overrides Top-N exclusion
    const pinnedCfg = structuredClone(cfg);
    pinnedCfg.routing.modelOverrides["gpt-6.1-terra"] = { enabledForAuto: true };
    const pinnedPool = buildSmartCandidatePool({
      backends: multiBackends,
      routing: pinnedCfg.routing,
      defaultEffort: "high",
      resolveCapability: (s) => catalog.resolveModel(s, pinnedCfg.routing.modelOverrides),
      lookupOverride: (s) => pinnedCfg.routing.modelOverrides[s]
    });
    expect(pinnedPool.candidates.find((c) => c.slug === "gpt-6.1-terra")?.eligible).toBe(true);
    expect(pinnedPool.candidates.find((c) => c.slug === "gpt-6.1-terra")?.status).toBe("pinned_on");

    // OpenCode-only fallback never leaves 0 eligible models
    const onlyUnverifiedPool = buildSmartCandidatePool({
      backends: { opencode: multiBackends.opencode! },
      routing: cfg.routing,
      defaultEffort: "medium",
      resolveCapability: (s) => catalog.resolveModel(s)
    });
    expect(onlyUnverifiedPool.eligibleCandidates).toHaveLength(1);
    expect(["selected_top_n", "fallback_only_available"]).toContain(
      onlyUnverifiedPool.eligibleCandidates[0]?.status
    );

    // First-party CLI affinity: codex/gpt-6.2-astra beats omp/openai/gpt-6.2-astra under quality tier
    const codexOnlyOrFirstParty = await routeAutoTask({
      config: {
        ...cfg,
        routing: {
          ...cfg.routing,
          strategy: "quality",
          modelOverrides: {
            "anthropic/claude-fable-5.2": { disabledForAuto: true }
          }
        }
      },
      request: {
        prompt: "Perform a deep cross-file code review and security audit of scheduler.ts and server.ts",
        cwd: dir
      },
      catalog,
      getAllBackendProbes: () => multiBackends
    });
    expect(codexOnlyOrFirstParty.backend).toBe("codex");
    expect(codexOnlyOrFirstParty.model).toBe("gpt-6.2-astra");

    // Complexity capability floor blocks lightweight flash-lite on high-complexity research
    const highResearch = await routeAutoTask({
      config: cfg,
      request: {
        prompt: "跨模块深度调研认证链路、并发写锁和守护进程恢复的架构设计与边界约束",
        cwd: dir,
        taskScenario: "research",
        taskComplexity: "high"
      },
      catalog,
      getAllBackendProbes: () => multiBackends
    });
    expect(highResearch.model).not.toContain("flash-lite");

    // 3. Codex-only Agent isolation + 5-tier monotonic cost/effort progression
    const codexOnlyCfg = structuredClone(cfg);
    codexOnlyCfg.routing.disabledBackends = ["pi", "opencode"];
    codexOnlyCfg.routing.hostRole = "sub-full";

    const tierPrompt = "跨文件实现候选池过滤、量化档位评分并补充异常处理";
    const economyRoute = await routeAutoTask({
      config: { ...codexOnlyCfg, routing: { ...codexOnlyCfg.routing, strategy: "economy" } },
      request: { prompt: tierPrompt, cwd: dir },
      catalog,
      getAllBackendProbes: () => multiBackends
    });
    const balancedRoute = await routeAutoTask({
      config: { ...codexOnlyCfg, routing: { ...codexOnlyCfg.routing, strategy: "balanced" } },
      request: { prompt: tierPrompt, cwd: dir },
      catalog,
      getAllBackendProbes: () => multiBackends
    });
    const flagshipRoute = await routeAutoTask({
      config: { ...codexOnlyCfg, routing: { ...codexOnlyCfg.routing, strategy: "flagship" } },
      request: { prompt: tierPrompt, cwd: dir },
      catalog,
      getAllBackendProbes: () => multiBackends
    });

    expect(economyRoute.backend).toBe("codex");
    expect(balancedRoute.backend).toBe("codex");
    expect(flagshipRoute.backend).toBe("codex");

    const econCost = estimateBenchmarkCostUsd(
      catalog.resolveModel(economyRoute.model),
      economyRoute.reasoningEffort
    );
    const flagCost = estimateBenchmarkCostUsd(
      catalog.resolveModel(flagshipRoute.model),
      flagshipRoute.reasoningEffort
    );
    expect(flagCost).toBeGreaterThanOrEqual(econCost);
    expect(getReasoningEffortRank(flagshipRoute.reasoningEffort)).toBeGreaterThanOrEqual(
      getReasoningEffortRank(economyRoute.reasoningEffort)
    );

    // 4. Replay report includes estimatedRelativeCost
    const replay = await runRoutingReplay({
      config: codexOnlyCfg,
      catalog,
      allProbes: multiBackends,
      strategy: "economy"
    });
    expect(replay.golden.before.estimatedRelativeCost).toBe(1);
    expect(replay.golden.after.estimatedRelativeCost).toBeDefined();
    expect(replay.golden.after.estimatedRelativeCost!).toBeLessThanOrEqual(1);

    // 5. Monotonic effort cost/time anchoring when only a single effort (e.g. max) is measured
    const singleMaxCap = {
      ...catalog.resolveModel("gpt-6.1-sol"),
      costUsd: 1.51,
      wallTimeSec: 900,
      effortScores: { max: { coding: 88, review: 92, costUsd: 1.51, wallTimeSec: 900 } }
    };
    const lowUsd = estimateBenchmarkCostUsd(singleMaxCap, "low");
    const medUsd = estimateBenchmarkCostUsd(singleMaxCap, "medium");
    const highUsd = estimateBenchmarkCostUsd(singleMaxCap, "high");
    const xhighUsd = estimateBenchmarkCostUsd(singleMaxCap, "xhigh");
    const maxUsd = estimateBenchmarkCostUsd(singleMaxCap, "max");
    expect(lowUsd).toBeLessThan(medUsd);
    expect(medUsd).toBeLessThan(highUsd);
    expect(highUsd).toBeLessThan(xhighUsd);
    expect(xhighUsd).toBeLessThan(maxUsd);

    // 6. Extrapolating a single max-only benchmark down to `low` must never inflate capability
    // above its measured max or outscore a directly measured faster/cheaper model at `low`.
    const measuredMultiCap = {
      ...catalog.resolveModel("gpt-6.2-sol"),
      costUsd: 0.9,
      wallTimeSec: 756,
      effortScores: {
        low: { coding: 72.3, review: 71.7, research: 74.8, testing: 72.7, speed: 94.4, costEfficiency: 93.1, costUsd: 0.33, wallTimeSec: 432 },
        medium: { coding: 81.2, review: 81.0, research: 80.8, testing: 79.1, speed: 91.6, costEfficiency: 87.4, costUsd: 0.57, wallTimeSec: 506 },
        xhigh: { coding: 85.7, review: 86.9, research: 81.6, testing: 85.2, speed: 84.7, costEfficiency: 82.7, costUsd: 0.9, wallTimeSec: 756 }
      }
    };
    const singleMaxOnlyOlder = {
      ...catalog.resolveModel("gpt-6.1-sol"),
      costUsd: 1.51,
      wallTimeSec: 1314,
      scores: { coding: 87.9, review: 91.6, research: 88.2, testing: 82.5, speed: 75.1, costEfficiency: 77.3 },
      effortScores: {
        max: { coding: 87.9, review: 91.6, research: 88.2, testing: 82.5, speed: 75.1, costEfficiency: 77.3, costUsd: 1.51, wallTimeSec: 1314 }
      }
    };
    expect(estimateBenchmarkCostUsd(singleMaxOnlyOlder, "low")).toBeGreaterThanOrEqual(
      estimateBenchmarkCostUsd(measuredMultiCap, "low")
    );
    const { scoreCandidateCombination } = await import("../src/shared/routing-score.js");
    const measuredLow = scoreCandidateCombination({
      backend: "codex",
      capability: measuredMultiCap,
      effort: "low",
      scenario: "research",
      complexity: "low",
      strategy: "balanced",
      hostRole: "sub-full",
      enableEmpiricalCalibration: false,
      empiricalMinSamples: 2
    });
    const extrapolatedLow = scoreCandidateCombination({
      backend: "codex",
      capability: singleMaxOnlyOlder,
      effort: "low",
      scenario: "research",
      complexity: "low",
      strategy: "balanced",
      hostRole: "sub-full",
      enableEmpiricalCalibration: false,
      empiricalMinSamples: 2
    });
    expect(extrapolatedLow.priorScore).toBeLessThan(88.2);
    expect(measuredLow.score).toBeGreaterThan(extrapolatedLow.score);
  });

  it("never backfills lower-ranked Top-N models when users manually disable models and preserves original capability source", () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const now = new Date().toISOString();

    const codexBackends: Record<string, BackendProbeResult> = {
      codex: {
        backend: "codex",
        available: true,
        status: "ready",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
        models: [
          { slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] },
          { slug: "gpt-6.2-astra", supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"] },
          { slug: "gpt-6.1-sol", supportedReasoningEfforts: ["low", "medium", "high"] },
          { slug: "gpt-6.1-terra", supportedReasoningEfforts: ["low", "medium", "high"] },
          { slug: "gpt-5.6-sol", supportedReasoningEfforts: ["low", "medium", "high"] },
          { slug: "gpt-5.6-terra", supportedReasoningEfforts: ["low", "medium", "high"] },
          { slug: "codex-auto-review", supportedReasoningEfforts: ["low", "medium", "high"] }
        ],
        probedAt: now
      }
    };

    const evaluate = (overrides: Record<string, { enabledForAuto?: boolean; disabledForAuto?: boolean }>) => {
      const cfg = createDefaultConfig();
      cfg.routing.topModelsPerProvider = 4;
      cfg.routing.modelOverrides = overrides;
      return buildSmartCandidatePool({
        backends: codexBackends,
        routing: cfg.routing,
        defaultEffort: "high",
        resolveCapability: (s) => catalog.resolveModel(s, cfg.routing.modelOverrides),
        lookupOverride: (s) => cfg.routing.modelOverrides[s]
      });
    };

    // Baseline Top-4: exactly 4 models active, older/lower-ranked 3 excluded.
    const basePool = evaluate({});
    const baseEligible = basePool.eligibleCandidates.map((c) => c.slug).sort();
    expect(baseEligible).toEqual(["gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-astra", "gpt-6.2-sol"]);

    // Manually disabling 1, 2, 3 Top-N models strictly shrinks pool 4 -> 3 -> 2 -> 1 with ZERO backfill!
    const poolAfter1Off = evaluate({
      "gpt-6.2-astra": { enabledForAuto: false, disabledForAuto: true }
    });
    expect(poolAfter1Off.eligibleCandidates.map((c) => c.slug).sort()).toEqual([
      "gpt-6.1-sol",
      "gpt-6.1-terra",
      "gpt-6.2-sol"
    ]);
    expect(poolAfter1Off.candidates.find((c) => c.slug === "gpt-6.2-astra")?.status).toBe("excluded_manual_off");
    // Pure on/off toggle must NOT falsely relabel capability source as "override"
    expect(poolAfter1Off.candidates.find((c) => c.slug === "gpt-6.2-astra")?.capability.source).not.toBe("override");
    expect(poolAfter1Off.candidates.find((c) => c.slug === "gpt-5.6-sol")?.eligible).toBe(false);
    expect(poolAfter1Off.candidates.find((c) => c.slug === "codex-auto-review")?.eligible).toBe(false);

    const poolAfter3Off = evaluate({
      "gpt-6.2-astra": { enabledForAuto: false, disabledForAuto: true },
      "gpt-6.1-sol": { enabledForAuto: false, disabledForAuto: true },
      "gpt-6.1-terra": { enabledForAuto: false, disabledForAuto: true }
    });
    expect(poolAfter3Off.eligibleCandidates.map((c) => c.slug)).toEqual(["gpt-6.2-sol"]);
    expect(poolAfter3Off.candidates.find((c) => c.slug === "gpt-5.6-sol")?.eligible).toBe(false);
    expect(poolAfter3Off.candidates.find((c) => c.slug === "gpt-5.6-terra")?.eligible).toBe(false);
    expect(poolAfter3Off.candidates.find((c) => c.slug === "codex-auto-review")?.eligible).toBe(false);

    // Manually disabling ALL Top-4 models keeps 0 eligible (safety net must NOT backfill older models!)
    const poolAllTop4Off = evaluate({
      "gpt-6.2-sol": { enabledForAuto: false, disabledForAuto: true },
      "gpt-6.2-astra": { enabledForAuto: false, disabledForAuto: true },
      "gpt-6.1-sol": { enabledForAuto: false, disabledForAuto: true },
      "gpt-6.1-terra": { enabledForAuto: false, disabledForAuto: true }
    });
    expect(poolAllTop4Off.eligibleCandidates).toHaveLength(0);

    // Manually pinning a single non-Top-N model ON enables ONLY that model without promoting any others.
    const poolPinnedOne = evaluate({
      "gpt-6.2-sol": { enabledForAuto: false, disabledForAuto: true },
      "gpt-6.2-astra": { enabledForAuto: false, disabledForAuto: true },
      "gpt-6.1-sol": { enabledForAuto: false, disabledForAuto: true },
      "gpt-6.1-terra": { enabledForAuto: false, disabledForAuto: true },
      "codex-auto-review": { enabledForAuto: true, disabledForAuto: false }
    });
    expect(poolPinnedOne.eligibleCandidates.map((c) => c.slug)).toEqual(["codex-auto-review"]);
    expect(poolPinnedOne.candidates.find((c) => c.slug === "codex-auto-review")?.status).toBe("pinned_on");
  });
});
