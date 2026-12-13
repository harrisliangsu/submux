import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BackendProbeResult } from "../shared/types.js";
import type { AdapterStreamEvent } from "./types.js";

const DEFAULT_MAX_PROBE_BYTES = 512 * 1024;
const DEFAULT_MAX_STDERR_CHARS = 16_384;

export const TRANSIENT_PROBE_ERROR_TTL_MS = 5_000;
export const STALE_READY_FALLBACK_MAX_AGE_MS = 10 * 60_000;
export const STALE_READY_RECHECK_TTL_MS = 15_000;

export interface LastReadyProbeRecord {
  result: BackendProbeResult;
  capturedAt: number;
}

export function canReuseLastReadyProbe(
  lastReady: LastReadyProbeRecord | undefined,
  now: number,
  force?: boolean,
  maxAgeMs = STALE_READY_FALLBACK_MAX_AGE_MS
): lastReady is LastReadyProbeRecord {
  return !force && lastReady !== undefined && now - lastReady.capturedAt <= maxAgeMs;
}

export function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  // This delay is part of an awaited retry or cleanup. In a standalone
  // CLI there may be no other live handle after the first process exits.
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ProbeCommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface ResolveBinaryOptions {
  binaryName: string;
  explicitPath?: string;
  envVarName?: string;
  extraCandidateDirs?: string[];
  env?: NodeJS.ProcessEnv;
  enableLoginShellFallback?: boolean;
  probeTimeoutMs?: number;
}

export function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveAbsoluteExecutable(candidate: string): string | undefined {
  const trimmed = candidate.trim();
  if (!trimmed) return undefined;
  const resolved = path.resolve(trimmed);
  if (isExecutableFile(resolved)) {
    return resolved;
  }
  if (process.platform === "win32") {
    for (const ext of [".exe", ".cmd", ".bat"]) {
      if (!resolved.toLowerCase().endsWith(ext) && isExecutableFile(`${resolved}${ext}`)) {
        return `${resolved}${ext}`;
      }
    }
  }
  return undefined;
}

export function resolveSpawnInvocation(
  binaryPath: string,
  args: string[]
): { command: string; args: string[] } {
  if (/\.[cm]?js$/i.test(binaryPath)) return { command: process.execPath, args: [binaryPath, ...args] };
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(binaryPath)) {
    const comspec = process.env.ComSpec || "cmd.exe";
    return {
      command: comspec,
      args: ["/d", "/s", "/c", binaryPath, ...args]
    };
  }
  return { command: binaryPath, args };
}

export function runProbeCommand(
  binaryPath: string,
  args: string[],
  opts: {
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    maxBytes?: number;
  } = {}
): Promise<ProbeCommandResult> {
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_PROBE_BYTES;
  const invocation = resolveSpawnInvocation(binaryPath, args);

  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(invocation.command, invocation.args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
    } catch (err) {
      resolve({
        code: null,
        signal: null,
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        timedOut: false
      });
      return;
    }

    const killChild = (sig: NodeJS.Signals): void => {
      try {
        if (child.pid && process.platform !== "win32") {
          process.kill(-child.pid, sig);
        } else {
          child.kill(sig);
        }
      } catch {
        // Already exited.
      }
    };

    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      killChild("SIGTERM");
      killTimer = setTimeout(() => killChild("SIGKILL"), 600);
      killTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ code, signal, stdout, stderr, timedOut });
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes >= maxBytes) return;
      const slice = chunk.subarray(0, Math.max(0, maxBytes - stdoutBytes));
      stdoutBytes += slice.length;
      stdout += slice.toString("utf8");
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= maxBytes) return;
      const slice = chunk.subarray(0, Math.max(0, maxBytes - stderrBytes));
      stderrBytes += slice.length;
      stderr += slice.toString("utf8");
    });

    child.once("error", (err) => {
      stderr = stderr ? `${stderr}\n${err.message}` : err.message;
      finish(null, null);
    });

    child.once("close", (code, signal) => {
      finish(code, signal);
    });
  });
}

export async function resolveCliBinary(opts: ResolveBinaryOptions): Promise<string | undefined> {
  const env = opts.env ?? process.env;
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir();

  // 1. Explicit constructor option or env override.
  const explicit = opts.explicitPath ?? (opts.envVarName ? env[opts.envVarName] : undefined);
  if (explicit) {
    return resolveAbsoluteExecutable(explicit);
  }

  // 2. PATH entries.
  const pathRaw = env.PATH ?? env.Path ?? "";
  const pathDirs = pathRaw.split(path.delimiter).filter(Boolean);
  const commonDirs =
    process.platform === "win32"
      ? [
          path.join(home, "AppData", "Roaming", "npm"),
          path.join(home, ".local", "bin"),
          ...(opts.extraCandidateDirs ?? [])
        ]
      : [
          path.join(home, ".local", "bin"),
          "/opt/homebrew/bin",
          "/usr/local/bin",
          path.join(home, ".npm-global", "bin"),
          path.join(home, ".volta", "bin"),
          path.join(home, ".bun", "bin"),
          ...(opts.extraCandidateDirs ?? [])
        ];

  const seenDirs = new Set<string>();
  const allDirs = [...pathDirs, ...commonDirs];
  const exeNames =
    process.platform === "win32"
      ? [`${opts.binaryName}.exe`, `${opts.binaryName}.cmd`, `${opts.binaryName}.bat`, opts.binaryName]
      : [opts.binaryName];

  for (const dir of allDirs) {
    const resolvedDir = path.resolve(dir);
    if (seenDirs.has(resolvedDir)) continue;
    seenDirs.add(resolvedDir);
    for (const exe of exeNames) {
      const candidate = path.join(resolvedDir, exe);
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  // 3. Login shell fallback on POSIX (for GUI-launched daemons missing user PATH).
  if (process.platform !== "win32" && (opts.enableLoginShellFallback ?? true)) {
    const shell = env.SHELL || "/bin/zsh";
    if (isExecutableFile(shell)) {
      const res = await runProbeCommand(
        shell,
        ["-lc", `command -v ${opts.binaryName}`],
        { timeoutMs: Math.min(3_000, opts.probeTimeoutMs ?? 5_000), env }
      );
      if (res.code === 0) {
        const line = res.stdout.trim().split(/\r?\n/)[0]?.trim();
        if (line && path.isAbsolute(line) && isExecutableFile(line)) {
          return line;
        }
      }
    }
  }

  return undefined;
}

export function formatProbeFailure(
  label: string,
  binaryPath: string,
  run: ProbeCommandResult,
  operation = "version check"
): string {
  if (run.timedOut) {
    return `${label} at '${binaryPath}' timed out during ${operation}.`;
  }
  if (run.signal) {
    return `${label} at '${binaryPath}' was terminated by signal ${run.signal}.`;
  }
  const errLine = run.stderr.trim().split(/\r?\n/)[0]?.trim();
  if (errLine) {
    return `${label}: ${errLine.slice(0, 220)}`;
  }
  return `${label} at '${binaryPath}' exited with code ${run.code ?? "unknown"}.`;
}

export function hasNonEmptyFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 2;
  } catch {
    return false;
  }
}

export function readJsonFileSafe(filePath: string): Record<string, unknown> | undefined {
  try {
    if (!fs.existsSync(filePath)) return undefined;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export interface StreamingCliProcessOptions {
  binaryPath: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  stdinText?: string;
  signal: AbortSignal;
  registerChildPid?: (pid: number) => void;
  onLine: (line: string) => void;
  onEvent?: (ev: AdapterStreamEvent) => void;
}

export interface StreamingCliProcessOutcome {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  aborted: boolean;
}

export function runStreamingCliProcess(
  opts: StreamingCliProcessOptions
): Promise<StreamingCliProcessOutcome> {
  if (opts.signal.aborted) return Promise.resolve({ code: null, signal: null, stderr: "", aborted: true });
  const invocation = resolveSpawnInvocation(opts.binaryPath, opts.args);

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdoutBuffer = "";
    let stderrText = "";

    const child = spawn(invocation.command, invocation.args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: [opts.stdinText !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true
    });

    if (child.pid) {
      opts.registerChildPid?.(child.pid);
    }

    const onAbort = (): void => {
      try {
        if (child.pid && process.platform !== "win32") {
          process.kill(-child.pid, "SIGTERM");
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        // Ignore if already exited.
      }
    };

    const cleanup = (): void => {
      opts.signal.removeEventListener("abort", onAbort);
    };

    opts.signal.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      let nlIdx = stdoutBuffer.indexOf("\n");
      while (nlIdx !== -1) {
        const line = stdoutBuffer.slice(0, nlIdx).replace(/\r$/, "");
        stdoutBuffer = stdoutBuffer.slice(nlIdx + 1);
        if (line.trim()) {
          opts.onLine(line);
        }
        nlIdx = stdoutBuffer.indexOf("\n");
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (stderrText.length < DEFAULT_MAX_STDERR_CHARS) {
        stderrText += text.slice(0, DEFAULT_MAX_STDERR_CHARS - stderrText.length);
      }
    });

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.once("close", (code, sig) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (stdoutBuffer.trim()) {
        opts.onLine(stdoutBuffer.replace(/\r$/, ""));
      }
      resolve({
        code,
        signal: sig,
        stderr: stderrText.trim(),
        aborted: opts.signal.aborted
      });
    });

    if (opts.stdinText !== undefined && child.stdin) {
      child.stdin.end(opts.stdinText);
    }
  });
}

export function extractTextFromContentBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === "string") {
      parts.push(block);
    } else if (block && typeof block === "object") {
      const rec = block as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string") {
        parts.push(rec.text);
      }
    }
  }
  return parts.join("");
}

export function summarizeToolArgs(args: unknown): string {
  if (typeof args === "string") return args.slice(0, 180);
  if (!args || typeof args !== "object") return "";
  const rec = args as Record<string, unknown>;
  const preferred =
    rec.command ?? rec.cmd ?? rec.path ?? rec.file_path ?? rec.pattern ?? rec.query ?? rec.url;
  if (typeof preferred === "string") {
    return preferred.slice(0, 180);
  }
  try {
    return JSON.stringify(rec).slice(0, 180);
  } catch {
    return "";
  }
}
