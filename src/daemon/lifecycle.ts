import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DaemonLockSchema, SUBMUX_VERSION } from "../shared/schema.js";
import type { DaemonLock } from "../shared/types.js";

export interface DaemonHealthResponse {
  ok: boolean;
  pid: number;
  port: number;
  version: string;
  startedAt: string;
  uptimeMs: number;
  activeRuns: number;
  runningRuns: number;
  queuedRuns: number;
  activeConnections: number;
  guardedShutdown?: boolean;
  recoveredStaleRunIds: string[];
}

export interface IdleShutdownMonitorOptions {
  getIdleExitMs: () => number;
  hasActiveWork: () => boolean;
  onIdleExit: () => void | Promise<void>;
}

export interface EnsureDaemonRunningOptions {
  dataDir?: string;
  version?: string;
  daemonEntryPath?: string;
  extraArgs?: string[];
  env?: NodeJS.ProcessEnv;
  startupTimeoutMs?: number;
  pollIntervalMs?: number;
  /**
   * Optional custom spawner (useful for tests or embedded daemon startup).
   * Defaults to spawning a detached `node <daemonEntryPath> daemon` process
   * with `shell: false`.
   */
  spawnDaemon?: () => void;
}

export interface EnsureDaemonRunningResult {
  lock: DaemonLock;
  health: DaemonHealthResponse;
  spawned: boolean;
  hotSwapped: boolean;
  upgradeDeferred?: boolean;
}

export function resolveSubmuxHome(overrideDir?: string): string {
  const raw = overrideDir ?? process.env.SUBMUX_HOME ?? path.join(os.homedir(), ".submux");
  return path.resolve(raw);
}

export function getDaemonLockPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), "daemon.lock");
}

function getStartupLockPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), "daemon.starting.lock");
}

export function generateDaemonToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function writeDaemonLock(dataDir: string, lock: DaemonLock): DaemonLock {
  const validated = DaemonLockSchema.parse(lock);
  const lockPath = getDaemonLockPath(dataDir);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // Publish the complete file atomically without replacing another owner's lock.
  const tmp = lockPath + "." + crypto.randomUUID() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(validated) + "\n", { mode: 0o600, flag: "wx" });
  try {
    fs.linkSync(tmp, lockPath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return validated;
}

function ownerHasExited(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    // EPERM and unknown errors cannot establish that a process is gone.
    return (err as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export function readDaemonLock(dataDir: string): DaemonLock | undefined {
  const lockPath = getDaemonLockPath(dataDir);
  if (!fs.existsSync(lockPath)) {
    return undefined;
  }
  try {
    const raw = fs.readFileSync(lockPath, "utf8");
    const parsed = DaemonLockSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function removeDaemonLockIfOwned(
  dataDir: string,
  owner: Pick<DaemonLock, "pid" | "token">
): boolean {
  const current = readDaemonLock(dataDir);
  if (!current) {
    return false;
  }
  if (current.pid !== owner.pid || current.token !== owner.token) {
    return false;
  }
  try {
    fs.rmSync(getDaemonLockPath(dataDir), { force: true });
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function probeDaemonHealth(
  lock: DaemonLock,
  timeoutMs = 1_500
): Promise<DaemonHealthResponse | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${lock.port}/health`, {
      method: "GET",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${lock.token}`
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
      return undefined;
    }
    const body = (await res.json()) as DaemonHealthResponse;
    if (!body || body.ok !== true || body.pid !== lock.pid || body.port !== lock.port ||
        body.startedAt !== lock.startedAt || body.version !== lock.version) {
      return undefined;
    }
    return body;
  } catch {
    return undefined;
  }
}

export async function requestDaemonShutdown(
  lock: DaemonLock,
  timeoutMs = 3_000
): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${lock.port}/api/shutdown`, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${lock.token}`
      },
      signal: AbortSignal.timeout(Math.min(timeoutMs, 1_500))
    });
    if (!res.ok) {
      return false;
    }
  } catch {
    return false;
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const stillUp = await probeDaemonHealth(lock, 300);
    if (!stillUp) {
      return true;
    }
    await sleep(40);
  }
  return false;
}

function tryAcquireStartupLock(dataDir: string, staleAfterMs = 15_000): boolean {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const startupPath = getStartupLockPath(dataDir);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(startupPath, "wx", 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), "utf8");
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw err;
      }
      // Clean up a stale startup lock left by a crashed launcher.
      try {
        const stat = fs.statSync(startupPath);
        const stale = Date.now() - stat.mtimeMs > staleAfterMs;
        if (stale) {
          const raw = fs.readFileSync(startupPath, "utf8");
          let pid: number | undefined;
          try {
            pid = JSON.parse(raw)?.pid;
          } catch {
            // An interrupted launcher can leave its temporary election file empty.
          }
          if (pid && Number.isSafeInteger(pid) && pid > 0 && !ownerHasExited(pid)) return false;
          const current = fs.statSync(startupPath);
          if (stat.ino !== current.ino || stat.mtimeMs !== current.mtimeMs) return false;
          fs.rmSync(startupPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      return false;
    }
  }

  return false;
}

function releaseStartupLock(dataDir: string): void {
  try {
    fs.rmSync(getStartupLockPath(dataDir), { force: true });
  } catch {
    // Ignore cleanup errors.
  }
}

function spawnDetachedDaemonProcess(
  dataDir: string,
  daemonEntryPath: string,
  extraArgs: string[] = [],
  env?: NodeJS.ProcessEnv
): void {
  const args = [daemonEntryPath, "daemon", "--data-dir", dataDir, ...extraArgs];
  // Invariant 8: always spawn subprocesses with shell: false.
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    shell: false,
    windowsHide: true,
    env: {
      ...process.env,
      ...env,
      // The launching host's clock must not reach other clients or nested workers.
      SUBMUX_HOST_DEADLINE_MS: undefined,
      SUBMUX_HOME: dataDir
    }
  });
  child.unref();
}

function parseSemverTuple(raw: string): [number, number, number] | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(raw.trim());
  if (!m) return undefined;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * Returns true when the running daemon's version satisfies `expectedVersion`:
 * exact match OR a newer semver release (prevents older in-memory MCP processes
 * from repeatedly killing/downgrading a freshly upgraded daemon).
 */
export function isDaemonVersionCompatible(runningVersion: string, expectedVersion: string): boolean {
  if (runningVersion === expectedVersion) return true;
  const runVer = parseSemverTuple(runningVersion);
  const expVer = parseSemverTuple(expectedVersion);
  if (!runVer || !expVer) return false;
  if (runVer[0] !== expVer[0]) return runVer[0] > expVer[0];
  if (runVer[1] !== expVer[1]) return runVer[1] > expVer[1];
  return runVer[2] >= expVer[2];
}

/**
 * Ensures a single local `submuxd` instance matching `version` (or newer) is running on
 * `127.0.0.1`, spawning on demand or gracefully hot-swapping upward on older versions.
 */
export async function ensureDaemonRunning(
  options: EnsureDaemonRunningOptions = {}
): Promise<EnsureDaemonRunningResult> {
  const dataDir = resolveSubmuxHome(options.dataDir);
  const expectedVersion = options.version ?? SUBMUX_VERSION;
  const startupTimeoutMs = options.startupTimeoutMs ?? 10_000;
  const pollIntervalMs = options.pollIntervalMs ?? 50;

  const deadline = Date.now() + startupTimeoutMs;
  let hotSwapped = false;

  // A fast read is sufficient for reuse. Only the elected launcher may retire an owner.
  const existingLock = readDaemonLock(dataDir);
  if (existingLock && isDaemonVersionCompatible(existingLock.version, expectedVersion)) {
    const health = await probeDaemonHealth(existingLock, Math.min(startupTimeoutMs, 1_500));
    if (health) return { lock: existingLock, health, spawned: false, hotSwapped };
  }

  while (!tryAcquireStartupLock(dataDir)) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for concurrent submuxd startup.");
    await sleep(pollIntervalMs);
  }
  try {
    while (true) {
      const lock = readDaemonLock(dataDir);
      if (!lock) {
        if (fs.existsSync(getDaemonLockPath(dataDir))) {
          throw new Error("Cannot determine the owner of daemon.lock. Check the existing daemon.");
        }
        break;
      }
      const health = await probeDaemonHealth(lock, 500);
      if (!health) {
        if (ownerHasExited(lock.pid)) {
          removeDaemonLockIfOwned(dataDir, lock);
        } else {
          await sleep(pollIntervalMs);
        }
      } else if (isDaemonVersionCompatible(health.version, expectedVersion)) {
        return { lock, health, spawned: false, hotSwapped };
      } else {
        // Older protocols cannot reject a shutdown that races a new enqueue.
        if (health.activeRuns || !health.guardedShutdown || !(await requestDaemonShutdown(lock))) {
          return { lock, health, spawned: false, hotSwapped, upgradeDeferred: true };
        }
        // The old owner releases its own lock after closing its listener. A failed
        // health probe alone is never evidence that it has finished writing.
        hotSwapped = true;
      }
      if (Date.now() >= deadline) {
        throw new Error("Timed out waiting for the existing submuxd owner. Its lock was preserved.");
      }
    }

    if (options.spawnDaemon) {
      options.spawnDaemon();
    } else {
      const entry = options.daemonEntryPath ??
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../cli/index.js");
      spawnDetachedDaemonProcess(dataDir, entry, options.extraArgs, options.env);
    }
    while (Date.now() < deadline) {
      const lock = readDaemonLock(dataDir);
      if (lock) {
        const health = await probeDaemonHealth(lock, 500);
        if (health && isDaemonVersionCompatible(health.version, expectedVersion)) {
          return { lock, health, spawned: true, hotSwapped };
        }
      }
      await sleep(pollIntervalMs);
    }
    throw new Error(`Timed out waiting ${startupTimeoutMs}ms for submuxd to start.`);
  } finally {
    releaseStartupLock(dataDir);
  }
}

/**
 * Monitors daemon activity and triggers graceful shutdown once no active/queued
 * runs and no active SSE/MCP connections remain for `idleExitMs` (Invariant 8).
 */
export class IdleShutdownMonitor {
  private readonly getIdleExitMs: () => number;
  private readonly hasActiveWork: () => boolean;
  private readonly onIdleExit: () => void | Promise<void>;

  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private triggered = false;

  constructor(options: IdleShutdownMonitorOptions) {
    this.getIdleExitMs = options.getIdleExitMs;
    this.hasActiveWork = options.hasActiveWork;
    this.onIdleExit = options.onIdleExit;
  }

  public get isArmed(): boolean {
    return this.timer !== undefined;
  }

  public get hasTriggered(): boolean {
    return this.triggered;
  }

  public touch(): void {
    this.evaluate();
  }

  public evaluate(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.stopped) {
      return;
    }
    if (this.hasActiveWork()) {
      return;
    }

    const delayMs = this.getIdleExitMs();
    if (!Number.isFinite(delayMs) || delayMs <= 0) {
      return;
    }

    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.stopped || this.hasActiveWork()) {
        return;
      }
      this.stopped = true;
      this.triggered = true;
      void this.onIdleExit();
    }, delayMs);
    this.timer.unref();
  }

  public stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
