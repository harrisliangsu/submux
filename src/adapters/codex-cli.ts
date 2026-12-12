import { runCodexLive } from "./codex-live.js";
import { checkBackendInstance } from "../shared/backend-instance.js";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findNearestGitRoot } from "../daemon/workspace-lock.js";
import {
  SubmuxError,
  type BackendModelInfo,
  type BackendProbeResult,
  type PermissionLevel,
  type RunUsage
} from "../shared/types.js";
import type {
  AdapterRunRequest,
  AdapterRunResult,
  AdapterStreamEvent,
  BackendAdapter
} from "./types.js";

const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

export const CODEX_SUPPORTED_PERMISSIONS: readonly PermissionLevel[] = [
  "read-only",
  "workspace-write",
  "workspace-exec",
  "full-access"
] as const;

export interface CodexCliAdapterOptions {
  binaryPath?: string;
  codexHome?: string;
  cacheTtlMs?: number;
  probeTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  enableLoginShellFallback?: boolean;
}

export interface ParsedCodexEvent {
  events: AdapterStreamEvent[];
  threadId?: string;
  agentMessageText?: string;
  diffLine?: string;
  usage?: RunUsage;
  errorMessage?: string;
}

function isExecutableFile(filePath: string): boolean {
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

function getCommonCodexPaths(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
  if (process.platform === "win32") {
    const appData = env.APPDATA ?? path.join(home, "AppData", "Roaming");
    return [
      path.join(appData, "npm", "codex.cmd"),
      path.join(appData, "npm", "codex.exe"),
      path.join(home, ".local", "bin", "codex.exe")
    ];
  }

  return [
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    path.join(home, ".local", "bin", "codex"),
    path.join(home, ".npm-global", "bin", "codex"),
    path.join(home, ".volta", "bin", "codex"),
    path.join(home, ".asdf", "shims", "codex"),
    path.join(home, ".mise", "shims", "codex")
  ];
}

function resolveSpawnCommand(
  binaryPath: string,
  args: string[]
): { command: string; args: string[] } {
  const lower = binaryPath.toLowerCase();

  // Direct Node scripts work cross-platform (including Windows without shell:true).
  if (lower.endsWith(".mjs") || lower.endsWith(".cjs") || lower.endsWith(".js")) {
    return { command: process.execPath, args: [binaryPath, ...args] };
  }

  // On Windows, resolve standard npm .cmd shims to their underlying Node JS entry
  // so Node 22 never hits EINVAL on .cmd with shell: false.
  if (process.platform === "win32" && (lower.endsWith(".cmd") || lower.endsWith(".bat"))) {
    try {
      const content = fs.readFileSync(binaryPath, "utf8");
      const shimDir = path.dirname(binaryPath);
      const jsMatch = /"([^"\r\n]+\.(?:m?js|cjs))"/i.exec(content);
      if (jsMatch?.[1]) {
        const resolvedJs = jsMatch[1]
          .replace(/%~dp0\\?/gi, `${shimDir}${path.sep}`)
          .replace(/%dp0%\\?/gi, `${shimDir}${path.sep}`);
        if (fs.existsSync(resolvedJs)) {
          return { command: process.execPath, args: [resolvedJs, ...args] };
        }
      }
    } catch {
      // Fall back to direct invocation below.
    }
  }

  return { command: binaryPath, args };
}

function runCommandCapture(
  binaryPath: string,
  args: string[],
  opts: { timeoutMs: number; env: NodeJS.ProcessEnv; cwd?: string }
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const invocation = resolveSpawnCommand(binaryPath, args);

    // Invariant 8: always spawn subprocesses with shell: false.
    const child = spawn(invocation.command, invocation.args, {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: opts.env,
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      windowsHide: true
    });

    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore kill error on already exited process.
      }
      finish(null);
    }, opts.timeoutMs);
    timer.unref();

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", () => finish(null));
    child.once("close", (code) => finish(code));
  });
}

function normalizeModelCatalog(raw: unknown): BackendModelInfo[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { models?: unknown }).models)
      ? (raw as { models: unknown[] }).models
      : [];

  const models: BackendModelInfo[] = [];
  const seen = new Set<string>();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const slugRaw = obj.slug ?? obj.id ?? obj.model;
    if (typeof slugRaw !== "string" || !slugRaw.trim()) continue;
    const slug = slugRaw.trim();
    if (seen.has(slug)) continue;
    seen.add(slug);

    const displayNameRaw = obj.displayName ?? obj.display_name ?? obj.name;
    const displayName =
      typeof displayNameRaw === "string" && displayNameRaw.trim()
        ? displayNameRaw.trim()
        : undefined;

    const effortsRaw =
      obj.supportedReasoningEfforts ??
      obj.supported_reasoning_efforts ??
      obj.supported_reasoning_levels ??
      obj.reasoning_levels ??
      obj.reasoningEfforts;

    const efforts: string[] = [];
    if (Array.isArray(effortsRaw)) {
      for (const entry of effortsRaw) {
        if (typeof entry === "string" && entry.trim()) {
          efforts.push(entry.trim());
        } else if (entry && typeof entry === "object") {
          const effortVal =
            (entry as Record<string, unknown>).effort ??
            (entry as Record<string, unknown>).level ??
            (entry as Record<string, unknown>).id;
          if (typeof effortVal === "string" && effortVal.trim()) {
            efforts.push(effortVal.trim());
          }
        }
      }
    }

    models.push({
      slug,
      ...(displayName ? { displayName } : {}),
      supportedReasoningEfforts: [...new Set(efforts)]
    });
  }

  return models;
}

function readModelsFromCodexHome(codexHome: string): BackendModelInfo[] {
  const cachePath = path.join(codexHome, "models_cache.json");
  if (fs.existsSync(cachePath)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      const models = normalizeModelCatalog(parsed);
      if (models.length > 0) {
        return models;
      }
    } catch {
      // Ignore malformed cache file and fall through.
    }
  }

  const configTomlPath = path.join(codexHome, "config.toml");
  if (fs.existsSync(configTomlPath)) {
    try {
      const toml = fs.readFileSync(configTomlPath, "utf8");
      const modelMatch = /^\s*model\s*=\s*"([^"]+)"/m.exec(toml);
      const effortMatch = /^\s*model_reasoning_effort\s*=\s*"([^"]+)"/m.exec(toml);
      if (modelMatch?.[1]) {
        return [
          {
            slug: modelMatch[1].trim(),
            supportedReasoningEfforts: effortMatch?.[1] ? [effortMatch[1].trim()] : []
          }
        ];
      }
    } catch {
      // Ignore unreadable config.toml.
    }
  }

  return [];
}

export function mapPermissionToCodexArgs(permission: PermissionLevel): string[] {
  switch (permission) {
    case "read-only":
      return ["--sandbox", "read-only"];
    case "workspace-write":
      return ["--sandbox", "workspace-write"];
    case "workspace-exec":
      // Codex CLI >= 0.175 removed `--full-auto`; pair workspace-write sandbox
      // with explicit non-interactive approval policy instead.
      return ["--sandbox", "workspace-write", "-c", "approval_policy=never"];
    case "full-access":
      return ["--sandbox", "danger-full-access"];
  }
}

export function buildCodexExecArgs(req: AdapterRunRequest): string[] {
  const permissionArgs = mapPermissionToCodexArgs(req.permission);
  const insideGitRepo = findNearestGitRoot(req.cwd) !== undefined;
  const skipGitArgs = insideGitRepo ? [] : ["--skip-git-repo-check"];

  if (req.backendThreadId) {
    // Place parent `codex exec` options (`--sandbox`, `--cd`, `-c`) BEFORE `resume`
    // because `codex exec resume` itself rejects `--sandbox` and `--cd`.
    return [
      "exec",
      ...permissionArgs,
      "--cd",
      req.cwd,
      "resume",
      req.backendThreadId,
      "--json",
      "--model",
      req.model,
      "-c",
      `model_reasoning_effort=${req.reasoningEffort}`,
      ...skipGitArgs,
      "-"
    ];
  }

  return [
    "exec",
    "--json",
    "--model",
    req.model,
    "-c",
    `model_reasoning_effort=${req.reasoningEffort}`,
    ...permissionArgs,
    "--cd",
    req.cwd,
    ...skipGitArgs,
    "-"
  ];
}

function asNumber(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

export function parseCodexJsonLine(line: string): ParsedCodexEvent | undefined {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }

  if (!parsed || typeof parsed !== "object") {
    return undefined;
  }

  const obj = parsed as Record<string, unknown>;
  const type = typeof obj.type === "string" ? obj.type : undefined;
  if (!type) {
    return undefined;
  }

  if (type === "thread.started") {
    const threadId = typeof obj.thread_id === "string" ? obj.thread_id : undefined;
    return {
      ...(threadId ? { threadId } : {}),
      events: [
        {
          type: "phase",
          message: "thread.started",
          ...(threadId ? { data: { threadId } } : {})
        }
      ]
    };
  }

  if (type === "turn.started") {
    return {
      events: [{ type: "phase", message: "turn.started" }]
    };
  }

  if (type === "turn.completed") {
    const rawUsage = obj.usage as Record<string, unknown> | undefined;
    let usage: RunUsage | undefined;
    if (rawUsage && typeof rawUsage === "object") {
      const inputTokens = asNumber(rawUsage.input_tokens);
      const outputTokens = asNumber(rawUsage.output_tokens);
      const cachedInputTokens = asNumber(rawUsage.cached_input_tokens);
      const totalTokens =
        asNumber(rawUsage.total_tokens) ??
        (inputTokens !== undefined && outputTokens !== undefined
          ? inputTokens + outputTokens
          : undefined);
      usage = {
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
        ...(totalTokens !== undefined ? { totalTokens } : {})
      };
    }

    return {
      ...(usage ? { usage } : {}),
      events: usage
        ? [{ type: "usage", data: usage as Record<string, unknown> }]
        : [{ type: "phase", message: "turn.completed" }]
    };
  }

  if (type === "turn.failed" || type === "error") {
    const errObj = obj.error as Record<string, unknown> | string | undefined;
    const message =
      typeof obj.message === "string"
        ? obj.message
        : typeof errObj === "string"
          ? errObj
          : errObj && typeof errObj.message === "string"
            ? errObj.message
            : "Codex execution error";
    return {
      errorMessage: message,
      events: [{ type: "error", message }]
    };
  }

  if (type === "item.started" || type === "item.updated" || type === "item.completed") {
    const item = obj.item as Record<string, unknown> | undefined;
    if (!item || typeof item !== "object") {
      return undefined;
    }
    const itemType = typeof item.type === "string" ? item.type : "";
    const itemId = typeof item.id === "string" ? item.id : undefined;

    if (itemType === "reasoning") {
      const text = typeof item.text === "string" ? item.text : "";
      if (!text) return undefined;
      return {
        events: [
          {
            type: "thinking",
            message: text,
            ...(itemId ? { data: { itemId } } : {})
          }
        ]
      };
    }

    if (itemType === "agent_message") {
      const text = typeof item.text === "string" ? item.text : "";
      if (!text) return undefined;
      return {
        ...(type === "item.completed" ? { agentMessageText: text } : {}),
        events: [
          {
            type: "delta",
            message: text,
            data: {
              ...(itemId ? { itemId } : {}),
              completed: type === "item.completed"
            }
          }
        ]
      };
    }

    if (itemType === "command_execution") {
      const command = typeof item.command === "string" ? item.command : "command";
      if (type === "item.started") {
        return {
          events: [
            {
              type: "tool_start",
              message: command,
              data: { ...(itemId ? { itemId } : {}), tool: "command_execution", command }
            }
          ]
        };
      }
      if (type === "item.completed") {
        const exitCode = asNumber(item.exit_code);
        const status = typeof item.status === "string" ? item.status : undefined;
        return {
          events: [
            {
              type: "tool_end",
              message: command,
              data: {
                ...(itemId ? { itemId } : {}),
                tool: "command_execution",
                command,
                ...(exitCode !== undefined ? { exitCode } : {}),
                ...(status ? { status } : {})
              }
            }
          ]
        };
      }
      return undefined;
    }

    if (itemType === "mcp_tool_call" || itemType === "web_search") {
      const label =
        typeof item.tool === "string"
          ? item.tool
          : typeof item.query === "string"
            ? item.query
            : itemType;
      if (type === "item.started") {
        return {
          events: [
            {
              type: "tool_start",
              message: label,
              data: { ...(itemId ? { itemId } : {}), tool: itemType }
            }
          ]
        };
      }
      if (type === "item.completed") {
        return {
          events: [
            {
              type: "tool_end",
              message: label,
              data: {
                ...(itemId ? { itemId } : {}),
                tool: itemType,
                ...(typeof item.status === "string" ? { status: item.status } : {})
              }
            }
          ]
        };
      }
      return undefined;
    }

    if (itemType === "file_change" && type === "item.completed") {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const summaryLines: string[] = [];
      for (const change of changes) {
        if (!change || typeof change !== "object") continue;
        const c = change as Record<string, unknown>;
        const kind = typeof c.kind === "string" ? c.kind : "update";
        const filePath = typeof c.path === "string" ? c.path : "unknown";
        summaryLines.push(`${kind}: ${filePath}`);
      }
      const summary = summaryLines.join("\n") || "file_change";
      return {
        diffLine: summary,
        events: [
          {
            type: "diff_summary",
            message: summary,
            data: { ...(itemId ? { itemId } : {}), changes }
          }
        ]
      };
    }
  }

  return undefined;
}

export class CodexCliAdapter implements BackendAdapter {
  public readonly id = "codex" as const;
  public steeringMethod() { return "native" as const; }
  public readonly supportedPermissions = CODEX_SUPPORTED_PERMISSIONS;

  private readonly binaryPathOverride?: string;
  private readonly codexHome: string;
  private readonly cacheTtlMs: number;
  private readonly probeTimeoutMs: number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly enableLoginShellFallback: boolean;

  private cachedProbe?: { result: BackendProbeResult; expiresAt: number };

  constructor(options: CodexCliAdapterOptions = {}) {
    this.env = options.env ?? process.env;
    this.binaryPathOverride = options.binaryPath ?? this.env.SUBMUX_CODEX_PATH;
    this.codexHome =
      options.codexHome ??
      this.env.CODEX_HOME ??
      path.join(this.env.HOME ?? os.homedir(), ".codex");
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.enableLoginShellFallback = options.enableLoginShellFallback ?? true;
  }

  public async probe(opts: { force?: boolean } = {}): Promise<BackendProbeResult> {
    const now = Date.now();
    if (!opts.force && this.cachedProbe && now < this.cachedProbe.expiresAt) {
      return structuredClone(this.cachedProbe.result);
    }

    const probedAt = new Date(now).toISOString();
    const binaryPath = await this.resolveCodexBinary();

    if (!binaryPath) {
      const unavailable: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "not_installed",
        authHint: "codex login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Codex CLI binary ('codex') was not found in PATH or common install locations.",
        probedAt
      };
      this.cachedProbe = { result: unavailable, expiresAt: now + this.cacheTtlMs };
      return structuredClone(unavailable);
    }

    const versionRun = await runCommandCapture(binaryPath, ["--version"], {
      timeoutMs: this.probeTimeoutMs,
      env: this.env
    });

    if (versionRun.code !== 0) {
      const failed: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "error",
        authHint: "codex login",
        binaryPath,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error:
          versionRun.stderr.trim() ||
          `Codex CLI at '${binaryPath}' failed --version check (exit code ${versionRun.code ?? "timeout"}).`,
        probedAt
      };
      this.cachedProbe = { result: failed, expiresAt: now + this.cacheTtlMs };
      return structuredClone(failed);
    }

    const version = versionRun.stdout.trim().split(/\r?\n/)[0]?.trim() || "unknown";
    let models = readModelsFromCodexHome(this.codexHome);

    if (models.length === 0) {
      const modelsRun = await runCommandCapture(binaryPath, ["models", "--json"], {
        timeoutMs: this.probeTimeoutMs,
        env: this.env
      });
      if (modelsRun.code === 0 && modelsRun.stdout.trim()) {
        try {
          models = normalizeModelCatalog(JSON.parse(modelsRun.stdout));
        } catch {
          // Non-JSON or unsupported subcommand; keep empty catalog without failing probe.
        }
      }
    }

    const authFile = path.join(this.codexHome, "auth.json");
    const hasAuthFile = fs.existsSync(authFile) && fs.statSync(authFile).size > 2;
    const hasEnvAuth = Boolean(this.env.OPENAI_API_KEY?.trim() || this.env.CODEX_API_KEY?.trim());

    if (models.length === 0 && !hasAuthFile && !hasEnvAuth) {
      const unauth: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "unauthenticated",
        configuredProviders: [],
        authHint: "codex login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Codex CLI is not signed in. Run 'codex login' or set OPENAI_API_KEY.",
        probedAt
      };
      this.cachedProbe = { result: unauth, expiresAt: now + this.cacheTtlMs };
      return structuredClone(unauth);
    }

    const result: BackendProbeResult = {
      backend: this.id,
      available: true,
      status: "ready",
      configuredProviders: [hasEnvAuth && !hasAuthFile ? "openai (env)" : "openai-codex"],
      authHint: "codex login",
      binaryPath,
      version,
      supportedPermissions: [...this.supportedPermissions],
      models,
      probedAt
    };

    this.cachedProbe = { result, expiresAt: now + this.cacheTtlMs };
    return structuredClone(result);
  }

  public async run(
    req: AdapterRunRequest,
    onEvent: (ev: AdapterStreamEvent) => void,
    signal: AbortSignal
  ): Promise<AdapterRunResult> {
    if (signal.aborted) {
      throw new SubmuxError("CANCELLED", "Run aborted before starting codex.", 499);
    }

    const probeResult = await this.probe();
    checkBackendInstance(req.backendInstance, probeResult);
    if (!probeResult.available || !probeResult.binaryPath) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probeResult.error ?? "Codex CLI is unavailable.",
        503,
        { backend: this.id }
      );
    }

    const binaryPath = probeResult.binaryPath;
    if (req.registerSteer) {
      const sandbox = req.permission === "read-only" ? "read-only" :
        req.permission === "full-access" ? "danger-full-access" : "workspace-write";
      return runCodexLive(req, resolveSpawnCommand(binaryPath, ["app-server", "--listen", "stdio://"]),
        this.env, sandbox, onEvent, signal);
    }
    const args = buildCodexExecArgs(req);
    const invocation = resolveSpawnCommand(binaryPath, args);

    return new Promise<AdapterRunResult>((resolve, reject) => {
      // Invariant 8: always spawn with shell: false.
      const child = spawn(invocation.command, invocation.args, {
        cwd: req.cwd,
        env: this.env,
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true
      });

      if (child.pid) {
        req.registerChildPid?.(child.pid);
      }

      let stdoutBuffer = "";
      let stderrText = "";
      let threadId = req.backendThreadId;
      let lastAgentMessage: string | undefined;
      const diffLines: string[] = [];
      let usage: RunUsage | undefined;
      let lastStreamError: string | undefined;
      let settled = false;

      const onAbort = (): void => {
        // Fallback SIGTERM when invoked outside RunScheduler; scheduler handles
        // full SIGTERM -> grace -> SIGKILL process-group escalation.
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
        signal.removeEventListener("abort", onAbort);
      };

      signal.addEventListener("abort", onAbort, { once: true });

      const processLine = (line: string): void => {
        const parsed = parseCodexJsonLine(line);
        if (!parsed) return;
        if (parsed.threadId) {
          threadId = parsed.threadId;
        }
        if (parsed.agentMessageText !== undefined) {
          lastAgentMessage = parsed.agentMessageText;
        }
        if (parsed.diffLine) {
          diffLines.push(parsed.diffLine);
        }
        if (parsed.usage) {
          usage = parsed.usage;
        }
        if (parsed.errorMessage) {
          lastStreamError = parsed.errorMessage;
        }
        for (const ev of parsed.events) {
          onEvent(ev);
        }
      };

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdoutBuffer += chunk;
        let newlineIdx = stdoutBuffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = stdoutBuffer.slice(0, newlineIdx);
          stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
          processLine(line);
          newlineIdx = stdoutBuffer.indexOf("\n");
        }
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        if (stderrText.length < 32_768) {
          stderrText += chunk;
        }
      });

      child.once("error", (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(
          new SubmuxError(
            "BACKEND_UNAVAILABLE",
            `Failed to spawn Codex CLI '${binaryPath}': ${err.message}`,
            503
          )
        );
      });

      child.once("close", (code, closeSignal) => {
        if (stdoutBuffer.trim()) {
          processLine(stdoutBuffer);
          stdoutBuffer = "";
        }

        if (settled) return;
        settled = true;
        cleanup();

        if (signal.aborted) {
          reject(
            new SubmuxError(
              "CANCELLED",
              `Codex CLI run aborted (${closeSignal ?? "signal"}).`,
              499
            )
          );
          return;
        }

        if (code !== 0) {
          const detail =
            lastStreamError ||
            stderrText.trim() ||
            `Codex CLI exited with code ${code ?? "null"} (signal: ${closeSignal ?? "none"}).`;
          reject(new SubmuxError("INTERNAL_ERROR", detail, 500));
          return;
        }

        if (lastStreamError && lastAgentMessage === undefined) {
          reject(new SubmuxError("INTERNAL_ERROR", lastStreamError, 500));
          return;
        }

        resolve({
          ...(lastAgentMessage !== undefined ? { resultText: lastAgentMessage } : {}),
          ...(threadId ? { backendThreadId: threadId } : {}),
          ...(diffLines.length > 0 ? { diffSummary: diffLines.join("\n") } : {}),
          ...(usage ? { usage } : {})
        });
      });

      // Deliver prompt safely via stdin (avoids CLI flag ambiguity and OS argv length limits).
      child.stdin.on("error", () => {
        // Ignore EPIPE if child exits before reading stdin.
      });
      child.stdin.end(req.prompt);
    });
  }

  private async resolveCodexBinary(): Promise<string | undefined> {
    const canonicalizeExecutable = (candidate: string): string | undefined => {
      const resolved = path.resolve(candidate);
      if (!isExecutableFile(resolved)) {
        return undefined;
      }
      try {
        return fs.realpathSync(resolved);
      } catch {
        return resolved;
      }
    };

    if (this.binaryPathOverride) {
      return canonicalizeExecutable(this.binaryPathOverride);
    }

    const pathEnv = this.env.PATH ?? "";
    const candidates =
      process.platform === "win32"
        ? ["codex.cmd", "codex.exe", "codex"]
        : ["codex"];

    for (const dir of pathEnv.split(path.delimiter)) {
      if (!dir) continue;
      for (const name of candidates) {
        const resolved = canonicalizeExecutable(path.join(dir, name));
        if (resolved) {
          return resolved;
        }
      }
    }

    for (const common of getCommonCodexPaths(this.env)) {
      const resolved = canonicalizeExecutable(common);
      if (resolved) {
        return resolved;
      }
    }

    if (this.enableLoginShellFallback && process.platform !== "win32") {
      const shellCandidate = this.env.SHELL ?? "/bin/sh";
      if (isExecutableFile(shellCandidate)) {
        const res = await runCommandCapture(shellCandidate, ["-lc", "command -v codex"], {
          timeoutMs: Math.min(this.probeTimeoutMs, 2_500),
          env: this.env
        });
        const discovered = res.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .pop();
        if (res.code === 0 && discovered) {
          const resolved = canonicalizeExecutable(discovered);
          if (resolved) {
            return resolved;
          }
        }
      }
    }

    return undefined;
  }
}
