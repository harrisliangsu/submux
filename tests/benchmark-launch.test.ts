import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

// Exercise the installed plugin command, MCP, daemon, adapter and grader without any provider account.
it.skipIf(process.platform === "win32")("resumes a composite pair and observes one worker through the real MCP entry", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-bench-client-"));
  const out = path.join(dir, "result.json");
  const env = { HOME: dir, TMPDIR: dir, PATH: [dir, path.dirname(process.execPath), "/usr/bin", "/bin"].join(":") };
  const launch = () => spawnSync(process.execPath, ["dist/cli/index.js", "bench", "run", "composite",
    "--tasks", "C1", "--timeout-ms", "40000", "--out", out], { encoding: "utf8", timeout: 55000, env });
  try {
    fs.mkdirSync(path.join(dir, ".codex"));
    fs.writeFileSync(path.join(dir, ".codex", "auth.json"), "{}");
    fs.writeFileSync(path.join(dir, "codex"), `#!/usr/bin/env node
const emit = x => console.log(JSON.stringify(x));
switch (process.argv[2]) {
  case "--version": console.log("codex-cli 1.0.0"); break;
  case "models": emit({models:[{slug:"gpt-6.2-sol", supported_reasoning_levels:["low","medium","high"]}]}); break;
  case "exec":
    process.stdin.resume();
    process.stdin.on("end", () => {
      emit({type:"thread.started",thread_id:"sample"});
      emit({type:"item.completed",item:{type:"agent_message",text:"done"}});
      emit({type:"turn.completed",usage:{input_tokens:120,cached_input_tokens:20,output_tokens:45}});
    });
    break;
  default: process.exit(1);
}`, { mode: 0o700 });
    fs.writeFileSync(path.join(dir, "agy"), `#!/usr/bin/env node
const fs = require("node:fs");
const emit = x => console.log(JSON.stringify(x));
const installed = !!process.env.SUBMUX_HOME;
if (process.argv[2] === "--version") { console.log("1.0.0"); process.exit(0); }
if (process.argv[2] === "plugin") {
  if (installed && !fs.existsSync(__dirname + "/resume")) process.exit(1);
  if (installed && fs.existsSync(__dirname + "/auto") && !fs.existsSync(__dirname + "/third")) process.exit(1);
  emit(installed ? [{name:"submux",enabled:true}] : []); process.exit(0);
}
(async () => {
  const settings = process.argv.indexOf("--settings");
  if (settings !== -1 && !installed) throw Error("control permissions");
  if (installed) {
    const load = require("node:module").createRequire(${JSON.stringify(path.resolve("package.json"))});
    const {Client} = load("@modelcontextprotocol/sdk/client/index.js");
    const {StdioClientTransport} = load("@modelcontextprotocol/sdk/client/stdio.js");
    const plugin = process.env.HOME + "/.gemini/config/plugins/submux/mcp_config.json";
    const {command,args} = JSON.parse(fs.readFileSync(plugin)).mcpServers.submux;
    const client = new Client({name:"bench",version:"1.0.0"});
    await client.connect(new StdioClientTransport({command,args,env:process.env}));
    try {
      const explicit = process.argv.at(-1).includes("explicitly request delegation");
      if (args.includes("--import")) {
        const allow = ["status", "run", "wait"].map(name => "mcp(submux_submux/submux_" + name + ")");
        if (settings < 0 || process.argv[settings+1] !== JSON.stringify({permissions:{allow}})) throw Error("unexpected grant");
        const advice = await client.callTool({name:"submux_status",arguments:{
          cwd:process.cwd(),brief:true,task:{prompt:"Find the entry point",explicit,permission:"read-only"}
        }});
        if (advice.isError) throw Error("advice failed");
        emit({event:"step_update",step_update:{step_type:"tool",state:"DONE",tool_name:"call_mcp_tool",
          tool_info:{parameters:{ServerName:"submux_submux",ToolName:"submux_status",Arguments:"private text"}}}});
        if (!explicit) {
          fs.appendFileSync(__dirname + "/auto", "1");
          emit({event:"result",result:{response:"[]",status:"SUCCESS",usage:{input_tokens:30,output_tokens:5}}});
          return;
        }
      }
      const r = await client.callTool({name:"submux_run",arguments:{
        prompt:"Read the project",cwd:process.cwd(),permission:"read-only",waitMs:12000
      }});
      if (r.isError) throw Error("dispatch failed");
      emit({event:"step_update",step_update:{step_type:"tool",state:"DONE",tool_name:"submux_run"}});
    } finally { await client.close(); }
  } else fs.appendFileSync(__dirname + "/controls","1");
  emit({event:"result",result:{response:"[]",status:"SUCCESS",usage:{input_tokens:80,output_tokens:20}}});
})().catch(() => process.exit(2));`, { mode: 0o700 });
    expect(launch().status).not.toBe(0);
    expect(JSON.parse(fs.readFileSync(out + ".partial.json", "utf8")).first.arm).toBe("control");
    fs.writeFileSync(path.join(dir, "resume"), "");
    const result = launch();
    expect(result.status, result.stderr).toBe(0);
    const row = JSON.parse(fs.readFileSync(out, "utf8")).tasks[0];
    expect(fs.readFileSync(path.join(dir, "controls"), "utf8")).toBe("1");
    expect(row.control.delegatedRunCount).toBe(0);
    expect(row.treatment).toMatchObject({
      hostCompleted: true, toolEvents: { run: 1 }, workspaceChanged: false,
      delegatedRunCount: 1, grade: { passed: false, score: "1/12" },
      subagentRuns: [{ status: "completed", usage: { uncachedInputTokens: 100, cachedInputTokens: 20, outputTokens: 45 } }]
    });
    expect(fs.existsSync(out + ".partial.json")).toBe(false);

    const triple = path.join(dir, "three.json");
    const startThree = () => spawnSync(process.execPath, ["dist/cli/index.js", "bench", "run", "composite",
      "--tasks", "C2", "--with-explicit", "--allow-submux-tools", "--timeout-ms", "40000", "--out", triple],
      { encoding: "utf8", timeout: 50000, env });
    expect(startThree().status).not.toBe(0);
    expect(JSON.parse(fs.readFileSync(triple + ".partial.json", "utf8"))).toMatchObject({
      first: { arm: "control" }, second: { arm: "treatment" }
    });
    fs.writeFileSync(path.join(dir, "third"), "");
    const three = startThree();
    expect(three.status, three.stderr).toBe(0);
    expect(fs.readFileSync(path.join(dir, "auto"), "utf8")).toBe("1");
    const task = JSON.parse(fs.readFileSync(triple, "utf8")).tasks[0];
    expect(task.executionOrder).toEqual(["control", "treatment", "explicit"]);
    expect(task.control).toMatchObject({ mcpStages: null, delegatedRunCount: 0 });
    expect(task.treatment).toMatchObject({
      toolEvents: { status: 1, deniedActions: 0 }, mcpStages: { initialized: 1, status: 1, direct: 1, submit: 0 }, delegatedRunCount: 0
    });
    expect(task.explicit).toMatchObject({
      mcpStages: { initialized: 1, status: 1, single: 1, submit: 1 }, delegatedRunCount: 1,
      writes: { sourceFiles: 0, testFiles: 0, testsOk: true, testsPassed: 1 },
      subagentRuns: [{ status: "completed", timing: { processStartMs: expect.any(Number) } }]
    });
    expect(fs.readFileSync(path.join(dir, "controls"), "utf8")).toBe("11");

    const exported = path.join(dir, "public.json");
    const bench = (...args: string[]) => spawnSync(process.execPath, ["dist/cli/index.js", "bench", ...args],
      { encoding: "utf8", timeout: 15000, env });
    const sanitized = bench("export", triple, "--out", exported);
    expect(sanitized.status, sanitized.stderr).toBe(0);
    const publicData = fs.readFileSync(exported, "utf8");
    expect(publicData).not.toContain(dir);
    expect(publicData).not.toContain("private text");
    expect(publicData).not.toContain(task.explicit.subagentRuns[0].runId);
    const display = bench("report", exported, "--json");
    expect(display.status, display.stderr).toBe(0);
    expect(JSON.parse(display.stdout)[0]).toMatchObject({
      arms: ["control", "treatment", "explicit"],
      pairs: [{ right: { delegation: { state: "direct_advice" } },
        explicit: { delegation: { state: "worker_completed" } } }],
      autoVsExplicit: { right: { tasksWithProcess: 1, tasksWithCompletedWorker: 1, deliveredWithWorker: 0 } }
    });
    const comparison = bench("compare", triple, exported, "--json");
    expect(comparison.status, comparison.stderr).toBe(0);
    expect(JSON.parse(comparison.stdout)[0].explicit.delta.tasksWithProcess).toBe(0);

    const trial = spawnSync(process.execPath, ["benchmarks/write-trial.mjs", "C2"], {
      encoding: "utf8", timeout: 30000, env
    });
    expect(trial.status, trial.stderr).toBe(0);
    expect(JSON.parse(trial.stdout)).toMatchObject({
      id: "C2", checks: [0, 13], sourceFiles: 0, testFiles: 0, tests: { ok: true, passed: 1 },
      hostCompleted: true, hasAnswer: true, toolCalls: 1, delegatedRuns: 1, maxZeroTokenRetries: 0
    });
    expect(fs.readFileSync(path.join(dir, "controls"), "utf8")).toBe("11");
    const worker = spawnSync(process.execPath, ["benchmarks/write-trial.mjs", "C2", "--worker"], {
      encoding: "utf8", timeout: 30000, env
    });
    expect(worker.status, worker.stderr).toBe(0);
    expect(JSON.parse(worker.stdout)).toMatchObject({
      id: "C2", mode: "worker", backend: "codex", delegatedRuns: 1, workerStatus: "completed",
      processStartMs: expect.any(Number), sourceFiles: 0, testFiles: 0, checks: [0, 13]
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}, 140000);
