import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { terminateProcessGroup } from "../daemon/process-kill.js";
import { SubmuxError } from "../shared/types.js";
import { resolveSpawnInvocation } from "./process-utils.js";
import type { AdapterRunRequest, AdapterRunResult } from "./types.js";

interface Peer {
  send(message: object): void;
  ready(): void;
  close(result: AdapterRunResult): void;
}

// The owning adapter handles protocol state, IDs, approval requests and completion.
export function runJsonPeer(
  req: AdapterRunRequest, binary: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal,
  start: (peer: Peer) => (line: string) => void
): Promise<AdapterRunResult> {
  signal.throwIfAborted();
  req.checkSteering?.();
  const invocation = resolveSpawnInvocation(binary, args);
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: req.cwd, env, shell: false, detached: process.platform !== "win32",
      windowsHide: true, stdio: "pipe"
    });
    if (child.pid) req.registerChildPid?.(child.pid);
    const lines = createInterface({ input: child.stdout });
    child.stderr.resume();
    let finished = false;
    let result: AdapterRunResult | undefined;
    let error: Error | undefined;
    let reap: NodeJS.Timeout | undefined;
    const handshake = setTimeout(() => fail("Timed out opening the live session."), 30000);

    function stop() {
      if (finished) return;
      finished = true;
      req.registerSteer?.(undefined);
      clearTimeout(handshake);
      child.stdin.end();
      reap = setTimeout(() => {
        if (child.pid) void terminateProcessGroup(child.pid, req.cancelGraceMs ?? 3000);
      }, 1000);
      reap.unref();
    }
    function fail(message: string) {
      if (!finished) error = new SubmuxError("BACKEND_UNAVAILABLE", message, 502);
      stop();
    }
    const abort = () => fail("Run cancelled.");
    signal.addEventListener("abort", abort, { once: true });
    child.on("error", () => fail("Could not start the live session."));
    child.stdin.on("error", () => fail("Live session input closed."));
    child.stdout.on("error", () => fail("Live session output closed."));
    child.once("close", () => {
      stop();
      clearTimeout(reap);
      lines.close();
      signal.removeEventListener("abort", abort);
      if (signal.aborted) return reject(new SubmuxError("CANCELLED", "Run cancelled.", 499));
      if (!result || error) return reject(error ?? new SubmuxError("INTERNAL_ERROR", "Live session ended early.", 502));
      resolve(result);
    });
    try {
      const receive = start({
        send(message) {
          if (finished || !child.stdin.writable || signal.aborted) throw new Error("Session closed.");
          child.stdin.write(JSON.stringify(message) + "\n");
        },
        ready() { clearTimeout(handshake); },
        close(value) { result = value; stop(); }
      });
      lines.on("line", line => {
        if (finished || !line.trim()) return;
        try { receive(line); }
        catch (err) { fail(err instanceof SubmuxError ? err.message : "Invalid live session response."); }
      });
    } catch { fail("Failed to initialize the live session."); }
  });
}
