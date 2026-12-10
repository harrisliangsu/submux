import os from "node:os";
import path from "node:path";
import {
  SubmuxError,
  type BackendModelInfo,
  type BackendProbeResult,
  type PermissionLevel,
  type RunUsage
} from "../shared/types.js";
import {
  extractTextFromContentBlocks,
  formatProbeFailure,
  hasNonEmptyFile,
  readJsonFileSafe,
  resolveCliBinary,
  runProbeCommand,
  runStreamingCliProcess,
  summarizeToolArgs
} from "./process-utils.js";
import type {
  AdapterRunRequest,
  AdapterRunResult,
  AdapterStreamEvent,
  BackendAdapter
} from "./types.js";

const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_PROBE_TIMEOUT_MS = 8_000;

export interface ClaudeFamilyAdapterOptions {
  binaryPath?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  cacheTtlMs?: number;
  probeTimeoutMs?: number;
  enableLoginShellFallback?: boolean;
}

export interface ParsedClaudeStyleEvent {
  threadId?: string;
  resultText?: string;
  deltaText?: string;
  usage?: RunUsage;
  errorMessage?: string;
  events: AdapterStreamEvent[];
}

function parseClaudeStyleUsage(raw: unknown): RunUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const input =
    typeof u.input_tokens === "number"
      ? u.input_tokens
      : typeof u.inputTokens === "number"
        ? u.inputTokens
        : undefined;
  const output =
    typeof u.output_tokens === "number"
      ? u.output_tokens
      : typeof u.outputTokens === "number"
        ? u.outputTokens
        : undefined;
  const cacheRead =
    typeof u.cache_read_input_tokens === "number"
      ? u.cache_read_input_tokens
      : typeof u.cached === "number"
        ? u.cached
        : undefined;
  const total =
    typeof u.total_tokens === "number"
      ? u.total_tokens
      : input !== undefined || output !== undefined
        ? (input ?? 0) + (output ?? 0)
        : undefined;
  if (input === undefined && output === undefined && total === undefined) return undefined;
  return {
    ...(input !== undefined ? { inputTokens: Math.max(0, Math.round(input)) } : {}),
    ...(output !== undefined ? { outputTokens: Math.max(0, Math.round(output)) } : {}),
    ...(cacheRead !== undefined ? { cachedInputTokens: Math.max(0, Math.round(cacheRead)) } : {}),
    ...(total !== undefined ? { totalTokens: Math.max(0, Math.round(total)) } : {})
  };
}

export function parseClaudeStyleStreamJsonLine(line: string): ParsedClaudeStyleEvent | undefined {
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(line) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    obj = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }

  const type = typeof obj.type === "string" ? obj.type : "";
  const events: AdapterStreamEvent[] = [];
  let threadId: string | undefined;
  let resultText: string | undefined;
  let deltaText: string | undefined;
  let usage: RunUsage | undefined;
  let errorMessage: string | undefined;

  if (typeof obj.session_id === "string" && obj.session_id.trim()) {
    threadId = obj.session_id.trim();
  }

  if (type === "system" || type === "init") {
    const subtype = typeof obj.subtype === "string" ? obj.subtype : "init";
    events.push({ type: "phase", message: `system.${subtype}` });
  } else if (type === "assistant") {
    const message =
      obj.message && typeof obj.message === "object"
        ? (obj.message as Record<string, unknown>)
        : obj;
    const content = message.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string" && b.text) {
          deltaText = deltaText ? `${deltaText}${b.text}` : b.text;
          events.push({ type: "delta", message: b.text });
        } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking) {
          events.push({ type: "thinking", message: b.thinking.slice(0, 300) });
        } else if (b.type === "tool_use") {
          const name = typeof b.name === "string" ? b.name : "tool";
          const summary = summarizeToolArgs(b.input);
          events.push({
            type: "tool_start",
            message: summary ? `${name}: ${summary}` : name,
            data: { tool: name }
          });
        }
      }
    } else if (typeof content === "string" && content) {
      deltaText = content;
      events.push({ type: "delta", message: content });
    }
    usage = parseClaudeStyleUsage(message.usage) ?? usage;
  } else if (type === "user") {
    const message =
      obj.message && typeof obj.message === "object"
        ? (obj.message as Record<string, unknown>)
        : obj;
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (!block || typeof block !== "object") continue;
        const b = block as Record<string, unknown>;
        if (b.type === "tool_result") {
          events.push({
            type: "tool_end",
            message: b.is_error === true ? "tool (error)" : "tool",
            data: { isError: b.is_error === true }
          });
        }
      }
    }
  } else if (type === "message" && obj.role === "assistant") {
    const text = extractTextFromContentBlocks(obj.content);
    if (text) {
      deltaText = text;
      events.push({ type: "delta", message: text });
    }
  } else if (type === "tool_use") {
    const name =
      typeof obj.tool_name === "string"
        ? obj.tool_name
        : typeof obj.name === "string"
          ? obj.name
          : "tool";
    const summary = summarizeToolArgs(obj.parameters ?? obj.input);
    events.push({
      type: "tool_start",
      message: summary ? `${name}: ${summary}` : name,
      data: { tool: name }
    });
  } else if (type === "tool_result") {
    const name = typeof obj.tool_name === "string" ? obj.tool_name : "tool";
    events.push({
      type: "tool_end",
      message: obj.status === "error" ? `${name} (error)` : name,
      data: { tool: name }
    });
  } else if (type === "result") {
    usage = parseClaudeStyleUsage(obj.usage ?? obj.stats) ?? usage;
    if (obj.is_error === true) {
      const errObj =
        obj.error && typeof obj.error === "object"
          ? (obj.error as Record<string, unknown>)
          : undefined;
      errorMessage =
        (typeof errObj?.message === "string" && errObj.message.trim()) ||
        (typeof obj.result === "string" && obj.result.trim()) ||
        "CLI execution returned an error result.";
      events.push({ type: "error", message: errorMessage });
    } else if (typeof obj.result === "string") {
      resultText = obj.result;
    }
    events.push({ type: "phase", message: "result" });
  } else if (type === "error") {
    errorMessage =
      typeof obj.message === "string"
        ? obj.message
        : typeof obj.error === "string"
          ? obj.error
          : "CLI reported an error.";
    events.push({ type: "error", message: errorMessage });
  }

  return {
    ...(threadId ? { threadId } : {}),
    ...(resultText !== undefined ? { resultText } : {}),
    ...(deltaText !== undefined ? { deltaText } : {}),
    ...(usage ? { usage } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    events
  };
}

function getSelectedAuthTypeFromSettings(settings: Record<string, unknown> | undefined): string | undefined {
  if (!settings) return undefined;
  if (typeof settings.selectedAuthType === "string" && settings.selectedAuthType.trim()) {
    return settings.selectedAuthType.trim();
  }
  const security =
    settings.security && typeof settings.security === "object"
      ? (settings.security as Record<string, unknown>)
      : undefined;
  const auth =
    security?.auth && typeof security.auth === "object"
      ? (security.auth as Record<string, unknown>)
      : undefined;
  if (typeof auth?.selectedType === "string" && auth.selectedType.trim()) {
    return auth.selectedType.trim();
  }
  return undefined;
}

export function parseQoderListModelsOutput(stdout: string): BackendModelInfo[] {
  const models: BackendModelInfo[] = [];
  const seen = new Set<string>();
  const lines = stdout.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^model$/i.test(line) || /^[-=]+/.test(line)) continue;
    if (/^(error|warning|please\s+login|not\s+logged\s+in|unauthorized)/i.test(line)) continue;
    // Skip localized tier aliases like `旗舰（Ultra）` when ASCII model names are present;
    // keep clean model IDs that work deterministically with `-m`.
    if (/[\u4e00-\u9fff]/.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    models.push({
      slug: line,
      displayName: line,
      supportedReasoningEfforts: ["low", "medium", "high"]
    });
  }
  return models;
}

async function executeClaudeStyleRun(params: {
  backendLabel: string;
  binaryPath: string;
  args: string[];
  req: AdapterRunRequest;
  env: NodeJS.ProcessEnv;
  onEvent: (ev: AdapterStreamEvent) => void;
  signal: AbortSignal;
}): Promise<AdapterRunResult> {
  let threadId = params.req.backendThreadId;
  let finalResultText: string | undefined;
  const deltaParts: string[] = [];
  let usage: RunUsage | undefined;
  let streamError: string | undefined;

  const outcome = await runStreamingCliProcess({
    binaryPath: params.binaryPath,
    args: params.args,
    cwd: params.req.cwd,
    env: params.env,
    signal: params.signal,
    ...(params.req.registerChildPid ? { registerChildPid: params.req.registerChildPid } : {}),
    onEvent: params.onEvent,
    onLine: (line) => {
      const parsed = parseClaudeStyleStreamJsonLine(line);
      if (!parsed) return;
      if (parsed.threadId) threadId = parsed.threadId;
      if (parsed.resultText !== undefined) finalResultText = parsed.resultText;
      if (parsed.deltaText !== undefined) deltaParts.push(parsed.deltaText);
      if (parsed.usage) usage = parsed.usage;
      if (parsed.errorMessage) streamError = parsed.errorMessage;
      for (const ev of parsed.events) {
        params.onEvent(ev);
      }
    }
  });

  if (outcome.aborted) {
    throw new SubmuxError("CANCELLED", `${params.backendLabel} run was cancelled.`, 499);
  }
  if (outcome.code !== 0) {
    throw new SubmuxError(
      "INTERNAL_ERROR",
      streamError ||
        outcome.stderr ||
        `${params.backendLabel} exited with code ${outcome.code ?? outcome.signal}.`,
      500
    );
  }
  if (streamError) {
    throw new SubmuxError("INTERNAL_ERROR", streamError, 500);
  }

  return {
    resultText: (finalResultText ?? deltaParts.join("")).trim(),
    ...(threadId ? { backendThreadId: threadId } : {}),
    ...(usage ? { usage } : {})
  };
}

// ============================================================================
// 1. Claude Code CLI (`claude`)
// ============================================================================
export class ClaudeCliAdapter implements BackendAdapter {
  public readonly id = "claude";
  public readonly supportedPermissions: readonly PermissionLevel[] = [
    "read-only",
    "workspace-write",
    "workspace-exec",
    "full-access"
  ];

  private readonly explicitBinaryPath?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly cacheTtlMs: number;
  private readonly probeTimeoutMs: number;
  private readonly enableLoginShellFallback: boolean;
  private cachedProbe?: { result: BackendProbeResult; expiresAt: number };

  public constructor(options: ClaudeFamilyAdapterOptions = {}) {
    if (options.binaryPath !== undefined) this.explicitBinaryPath = options.binaryPath;
    this.env = options.env ?? process.env;
    this.homeDir = options.homeDir ?? this.env.HOME ?? os.homedir();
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
    const binaryPath = await resolveCliBinary({
      binaryName: "claude",
      ...(this.explicitBinaryPath ? { explicitPath: this.explicitBinaryPath } : {}),
      envVarName: "SUBMUX_CLAUDE_PATH",
      env: this.env,
      enableLoginShellFallback: this.enableLoginShellFallback,
      probeTimeoutMs: this.probeTimeoutMs
    });

    if (!binaryPath) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "not_installed",
        authHint: "claude auth login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Claude Code CLI ('claude') was not found in PATH.",
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }

    const ver = await runProbeCommand(binaryPath, ["--version"], {
      timeoutMs: this.probeTimeoutMs,
      env: this.env
    });
    if (ver.code !== 0) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "error",
        binaryPath,
        authHint: "claude auth login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Claude Code CLI", binaryPath, ver),
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }
    const version = ver.stdout.trim().split(/\r?\n/)[0]?.trim() || "unknown";

    // Check auth readiness via `claude auth status` + env / credential metadata.
    const providers = new Set<string>();
    if (this.env.ANTHROPIC_API_KEY?.trim()) providers.add("anthropic (env)");
    if (this.env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) providers.add("anthropic-oauth (env)");
    if (this.env.CLAUDE_CODE_USE_BEDROCK === "1") providers.add("aws-bedrock");
    if (this.env.CLAUDE_CODE_USE_VERTEX === "1") providers.add("google-vertex");

    const authRun = await runProbeCommand(binaryPath, ["auth", "status"], {
      timeoutMs: Math.min(5_000, this.probeTimeoutMs),
      env: this.env
    });
    const authText = `${authRun.stdout}\n${authRun.stderr}`.trim();
    let explicitLoggedOut = false;
    if (authRun.code === 0 && authText) {
      try {
        const parsed = JSON.parse(authText) as { loggedIn?: boolean; authMethod?: string };
        if (parsed.loggedIn === true) {
          providers.add(parsed.authMethod || "anthropic");
        } else if (parsed.loggedIn === false) {
          explicitLoggedOut = true;
        }
      } catch {
        if (/(not\s+logged\s+in|loggedIn.*false|unauthenticated)/i.test(authText)) {
          explicitLoggedOut = true;
        } else {
          providers.add("anthropic");
        }
      }
    }

    const claudeDir = path.join(this.homeDir, ".claude");
    if (!explicitLoggedOut && providers.size === 0) {
      const credsObj = readJsonFileSafe(path.join(claudeDir, ".credentials.json"));
      if (credsObj && Object.keys(credsObj).length > 0) {
        providers.add("anthropic");
      }
    }

    if (providers.size === 0) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "unauthenticated",
        configuredProviders: [],
        authHint: "claude auth login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Claude Code CLI is not signed in. Run 'claude auth login' or set ANTHROPIC_API_KEY.",
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }

    const settings = readJsonFileSafe(path.join(claudeDir, "settings.json"));
    const configuredModel =
      typeof settings?.model === "string" && settings.model.trim() ? settings.model.trim() : undefined;

    const modelList: BackendModelInfo[] = [
      {
        slug: "claude-opus-4-6",
        displayName: "Claude Opus 4.6",
        supportedReasoningEfforts: ["low", "medium", "high", "max"]
      },
      {
        slug: "claude-sonnet-4-6",
        displayName: "Claude Sonnet 4.6",
        supportedReasoningEfforts: ["low", "medium", "high", "max"]
      },
      {
        slug: "claude-haiku-4-5",
        displayName: "Claude Haiku 4.5",
        supportedReasoningEfforts: ["low", "medium", "high"]
      }
    ];
    if (configuredModel && !modelList.some((m) => m.slug === configuredModel)) {
      modelList.unshift({
        slug: configuredModel,
        displayName: configuredModel,
        supportedReasoningEfforts: ["low", "medium", "high", "max"]
      });
    }

    const res: BackendProbeResult = {
      backend: this.id,
      available: true,
      status: "ready",
      configuredProviders: Array.from(providers).sort(),
      authHint: "claude auth login",
      binaryPath,
      version,
      supportedPermissions: [...this.supportedPermissions],
      models: modelList,
      probedAt
    };
    this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
    return structuredClone(res);
  }

  public async run(
    req: AdapterRunRequest,
    onEvent: (ev: AdapterStreamEvent) => void,
    signal: AbortSignal
  ): Promise<AdapterRunResult> {
    if (signal.aborted) {
      throw new SubmuxError("CANCELLED", "Run aborted before starting claude.", 499);
    }
    const probeResult = await this.probe();
    if (!probeResult.available || !probeResult.binaryPath) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probeResult.error ?? "Claude Code CLI is unavailable.",
        503,
        { backend: this.id }
      );
    }

    const args: string[] = [
      "-p",
      req.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      req.model
    ];
    if (req.backendThreadId) {
      args.push("--resume", req.backendThreadId);
    }
    if (req.permission === "read-only") {
      args.push("--permission-mode", "plan", "--disallowedTools", "Edit,Write,NotebookEdit,Bash");
    } else if (req.permission === "workspace-write") {
      args.push("--permission-mode", "acceptEdits");
    } else {
      args.push("--permission-mode", "bypassPermissions");
    }

    return executeClaudeStyleRun({
      backendLabel: "Claude Code CLI",
      binaryPath: probeResult.binaryPath,
      args,
      req,
      env: this.env,
      onEvent,
      signal
    });
  }
}

// ============================================================================
// 2. Qoder CLI (`qoder`)
// ============================================================================
export class QoderCliAdapter implements BackendAdapter {
  public readonly id = "qoder";
  public readonly supportedPermissions: readonly PermissionLevel[] = [
    "read-only",
    "workspace-write",
    "workspace-exec",
    "full-access"
  ];

  private readonly explicitBinaryPath?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly cacheTtlMs: number;
  private readonly probeTimeoutMs: number;
  private readonly enableLoginShellFallback: boolean;
  private cachedProbe?: { result: BackendProbeResult; expiresAt: number };

  public constructor(options: ClaudeFamilyAdapterOptions = {}) {
    if (options.binaryPath !== undefined) this.explicitBinaryPath = options.binaryPath;
    this.env = options.env ?? process.env;
    this.homeDir = options.homeDir ?? this.env.HOME ?? os.homedir();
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
    const binaryPath = await resolveCliBinary({
      binaryName: "qoder",
      ...(this.explicitBinaryPath ? { explicitPath: this.explicitBinaryPath } : {}),
      envVarName: "SUBMUX_QODER_PATH",
      extraCandidateDirs: [path.join(this.homeDir, ".qoder", "entry")],
      env: this.env,
      enableLoginShellFallback: this.enableLoginShellFallback,
      probeTimeoutMs: this.probeTimeoutMs
    });

    if (!binaryPath) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "not_installed",
        authHint: "qoder login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Qoder CLI ('qoder') was not found in PATH.",
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }

    const ver = await runProbeCommand(binaryPath, ["--version"], {
      timeoutMs: this.probeTimeoutMs,
      env: this.env
    });
    if (ver.code !== 0) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "error",
        binaryPath,
        authHint: "qoder login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Qoder CLI", binaryPath, ver),
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }
    const version = ver.stdout.trim().split(/\r?\n/)[0]?.trim() || "unknown";

    const listRun = await runProbeCommand(binaryPath, ["--list-models"], {
      timeoutMs: this.probeTimeoutMs,
      env: this.env
    });
    const combinedList = `${listRun.stdout}\n${listRun.stderr}`;
    const looksUnauth = /(not\s+logged\s+in|please\s+login|unauthorized|authentication\s+required)/i.test(
      combinedList
    );
    const models = listRun.code === 0 && !looksUnauth ? parseQoderListModelsOutput(listRun.stdout) : [];

    if (models.length === 0) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "unauthenticated",
        configuredProviders: [],
        authHint: "qoder login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Qoder CLI is not signed in or returned no available models. Run 'qoder login'.",
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }

    const res: BackendProbeResult = {
      backend: this.id,
      available: true,
      status: "ready",
      configuredProviders: ["qoder"],
      authHint: "qoder login",
      binaryPath,
      version,
      supportedPermissions: [...this.supportedPermissions],
      models,
      probedAt
    };
    this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
    return structuredClone(res);
  }

  public async run(
    req: AdapterRunRequest,
    onEvent: (ev: AdapterStreamEvent) => void,
    signal: AbortSignal
  ): Promise<AdapterRunResult> {
    if (signal.aborted) {
      throw new SubmuxError("CANCELLED", "Run aborted before starting qoder.", 499);
    }
    const probeResult = await this.probe();
    if (!probeResult.available || !probeResult.binaryPath) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probeResult.error ?? "Qoder CLI is unavailable.",
        503,
        { backend: this.id }
      );
    }

    const args: string[] = [
      "-p",
      req.prompt,
      "-o",
      "stream-json",
      "-m",
      req.model,
      "--reasoning-effort",
      req.reasoningEffort || "medium"
    ];
    if (req.backendThreadId) {
      args.push("--resume", req.backendThreadId);
    }
    if (req.permission === "read-only") {
      args.push("--permission-mode", "default", "--disallowed-tools", "Edit,Write,Bash");
    } else if (req.permission === "workspace-write") {
      args.push("--permission-mode", "accept_edits");
    } else {
      args.push("--permission-mode", "bypass_permissions");
    }

    return executeClaudeStyleRun({
      backendLabel: "Qoder CLI",
      binaryPath: probeResult.binaryPath,
      args,
      req,
      env: this.env,
      onEvent,
      signal
    });
  }
}

// ============================================================================
// 3. Qwen Code CLI (`qwen`)
// ============================================================================
export class QwenCliAdapter implements BackendAdapter {
  public readonly id = "qwen";
  public readonly supportedPermissions: readonly PermissionLevel[] = [
    "read-only",
    "workspace-write",
    "workspace-exec",
    "full-access"
  ];

  private readonly explicitBinaryPath?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly cacheTtlMs: number;
  private readonly probeTimeoutMs: number;
  private readonly enableLoginShellFallback: boolean;
  private cachedProbe?: { result: BackendProbeResult; expiresAt: number };

  public constructor(options: ClaudeFamilyAdapterOptions = {}) {
    if (options.binaryPath !== undefined) this.explicitBinaryPath = options.binaryPath;
    this.env = options.env ?? process.env;
    this.homeDir = options.homeDir ?? this.env.HOME ?? os.homedir();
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
    const binaryPath = await resolveCliBinary({
      binaryName: "qwen",
      ...(this.explicitBinaryPath ? { explicitPath: this.explicitBinaryPath } : {}),
      envVarName: "SUBMUX_QWEN_PATH",
      env: this.env,
      enableLoginShellFallback: this.enableLoginShellFallback,
      probeTimeoutMs: this.probeTimeoutMs
    });

    if (!binaryPath) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "not_installed",
        authHint: "qwen",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Qwen Code CLI ('qwen') was not found in PATH.",
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }

    const ver = await runProbeCommand(binaryPath, ["--version"], {
      timeoutMs: this.probeTimeoutMs,
      env: this.env
    });
    if (ver.code !== 0) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "error",
        binaryPath,
        authHint: "qwen",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Qwen Code CLI", binaryPath, ver),
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }
    const version = ver.stdout.trim().split(/\r?\n/)[0]?.trim() || "unknown";

    // Qwen non-interactive mode requires an active auth type in ~/.qwen/settings.json
    // (or explicit API key env); oauth_creds.json alone without selectedAuthType fails at runtime.
    const qwenDir = path.join(this.homeDir, ".qwen");
    const settings = readJsonFileSafe(path.join(qwenDir, "settings.json"));
    const selectedAuthType = getSelectedAuthTypeFromSettings(settings);
    const providers = new Set<string>();
    if (selectedAuthType) providers.add(selectedAuthType);
    if (this.env.DASHSCOPE_API_KEY?.trim()) providers.add("dashscope (env)");
    if (this.env.QWEN_API_KEY?.trim()) providers.add("qwen (env)");
    if (this.env.OPENAI_API_KEY?.trim() && this.env.OPENAI_BASE_URL?.trim()) {
      providers.add("openai-compatible (env)");
    }

    if (providers.size === 0) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "unauthenticated",
        configuredProviders: [],
        authHint: "qwen",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error:
          "Qwen Code CLI has no active auth type configured. Run 'qwen' to sign in and choose a provider.",
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }

    const modelObj =
      settings?.model && typeof settings.model === "object"
        ? (settings.model as Record<string, unknown>)
        : undefined;
    const configuredModel =
      typeof settings?.model === "string"
        ? settings.model.trim()
        : typeof modelObj?.name === "string"
          ? modelObj.name.trim()
          : undefined;

    const models: BackendModelInfo[] = [
      {
        slug: "qwen3-coder-plus",
        displayName: "Qwen3 Coder Plus",
        supportedReasoningEfforts: ["low", "medium", "high"]
      },
      {
        slug: "qwen3-coder-flash",
        displayName: "Qwen3 Coder Flash",
        supportedReasoningEfforts: ["low", "medium", "high"]
      }
    ];
    if (configuredModel && !models.some((m) => m.slug === configuredModel)) {
      models.unshift({
        slug: configuredModel,
        displayName: configuredModel,
        supportedReasoningEfforts: ["low", "medium", "high"]
      });
    }

    const res: BackendProbeResult = {
      backend: this.id,
      available: true,
      status: "ready",
      configuredProviders: Array.from(providers).sort(),
      authHint: "qwen",
      binaryPath,
      version,
      supportedPermissions: [...this.supportedPermissions],
      models,
      probedAt
    };
    this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
    return structuredClone(res);
  }

  public async run(
    req: AdapterRunRequest,
    onEvent: (ev: AdapterStreamEvent) => void,
    signal: AbortSignal
  ): Promise<AdapterRunResult> {
    if (signal.aborted) {
      throw new SubmuxError("CANCELLED", "Run aborted before starting qwen.", 499);
    }
    const probeResult = await this.probe();
    if (!probeResult.available || !probeResult.binaryPath) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probeResult.error ?? "Qwen Code CLI is unavailable.",
        503,
        { backend: this.id }
      );
    }

    const args: string[] = ["-p", req.prompt, "-o", "stream-json", "-m", req.model];
    if (req.backendThreadId) {
      args.push("-r", req.backendThreadId);
    }
    if (req.permission === "read-only") {
      args.push("-s");
    }

    return executeClaudeStyleRun({
      backendLabel: "Qwen Code CLI",
      binaryPath: probeResult.binaryPath,
      args,
      req,
      env: this.env,
      onEvent,
      signal
    });
  }
}

// ============================================================================
// 4. Gemini CLI (`gemini`)
// ============================================================================
export class GeminiCliAdapter implements BackendAdapter {
  public readonly id = "gemini";
  public readonly supportedPermissions: readonly PermissionLevel[] = [
    "read-only",
    "workspace-write",
    "workspace-exec",
    "full-access"
  ];

  private readonly explicitBinaryPath?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly cacheTtlMs: number;
  private readonly probeTimeoutMs: number;
  private readonly enableLoginShellFallback: boolean;
  private cachedProbe?: { result: BackendProbeResult; expiresAt: number };

  public constructor(options: ClaudeFamilyAdapterOptions = {}) {
    if (options.binaryPath !== undefined) this.explicitBinaryPath = options.binaryPath;
    this.env = options.env ?? process.env;
    this.homeDir = options.homeDir ?? this.env.HOME ?? os.homedir();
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
    const binaryPath = await resolveCliBinary({
      binaryName: "gemini",
      ...(this.explicitBinaryPath ? { explicitPath: this.explicitBinaryPath } : {}),
      envVarName: "SUBMUX_GEMINI_PATH",
      env: this.env,
      enableLoginShellFallback: this.enableLoginShellFallback,
      probeTimeoutMs: this.probeTimeoutMs
    });

    if (!binaryPath) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "not_installed",
        authHint: "gemini",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Gemini CLI ('gemini') was not found in PATH.",
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }

    const ver = await runProbeCommand(binaryPath, ["--version"], {
      timeoutMs: this.probeTimeoutMs,
      env: this.env
    });
    if (ver.code !== 0) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "error",
        binaryPath,
        authHint: "gemini",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Gemini CLI", binaryPath, ver),
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }
    const version = ver.stdout.trim().split(/\r?\n/)[0]?.trim() || "unknown";

    const geminiDir = path.join(this.homeDir, ".gemini");
    const settings = readJsonFileSafe(path.join(geminiDir, "settings.json"));
    const selectedAuthType = getSelectedAuthTypeFromSettings(settings);
    const providers = new Set<string>();
    if (this.env.GEMINI_API_KEY?.trim()) providers.add("gemini-api-key");
    if (this.env.GOOGLE_API_KEY?.trim()) providers.add("google-api-key");
    if (this.env.GOOGLE_CLOUD_PROJECT?.trim() && this.env.GOOGLE_GENAI_USE_VERTEXAI === "true") {
      providers.add("vertex-ai");
    }
    if (selectedAuthType && hasNonEmptyFile(path.join(geminiDir, "oauth_creds.json"))) {
      providers.add(selectedAuthType);
    }

    if (providers.size === 0) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "unauthenticated",
        configuredProviders: [],
        authHint: "gemini",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Gemini CLI is not signed in. Run 'gemini' to sign in or set GEMINI_API_KEY.",
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }

    const models: BackendModelInfo[] = [
      {
        slug: "gemini-2.5-pro",
        displayName: "Gemini 2.5 Pro",
        supportedReasoningEfforts: ["low", "medium", "high"]
      },
      {
        slug: "gemini-2.5-flash",
        displayName: "Gemini 2.5 Flash",
        supportedReasoningEfforts: ["low", "medium", "high"]
      },
      {
        slug: "gemini-2.5-flash-lite",
        displayName: "Gemini 2.5 Flash-Lite",
        supportedReasoningEfforts: ["low", "medium"]
      }
    ];

    const res: BackendProbeResult = {
      backend: this.id,
      available: true,
      status: "ready",
      configuredProviders: Array.from(providers).sort(),
      authHint: "gemini",
      binaryPath,
      version,
      supportedPermissions: [...this.supportedPermissions],
      models,
      probedAt
    };
    this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
    return structuredClone(res);
  }

  public async run(
    req: AdapterRunRequest,
    onEvent: (ev: AdapterStreamEvent) => void,
    signal: AbortSignal
  ): Promise<AdapterRunResult> {
    if (signal.aborted) {
      throw new SubmuxError("CANCELLED", "Run aborted before starting gemini.", 499);
    }
    const probeResult = await this.probe();
    if (!probeResult.available || !probeResult.binaryPath) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probeResult.error ?? "Gemini CLI is unavailable.",
        503,
        { backend: this.id }
      );
    }

    const args: string[] = [
      "-p",
      req.prompt,
      "--output-format",
      "stream-json",
      "--model",
      req.model
    ];
    if (req.backendThreadId) {
      args.push("--resume", req.backendThreadId);
    }
    if (req.permission === "read-only") {
      args.push("--approval-mode", "plan");
    } else if (req.permission === "workspace-write") {
      args.push("--approval-mode", "auto_edit");
    } else {
      args.push("--approval-mode", "yolo");
    }

    return executeClaudeStyleRun({
      backendLabel: "Gemini CLI",
      binaryPath: probeResult.binaryPath,
      args,
      req,
      env: this.env,
      onEvent,
      signal
    });
  }
}
