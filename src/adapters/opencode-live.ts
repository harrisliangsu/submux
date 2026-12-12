import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { terminateProcessGroup } from "../daemon/process-kill.js";
import { SubmuxError } from "../shared/types.js";
import { resolveSpawnInvocation, runStreamingCliProcess, type StreamingCliProcessOptions } from "./process-utils.js";
import type { AdapterRunRequest } from "./types.js";

// Use a private authenticated service for this run only. Never attach to the
// user's background service or start execution if the target already settled.
export async function runOpenCodeLive(req: AdapterRunRequest, opts: StreamingCliProcessOptions, onNewStep: () => void) {
  const { signal } = opts;
  signal.throwIfAborted();
  const password = randomUUID();
  const env = { ...opts.env, OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_SERVER_PASSWORD: password };
  const headers = { authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64") };
  const invocation = resolveSpawnInvocation(opts.binaryPath, ["serve", "--hostname", "127.0.0.1", "--port", "0", "--stdio"]);
  const child = spawn(invocation.command, invocation.args, {
    cwd: req.cwd, env, shell: false, detached: process.platform !== "win32",
    windowsHide: true, stdio: "pipe"
  });
  if (child.pid) req.registerChildPid?.(child.pid);
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  const lines = createInterface({ input: child.stdout });
  const stop = () => child.stdin.end();
  signal.addEventListener("abort", stop, { once: true });
  child.stderr.resume();
  child.stdin.on("error", () => {});
  const unavailable = () => new SubmuxError("BACKEND_UNAVAILABLE", "OpenCode private service unavailable.", 502);
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(unavailable()), 15000);
      const fail = () => { clearTimeout(timer); reject(unavailable()); };
      child.once("error", fail);
      child.stdout.once("error", fail);
      child.once("close", fail);
      lines.once("line", line => {
        clearTimeout(timer);
        try {
          const { url } = JSON.parse(line);
          if (typeof url === "string" && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(url) &&
              new URL(url).origin === url) return resolve(url);
        } catch { /* invalid address */ }
        fail();
      });
    });
    const probe = await fetch(url + "/api/session", {
      redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(5000)])
    });
    await probe.body?.cancel();
    if (probe.status !== 401) throw unavailable();
    req.checkSteering?.();
    let session: string | undefined;
    let mismatch = false;
    let steered = false;
    const guard = new AbortController();
    const outcome = await runStreamingCliProcess({
      ...opts, env, args: ["run", "--server", url, ...opts.args.slice(1)],
      signal: AbortSignal.any([signal, guard.signal]),
      onLine(line) {
        const event = parseStep(line);
        if (event && !mismatch) {
          if ((session && event !== session) || (req.backendThreadId && req.backendThreadId !== event)) {
            mismatch = true;
            req.registerSteer!(undefined);
            guard.abort();
            return;
          }
          if (steered) {
            steered = false;
            onNewStep();
          }
          if (!session) {
            session = event;
            req.registerSteer!(async text => {
              const result = await fetch(url + "/api/session/" + encodeURIComponent(event) + "/prompt", {
                method: "POST", redirect: "error", headers: { ...headers, "content-type": "application/json" },
                body: JSON.stringify({ delivery: "steer", text, resume: false }),
                signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])
              });
              if (result.status >= 400 && result.status < 500) return "rejected";
              const message = (await result.json() as { data?: Record<string, unknown> }).data;
              if (!result.ok || message?.sessionID !== event || message.type !== "user" ||
                  message.delivery !== "steer" || !message.id) return "uncertain";
              steered = true;
              return "accepted";
            });
          }
        }
        opts.onLine(line);
      }
    });
    if (mismatch) throw unavailable();
    return outcome;
  } finally {
    req.registerSteer!(undefined);
    signal.removeEventListener("abort", stop);
    lines.close();
    stop();
    const timer = setTimeout(() => {
      if (child.pid) void terminateProcessGroup(child.pid, req.cancelGraceMs ?? 3000);
    }, 1000);
    await closed;
    clearTimeout(timer);
    if (child.pid) req.releaseChildPid?.(child.pid);
  }
}

function parseStep(line: string): string | undefined {
  try {
    const event = JSON.parse(line);
    if (event.type === "step_start" && typeof event.sessionID === "string" &&
        /^ses_[a-zA-Z0-9_-]+$/.test(event.sessionID)) return event.sessionID;
  } catch { /* non-protocol output */ }
  return undefined;
}
