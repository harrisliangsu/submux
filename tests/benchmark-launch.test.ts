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
  emit(installed ? [{name:"submux",enabled:true}] : []); process.exit(0);
}
(async () => {
  if (installed) {
    const load = require("node:module").createRequire(${JSON.stringify(path.resolve("package.json"))});
    const {Client} = load("@modelcontextprotocol/sdk/client/index.js");
    const {StdioClientTransport} = load("@modelcontextprotocol/sdk/client/stdio.js");
    const plugin = process.env.HOME + "/.gemini/config/plugins/submux/mcp_config.json";
    const {command,args} = JSON.parse(fs.readFileSync(plugin)).mcpServers.submux;
    const client = new Client({name:"bench",version:"1.0.0"});
    await client.connect(new StdioClientTransport({command,args,env:process.env}));
    try {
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

    const trial = spawnSync(process.execPath, ["benchmarks/write-trial.mjs", "C2"], {
      encoding: "utf8", timeout: 30000, env
    });
    expect(trial.status, trial.stderr).toBe(0);
    expect(JSON.parse(trial.stdout)).toMatchObject({
      id: "C2", checks: [0, 13], sourceFiles: 0, testFiles: 0, tests: { ok: true, passed: 1 },
      hostCompleted: true, hasAnswer: true, toolCalls: 1, delegatedRuns: 1, maxZeroTokenRetries: 0
    });
    expect(fs.readFileSync(path.join(dir, "controls"), "utf8")).toBe("1");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}, 80000);
