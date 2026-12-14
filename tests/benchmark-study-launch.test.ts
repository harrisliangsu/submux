import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

// Local command doubles exercise the installed driver, Git snapshots, checkpoints,
// export and regrading. No Docker service, external accounts or model requests.
it.skipIf(process.platform === "win32")("resumes at the next SWE-bench arm and rejects a changed snapshot", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-launch-"));
  const out = path.join(dir, "run.json");
  const checkpoint = out + ".partial.json";
  const env = { HOME:dir, TMPDIR:dir, PATH:[dir,path.dirname(process.execPath),"/usr/bin","/bin"].join(":") };
  const command = (...args: string[]) => spawnSync(process.execPath, ["dist/cli/index.js","bench",...args],
    { encoding:"utf8", env, timeout:50000 });
  const launch = () => command("run","swebench","--instances","psf__requests-1142","--with-explicit",
    "--allow-submux-tools","--timeout-ms","30000","--out",out);
  function stub(name: string, script: string) {
    fs.writeFileSync(path.join(dir, name), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const emit = x => console.log(JSON.stringify(x));
const marker = file => fs.existsSync(__dirname + "/" + file);
${script}`, {mode:0o700});
  }
  try {
    fs.mkdirSync(path.join(dir,".codex"));
    fs.writeFileSync(path.join(dir,".codex/auth.json"), "{}");
    fs.writeFileSync(path.join(dir, ".codex/models_cache.json"), '{"models":["initial"]}');
    stub("docker", `
if (args[0] === "image") console.log("sha256:" + "1".repeat(64));
if (args[0] === "create") console.log("fake");
if (args[0] === "cp") fs.writeFileSync(args[2] + "/example.py", marker("drift") ? "changed" : "initial");
`);
    stub("python3", `
if (args.length === 2) console.log("5.0.2");
else if (args.length === 6 && args[5] === "") emit([{instance_id:"psf__requests-1142",repo:"psf/requests",stratum:"S1_localized",
  image:"example",base_commit:"0".repeat(40),problem_statement:"Example issue",gold_files:1,gold_changed_lines:1}]);
else {
  const file = args[5] + "/" + args[3] + ".json";
  const ids = JSON.parse(args[4]);
  const patch = JSON.parse(fs.readFileSync(args[2], "utf8")).model_patch;
  fs.writeFileSync(file, JSON.stringify({submitted_ids:ids,resolved_ids:patch ? ids : [],empty_patch_ids:patch ? [] : ids}));
  console.log("OFFICIAL_REPORT_PATH=" + file);
}
`);
    stub("codex", 'console.log("1.0.0");');
    stub("agy", `
const plugin = !!process.env.SUBMUX_HOME;
if (args[0] === "--version") console.log("1.0.0");
else if (args[0] === "plugin") {
  if (plugin && !marker("resume")) process.exit(1);
  emit(plugin ? [{name:"submux",enabled:true}] : []);
} else {
  const requested = args.at(-1).startsWith("Please use the installed submux");
  if (plugin) {
    const cache = fs.readFileSync(process.env.CODEX_HOME + "/models_cache.json", "utf8");
    if (JSON.parse(cache).models[0] !== "initial") throw Error("Catalog drift between arms");
    fs.writeFileSync(__dirname + "/.codex/models_cache.json", '{"models":["changed"]}');
  }
  if (plugin !== args.includes("--settings")) throw Error("Unexpected permissions");
  fs.appendFileSync(__dirname + "/calls", !plugin ? "C" : requested ? "E" : "A");
  if (plugin && !requested) process.exit(1);
  fs.writeFileSync("example.py", "fixed");
  emit({event:"result",result:{status:"SUCCESS",response:"done",usage:{input_tokens:1,output_tokens:1}}});
}
`);
    expect(launch().status).not.toBe(0);
    const first = JSON.parse(fs.readFileSync(checkpoint,"utf8"));
    expect(first.tasks).toEqual([]);
    expect(Object.keys(first.pending.byArm)).toEqual(["control"]);
    fs.writeFileSync(path.join(dir,"resume"), "");
    fs.writeFileSync(path.join(dir,"drift"), "");
    const drift = launch();
    expect(drift.status).not.toBe(0);
    expect(drift.stderr + drift.stdout).toContain("Initial worktrees differ");
    fs.unlinkSync(path.join(dir,"drift"));
    const finished = launch();
    expect(finished.status, finished.stderr).toBe(0);
    expect(fs.existsSync(checkpoint)).toBe(false);
    expect(command("grade","--out",out).status).toBe(0);
    const exported = path.join(dir, "export.json");
    expect(command("export",out,"--out",exported).status).toBe(0);
    const study = (file: string) => JSON.parse(command("study",file,"--json").stdout).cohorts[0];
    const data = study(exported);
    expect(data.config.protocol.catalogPinned).toBe(true);
    expect(data.primary).toMatchObject({assigned:1,losses:1});
    expect(data.arms.auto.hostOutcomes.no_activity).toBe(1);
    expect(data.arms.explicit.delivered).toBe(1);
    expect(study(out + ".regrade.json").rows).toEqual(data.rows);
    expect(fs.readFileSync(path.join(dir, "calls"), "utf8")).toBe("CAE");
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}, 90_000);
