// Loaded only by the two plugin arms in a three-way trial. No arguments,
// responses, file names, error messages or run identifiers enter this stream.
import { channel } from "node:diagnostics_channel";
import fs from "node:fs";
import path from "node:path";

export const stages = [
  "loaded", "initialized", "status", "direct", "single", "plan", "submit", "wait", "submit_error", "wait_error",
  "deadline", "budget", "assist", "assist_skipped"
];

export function observeMcp(home, dataDir) {
  const file = path.join(dataDir, "mcp-stages");
  fs.writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  const config = path.join(home, ".gemini/config/plugins/submux/mcp_config.json");
  const settings = JSON.parse(fs.readFileSync(config, "utf8"));
  const preload = new URL(import.meta.url);
  preload.searchParams.set("observe", "1");
  settings.mcpServers.submux.args.unshift("--import", preload.href);
  fs.writeFileSync(config, JSON.stringify(settings));
  return file;
}

export function readMcpStages(file) {
  if (!file) return null;
  const counts = Object.fromEntries(stages.map(name => [name, 0]));
  try {
    const events = fs.readFileSync(file, "utf8").split("\n");
    for (const event of events) if (Object.hasOwn(counts, event)) counts[event]++;
    return counts;
  } catch { return null; }
}

if (new URL(import.meta.url).searchParams.has("observe") && process.env.SUBMUX_HOME) {
  try {
    const file = path.join(process.env.SUBMUX_HOME, "mcp-stages");
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW);
    const record = event => {
      if (!stages.includes(event)) return;
      try { fs.writeSync(fd, event + "\n"); } catch { /* Observation must never stop a submission. */ }
    };
    record("loaded");
    channel("submux.delegation").subscribe(record);
  } catch { /* No observation if the isolated sink is missing. */ }
}
