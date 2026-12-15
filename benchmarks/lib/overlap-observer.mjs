import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Measure only this benchmark's own MCP server. The host uses the same CLI,
// session grants, prompts and wire protocol for both plugin builds.
export function measureCalls(sandbox) {
  if (!sandbox.submuxHome) return;
  const file = path.join(sandbox.homeDir, ".gemini/config/plugins/submux/mcp_config.json");
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  config.mcpServers.submux.args.unshift(fileURLToPath(new URL("./measure-stdio.mjs", import.meta.url)));
  fs.writeFileSync(path.join(sandbox.submuxHome, "call-times"), "", { flag: "wx", mode: 0o600 });
  fs.writeFileSync(file, JSON.stringify(config));
}

// Only classify references to the public source files in these two problems.
// A host read of a cited file is not necessarily a redundant investigation.
const paths = ["sphinx/domains/python.py", "sphinx/ext/autodoc/__init__.py", "sphinx/util/inspect.py",
  "django/core/serializers/python.py", "django/core/serializers/json.py", "django/core/serializers/xml_serializer.py"];
const mentions = text => paths.flatMap((p, i) => text.includes(p) ? [i] : []);

// Local, per-host ordinal only. A repeated request says nothing about whether
// the previous tool output was complete or the second check was necessary.
function readWindow(parameters, ids) {
  let params = parameters;
  if (typeof params === "string") {
    try { params = JSON.parse(params); } catch { return {}; }
  }
  if (!params || typeof params !== "object") return {};
  const p = Object.fromEntries(Object.entries(params).map(([key, v]) => [key.toLowerCase().replaceAll("_", ""), v]));
  const file = p.absolutepath ?? p.filepath ?? p.path;
  if (typeof file !== "string" || !file) return {};
  if (!ids.has(file)) ids.set(file, ids.size);
  const start = Number(p.startline), end = Number(p.endline);
  const bounded = Number.isSafeInteger(start) && start > 0 && Number.isSafeInteger(end) && end >= start;
  return { file: ids.get(file), ...(bounded ? { start, end } : {}) };
}

export function observeHost(windows = false) {
  const ids = new Map();
  const events = [];
  const observe = (evt, at) => {
    const step = evt.step_update;
    if (evt.event === "result") events.push({ kind: "result", at });
    if (!step || !["DONE", "COMPLETED", "ERROR", "FAILED"].includes(step.state)) return;
    if (step.step_type === "agent_response") events.push({ kind: "turn", at });
    if (step.step_type !== "tool") return;
    const tool = String(step.tool_name ?? "");
    if (tool === "call_mcp_tool" || tool.includes("submux_")) return;
    const read = /^(?:read_file|view_file|view_file_outline)$/.test(tool);
    events.push({ kind: read ? "read" : "other", at,
      ...(windows && read ? { ok: ["DONE", "COMPLETED"].includes(step.state),
        ...(tool === "view_file_outline" ? {} : readWindow(step.tool_info?.parameters, ids)) } : {}),
      ...(read ? { files: mentions(JSON.stringify(step.tool_info?.parameters ?? {})) } : {}) });
  };
  return { events, observe };
}

// Retain just the starting line of numbered references in the six public
// source files. A location in an answer is not a worker tool observation.
export function locations(text) {
  const out = [];
  const clean = text.replaceAll("\\", "").replaceAll("`", "");
  for (const [file, name] of paths.entries()) {
    const pattern = new RegExp(name.replace(".", "\\.") + "[:#]L?([1-9][0-9]{0,5})\\b", "g");
    const numbers = new Set([...clean.matchAll(pattern)].map(m => Number(m[1])));
    for (const line of numbers) out.push([file, line]);
  }
  return out;
}

function evidence(record) {
  const effort = record?.reasoningEffort;
  return {
    effort: ["minimal", "low", "medium", "high", "xhigh"].includes(effort) ? effort : "other",
    locations: locations(record?.resultText ?? "")
  };
}

export function trace(sandbox, result, events, handoff = false) {
  const dir = sandbox.submuxHome, start = result.startedAtMs;
  const records = dir ? fs.readFileSync(path.join(dir, "call-times"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
  const state = dir && path.join(dir, "state.json");
  const runs = state && fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, "utf8")).runs : {};
  return {
    calls: records.map(r => ({ ...r, start: r.start - start, ...(r.end == null ? {} : { end: r.end - start }) })),
    events: events.map(e => ({ ...e, at: e.at - start })),
    workers: result.subagentRuns.map(r => ({
      status: r.status, permission: r.permission, start: r.startedMs, end: r.finishedMs,
      queued: r.enqueuedMs, processMs: r.timing?.processStartMs ?? null,
      firstEventMs: r.timing?.firstEventMs ?? null, files: mentions(runs?.[r.runId]?.resultText ?? ""),
      units: r.usage?.equalRateUnits ?? null,
      ...(handoff ? evidence(runs?.[r.runId]) : {})
    }))
  };
}
