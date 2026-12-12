import { spawn } from "node:child_process";

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // EPERM means the process exists even though we cannot signal it directly.
    return code === "EPERM";
  }
}

export function isProcessGroupAlive(pid: number): boolean {
  return Number.isInteger(pid) && pid > 0 &&
    (isProcessAlive(pid) || (process.platform !== "win32" && isProcessAlive(-pid)));
}

function sendPosixSignal(pid: number, signal: NodeJS.Signals): boolean {
  // Prefer signaling the entire process group (-pid) first so grandchildren die too.
  try {
    process.kill(-pid, signal);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ESRCH") {
      // Fall through to try signaling the single PID.
    }
  }

  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

function runTaskkill(args: string[]): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn("taskkill", args, {
      shell: false,
      stdio: "ignore",
      windowsHide: true
    });
    child.once("error", () => resolve());
    child.once("close", () => resolve());
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

/**
 * Terminates a subprocess (and its process tree/group) with SIGTERM, waits up to
 * `graceMs`, and escalates to SIGKILL if still alive (Invariant 5 & 8).
 */
export async function terminateProcessGroup(pid: number, graceMs: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }

  if (process.platform === "win32") {
    await runTaskkill(["/PID", String(pid), "/T"]);
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline && isProcessAlive(pid)) {
      await sleep(25);
    }
    if (isProcessAlive(pid)) {
      await runTaskkill(["/PID", String(pid), "/T", "/F"]);
    }
    return;
  }

  if (!isProcessGroupAlive(pid)) return;
  sendPosixSignal(pid, "SIGTERM");
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && isProcessGroupAlive(pid)) await sleep(25);
  if (isProcessGroupAlive(pid)) sendPosixSignal(pid, "SIGKILL");
}
