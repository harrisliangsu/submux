import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ClaudeCliAdapter,
  GeminiCliAdapter,
  QoderCliAdapter,
  QwenCliAdapter,
  parseClaudeStyleStreamJsonLine,
  parseQoderListModelsOutput
} from "../src/adapters/claude-family.js";
import { KimiCliAdapter, parseKimiJsonLine, parseKimiProviderListJson } from "../src/adapters/kimi-cli.js";
import {
  OpenCodeCliAdapter,
  parseOpenCodeAuthList,
  parseOpenCodeJsonLine,
  parseOpenCodeModelsOutput
} from "../src/adapters/opencode-cli.js";
import {
  OmpCliAdapter,
  PiCliAdapter,
  parseOmpModelsJson,
  parsePiFamilyJsonLine,
  parsePiListModelsOutput
} from "../src/adapters/pi-family.js";
import { createDefaultAdapterRegistry } from "../src/adapters/registry.js";
import { routeAutoTask } from "../src/daemon/auto-router.js";
import {
  CapabilityCatalog,
  inferModelCapabilityFromFamily,
  stripProviderPrefix
} from "../src/daemon/capability-catalog.js";
import { createDefaultConfig } from "../src/shared/schema.js";
import type { BackendProbeResult } from "../src/shared/types.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeCliScript(dir: string, name: string, jsBody: string): string {
  const isWin = process.platform === "win32";
  const jsPath = path.join(dir, `${name}.mjs`);
  fs.writeFileSync(jsPath, jsBody, "utf8");
  if (isWin) {
    const cmdPath = path.join(dir, `${name}.cmd`);
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, "utf8");
    return cmdPath;
  }
  const shPath = path.join(dir, name);
  fs.writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`, {
    mode: 0o755
  });
  return shPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Multi-Agent Adapter Registry & Parsers", () => {
  it("registers all 9 Agent CLI adapters in canonical order", () => {
    const registry = createDefaultAdapterRegistry();
    expect(registry.listIds()).toEqual([
      "codex",
      "claude",
      "pi",
      "omp",
      "opencode",
      "gemini",
      "kimi",
      "qwen",
      "qoder"
    ]);
  });

  it("parses Pi & OMP model catalogs and NDJSON streaming events accurately", () => {
    const piRows = parsePiListModelsOutput(`
provider         model                      context  max-out  thinking  images
google-ai-ultra  gemini-4-neon              1.0M     65.5K    yes       yes
openai-codex     gpt-6.2-astra              272K     128K     yes       no
`);
    expect(piRows).toHaveLength(2);
    expect(piRows[0]).toMatchObject({
      provider: "google-ai-ultra",
      model: "gemini-4-neon",
      slug: "google-ai-ultra/gemini-4-neon",
      thinking: true
    });

    const ompParsed = parseOmpModelsJson(
      JSON.stringify({
        models: [
          {
            provider: "google-ai-ultra",
            kind: "chat",
            id: "gemini-4-neon",
            selector: "google-ai-ultra/gemini-4-neon",
            name: "Gemini 4 Neon",
            thinking: ["low", "medium", "high", "xhigh"]
          },
          {
            provider: "google-ai-ultra",
            kind: "embedding",
            id: "embed-1"
          }
        ]
      })
    );
    expect(ompParsed.providers).toEqual(["google-ai-ultra"]);
    expect(ompParsed.models).toHaveLength(1);
    expect(ompParsed.models[0]?.supportedReasoningEfforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh"
    ]);

    const sessEv = parsePiFamilyJsonLine(
      JSON.stringify({ type: "session", id: "sess-pi-123" })
    );
    expect(sessEv?.threadId).toBe("sess-pi-123");

    const endEv = parsePiFamilyJsonLine(
      JSON.stringify({
        type: "agent_end",
        messages: [
          {
            role: "assistant",
            content: [{ type: "text", text: "DONE" }],
            usage: { input: 100, output: 12, cacheRead: 20, totalTokens: 112 },
            stopReason: "stop"
          }
        ]
      })
    );
    expect(endEv?.agentMessageText).toBe("DONE");
    expect(endEv?.usage).toEqual({
      inputTokens: 100,
      outputTokens: 12,
      cachedInputTokens: 20,
      totalTokens: 112
    });
  });

  it("parses OpenCode models (filtering opaque mode-* aliases, preserving free models) & JSON stream", () => {
    const parsed = parseOpenCodeModelsOutput(`
mode-6b51c5e2eee3482b95357e47b3509642/mode-6b51c5e2eee3482b95357e47b3509642
opencode/deepseek-v4.1-flash-free
anthropic/claude-sonnet-4-6
`);
    expect(parsed.models.map((m) => m.slug)).toEqual([
      "opencode/deepseek-v4.1-flash-free",
      "anthropic/claude-sonnet-4-6"
    ]);
    expect(parsed.hasFreeModels).toBe(true);
    expect(parsed.providers).toEqual(["anthropic"]);

    expect(parseOpenCodeAuthList("OpenAI   OPENAI_API_KEY   environment\n")).toEqual(["OpenAI"]);

    const textEv = parseOpenCodeJsonLine(
      JSON.stringify({
        type: "text",
        sessionID: "ses_abc",
        part: { type: "text", text: "OK" }
      })
    );
    expect(textEv?.threadId).toBe("ses_abc");
    expect(textEv?.textChunk).toBe("OK");

    const finEv = parseOpenCodeJsonLine(
      JSON.stringify({
        type: "step_finish",
        sessionID: "ses_abc",
        part: { tokens: { input: 500, output: 10, cache: { read: 100 } } }
      })
    );
    expect(finEv?.usage).toEqual({
      inputTokens: 500,
      outputTokens: 10,
      cachedInputTokens: 100,
      totalTokens: 510
    });
  });

  it("parses Kimi, Qoder, and Claude-style stream-json outputs cleanly", () => {
    const kimi = parseKimiProviderListJson(
      JSON.stringify({
        providers: { "managed:kimi-code": {}, DeepSeek: {} },
        models: { "kimi-code/k3.1-pro": { model: "k3.1-pro" } }
      })
    );
    expect(kimi.providers).toEqual(["kimi-code", "DeepSeek"]);
    expect(kimi.models[0]?.slug).toBe("kimi-code/k3.1-pro");

    const kimiEv = parseKimiJsonLine(
      JSON.stringify({ role: "meta", type: "session.resume_hint", session_id: "session_99" })
    );
    expect(kimiEv?.threadId).toBe("session_99");

    const qoderModels = parseQoderListModelsOutput("MODEL\n旗舰（Ultra）\nDeepSeek-V4-Pro\nQwen4-Max\n");
    expect(qoderModels.map((m) => m.slug)).toEqual(["DeepSeek-V4-Pro", "Qwen4-Max"]);

    const claudeRes = parseClaudeStyleStreamJsonLine(
      JSON.stringify({
        type: "result",
        session_id: "c_123",
        is_error: false,
        result: "ALL GOOD",
        usage: { input_tokens: 200, output_tokens: 15, cache_read_input_tokens: 50 }
      })
    );
    expect(claudeRes?.threadId).toBe("c_123");
    expect(claudeRes?.resultText).toBe("ALL GOOD");
    expect(claudeRes?.usage?.cachedInputTokens).toBe(50);
  });

  it("detects unauthenticated Pi / OMP / OpenCode / Qwen / Claude / Gemini CLIs truthfully", async () => {
    const dir = makeTempDir("submux-unauth-");

    // 1. Pi installed, but `pi auth check` reports not_ready
    const fakePi = makeFakeCliScript(
      dir,
      "fake-pi",
      `
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("1.9.0"); process.exit(0); }
if (args[0] === "--list-models") {
  console.log("provider model context max-out thinking images");
  console.log("anthropic claude-sonnet-4-6 200K 64K yes yes");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "check") {
  console.log(JSON.stringify({ status: "not_ready", reason: "credentials_not_configured" }));
  process.exit(0);
}
`
    );
    const piProbe = await new PiCliAdapter({
      binaryPath: fakePi,
      enableLoginShellFallback: false
    }).probe({ force: true });
    expect(piProbe.available).toBe(false);
    expect(piProbe.status).toBe("unauthenticated");
    expect(piProbe.models).toEqual([]);

    // 2. OMP installed, returns empty models: []
    const fakeOmp = makeFakeCliScript(
      dir,
      "fake-omp",
      `
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("omp/19.4.10"); process.exit(0); }
if (args[0] === "models") { console.log(JSON.stringify({ models: [] })); process.exit(0); }
`
    );
    const ompProbe = await new OmpCliAdapter({
      binaryPath: fakeOmp,
      enableLoginShellFallback: false
    }).probe({ force: true });
    expect(ompProbe.available).toBe(false);
    expect(ompProbe.status).toBe("unauthenticated");

    // 3. OpenCode installed with free models ONLY -> ready per confirmed user policy!
    const fakeOpenCodeFree = makeFakeCliScript(
      dir,
      "fake-opencode-free",
      `
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("opencode v2.4.1"); process.exit(0); }
if (args[0] === "auth") { console.log("No credentials configured"); process.exit(0); }
if (args[0] === "models") { console.log("opencode/deepseek-v4.1-flash-free"); process.exit(0); }
`
    );
    const ocFreeProbe = await new OpenCodeCliAdapter({
      binaryPath: fakeOpenCodeFree,
      enableLoginShellFallback: false
    }).probe({ force: true });
    expect(ocFreeProbe.available).toBe(true);
    expect(ocFreeProbe.status).toBe("ready");
    expect(ocFreeProbe.configuredProviders).toContain("opencode (free)");

    // 4. Qwen installed with oauth_creds.json BUT missing selectedAuthType in settings.json -> unauthenticated!
    const fakeHome = makeTempDir("submux-qwen-home-");
    fs.mkdirSync(path.join(fakeHome, ".qwen"), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, ".qwen", "oauth_creds.json"), '{"token":"x"}', "utf8");
    const fakeQwen = makeFakeCliScript(
      dir,
      "fake-qwen",
      `if (process.argv[2] === "--version") { console.log("0.20.0"); process.exit(0); }`
    );
    const qwenProbe = await new QwenCliAdapter({
      binaryPath: fakeQwen,
      homeDir: fakeHome,
      env: { HOME: fakeHome, PATH: process.env.PATH },
      enableLoginShellFallback: false
    }).probe({ force: true });
    expect(qwenProbe.available).toBe(false);
    expect(qwenProbe.status).toBe("unauthenticated");

    // 5. Claude installed & crashes on --version -> status: "error"
    const fakeClaudeCrash = makeFakeCliScript(
      dir,
      "fake-claude-crash",
      `console.error("codesign failure"); process.exit(137);`
    );
    const claudeProbe = await new ClaudeCliAdapter({
      binaryPath: fakeClaudeCrash,
      homeDir: fakeHome,
      env: { HOME: fakeHome },
      enableLoginShellFallback: false
    }).probe({ force: true });
    expect(claudeProbe.available).toBe(false);
    expect(claudeProbe.status).toBe("error");

    // 6. Gemini missing -> not_installed
    const geminiProbe = await new GeminiCliAdapter({
      binaryPath: path.join(dir, "definitely-does-not-exist"),
      enableLoginShellFallback: false
    }).probe({ force: true });
    expect(geminiProbe.available).toBe(false);
    expect(geminiProbe.status).toBe("not_installed");

    // 7. Kimi with 0 providers -> unauthenticated
    const fakeKimiEmpty = makeFakeCliScript(
      dir,
      "fake-kimi-empty",
      `
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("2.8.0"); process.exit(0); }
if (args[0] === "provider") { console.log(JSON.stringify({ providers: {}, models: {} })); process.exit(0); }
`
    );
    const kimiProbe = await new KimiCliAdapter({
      binaryPath: fakeKimiEmpty,
      enableLoginShellFallback: false
    }).probe({ force: true });
    expect(kimiProbe.available).toBe(false);
    expect(kimiProbe.status).toBe("unauthenticated");

    // 8. Qoder returning auth error -> unauthenticated
    const fakeQoderUnauth = makeFakeCliScript(
      dir,
      "fake-qoder-unauth",
      `
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("1.1.99"); process.exit(0); }
if (args[0] === "--list-models") { console.log("Please login first"); process.exit(1); }
`
    );
    const qoderProbe = await new QoderCliAdapter({
      binaryPath: fakeQoderUnauth,
      enableLoginShellFallback: false
    }).probe({ force: true });
    expect(qoderProbe.available).toBe(false);
    expect(qoderProbe.status).toBe("unauthenticated");
  });
});

describe("Multi-Agent Capability Normalization & AutoRouter", () => {
  it("normalizes provider-prefixed model slugs without misclassifying provider names", () => {
    expect(stripProviderPrefix("google-ai-ultra/gemini-3.5-flash-lite")).toBe(
      "gemini-3.5-flash-lite"
    );
    // `ultra` in `google-ai-ultra/` must NOT trigger deep-reasoning family!
    const flashInferred = inferModelCapabilityFromFamily("google-ai-ultra/unknown-flash-mini");
    expect(flashInferred.family).toBe("fast-lightweight");

    const dataDir = makeTempDir("submux-cap-norm-");
    const catalog = new CapabilityCatalog(dataDir);
    const neon = catalog.resolveModel("google-ai-ultra/gemini-4-neon");
    expect(neon.source).toBe("curated");
    expect(neon.scores.coding).toBeGreaterThanOrEqual(90);

    const kimiModel = catalog.resolveModel("kimi-coding/k3.1-pro");
    expect(kimiModel.source).toBe("curated");
    expect(kimiModel.scores.testing).toBeGreaterThanOrEqual(88);
  });

  it("routes across multiple ready Agents while skipping unauthenticated and non-read-only backends", async () => {
    const dataDir = makeTempDir("submux-multi-route-");
    const catalog = new CapabilityCatalog(dataDir);
    const config = createDefaultConfig();
    config.triggerMode = "auto";

    const allProbes: Record<string, BackendProbeResult> = {
      codex: {
        backend: "codex",
        available: false,
        status: "unauthenticated",
        authHint: "codex login",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
        models: [],
        probedAt: new Date().toISOString()
      },
      opencode: {
        backend: "opencode",
        available: true,
        status: "ready",
        supportedPermissions: ["workspace-write", "workspace-exec", "full-access"],
        models: [
          { slug: "opencode/gemini-4-neon", supportedReasoningEfforts: ["high"] }
        ],
        probedAt: new Date().toISOString()
      },
      pi: {
        backend: "pi",
        available: true,
        status: "ready",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
        models: [
          {
            slug: "google-ai-ultra/gemini-4-neon",
            supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"]
          }
        ],
        probedAt: new Date().toISOString()
      }
    };

    // Review task requires read-only -> MUST skip opencode (no read-only) & unauthenticated codex -> select pi!
    const routedReview = await routeAutoTask({
      config,
      request: {
        prompt: "Review this security diff carefully for race conditions (read-only)",
        cwd: dataDir
      },
      catalog,
      getBackendProbe: (id) => allProbes[id],
      getAllBackendProbes: () => allProbes
    });

    expect(routedReview.backend).toBe("pi");
    expect(routedReview.permission).toBe("read-only");
    expect(routedReview.model).toBe("google-ai-ultra/gemini-4-neon");
  });

  it("fails with actionable sign-in hints when all installed backends are unauthenticated", async () => {
    const dataDir = makeTempDir("submux-all-unauth-");
    const catalog = new CapabilityCatalog(dataDir);
    const config = createDefaultConfig();
    config.triggerMode = "auto";

    const allProbes: Record<string, BackendProbeResult> = {
      pi: {
        backend: "pi",
        available: false,
        status: "unauthenticated",
        authHint: "pi auth login <provider>",
        supportedPermissions: ["read-only", "workspace-write"],
        models: [],
        probedAt: new Date().toISOString()
      },
      omp: {
        backend: "omp",
        available: false,
        status: "unauthenticated",
        authHint: "omp login",
        supportedPermissions: ["read-only", "workspace-write"],
        models: [],
        probedAt: new Date().toISOString()
      }
    };

    await expect(
      routeAutoTask({
        config,
        request: { prompt: "Fix bug", cwd: dataDir },
        catalog,
        getAllBackendProbes: () => allProbes
      })
    ).rejects.toThrow(/pi auth login.*omp login/);
  });
});
