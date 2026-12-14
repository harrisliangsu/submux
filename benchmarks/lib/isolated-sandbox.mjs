// Separate CLI settings, plugins and run state. Host filesystem access still
// follows the host CLI's permissions. Use a disposable benchmark account.
import { observeMcp, readMcpStages } from "./mcp-observer.mjs";
import { createHash } from "node:crypto";
import { probeDaemonHealth, readDaemonLock, requestDaemonShutdown } from "../../dist/daemon/lifecycle.js";
import { DaemonClient } from "../../dist/mcp/daemon-client.js";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createDefaultConfig, KNOWN_BACKENDS } from "../../dist/shared/schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../..");

// Record the actual build, including local edits that share the same release number.
export function buildDigest(packageRoot = REPO_ROOT) {
  const hash = createHash("sha256");
  for (const dir of ["dist", "plugins"]) {
    const root = path.join(packageRoot, dir);
    for (const file of fs.readdirSync(root, { recursive: true }).sort()) {
      if (dir === "dist" && !file.endsWith(".js")) continue;
      const absolute = path.join(root, file);
      if (fs.lstatSync(absolute).isFile()) hash.update(file).update(fs.readFileSync(absolute));
    }
  }
  return hash.digest("hex");
}

// Fixed analysis weights, not vendor quotes, invoice data or subscription prices.
export const MODEL_PRICING_PER_1M_USD = {
  "gemini-4-neon": { uncachedInput: 2.0, cachedInput: 0.2, output: 12.0 },
  "gemini-4-carbon": { uncachedInput: 1.5, cachedInput: 0.15, output: 10.0 },
  "gemini-4-hydrogen": { uncachedInput: 0.8, cachedInput: 0.08, output: 4.0 },
  "claude-opus-5-5": { uncachedInput: 5.0, cachedInput: 0.5, output: 25.0 },
  "claude-sonnet-5-5": { uncachedInput: 3.0, cachedInput: 0.3, output: 15.0 },
  "gpt-6.2-astra": { uncachedInput: 2.0, cachedInput: 0.2, output: 10.0 },
  "gpt-6-astra": { uncachedInput: 2.0, cachedInput: 0.2, output: 10.0 },
  "gpt-6.2-sol": { uncachedInput: 1.0, cachedInput: 0.1, output: 5.0 },
  "gpt-6.1-terra": { uncachedInput: 1.0, cachedInput: 0.1, output: 5.0 },
  "gpt-6.1-sol": { uncachedInput: 0.8, cachedInput: 0.08, output: 4.0 },
  "codex-auto-review": { uncachedInput: 1.0, cachedInput: 0.1, output: 5.0 },
  "gpt-6-sol": { uncachedInput: 0.6, cachedInput: 0.06, output: 3.0 },
  "gpt-6-luna": { uncachedInput: 0.3, cachedInput: 0.03, output: 1.5 },
  "gpt-5.6-sol": { uncachedInput: 0.5, cachedInput: 0.05, output: 2.5 },
  "gpt-5.6-terra": { uncachedInput: 0.5, cachedInput: 0.05, output: 2.5 },
  "gpt-5.6-luna": { uncachedInput: 0.25, cachedInput: 0.025, output: 1.25 }
};

export function resolveModelPricing(modelSlug) {
  const lower = String(modelSlug ?? "").toLowerCase();
  const stripped = lower.replace(/-(none|low|medium|high|xhigh|max|ultra)$/i, "");
  return Object.hasOwn(MODEL_PRICING_PER_1M_USD, stripped) ? MODEL_PRICING_PER_1M_USD[stripped] : null;
}

/**
 * Computes canonical token counts + BOTH:
 *   1. `estimatedUsd`: Tier-priced API-equivalent USD cost
 *   2. `equalRateUnits`: Model-agnostic equal-rate weighted token units
 *      (1.0 / 1k uncached input, 0.1 / 1k cached input, 6.0 / 1k output)
 */
export function computeCanonicalUsage({
  uncachedInputTokens = 0,
  cachedInputTokens = 0,
  outputTokens = 0,
  thinkingTokens = 0,
  model = "gemini-4-neon"
}) {
  const uncached = Math.max(0, Math.round(uncachedInputTokens));
  const cached = Math.max(0, Math.round(cachedInputTokens));
  const totalInput = uncached + cached;
  const output = Math.max(0, Math.round(outputTokens));
  const thinking = Math.max(0, Math.round(thinkingTokens));

  const rates = resolveModelPricing(model);
  const estimatedUsd = !rates ? null : Number(
    (
      (uncached * rates.uncachedInput +
        cached * rates.cachedInput +
        output * rates.output) /
      1_000_000
    ).toFixed(6)
  );
  const equalRateUnits = Number(
    ((uncached * 1.0 + cached * 0.1 + output * 6.0) / 1000).toFixed(3)
  );

  return {
    uncachedInputTokens: uncached,
    cachedInputTokens: cached,
    totalInputTokens: totalInput,
    outputTokens: output,
    thinkingTokens: thinking,
    totalTokens: totalInput + output,
    cacheHitRatio: totalInput > 0 ? Number((cached / totalInput).toFixed(4)) : 0,
    equalRateUnits,
    estimatedUsd
  };
}

export function sumCanonicalUsages(items) {
  let uncached = 0;
  let cached = 0;
  let output = 0;
  let thinking = 0;
  let usd = 0;
  let units = 0;
  for (const item of items) {
    if (!item) { usd = null; continue; }
    uncached += item.uncachedInputTokens ?? 0;
    cached += item.cachedInputTokens ?? 0;
    output += item.outputTokens ?? 0;
    thinking += item.thinkingTokens ?? 0;
    usd = usd === null || item.estimatedUsd == null ? null : usd + item.estimatedUsd;
    units += item.equalRateUnits ?? 0;
  }
  const totalInput = uncached + cached;
  return {
    uncachedInputTokens: uncached,
    cachedInputTokens: cached,
    totalInputTokens: totalInput,
    outputTokens: output,
    thinkingTokens: thinking,
    totalTokens: totalInput + output,
    cacheHitRatio: totalInput > 0 ? Number((cached / totalInput).toFixed(4)) : 0,
    equalRateUnits: Number(units.toFixed(3)),
    estimatedUsd: usd === null ? null : Number(usd.toFixed(6))
  };
}

/**
 * Creates a strictly isolated Control or Treatment HOME directory.
 */
export function createIsolatedSandbox({
  mode,
  label = mode,
  strategy = "balanced",
  hostRole = "sub-full",
  maxConcurrent = 4,
  traceMcp = false,
  pluginRoot = REPO_ROOT,
  catalog,
  macosKeychain = false,
  realHome = os.homedir()
}) {
  if (mode !== "control" && mode !== "treatment") {
    throw new Error(`Invalid sandbox mode: ${mode}`);
  }

  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), `submux-iso-${label}-`));
  try {
    if (macosKeychain) {
      if (process.platform !== "darwin") throw new Error("--macos-keychain requires macOS");
      const keychains = path.join(realHome, "Library", "Keychains");
      if (!fs.statSync(keychains).isDirectory()) throw new Error("macOS Keychains unavailable");
      fs.mkdirSync(path.join(homeDir, "Library"));
      fs.symlinkSync(keychains, path.join(homeDir, "Library", "Keychains"), "dir");
    }
    return configureHome({ homeDir, mode, strategy, hostRole, maxConcurrent, realHome, traceMcp, catalog, pluginRoot });
  } catch (error) {
    fs.rmSync(homeDir, { recursive: true, force: true });
    throw error;
  }
}

function configureHome({ homeDir, mode, strategy, hostRole, maxConcurrent, realHome, traceMcp, catalog, pluginRoot }) {

  const inherited = ["PATH", "LANG", "LC_ALL", "TERM", "TMPDIR", "TMP", "TEMP", "SystemRoot",
    "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "all_proxy", "no_proxy",
    "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS"];
  const env = {
    ...Object.fromEntries(inherited.filter(k => process.env[k]).map(k => [k, process.env[k]])),
    HOME: homeDir,
    // Prevent accidental lookup of developer's XDG / global agent dirs
    XDG_CONFIG_HOME: path.join(homeDir, ".config"),
    XDG_CACHE_HOME: path.join(homeDir, ".cache"),
    XDG_DATA_HOME: path.join(homeDir, ".local", "share")
  };

  let submuxHome = null;
  let codexHome = null;

  if (mode === "treatment") {
    codexHome = path.join(homeDir, ".codex");
    submuxHome = path.join(homeDir, ".submux");
    fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
    fs.mkdirSync(submuxHome, { recursive: true, mode: 0o700 });

    // Keep login material out of copies, archives and output files.
    const realCodexAuth = path.join(realHome, ".codex", "auth.json");
    if (!fs.existsSync(realCodexAuth)) {
      throw new Error(`Missing Codex auth file at ${realCodexAuth}`);
    }
    fs.symlinkSync(realCodexAuth, path.join(codexHome, "auth.json"), "file");

    const cache = path.join(codexHome, "models_cache.json");
    if (catalog === undefined) {
      const source = path.join(realHome, ".codex", "models_cache.json");
      if (fs.existsSync(source)) fs.copyFileSync(source, cache);
    } else if (catalog !== null) {
      // Supply identical initial bytes to every plugin arm, even across a host cache refresh.
      fs.writeFileSync(cache, catalog, { mode: 0o600 });
    }

    // Never inherit a host's private ranking overrides or empirical telemetry.
    const cfg = createDefaultConfig();
    cfg.enabled = true;
    cfg.daemon.idleExitMs = 15_000;
    cfg.triggerMode = "auto";
    cfg.concurrency.maxConcurrent = maxConcurrent;
    cfg.concurrency.serializeSameWorkspaceWrites = true;
    cfg.concurrency.backendLimits = { codex: maxConcurrent };
    cfg.defaults.permissionCeiling = "workspace-exec";
    cfg.routing.mode = "smart";
    cfg.routing.strategy = strategy;
    cfg.routing.hostRole = hostRole;
    cfg.routing.topModelsPerProvider = 4;
    cfg.routing.pruneInferiorEfforts = true;
    cfg.routing.enableEmpiricalCalibration = false;
    cfg.routing.disabledBackends = KNOWN_BACKENDS.map(b => b.id).filter(id => id !== "codex");
    cfg.routing.modelOverrides = {};

    fs.writeFileSync(path.join(submuxHome, "config.json"), JSON.stringify(cfg, null, 2));

    // Install ONLY the submux plugin into isolated Antigravity home
    const entry = path.join(pluginRoot, "dist", "cli", "index.js");
    execFileSync(
      process.execPath,
      [entry, "init", "--target", "antigravity", "--local", "--home", homeDir],
      { env, stdio: "pipe" }
    );
    const file = path.join(homeDir, ".gemini/config/plugins/submux/mcp_config.json");
    const binding = JSON.parse(fs.readFileSync(file, "utf8")).mcpServers.submux;
    if (binding.args.at(-1) !== "mcp" || fs.realpathSync(binding.args.at(-2)) !== fs.realpathSync(entry)) {
      throw new Error("Plugin does not point to the requested CLI build.");
    }

    env.SUBMUX_HOME = submuxHome;
    env.CODEX_HOME = codexHome;
  }

  // Only close this temporary daemon, via its authenticated API. Never signal
  // an arbitrary PID read from a writable file or remove a live run's workspace.
  const cleanup = async () => {
    const lock = submuxHome && readDaemonLock(submuxHome);
    if (lock && await probeDaemonHealth(lock)) {
      const client = new DaemonClient({
        dataDir: submuxHome, lock,
        ensureDaemon: async () => { throw new Error("Isolated daemon exited"); }
      });
      try {
        const snapshot = await client.getSnapshot({ view: "status", includeModels: false });
        const ids = snapshot.runs.filter(r => ["running", "queued"].includes(r.status)).map(r => r.runId);
        for (const id of ids) await client.cancelRun(id);
        if (ids.length) await client.waitRuns({ runIds: ids, until: "all", waitMs: 10000 });
        if (!(await requestDaemonShutdown(lock)) && await probeDaemonHealth(lock)) {
          throw new Error("Isolated daemon is busy. Retained its temporary workspace.");
        }
      } finally {
        client.close();
      }
    }
    fs.rmSync(homeDir, { recursive: true, force: true });
  };

  return {
    mode,
    homeDir,
    stageFile: traceMcp && submuxHome ? observeMcp(homeDir, submuxHome) : null,
    submuxHome,
    codexHome,
    env,
    cleanup
  };
}

/**
 * Verifies sandbox purity before running benchmarks (`0` plugins/MCPs in Control,
 * ONLY `submux` in Treatment).
 */
export function verifySandboxPurity(sandbox) {
  const raw = execFileSync("agy", ["plugin", "list", "--json"], {
    env: sandbox.env,
    cwd: sandbox.homeDir,
    encoding: "utf8",
    timeout: 20_000
  });
  const plugins = JSON.parse(raw.trim() || "[]");
  if (sandbox.mode === "control") {
    if (plugins.length !== 0) {
      throw new Error("Unexpected plugins in control HOME");
    }
  } else {
    const names = plugins.filter((p) => p.enabled).map((p) => p.name);
    if (names.length !== 1 || names[0] !== "submux") {
      throw new Error(`Treatment sandbox expected ONLY ['submux'], got: ${JSON.stringify(names)}`);
    }
  }
  return plugins;
}

function killProcessTree(child) {
  if (!child?.pid) return;
  try {
    if (process.platform !== "win32") {
      process.kill(-child.pid, "SIGTERM");
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // Ignore
  }
  setTimeout(() => {
    try {
      if (process.platform !== "win32") {
        process.kill(-child.pid, "SIGKILL");
      } else {
        child.kill("SIGKILL");
      }
    } catch {
      // Ignore
    }
  }, 2500).unref();
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Retry only early transport failures with no observed agent or tool activity.
// Include every attempt and backoff in the wall time, within the original budget.
export async function runIsolatedAgyTask({
  prompt,
  cwd,
  sandbox,
  hostModel = "gemini-4-neon-high",
  timeoutMs = 420_000,
  allowSubmuxTools = false,
  shareHostDeadline = false,
  maxZeroTokenRetries = 2,
  onObservation,
  cooldownBeforeMs = 3_000
}) {
  if (cooldownBeforeMs > 0) {
    await sleepMs(cooldownBeforeMs);
  }

  const started = Date.now();
  let zeroTokenRetries = 0;
  while (true) {
    const res = await runIsolatedAgyTaskOnce({
      prompt,
      cwd,
      sandbox,
      hostModel,
      allowSubmuxTools,
      shareHostDeadline,
      onObservation,
      timeoutMs: Math.max(1, timeoutMs - (Date.now() - started))
    });
    const backoffMs = (zeroTokenRetries + 1) * 8_000;
    if (
      !res.timedOut && res.exitCode !== 0 && !res.agentTurns && !res.hostToolCalls &&
      /429|503|stream idle timeout|ECONNRESET/.test(res.stderrSnippet) &&
      Date.now() - started + backoffMs < timeoutMs &&
      res.hostUsage.totalTokens === 0 &&
      res.delegatedRunCount === 0 &&
      zeroTokenRetries < maxZeroTokenRetries
    ) {
      zeroTokenRetries++;
      console.warn(
        `     [transient-0tok-retry ${zeroTokenRetries}/${maxZeroTokenRetries}] agy exited with 0 tokens (${res.resultStatus}); retrying after ${backoffMs / 1000}s...`
      );
      await sleepMs(backoffMs);
      continue;
    }
    return { ...res, zeroTokenRetries, wallMs: Date.now() - started,
      retryMs: Math.max(0, res.startedAtMs - started) };
  }
}

async function runIsolatedAgyTaskOnce({
  prompt,
  cwd,
  sandbox,
  hostModel = "gemini-4-neon-high",
  shareHostDeadline,
  onObservation,
  allowSubmuxTools = false,
  timeoutMs = 420_000
}) {
  const startedAtMs = Date.now();
  if (shareHostDeadline && sandbox.mode === "treatment") {
    // Only this disposable plugin process receives the outer job's deadline.
    const config = path.join(sandbox.homeDir, ".gemini/config/plugins/submux/mcp_config.json");
    const settings = JSON.parse(fs.readFileSync(config, "utf8"));
    const mcp = settings.mcpServers.submux;
    mcp.env = { ...mcp.env, SUBMUX_HOST_DEADLINE_MS: String(startedAtMs + timeoutMs) };
    fs.writeFileSync(config, JSON.stringify(settings));
  }
  // Session-only grants for the isolated plugin's namespaced server. Never
  // expand to other tools, the host account or a blanket permission bypass.
  const allow = ["status", "run", "wait"].map(name => "mcp(submux_submux/submux_" + name + ")");
  const args = [
    ...(allowSubmuxTools && sandbox.mode === "treatment"
      ? ["--settings", JSON.stringify({ permissions: { allow } })] : []),
    "--mode",
    "auto",
    "--output-format",
    "stream-json",
    "--model",
    hostModel,
    "--print",
    prompt
  ];

  // Snapshot existing submux run IDs if reusing a sandbox across tasks (default is fresh sandbox per run)
  const priorRunIds = new Set();
  if (sandbox.submuxHome && fs.existsSync(path.join(sandbox.submuxHome, "state.json"))) {
    try {
      const prior = JSON.parse(fs.readFileSync(path.join(sandbox.submuxHome, "state.json"), "utf8"));
      const priorRuns = Array.isArray(prior.runs) ? prior.runs : Object.values(prior.runs ?? {});
      for (const r of priorRuns) {
        if (r?.runId) priorRunIds.add(r.runId);
      }
    } catch {
      // Ignore
    }
  }

  const outcome = await new Promise((resolve) => {
    const child = spawn("agy", args, {
      cwd,
      env: sandbox.env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdoutBuf = "";
    let stderrText = "";
    const lines = [];
    const capture = line => {
      lines.push(onObservation ? { line, at: Date.now() } : line);
    };
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);
    timer.unref();

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk;
      let idx = stdoutBuf.indexOf("\n");
      while (idx !== -1) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (line) capture(line);
        idx = stdoutBuf.indexOf("\n");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      if (stderrText.length < 32_768) stderrText += chunk;
    });

    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (stdoutBuf.trim()) capture(stdoutBuf.trim());
      resolve({ code, signal, timedOut, lines, stderrText });
    });

    child.once("error", (err) => {
      clearTimeout(timer);
      resolve({
        code: -1,
        signal: null,
        timedOut,
        lines,
        stderrText: `${stderrText}\n${err.message}`.trim()
      });
    });
  });

  const wallMs = Date.now() - startedAtMs;

  // Parse Antigravity CLI NDJSON stream
  let resultStatus = null;
  let responseText = "";
  let resultUsageRaw = null;
  const stepUsages = [];
  let agentTurns = 0;
  let hostToolCalls = 0;
  const toolEvents = { status: 0, run: 0, wait: 0, cancel: 0, failed: 0, unnamed: 0, deniedActions: 0, submuxDenied: 0 };

  for (const entry of outcome.lines) {
    let evt;
    try {
      evt = JSON.parse(onObservation ? entry.line : entry);
    } catch {
      continue;
    }
    if (onObservation) onObservation(evt, entry.at);
    if (evt.event === "step_update" && evt.step_update) {
      const su = evt.step_update;
      if (su.state === "DONE" && su.step_type === "agent_response") {
        agentTurns++;
        if (su.usage) stepUsages.push(su.usage);
      } else if (su.step_type === "tool" && ["DONE", "COMPLETED", "ERROR", "FAILED"].includes(su.state)) {
        hostToolCalls++;
        if (["ERROR", "FAILED"].includes(su.state)) toolEvents.failed++;
        if (!su.tool_name) toolEvents.unnamed++;
        // agy can wrap an MCP invocation in call_mcp_tool. Inspect only the
        // tool identity and denial marker, never log its arguments or errors.
        const wrapper = su.tool_name === "call_mcp_tool";
        let params = su.tool_info?.parameters;
        if (wrapper && typeof params === "string") {
          try { params = JSON.parse(params); } catch { params = null; }
        }
        const tool = wrapper ? params?.ToolName ?? params?.toolName ?? params?.tool_name : su.tool_name;
        const name = String(tool).match(/(?:^|[_.:\/-])submux_(status|run|wait|cancel)$/)?.[1];
        if (name) toolEvents[name]++;
        if (name && ["ERROR", "FAILED"].includes(su.state) &&
            /permission.*denied|denied.*permission/i.test(JSON.stringify(su.tool_info?.error))) {
          toolEvents.submuxDenied++;
        }
      }
    } else if (evt.event === "result" && evt.result) {
      if (Array.isArray(evt.result.denied_actions)) toolEvents.deniedActions = evt.result.denied_actions.length;
      resultStatus = evt.result.status ?? null;
      responseText = evt.result.response ?? "";
      if (evt.result.usage) {
        resultUsageRaw = evt.result.usage;
      }
    }
  }

  // `result.usage` is cumulative across all turns; if run timed out before `result`, sum DONE steps
  let hostUncached = 0;
  let hostCached = 0;
  let hostOutput = 0;
  let hostThinking = 0;
  if (resultUsageRaw) {
    hostUncached = resultUsageRaw.input_tokens ?? 0;
    hostCached = resultUsageRaw.cache_read_tokens ?? resultUsageRaw.cache_read_input_tokens ?? 0;
    hostOutput = resultUsageRaw.output_tokens ?? 0;
    hostThinking = resultUsageRaw.thinking_tokens ?? 0;
  } else {
    for (const u of stepUsages) {
      hostUncached += u.input_tokens ?? 0;
      hostCached += u.cache_read_tokens ?? u.cache_read_input_tokens ?? 0;
      hostOutput += u.output_tokens ?? 0;
      hostThinking += u.thinking_tokens ?? 0;
    }
  }

  const hostUsage = computeCanonicalUsage({
    uncachedInputTokens: hostUncached,
    cachedInputTokens: hostCached,
    outputTokens: hostOutput,
    thinkingTokens: hostThinking,
    model: hostModel
  });

  // Collect Subagent (`submux` -> `codex`) runs & plans if Treatment
  const subagentRuns = [];
  const plans = [];
  if (sandbox.submuxHome) {
    const statePath = path.join(sandbox.submuxHome, "state.json");
    if (fs.existsSync(statePath)) {
      try {
        const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
        const rawRuns = Array.isArray(state.runs) ? state.runs : Object.values(state.runs ?? {});
        for (const r of rawRuns) {
          if (!r?.runId || priorRunIds.has(r.runId)) continue;
          const totalIn = r.usage?.inputTokens ?? 0;
          const cachedIn = Math.min(totalIn, r.usage?.cachedInputTokens ?? 0);
          const uncachedIn = Math.max(0, totalIn - cachedIn);
          const outTok = r.usage?.outputTokens ?? 0;
          const canonical = computeCanonicalUsage({
            uncachedInputTokens: uncachedIn,
            cachedInputTokens: cachedIn,
            outputTokens: outTok,
            model: r.model ?? "unknown"
          });
          subagentRuns.push({
            runId: r.runId,
            status: r.status,
            backend: r.backend,
            model: r.model,
            reasoningEffort: r.reasoningEffort,
            permission: r.permission,
            planId: r.planId ?? null,
            stepId: r.stepId ?? null,
            scenario: r.routingDecision?.scenario ?? null,
            complexity: r.routingDecision?.complexity ?? null,
            timing: r.timing ?? null,
            enqueuedMs: relativeTime(r.enqueuedAt, startedAtMs),
            startedMs: relativeTime(r.startedAt, startedAtMs),
            finishedMs: relativeTime(r.finishedAt, startedAtMs),
            waitReason: r.waitReason ?? null,
            scopeAudit: r.scopeAudit ?? null,
            usage: r.usage && canonical.totalTokens > 0 ? canonical : null
          });
        }
        if (state.plans && typeof state.plans === "object") {
          for (const plan of Object.values(state.plans)) {
            plans.push({
              planId: plan.planId,
              title: plan.title,
              archetype: plan.archetype ?? null,
              source: plan.source,
              horizon: plan.horizon,
              revision: plan.revision,
              status: plan.status,
              stepCount: Array.isArray(plan.steps) ? plan.steps.length : 0,
              steps: (plan.steps ?? []).map((s) => ({
                stepId: s.stepId,
                wave: s.wave,
                executor: s.executor,
                status: s.status,
                writePaths: s.writePaths ?? []
              }))
            });
          }
        }
      } catch (err) {
        throw new Error("Could not read the isolated run state", { cause: err });
      }
    }
  }

  const subagentUsage = sumCanonicalUsages(subagentRuns.map((r) => r.usage));
  const combinedUsage = sumCanonicalUsages([hostUsage, subagentUsage]);

  const hostCompleted = outcome.code === 0 && resultStatus === "SUCCESS" && !outcome.timedOut;
  const hostOutcome = outcome.timedOut ? "timeout" :
    hostCompleted ? (String(responseText).trim() ? "answered" : "empty") :
    outcome.code === -1 ? "launch_error" :
    !agentTurns && !hostToolCalls ? "no_activity" : "interrupted";
  return {
    mcpStages: readMcpStages(sandbox.stageFile),
    hostOutcome,
    startedAtMs,
    exitCode: outcome.code,
    hostCompleted,
    timedOut: outcome.timedOut,
    wallMs,
    resultStatus: outcome.timedOut ? "TIMED_OUT" : (resultStatus ?? (outcome.code === 0 ? "SUCCESS" : "ERROR")),
    agentTurns,
    hostToolCalls,
    toolEvents,
    responseText,
    stderrSnippet: outcome.stderrText ? outcome.stderrText.slice(0, 800) : "",
    usageIncomplete: !resultUsageRaw || hostUsage.totalTokens === 0 ||
      subagentRuns.some(r => !r.usage || ["running", "queued"].includes(r.status)),
    hostUsage,
    subagentUsage,
    combinedUsage,
    delegatedRunCount: subagentRuns.length,
    subagentRuns,
    plans
  };
}

function relativeTime(value, start) {
  const t = Date.parse(value);
  return Number.isFinite(t) ? t - start : null;
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function mean(values) {
  if (!values.length) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}
