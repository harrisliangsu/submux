import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DaemonLockSchema, SUBMUX_VERSION } from "../shared/schema.js";
import type { DaemonLock } from "../shared/types.js";
import { atomicWriteFileSync } from "./store.js";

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
  atomicWriteFileSync(lockPath, `${JSON.stringify(validated, null, 2)}\n`, 0o600);
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(lockPath, 0o600);
    } catch {
      // Best-effort permission hardening.
    }
  }
  return validated;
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
      headers: {
        Authorization: `Bearer ${lock.token}`
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
      return undefined;
    }
    const body = (await res.json()) as DaemonHealthResponse;
    if (!body || body.ok !== true) {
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
        if (Date.now() - stat.mtimeMs > staleAfterMs) {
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

  let hotSwapped = false;

  const existingLock = readDaemonLock(dataDir);
  if (existingLock) {
    const health = await probeDaemonHealth(existingLock);
    if (health) {
      if (isDaemonVersionCompatible(health.version, expectedVersion)) {
        return { lock: existingLock, health, spawned: false, hotSwapped: false };
      }
      await requestDaemonShutdown(existingLock);
      removeDaemonLockIfOwned(dataDir, existingLock);
      hotSwapped = true;
    } else {
      // Stale daemon.lock from an unclean shutdown.
      removeDaemonLockIfOwned(dataDir, existingLock);
    }
  }

  const deadline = Date.now() + startupTimeoutMs;
  const acquiredStarter = tryAcquireStartupLock(dataDir);

  if (acquiredStarter) {
    try {
      // Double-check after winning startup lock in case another process just finished starting.
      const racedLock = readDaemonLock(dataDir);
      if (racedLock) {
        const racedHealth = await probeDaemonHealth(racedLock);
        if (racedHealth && isDaemonVersionCompatible(racedHealth.version, expectedVersion)) {
          return { lock: racedLock, health: racedHealth, spawned: false, hotSwapped };
        }
      }

      if (options.spawnDaemon) {
        options.spawnDaemon();
      } else {
        const entry =
          options.daemonEntryPath ??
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

  // Another process is currently starting submuxd; wait for it to become healthy.
  while (Date.now() < deadline) {
    const lock = readDaemonLock(dataDir);
    if (lock) {
      const health = await probeDaemonHealth(lock, 500);
      if (health && isDaemonVersionCompatible(health.version, expectedVersion)) {
        return { lock, health, spawned: false, hotSwapped };
      }
    }
    await sleep(pollIntervalMs);
  }

  throw new Error(
    `Timed out waiting ${startupTimeoutMs}ms for concurrent submuxd startup to complete.`
  );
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
