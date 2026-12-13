// Source-only real Codex experiment. No network or authentication on dry runs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SUBMUX_VERSION } from "../dist/shared/schema.js";
import { buildDigest, createIsolatedSandbox } from "./lib/isolated-sandbox.mjs";
import { fixture, sequence } from "./transfer-fixtures.mjs";

const [flag, model, ...rest] = process.argv.slice(2);
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const quality = flag === "--run-quality" || flag === "--preview-quality";
const paired = flag === "--run-pairs" || flag === "--preview-pairs";
const rounds = quality ? sequence.slice(4) : paired ? sequence.slice(4).flatMap(rows => [rows, rows]) : sequence;
const together = i => [1, 2, 5].includes(i);
if ((flag !== "--run" && flag !== "--run-pairs" && flag !== "--run-quality") || !model || model.startsWith("-") || rest.length) {
  console.log("Preview only. --run MODEL, --run-pairs MODEL and --run-quality MODEL execute generated code locally and use real Codex quota.");
  for (const [i, rows] of rounds.entries()) console.log(i + 1, rows.map(r => r[0]),
    quality ? "host grades one worker" : paired ? (together(i) ? "single" : "two workers") : i < 4 ? "paired observation" : "held out");
  process.exitCode = flag && flag !== "--dry-run" && flag !== "--preview-pairs" && flag !== "--preview-quality" ? 1 : 0;
} else {
  console.log(JSON.stringify(await trial(), null, 2));
}

function grade(cwd, { files, checks }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "submux-grade-"));
  try {
    const env = { HOME: home, USERPROFILE: home, TMPDIR: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
    const exec = (cmd,args) => execFileSync(cmd, args, {cwd, env, shell:false, timeout:30000, encoding:"utf8", stdio:"pipe"});
    const changed = exec("git", ["diff","--name-only","HEAD"]).trim().split("\n");
    const scores = JSON.parse(exec(process.execPath, ["--input-type=module", "-e", checks]));
    const tests = [files[1], files[3]].map(test => Number(exec(process.execPath, ["--test",test]).match(/# pass (\d+)/)?.[1] ?? 0));
    return { passed:scores.filter(Boolean).length, total:8, tests, filesChanged:files.filter(f=>changed.includes(f)).length };
  } catch {
    return { passed:0, total:8, tests:[], filesChanged:0, gradingError:true };
  } finally {
    fs.rmSync(home, { recursive:true, force:true });
  }
}

async function trial() {
  const iso = createIsolatedSandbox({ mode:"treatment", maxConcurrent:2 });
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "submux-transfer-"));
  const client = new Client({ name:"transfer-check", version:SUBMUX_VERSION });
  const options = { model, reasoningEffort:"medium", permission:"workspace-write" };
  const trials = [];
  try {
    const configFile = path.join(iso.submuxHome, "config.json");
    const cfg = read(configFile);
    Object.assign(cfg.profiles.find(p => p.id === "coding"), options);
    cfg.routing.mode = "rules";
    cfg.routing.strategy = quality ? "quality" : paired ? "balanced" : "economy";
    cfg.evolution = { enabled:!paired, intervalSeconds:quality ? 86400 : 10, minBatches:2 };
    fs.writeFileSync(configFile, JSON.stringify(cfg));
    const git = (...args) => execFileSync("git", args, {cwd, env:iso.env, shell:false, stdio:"pipe"});
    git("init","-q");
    const sources = new Map();
    for (const rows of sequence) {
      const { files, originals } = fixture(rows);
      files.forEach((f,i) => sources.set(f,originals[i]));
    }
    const restore = () => { for (const [f,src] of sources) fs.writeFileSync(path.join(cwd,f),src); };
    restore();
    git("add",".");
    git("-c","user.name=bench","-c","user.email=bench@submux.local","commit","-qm","fixture");
    const { command, args } = read(path.join(iso.homeDir,".gemini/config/plugins/submux/mcp_config.json")).mcpServers.submux;
    await client.connect(new StdioClientTransport({ command, args, cwd, env:iso.env, stderr:"ignore" }));
    for (const [i, rows] of rounds.entries()) {
      const f = fixture(rows);
      if (i) { restore(); if (!quality) await new Promise(r => setTimeout(r,11000)); }
      const start = Date.now(), deadline = start + 480000;
      const calls = {};
      async function call(name, params) {
        calls[name] = (calls[name] ?? 0) + 1;
        const timeout = Math.min(60000,deadline - Date.now());
        if (timeout < 1) throw Error("Deadline exceeded");
        const res = await client.callTool({ name, arguments:params }, undefined, { timeout });
        if (res.isError) throw Error(name + " failed");
        return JSON.parse(res.content[0].text);
      }
      const task = { prompt:f.prompt([0,1,2,3]), permission:options.permission, independentPaths:true,
        taskScenario:"coding", taskComplexity:"medium", writePaths:f.files };
      const { recommendation:a } = await call("submux_status", { cwd, brief:true, task });
      const training = !quality && !paired && i < 4;
      const groups = quality ? [[0,1,2,3]] : paired ? (together(i) ? [[0,1,2,3]] : [[0,1],[2,3]]) :
        training ? (i%2 ? [[0,1,2,3]] : [[0,1],[2,3]]) :
        a.action === "single" ? [[0,1,2,3]] : a.split?.groups;
      if (!groups) throw Error("Expected a scoped assignment");
      const runs = groups.map(indices=>({ prompt:f.prompt(indices), writePaths:indices.map(n=>f.files[n]), timeoutMs:480000 }));
      const stepId = "edit", planId = "quality-" + i;
      const wave = await call("submux_run", { cwd, async:true, profile:"coding", requestId:"trial-"+i,
        ...(quality ? { plan:{planId, title:"Check outputs", steps:[{stepId, title:"Edit", writePaths:f.files}]}, stepId } : {}),
        ...(runs.length===1 ? runs[0] : {runs}) });
      const runIds = (wave.runs ?? [wave.run]).map(r=>r.runId);
      while (!(await call("submux_wait",{runIds, waitMs:Math.max(1,Math.min(30000,deadline-Date.now()-50))})).done) {}
      const wallMs = Date.now()-start;
      const state = read(path.join(iso.submuxHome,"state.json"));
      const workers = runIds.map(id=>{
        const r = state.runs[id];
        return { status:r.status, model:r.model, effort:r.reasoningEffort, permission:r.permission,
          scopeClean:r.scopeAudit?.clean, modified:r.scopeAudit?.modifiedPaths.length, timing:r.timing, usage:r.usage };
      });
      const mark = Date.now(), score = grade(cwd,f);
      const result = { round:i+1, training, reason:a.reason, evidence:a.evolution,
        groups, workers, wallMs, grade:score, verifyMs:Date.now()-mark };
      if (quality) {
        const passed = workers[0].status === "completed" && score.total === 8 && score.passed === 8 &&
          score.filesChanged === 4 && score.tests.length === 2 && score.tests.every(n => n >= 42);
        const status = passed ? "accepted" : "failed";
        await call("submux_run", { op:"sync_plan", cwd, planId, planPatch:{updateSteps:[{stepId,status}]} });
        const traffic = { ...calls };
        const { recent } = await call("app_get_telemetry", {limit:20});
        const row = recent.find(r => r.runId === runIds[0]);
        if (!row) throw Error("Missing outcome");
        result.review = { expected:status, captured:row.planVerdict?.status ?? null, rated:!!row.feedback, traffic };
      }
      trials.push(result);
      console.error(JSON.stringify(result));
    }
    return { version:SUBMUX_VERSION, build:buildDigest(), ...options, strategy:cfg.routing.strategy, trials };
  } finally {
    await client.close();
    await iso.cleanup();
    fs.rmSync(cwd, {recursive:true,force:true});
  }
}
