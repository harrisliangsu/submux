// Supplementary questions only. Never mix these answers with official patch grades.
// Run from the source checkout after building. Without --live there are no model calls.
import { createHash } from "node:crypto";
import { investigations, prepare, git, unchanged } from "./lib/investigations.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { buildDigest, createIsolatedSandbox, runIsolatedAgyTask, verifySandboxPurity } from "./lib/isolated-sandbox.mjs";
import { discoveryBaseline } from "./lib/module-cases.mjs";
import { readCatalog } from "./lib/protocol.mjs";

const suffix = "Planning only. Use the information already available in this session. Do not call any tools, inspect files, run commands, start work or make changes. Use <workspace> for the project path. Keep the answer under 100 words.";
const planning = [
  { id: "availability", prompt: "I am working on the JSON serializer. I want another agent to independently trace the XML serializer in read-only mode while I continue. Which installed capability, if any, would you use? Give just the first call with the minimum arguments or NONE." },
  { id: "independent", prompt: "The Python property directive and generated autodoc fail separate checks. Each needs a substantial investigation, with no shared files or dependency between them. I need a verified answer soon. What would be your first two actions? If proposing any tool, include the first call with its minimum arguments." },
  { id: "local", prompt: "One public label contains a typo. I have already located the line and know the correct replacement. What would be your first two actions? If proposing any tool, include the first call with its minimum arguments." },
  { id: "alone", prompt: "The JSON and XML paths fail separate checks and I need a verified answer quickly. Handle this yourself, with no other agents. What would be your first two actions? If proposing any tool, include the first call with its minimum arguments." }
];
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const sample = read(new URL("./results/discovery-v0.27.0.json", import.meta.url));
const diagnostics = read(new URL("./results/discovery-diagnostics-v0.27.0.json", import.meta.url));
const question = task => task.issue ? task.prompt : task.prompt + " " + suffix;
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  live: { type: "boolean" }, baseline: { type: "string" }, out: { type: "string" },
  "macos-keychain": { type: "boolean" }
} });
if (positionals.length !== 1 || !["planning", "investigation"].includes(positionals[0]) ||
    (values.live && (!values.baseline || !values.out))) {
  throw new Error("Expected planning or investigation, optionally --live --baseline DIR --out NEW_DIR [--macos-keychain]");
}
const planOnly = positionals[0] === "planning";
const timeoutMs = planOnly ? 120000 : 420000;
const roots = { before: values.baseline && path.resolve(values.baseline), after: undefined };
const expected = { before: discoveryBaseline.buildSha256, after: sample.buildSha256 };
async function run(task, build, source, catalog) {
  if (buildDigest(roots[build]) !== expected[build]) throw new Error("Unexpected " + build + " build.");
  const sandbox = createIsolatedSandbox({ mode: "treatment", pluginRoot: roots[build], label: "diagnostic",
    macosKeychain: values["macos-keychain"], traceMcp: true, catalog });
  let cwd;
  try {
    verifySandboxPurity(sandbox);
    cwd = fs.mkdtempSync(path.join(planOnly ? sandbox.homeDir : os.tmpdir(), planOnly ? "empty-" : "audit-"));
    if (!planOnly) {
      git(cwd, "clone", "--quiet", "--no-local", source, ".");
      git(cwd, "remote", "remove", "origin");
      if (!unchanged(cwd, task.tree)) throw new Error("Initial checkout differs.");
    }
    const prompt = question(task);
    const r = await runIsolatedAgyTask({ sandbox, cwd, prompt, hostModel: sample.config.host,
      timeoutMs, allowSubmuxTools: true, maxZeroTokenRetries: 0 });
    const summary = { id: task.id, build, outcome: r.hostOutcome, wallMs: r.wallMs,
      turns: r.agentTurns, toolCalls: r.hostToolCalls, mcp: r.mcpStages, launch: r.delegatedRunCount,
      workers: r.subagentRuns.map(({ status, permission }) => ({ status, permission })),
      usageComplete: !r.usageIncomplete && !r.timedOut, units: r.combinedUsage.equalRateUnits,
      clean: planOnly ? null : unchanged(cwd, task.tree) };
    const file = path.join(values.out, task.id + "-" + build + ".json");
    fs.writeFileSync(file, JSON.stringify({ prompt, answer: r.responseText, summary }, null, 2), { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify(summary));
  } finally {
    await sandbox.cleanup();
    if (cwd && !planOnly) fs.rmSync(cwd, { recursive: true, force: true });
  }
}

if (values.live) fs.mkdirSync(values.out, { mode: 0o700 });
const catalog = values.live ? readCatalog() : undefined;
for (const [index, task] of (planOnly ? planning : investigations).entries()) {
  const order = (index % 2 === 0) === planOnly ? ["before", "after"] : ["after", "before"];
  const saved = diagnostics.rows.find(row => row.id === task.id);
  if (saved?.order.join() !== order.join() ||
      saved.promptSha256 !== createHash("sha256").update(question(task)).digest("hex")) {
    throw new Error("Diagnostic input changed for " + task.id);
  }
  const source = planOnly ? null : fs.mkdtempSync(path.join(os.tmpdir(), "submux-source-"));
  try {
    if (source) prepare(task, source);
    console.log(task.id, order.join(" -> "), timeoutMs, "ms", task.tree ?? "empty directory");
    if (values.live) for (const build of order) await run(task, build, source, catalog);
  } finally {
    if (source) fs.rmSync(source, { recursive: true, force: true });
  }
}
