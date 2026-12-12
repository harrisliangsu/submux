// Reproduce one plugin-enabled arm against either build from a source checkout.
// Uses a signed-in agent and runs generated code. See benchmarks/README.md.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SUBMUX_VERSION } from "../dist/shared/schema.js";
import { COMPOSITE_TASKS, createCompositeWorkspace, workspaceChanged } from "./fixtures/order-engine-builder.mjs";
import {
  buildDigest, createIsolatedSandbox, runIsolatedAgyTask, verifySandboxPurity
} from "./lib/isolated-sandbox.mjs";
import { protocol } from "./lib/protocol.mjs";

const [id, ...flags] = process.argv.slice(2);
if (!["C2", "C3"].includes(id) || flags.some(f => !["--dry-run", "--macos-keychain"].includes(f))) {
  throw new Error("Usage: node benchmarks/write-trial.mjs C2|C3 [--dry-run] [--macos-keychain]");
}
const opts = {
  hostModel: "gemini-4-neon-high", strategy: "balanced", hostRole: "sub-full",
  maxConcurrent: 4, timeoutMs: 480000, maxZeroTokenRetries: 0, macosKeychain: flags.includes("--macos-keychain")
};
const task = COMPOSITE_TASKS.find(t => t.id === id);
const build = { version: SUBMUX_VERSION, buildSha256: buildDigest() };

function inspect(cwd, responseText) {
  const git = (...args) => execFileSync("git", args, { cwd, shell: false, encoding: "utf8" }).trim();
  const base = git("rev-list", "--max-parents=0", "HEAD");
  const files = new Set([
    ...git("diff", "--name-only", base).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n")
  ]);
  const count = prefix => [...files].filter(f => f.startsWith(prefix)).length;
  const scope = { workspaceChanged: workspaceChanged(cwd), sourceFiles: count("src/"), testFiles: count("tests/") };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "submux-grader-"));
  try {
    const env = { HOME: tmp, PATH: process.env.PATH, TMPDIR: tmp, USERPROFILE: tmp,
      ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}) };
    const node = (args, input) => execFileSync(process.execPath, args, {
      cwd, env, shell: false, timeout: 60000, encoding: "utf8", stdio: "pipe", input
    });
    const grader = fileURLToPath(new URL("./lib/grade-composite.mjs", import.meta.url));
    let checks = null, tests = null;
    try {
      const result = JSON.parse(node([grader], JSON.stringify({ id, responseText })));
      checks = [result.passedCount, result.totalCount];
    } catch { /* Preserve a missing grade separately from zero passes. */ }
    try {
      const output = node(["--test"]);
      tests = { ok: true, passed: Number(output.match(/# pass (\d+)/)?.[1]) || null };
    } catch { tests = { ok: false }; }
    return { ...scope, checks, tests };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function run() {
  const runtime = protocol("composite", opts, [id]);
  const sandbox = createIsolatedSandbox({ mode: "treatment", label: "trial-" + id, ...opts });
  let cwd, stopped = false;
  try {
    cwd = createCompositeWorkspace("trial-" + id);
    verifySandboxPurity(sandbox);
    const r = await runIsolatedAgyTask({ prompt: task.prompt, cwd, sandbox, ...opts });
    await sandbox.cleanup();
    stopped = true;
    return {
      runtime, ...inspect(cwd, r.responseText), wallMs: r.wallMs, timedOut: r.timedOut,
      hostCompleted: r.hostCompleted, agentTurns: r.agentTurns, toolCalls: r.hostToolCalls,
      toolErrors: r.toolEvents.failed, hasAnswer: Boolean(r.responseText?.trim()),
      delegatedRuns: r.delegatedRunCount, observedTokens: r.combinedUsage.totalTokens || null,
      usageIncomplete: r.usageIncomplete
    };
  } finally {
    if (!stopped) await sandbox.cleanup();
    if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
  }
}

const result = flags.includes("--dry-run") ? { preview: true } : await run();
console.log(JSON.stringify({ ...build, id, ...opts, ...result }, null, 2));
