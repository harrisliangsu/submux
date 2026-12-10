import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CodexCliAdapter,
  buildCodexExecArgs,
  parseCodexJsonLine
} from "../src/adapters/codex-cli.js";
import { AdapterRegistry, type AdapterStreamEvent } from "../src/adapters/types.js";
import { createDaemonServer, type DaemonServer } from "../src/daemon/server.js";
import { SubmuxError } from "../src/shared/types.js";

const tempDirs: string[] = [];
const activeServers: DaemonServer[] = [];

function makeTempDir(prefix = "submux-codex-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Creates a real executable fake `codex` script (Node.js shebang on POSIX,
 * `.cmd` shim on Windows) so tests exercise real `spawn(..., { shell: false })`.
 */
function createFakeCodexBinary(dir: string): string {
  const jsPath = path.join(dir, "fake-codex.mjs");
  const script = `#!/usr/bin/env node
import fs from "node:fs";

const args = process.argv.slice(2);

if (args.includes("--version")) {
  console.log("codex-cli 0.42.0-mock");
  process.exit(0);
}

if (args[0] === "models" && args.includes("--json")) {
  console.log(JSON.stringify({
    models: [
      { slug: "gpt-6.2-sol", display_name: "GPT 6.2 Sol", supported_reasoning_levels: ["low", "medium", "high"] },
      { slug: "gpt-6.2-astra", display_name: "GPT 6.2 Astra", supported_reasoning_levels: ["medium", "high", "max"] }
    ]
  }));
  process.exit(0);
}

if (args[0] === "exec") {
  let prompt = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => { prompt += c; });
  process.stdin.on("end", () => {
    const resumeIdx = args.indexOf("resume");
    const isResume = resumeIdx !== -1;
    const threadId = isResume ? args[resumeIdx + 1] : "thread_mock_123";

    if (args.includes("--full-auto")) {
      console.error("error: unexpected argument '--full-auto' found");
      process.exit(2);
    }
    if (isResume && args.indexOf("--sandbox") > resumeIdx) {
      console.error("error: unexpected argument '--sandbox' found after resume");
      process.exit(2);
    }

    if (prompt.includes("HANG_FOREVER")) {
      console.log(JSON.stringify({ type: "thread.started", thread_id: threadId }));
      setInterval(() => {}, 1000);
      return;
    }

    if (prompt.includes("FAIL_NONZERO")) {
      console.error("mock fatal failure");
      process.exit(2);
    }

    const lines = [
      { type: "thread.started", thread_id: threadId },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "rs_1", type: "reasoning", text: "analyzing request" } },
      { type: "item.started", item: { id: "cmd_1", type: "command_execution", command: "npm test" } },
      { type: "item.completed", item: { id: "cmd_1", type: "command_execution", command: "npm test", exit_code: 0, status: "completed" } },
      { type: "item.completed", item: { id: "fc_1", type: "file_change", changes: [{ kind: "update", path: "src/app.ts" }] } },
      {
        type: "item.completed",
        item: {
          id: "msg_1",
          type: "agent_message",
          text: JSON.stringify({ isResume, threadId, prompt: prompt.trim(), args })
        }
      },
      {
        type: "turn.completed",
        usage: { input_tokens: 120, cached_input_tokens: 20, output_tokens: 45 }
      }
    ];
    for (const line of lines) {
      console.log(JSON.stringify(line));
    }
    process.exit(0);
  });
  process.stdin.resume();
} else {
  process.exit(1);
}
`;
  fs.writeFileSync(jsPath, script, { encoding: "utf8", mode: 0o755 });
  fs.chmodSync(jsPath, 0o755);

  if (process.platform === "win32") {
    const cmdPath = path.join(dir, "codex.cmd");
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, "utf8");
    return cmdPath;
  }

  return jsPath;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.stop("manual");
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("CodexCliAdapter helpers", () => {
  it("builds accurate exec & resume args across permission modes", () => {
    const dir = makeTempDir();
    const gitRepo = path.join(dir, "git-repo");
    fs.mkdirSync(path.join(gitRepo, ".git"), { recursive: true });

    const freshArgs = buildCodexExecArgs({
      runId: "run_1",
      sessionId: "sess_1",
      turnIndex: 1,
      prompt: "hi",
      cwd: gitRepo,
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      permission: "read-only"
    });
    expect(freshArgs).toEqual([
      "exec",
      "--json",
      "--model",
      "gpt-6.2-sol",
      "-c",
      "model_reasoning_effort=high",
      "--sandbox",
      "read-only",
      "--cd",
      gitRepo,
      "-"
    ]);

    const resumeArgs = buildCodexExecArgs({
      runId: "run_2",
      sessionId: "sess_1",
      turnIndex: 2,
      prompt: "follow-up",
      cwd: dir, // no .git -> adds --skip-git-repo-check
      model: "gpt-6.2-sol",
      reasoningEffort: "medium",
      permission: "workspace-exec",
      backendThreadId: "thread_abc"
    });
    expect(resumeArgs).toEqual([
      "exec",
      "--sandbox",
      "workspace-write",
      "-c",
      "approval_policy=never",
      "--cd",
      dir,
      "resume",
      "thread_abc",
      "--json",
      "--model",
      "gpt-6.2-sol",
      "-c",
      "model_reasoning_effort=medium",
      "--skip-git-repo-check",
      "-"
    ]);
  });

  it("parses Codex NDJSON events into unified RunStreamEvents", () => {
    expect(parseCodexJsonLine("not json")).toBeUndefined();

    // Real codex-cli >= 0.175 emits non-fatal config/hook notices as item.type="error";
    // these must never be treated as fatal run errors.
    expect(
      parseCodexJsonLine(
        JSON.stringify({
          type: "item.completed",
          item: {
            id: "item_0",
            type: "error",
            message: "Under-development features enabled..."
          }
        })
      )
    ).toBeUndefined();

    const started = parseCodexJsonLine(
      JSON.stringify({ type: "thread.started", thread_id: "thr_9" })
    );
    expect(started?.threadId).toBe("thr_9");
    expect(started?.events[0]?.type).toBe("phase");

    const fileChange = parseCodexJsonLine(
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "fc1",
          type: "file_change",
          changes: [{ kind: "add", path: "a.ts" }]
        }
      })
    );
    expect(fileChange?.diffLine).toBe("add: a.ts");
    expect(fileChange?.events[0]?.type).toBe("diff_summary");
  });
});

describe("CodexCliAdapter runtime", () => {
  it("reports unavailable when codex binary is missing and refuses silent fallback", async () => {
    const dir = makeTempDir();
    const adapter = new CodexCliAdapter({
      binaryPath: path.join(dir, "missing-codex"),
      codexHome: dir,
      enableLoginShellFallback: false
    });

    const probe = await adapter.probe();
    expect(probe.available).toBe(false);
    expect(probe.error).toContain("not found");

    await expect(
      adapter.run(
        {
          runId: "r1",
          sessionId: "s1",
          turnIndex: 1,
          prompt: "hello",
          cwd: dir,
          model: "gpt-6.2-sol",
          reasoningEffort: "high",
          permission: "read-only"
        },
        () => {},
        new AbortController().signal
      )
    ).rejects.toMatchObject({ code: "BACKEND_UNAVAILABLE" });
  });

  it("probes models_cache.json with 60s caching + force refresh, and falls back to codex models --json", async () => {
    const dir = makeTempDir();
    const fakeBin = createFakeCodexBinary(dir);
    const codexHome = path.join(dir, "codex-home");
    fs.mkdirSync(codexHome, { recursive: true });

    // Without models_cache.json, falls back to `codex models --json`.
    const adapter = new CodexCliAdapter({
      binaryPath: fakeBin,
      codexHome,
      cacheTtlMs: 60_000,
      enableLoginShellFallback: false
    });

    const p1 = await adapter.probe();
    expect(p1.available).toBe(true);
    expect(p1.version).toBe("codex-cli 0.42.0-mock");
    expect(p1.models.map((m) => m.slug)).toEqual(["gpt-6.2-sol", "gpt-6.2-astra"]);

    // Write models_cache.json; cached probe still returns old timestamp until force=true.
    fs.writeFileSync(
      path.join(codexHome, "models_cache.json"),
      JSON.stringify({
        models: [
          {
            slug: "gpt-6.3-custom",
            supported_reasoning_levels: [{ effort: "low" }, { effort: "max" }]
          }
        ]
      }),
      "utf8"
    );

    const pCached = await adapter.probe();
    expect(pCached.models.map((m) => m.slug)).toEqual(["gpt-6.2-sol", "gpt-6.2-astra"]);

    const pRefreshed = await adapter.probe({ force: true });
    expect(pRefreshed.models).toEqual([
      { slug: "gpt-6.3-custom", supportedReasoningEfforts: ["low", "max"] }
    ]);
  });

  it("canonicalizes relative binaryPath overrides to absolute paths so req.cwd cannot hijack execution", async () => {
    // Create temp dir under process.cwd() so path.relative() stays relative even on Windows
    // where os.tmpdir() (C:) and repo workspace (D:) can live on different drives.
    const dir = fs.mkdtempSync(path.join(process.cwd(), ".submux-rel-test-"));
    tempDirs.push(dir);
    const fakeBin = createFakeCodexBinary(dir);
    const relativeBin = path.relative(process.cwd(), fakeBin);
    expect(path.isAbsolute(relativeBin)).toBe(false);

    const adapter = new CodexCliAdapter({
      binaryPath: relativeBin,
      codexHome: path.join(dir, "empty-home"),
      enableLoginShellFallback: false
    });

    const probe = await adapter.probe({ force: true });
    expect(probe.available).toBe(true);
    expect(path.isAbsolute(probe.binaryPath!)).toBe(true);
    expect(probe.binaryPath).toBe(fs.realpathSync(fakeBin));
  });

  it("executes fresh & resumed turns with NDJSON streaming and aborts cleanly", async () => {
    const dir = makeTempDir();
    const fakeBin = createFakeCodexBinary(dir);
    const adapter = new CodexCliAdapter({
      binaryPath: fakeBin,
      codexHome: path.join(dir, "empty-home"),
      enableLoginShellFallback: false
    });

    const events: AdapterStreamEvent[] = [];
    const res1 = await adapter.run(
      {
        runId: "r1",
        sessionId: "s1",
        turnIndex: 1,
        prompt: "first prompt",
        cwd: dir,
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
        permission: "workspace-write"
      },
      (ev) => events.push(ev),
      new AbortController().signal
    );

    expect(res1.backendThreadId).toBe("thread_mock_123");
    expect(res1.diffSummary).toBe("update: src/app.ts");
    expect(res1.usage).toEqual({
      inputTokens: 120,
      cachedInputTokens: 20,
      outputTokens: 45,
      totalTokens: 165
    });
    expect(events.map((e) => e.type)).toEqual([
      "phase",
      "phase",
      "thinking",
      "tool_start",
      "tool_end",
      "diff_summary",
      "delta",
      "usage"
    ]);

    const parsed1 = JSON.parse(res1.resultText!) as { isResume: boolean; prompt: string };
    expect(parsed1.isResume).toBe(false);
    expect(parsed1.prompt).toBe("first prompt");

    // Resume turn using threadId.
    const res2 = await adapter.run(
      {
        runId: "r2",
        sessionId: "s1",
        turnIndex: 2,
        prompt: "second prompt",
        cwd: dir,
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
        permission: "workspace-write",
        backendThreadId: res1.backendThreadId
      },
      () => {},
      new AbortController().signal
    );
    const parsed2 = JSON.parse(res2.resultText!) as { isResume: boolean; threadId: string };
    expect(parsed2.isResume).toBe(true);
    expect(parsed2.threadId).toBe("thread_mock_123");

    // Abort mid-flight subprocess cleanly.
    const ac = new AbortController();
    let childPid: number | undefined;
    setTimeout(() => ac.abort("cancelled"), 80);

    await expect(
      adapter.run(
        {
          runId: "r3",
          sessionId: "s2",
          turnIndex: 1,
          prompt: "HANG_FOREVER",
          cwd: dir,
          model: "gpt-6.2-sol",
          reasoningEffort: "high",
          permission: "read-only",
          registerChildPid: (pid) => {
            childPid = pid;
          }
        },
        () => {},
        ac.signal
      )
    ).rejects.toBeInstanceOf(SubmuxError);
    expect(childPid).toBeGreaterThan(0);
  });

  it("integrates with DaemonServer via AdapterRegistry for live probing, model validation, and execution", async () => {
    const dir = makeTempDir();
    const fakeBin = createFakeCodexBinary(dir);

    const registry = new AdapterRegistry();
    registry.register(
      new CodexCliAdapter({
        binaryPath: fakeBin,
        codexHome: path.join(dir, "empty-home"),
        enableLoginShellFallback: false
      })
    );

    const daemon = createDaemonServer({
      dataDir: path.join(dir, "data"),
      adapters: registry,
      idleExitMsOverride: 60_000
    });
    activeServers.push(daemon);
    const lock = await daemon.start();
    const headers = {
      Authorization: `Bearer ${lock.token}`,
      "Content-Type": "application/json"
    };

    // Probe via HTTP endpoint.
    const probeRes = await fetch(`http://127.0.0.1:${lock.port}/api/backends/probe`, {
      method: "POST",
      headers,
      body: JSON.stringify({ force: true })
    });
    expect(probeRes.status).toBe(200);
    const probeJson = (await probeRes.json()) as {
      backends: Record<string, { available: boolean; models: Array<{ slug: string }> }>;
    };
    expect(probeJson.backends.codex?.available).toBe(true);
    expect(probeJson.backends.codex?.models.map((m) => m.slug)).toContain("gpt-6.2-sol");

    // Valid run succeeds end-to-end through Scheduler -> AdapterRegistry -> CodexCliAdapter!
    const runRes = await fetch(`http://127.0.0.1:${lock.port}/api/runs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt: "build feature",
        cwd: dir,
        profile: "coding",
        waitMs: 5_000
      })
    });
    expect(runRes.status).toBe(201);
    const runJson = (await runRes.json()) as {
      run: { status: string; backendThreadId?: string; diffSummary?: string };
    };
    expect(runJson.run.status).toBe("completed");
    expect(runJson.run.backendThreadId).toBe("thread_mock_123");
    expect(runJson.run.diffSummary).toBe("update: src/app.ts");

    // Configure an invalid model and verify hard INVALID_MODEL rejection (zero silent fallback).
    const cfgRes = await fetch(`http://127.0.0.1:${lock.port}/api/config`, { headers });
    const { config } = (await cfgRes.json()) as {
      config: { profiles: Array<{ id: string; model: string }> };
    };
    config.profiles.find((p) => p.id === "coding")!.model = "nonexistent-model-slug";
    await fetch(`http://127.0.0.1:${lock.port}/api/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify(config)
    });

    const invalidModelRes = await fetch(`http://127.0.0.1:${lock.port}/api/runs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt: "should fail",
        cwd: dir,
        profile: "coding"
      })
    });
    expect(invalidModelRes.status).toBe(400);
    const errBody = (await invalidModelRes.json()) as { error: { code: string } };
    expect(errBody.error.code).toBe("INVALID_MODEL");
  });
});
