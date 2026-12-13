// This arm requests a consultation. The host chooses whether to launch anything.
// Keep only counters and indices into the public fixture, never messages or tool text.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export async function observeHost({ cwd, iso, task, options, start, deadline, command, args, strategy }) {
  const { env, submuxHome, codexHome, homeDir } = iso;
  const skill = fs.readFileSync(new URL("../plugins/shared/skills/submux/SKILL.md", import.meta.url), "utf8")
    .split("---\n").at(-1);
  const prompt = [
    skill, "For this experiment, consult submux_status with cwd, brief:true and the supplied task.",
    "Decide yourself how to do the work. There is no requirement to use workers.",
    "The user priority is " + strategy + ". Use profile coding if delegating.",
    "Task data: " + JSON.stringify(task)
  ].join("\n");
  const environment = { SUBMUX_HOME: submuxHome, CODEX_HOME: codexHome, HOME: homeDir };
  const table = Object.entries(environment).map(([key, value]) => key + "=" + JSON.stringify(value)).join(",");
  const child = spawn("codex", [
    "exec", "--json", "--ephemeral", "--ignore-user-config", "--disable", "multi_agent",
    "-m", options.model, "-s", options.permission, "-c", 'model_reasoning_effort="medium"',
    "-c", "mcp_servers.submux.command=" + JSON.stringify(command),
    "-c", "mcp_servers.submux.args=" + JSON.stringify(args),
    "-c", "mcp_servers.submux.env={" + table + "}",
    "-c", "mcp_servers.submux.tool_timeout_sec=465", "-"
  ], { cwd, env, shell: false, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "ignore"] });
  const closed = new Promise(resolve => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  const host = { answered: false, errors: 0, timedOut: false, calls: 0 };
  const observations = [];
  const stop = signal => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch { /* Process already exited. */ }
  };
  let grace;
  const timer = setTimeout(() => {
    host.timedOut = true;
    stop("SIGTERM");
    grace = setTimeout(() => stop("SIGKILL"), 2500);
  }, Math.max(1, deadline - Date.now()));
  child.stdin.on("error", () => { host.errors++; });
  child.stdin.end(prompt);
  const index = file => task.writePaths.indexOf(file);
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === "turn.completed" && event.usage) {
        const { input_tokens: inputTokens, output_tokens: outputTokens, cached_input_tokens: cachedInputTokens } = event.usage;
        host.usage = { inputTokens, outputTokens, cachedInputTokens, totalTokens: inputTokens + outputTokens };
      }
      if (event.type === "error" || event.type === "turn.failed") host.errors++;
      if (event.type !== "item.completed") continue;
      const item = event.item;
      if (item?.type === "agent_message" && item.text) host.answered = true;
      if (item?.type !== "mcp_tool_call") continue;
      host.calls++;
      if (item.tool !== "submux_status") continue;
      const input = item.arguments?.task;
      const observed = { ms: Date.now() - start, comparisonSent: !!input?.comparison };
      observations.push(observed);
      try {
        const r = JSON.parse(item.result.content[0].text).recommendation;
        observed.action = r.action;
        observed.preference = r.comparison?.prefer;
        observed.groups = r.split?.groups?.map(g => g.map(i => index(input.writePaths[i])));
      } catch { observed.unavailable = true; }
    }
    host.exitCode = await closed;
  } finally {
    clearTimeout(timer);
    clearTimeout(grace);
    stop("SIGKILL");
  }
  const stateFile = path.join(submuxHome, "state.json");
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : {};
  const workers = Object.values(state.runs ?? {}).map(r => ({
    paths: r.writePaths?.map(index), status: r.status, startMs: r.timing?.processStartMs, usage: r.usage
  }));
  return { strategy, observations, workers, host, wallMs: Date.now() - start };
}
