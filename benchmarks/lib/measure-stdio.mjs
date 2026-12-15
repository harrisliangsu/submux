// Only the isolated experiment uses this transparent stdio relay. It forwards
// the original bytes. Never write arguments, IDs, payloads or errors to disk.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const fd = fs.openSync(path.join(process.env.SUBMUX_HOME, "call-times"),
  fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW);
const calls = new Map();
const record = data => fs.writeSync(fd, JSON.stringify(data) + "\n");
const child = spawn(process.execPath, process.argv.slice(2), { shell: false, stdio: ["pipe", "pipe", "inherit"] });
const tools = new Set(["submux_run", "submux_status", "submux_wait", "submux_cancel"]);

function listen(stream, receive) {
  createInterface({ input: stream, crlfDelay: Infinity }).on("line", line => {
    const at = Date.now();
    try { receive(JSON.parse(line), at); } catch { /* malformed lines still pass through */ }
  });
}
listen(process.stdin, (msg, start) => {
  if (msg.method !== "tools/call" || !tools.has(msg.params?.name)) return;
  const { name, arguments: args } = msg.params;
  const kind = name === "submux_run" && args?.op === "assist" ? "assist" : name.slice(7);
  const call = { kind, start, watch: args?.watch === true,
    limit: Number.isSafeInteger(args?.waitMs) && args.waitMs >= 0 ? args.waitMs : null };
  calls.set(msg.id, call);
  record(call);
});
listen(child.stdout, (msg, end) => {
  const call = calls.get(msg.id);
  if (!call || msg.method) return;
  calls.delete(msg.id);
  const result = msg.result;
  const body = result?.structuredContent;
  const text = result?.content?.[0]?.text;
  const runs = body?.runs ?? [];
  const checks = Array.isArray(runs) ? runs.flatMap(r => r?.sourceCheck ?? []) : [];
  const sum = key => checks.reduce((n, c) => n + (Array.isArray(c?.[key]) ? c[key].length : 0), 0);
  record({ ...call, end, ...(checks.length ? { matched: sum("matched"), mismatched: sum("mismatched") } : {}), bytes: typeof text === "string" ? Buffer.byteLength(text) : 0,
    failed: !!msg.error || !!result?.isError, done: body?.done === true,
    evidence: Array.isArray(runs) && runs.some(r => r?.resultText?.length > 0) });
});
child.stdin.on("error", () => process.stdin.destroy());
child.on("close", code => { process.stdin.destroy(); process.exitCode = code ?? 1; });
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
