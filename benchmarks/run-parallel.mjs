// Uses only the official headless CLI and an isolated installation. Raw
// answers stay in the user's private directory, never in the shipped report.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { buildDigest, createIsolatedSandbox, runIsolatedAgyTask, verifySandboxPurity } from "./lib/isolated-sandbox.mjs";
import { investigations, prepare, git, unchanged } from "./lib/investigations.mjs";
import { measureCalls, observeHost, trace } from "./lib/overlap-observer.mjs";
import { protocol, readCatalog, writeReport } from "./lib/protocol.mjs";
import { assignments } from "./lib/parallel-cases.mjs";

const { values } = parseArgs({ options: {
  handoff: { type: "boolean" }, baseline: { type: "string" }, out: { type: "string" }, "dry-run": { type: "boolean" },
  "macos-keychain": { type: "boolean" }, reference: { type: "boolean" }, resume: { type: "boolean" }
} });
const preview = values["dry-run"];
const old = JSON.parse(fs.readFileSync(new URL("./results/discovery-v0.27.0.json", import.meta.url)));
const baseline = values.handoff
  ? { buildSha256: JSON.parse(fs.readFileSync(new URL("./results/parallel-v0.28.0.json", import.meta.url))).candidate,
      version: "0.28.0" }
  : { buildSha256: old.buildSha256, version: "0.27.0" };
const root = values.baseline && path.resolve(values.baseline);
const dir = values.out;
if (!preview && (!root || !dir)) throw new Error("Supply --baseline DIR (trusted " + baseline.version + " installation) and --out NEW_DIR.");
if (root && buildDigest(root) !== baseline.buildSha256) throw new Error("Expected the published " + baseline.version + " build.");
const catalog = readCatalog();
const { platform, arch, node, agy, codex, catalogSha256 } = protocol("swebench", {}, [], catalog);
const hash = text => createHash("sha256").update(text).digest("hex");
const runner = ["run-parallel.mjs", "lib/parallel-cases.mjs", "lib/investigations.mjs", "lib/measure-stdio.mjs",
  "lib/overlap-observer.mjs", "lib/isolated-sandbox.mjs", "lib/mcp-observer.mjs", "lib/protocol.mjs"];
const settings = {
  before: baseline.buildSha256, host: old.config.host, platform, arch, node, agy, codex, catalogSha256,
  macosKeychain: !!values["macos-keychain"], budget: 420000,
  runner: hash(JSON.stringify(runner.map(f => hash(fs.readFileSync(new URL(f, import.meta.url), "utf8").replace(/\r\n/g, "\n"))))),
  inputs: investigations.map(t => ({ id: t.id, tree: t.tree, prompt: hash(t.prompt) }))
};
const candidate = buildDigest();
if (!preview) {
  if (!values.resume) fs.mkdirSync(dir, { mode: 0o700 });
  const pin = (name, value) => {
    const file = path.join(dir, name + ".json");
    if (!fs.existsSync(file)) {
      if (values.resume && name === "settings") throw new Error("Missing experiment settings.");
      writeReport(file, value);
    } else if (JSON.stringify(JSON.parse(fs.readFileSync(file))) !== JSON.stringify(value)) {
      throw new Error("Changed experiment " + name);
    }
  };
  pin("settings", settings);
  if (!values.reference) pin("candidate", candidate);
}

async function collect(task, arm, source, file) {
  const before = arm === "before";
  if (arm !== "solo" && buildDigest(before ? root : undefined) !== (before ? settings.before : candidate)) {
    throw new Error("Build changed during the trial.");
  }
  const sandbox = createIsolatedSandbox({ mode: arm === "solo" ? "control" : "treatment",
    pluginRoot: before ? root : undefined, label: "parallel", macosKeychain: settings.macosKeychain, catalog, traceMcp: true });
  let cwd;
  try {
    // Only the candidate in this isolated experiment opts into source checks.
    if (values.handoff && !before) {
      const configFile = path.join(sandbox.submuxHome, "config.json");
      const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
      config.supervision.checkSourceLines = true;
      fs.writeFileSync(configFile, JSON.stringify(config), { mode: 0o600 });
    }
    measureCalls(sandbox);
    verifySandboxPurity(sandbox);
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "parallel-"));
    git(cwd, "clone", "--quiet", "--no-local", source, ".");
    git(cwd, "remote", "remove", "origin");
    if (!unchanged(cwd, task.tree)) throw new Error("Wrong starting tree.");
    const host = observeHost(values.handoff);
    const r = await runIsolatedAgyTask({ sandbox, cwd, prompt: task.prompt, hostModel: settings.host,
      timeoutMs: settings.budget, maxZeroTokenRetries: 0, allowSubmuxTools: true, onObservation: host.observe });
    const record = {
      outcome: r.hostOutcome, wallMs: r.wallMs, turns: r.agentTurns, tools: r.hostToolCalls,
      denied: r.toolEvents.deniedActions, submuxDenied: r.toolEvents.submuxDenied,
      stages: r.mcpStages, clean: unchanged(cwd, task.tree), units: r.combinedUsage.equalRateUnits,
      complete: r.hostOutcome === "answered" && !r.usageIncomplete, hostUnits: r.hostUsage.equalRateUnits,
      answerBytes: Buffer.byteLength(r.responseText ?? ""), ...trace(sandbox, r, host.events, values.handoff)
    };
    writeReport(file, { record, answer: r.responseText ?? "" });
    console.log(task.id, arm, record.outcome, record.wallMs, "ms,", record.tools, "tools,", record.workers.length, "workers");
  } finally {
    await sandbox.cleanup();
    if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
  }
}

const sources = new Map();
try {
  for (const [round, id, arm] of assignments) {
    if (values.handoff && arm === "solo") continue;
    if (values.reference && arm === "after") break;
    const task = investigations.find(t => t.id === id);
    const name = [round, id, arm].join("-");
    if (preview) { console.log(name, task.tree, settings.budget, "ms"); continue; }
    const file = path.join(dir, name + ".json");
    if (values.resume && fs.existsSync(file)) continue;
    if (!sources.has(id)) {
      const source = fs.mkdtempSync(path.join(os.tmpdir(), "submux-study-"));
      sources.set(id, source);
      prepare(task, source);
    }
    console.log("Starting", name);
    await collect(task, arm, sources.get(id), file);
  }
} finally {
  for (const source of sources.values()) fs.rmSync(source, { recursive: true, force: true });
}
