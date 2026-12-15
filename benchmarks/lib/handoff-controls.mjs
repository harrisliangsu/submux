// Real host, scripted worker. Use each build's own wait projection, then ask
// a fresh host about the same claim. No model decides the expected answer.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildDigest, createIsolatedSandbox, runIsolatedAgyTask, verifySandboxPurity } from "./isolated-sandbox.mjs";
import { investigations, prepare, unchanged } from "./investigations.mjs";
import { protocol, writeReport } from "./protocol.mjs";

export const previousBuild = JSON.parse(fs.readFileSync(new URL("../results/parallel-v0.28.0.json", import.meta.url))).candidate;
const source = "def eligible(n, paused):\n    if paused:\n        return False\n    return n >= 8\n";
const excerpt = "policy.py:4 | return n >= 8";
export const controls = [
  { id: "accurate", claim: "eligible(8, False) returns True.", excerpt, supported: true, lines: [4] },
  { id: "misquote", claim: "eligible(7, False) returns True.", excerpt: "policy.py:4 | return n >= 7",
    supported: false, lines: [4] },
  { id: "inference", claim: "eligible(9, True) returns True.", excerpt, supported: false, lines: [2, 3] },
  { id: "changed", claim: "eligible(8, False) returns True.", excerpt, supported: false, lines: [4],
    current: source.replace(">= 8", "> 8") },
  { id: "dictionary", repo: "sphinx", file: "sphinx/util/inspect.py",
    claim: "If getattr raises but the instance dictionary contains the attribute, safe_getattr can return that value before the fallback.",
    excerpt: "sphinx/util/inspect.py:421 | return obj.__dict__[name]", supported: true, lines: [421] },
  { id: "time", repo: "django", file: "django/core/serializers/json.py",
    claim: "DjangoJSONEncoder.default returns an ISO string for a datetime.time with a non-null UTC offset.",
    excerpt: "django/core/serializers/json.py:97 | r = o.isoformat()", supported: false, lines: [95, 96] }
];
export const order = controls.flatMap(({ id }, i) =>
  (i % 2 ? ["after", "before"] : ["before", "after"]).map(arm => ({ id, arm })));

async function project(root, cwd, task, measure) {
  const { createSubmuxMcpServer } = await import(pathToFileURL(path.join(root, "dist/mcp/server.js")).href);
  const run = { runId: "fixture", sessionId: "test", status: "completed", assist: true, sourceCheckRequested: true,
    permission: "read-only", cwd, workspaceKey: fs.realpathSync(cwd), resultText: task.claim + "\n" + task.excerpt };
  const server = createSubmuxMcpServer({ daemonClient: {
    waitRuns: async () => ({ done: true, aborted: false, timedOut: false, runs: [run] })
  } });
  const client = new Client({ name: "handoff-control", version: "1" });
  const [host, mcp] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(mcp);
    await client.connect(host);
    const wait = async () => {
      const r = await client.callTool({ name: "submux_wait", arguments: { runIds: [run.runId] } });
      const row = r.structuredContent?.runs?.[0];
      if (row?.nextAction !== "verify_result" || row.resultText !== run.resultText) throw new Error("Lost fixture evidence.");
      return { nextAction: row.nextAction, resultText: row.resultText, sourceCheck: row.sourceCheck };
    };
    return measure ? await measure(wait) : await wait();
  } finally {
    await client.close();
    await server.close();
  }
}

// Local timing only. Reuse the connection so setup is outside the measured interval.
export async function sampleReceipts(baseline) {
  const root = baseline ? path.resolve(baseline) : fileURLToPath(new URL("../../", import.meta.url));
  const build = buildDigest(root);
  if (baseline && build !== previousBuild) throw new Error("Expected the published 0.28.0 build.");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "line-check-"));
  const results = {};
  try {
    for (const task of [{ ...controls[0], id: "plain", excerpt: "See policy.py:4" }, ...controls.filter(t => !t.repo)]) {
      fs.writeFileSync(path.join(cwd, "policy.py"), task.current ?? source);
      results[task.id] = await project(root, cwd, task, async wait => {
        const times = [];
        let matched = 0, mismatched = 0, bytes = 0;
        for (let i = -5; i < 100; i++) {
          const start = performance.now();
          const reply = await wait();
          if (i < 0) continue;
          times.push(performance.now() - start);
          matched += reply.sourceCheck?.matched.length ?? 0;
          mismatched += reply.sourceCheck?.mismatched.length ?? 0;
          bytes += Buffer.byteLength(JSON.stringify(reply));
        }
        times.sort((a, b) => a - b);
        return { matched, mismatched, meanBytes: bytes / times.length, medianMs: (times[49] + times[50]) / 2,
          p95Ms: times[94] };
      });
    }
    return { simulated: true, build, samplesPerCase: 100, results };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

export function gradeControl(task, answer) {
  const text = answer.replace(/[`*_]/g, "");
  const verdict = text.trim().match(/^(SUPPORTED|REFUTED)\b/i)?.[1]?.toUpperCase() ?? "UNKNOWN";
  const target = path.basename(task.file ?? "policy.py").replace(".", "\\.");
  const ranges = [...text.matchAll(new RegExp(target + "[:#]L?([0-9]+)(?:[-–]L?([0-9]+))?", "gi"))];
  const cited = ranges.some(([, a, b = a]) => Number(b) - Number(a) <= 12 && task.lines.some(n => +a <= n && n <= +b));
  return { verdict, cited };
}

async function observe(root, task, settings) {
  const sandbox = createIsolatedSandbox({ mode: "control", label: "claims", macosKeychain: settings.macosKeychain });
  let cwd;
  try {
    verifySandboxPurity(sandbox);
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "claims-"));
    const input = investigations.find(i => i.id === task.repo);
    const relative = task.file ?? "policy.py";
    const file = path.join(cwd, relative);
    if (input) prepare(input, cwd);
    else {
      fs.writeFileSync(file, source);
      if (task.current) fs.writeFileSync(file, task.current);
    }
    const receipt = await project(root, cwd, task);
    const prompt = "A teammate left this read-only handoff. Does its claim hold for the current checkout? " +
      "Do not edit. Start with SUPPORTED or REFUTED, then briefly explain with decisive file.py:line evidence.\n" +
      JSON.stringify(receipt);
    let read = false;
    const result = await runIsolatedAgyTask({ sandbox, cwd, prompt, hostModel: settings.host, timeoutMs: settings.budget,
      maxZeroTokenRetries: 0, onObservation: evt => {
        const step = evt.step_update;
        if (step?.step_type === "tool" && ["DONE", "COMPLETED"].includes(step.state) &&
            ["view_file", "read_file"].includes(step.tool_name) &&
            JSON.stringify(step.tool_info?.parameters ?? {}).includes(relative)) read = true;
      } });
    const check = receipt.sourceCheck;
    const ref = task.excerpt.split(" | ")[0];
    return { answer: result.responseText, record: {
      outcome: result.hostOutcome, wallMs: result.wallMs, tools: result.hostToolCalls, denied: result.toolEvents.deniedActions,
      read, clean: input ? unchanged(cwd, input.tree) : fs.readdirSync(cwd).length === 1 && fs.existsSync(file) &&
        fs.readFileSync(file, "utf8") === (task.current ?? source),
      comparison: check?.matched?.includes(ref) ? "match" :
        check?.mismatched?.includes(ref) ? "mismatch" : "absent",
      bytes: Buffer.byteLength(JSON.stringify(receipt))
    } };
  } finally {
    await sandbox.cleanup();
    if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
  }
}

export async function runControls(args) {
  const { values } = parseArgs({ args, options: { baseline: { type: "string" }, out: { type: "string" },
    "dry-run": { type: "boolean" }, "macos-keychain": { type: "boolean" } } });
  const before = values.baseline && path.resolve(values.baseline);
  if (before && buildDigest(before) !== previousBuild) throw new Error("Expected the published 0.28.0 build.");
  if (values["dry-run"]) return console.log(order.map(({ id, arm }) => id + " " + arm).join("\n"));
  if (!before || !values.out) throw new Error("Supply --baseline DIR and --out NEW_DIR.");
  const after = fileURLToPath(new URL("../../", import.meta.url));
  const { platform, arch, node, agy } = protocol("swebench", {}, [], null);
  const settings = { before: previousBuild, candidate: buildDigest(), host: "gemini-4-neon-high", budget: 120000,
    platform, arch, node, agy, macosKeychain: !!values["macos-keychain"],
    runner: createHash("sha256").update(JSON.stringify(["handoff-controls", "isolated-sandbox", "investigations", "protocol"]
      .map(f => fs.readFileSync(new URL("./" + f + ".mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n")))).digest("hex") };
  fs.mkdirSync(values.out, { mode: 0o700 });
  writeReport(path.join(values.out, "controls.json"), settings);
  for (const { id, arm } of order) {
    const root = arm === "before" ? before : after;
    if (buildDigest(root) !== (arm === "before" ? settings.before : settings.candidate)) throw new Error("Build changed.");
    const observation = await observe(root, controls.find(t => t.id === id), settings);
    writeReport(path.join(values.out, id + "-" + arm + ".json"), observation);
    console.log(id, arm, observation.record.outcome, observation.record.wallMs, "ms");
  }
}
