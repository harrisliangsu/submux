import { runInterruptible } from "./interrupt-resume.js";
import { checkBackendInstance } from "../shared/backend-instance.js";
import fs from "node:fs";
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
  canReuseLastReadyProbe,
  formatProbeFailure,
  resolveCliBinary,
  runProbeCommand,
  runStreamingCliProcess,
  STALE_READY_RECHECK_TTL_MS,
  TRANSIENT_PROBE_ERROR_TTL_MS,
  type LastReadyProbeRecord
} from "./process-utils.js";
import type {
  AdapterRunRequest,
  AdapterRunResult,
  AdapterStreamEvent,
  BackendAdapter
} from "./types.js";

const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_PROBE_TIMEOUT_MS = 15_000;
const DEFAULT_GROK_EFFORTS = ["low", "medium", "high"];

export interface GrokAdapterOptions {
  binaryPath?: string;
  env?: NodeJS.ProcessEnv;
  cacheTtlMs?: number;
  probeTimeoutMs?: number;
  enableLoginShellFallback?: boolean;
}

export interface ParsedGrokModelsOutput {
  authenticated: boolean;
  defaultModel?: string;
  models: BackendModelInfo[];
}

export interface ParsedGrokEvent {
  threadId?: string;
  assistantText?: string;
  usage?: RunUsage;
  errorMessage?: string;
  events: AdapterStreamEvent[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function toFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseGrokUsage(raw: unknown): RunUsage | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const inputTokens =
    toFiniteNumber(obj.input_tokens) ??
    toFiniteNumber(obj.prompt_tokens) ??
    toFiniteNumber(obj.inputTokens);
  const outputTokens =
    toFiniteNumber(obj.output_tokens) ??
    toFiniteNumber(obj.completion_tokens) ??
    toFiniteNumber(obj.outputTokens);
  const cachedInputTokens =
    toFiniteNumber(obj.cache_read_input_tokens) ??
    toFiniteNumber(obj.cached_tokens) ??
    toFiniteNumber(obj.cachedInputTokens);
  const totalTokens =
    toFiniteNumber(obj.total_tokens) ??
    toFiniteNumber(obj.totalTokens) ??
    (inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens + outputTokens
      : undefined);

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedInputTokens === undefined &&
    totalTokens === undefined
  ) {
    return undefined;
  }

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {})
  };
}

function hasNonEmptyGrokAuthFile(homeDir: string): boolean {
  const authPath = path.join(homeDir, ".grok", "auth.json");
  if (!fs.existsSync(authPath)) return false;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(authPath, "utf8"));
    const obj = asRecord(parsed);
    return Boolean(obj && Object.keys(obj).length > 0);
  } catch {
    return false;
  }
}

/**
 * Parses `grok models` output, detecting explicit authentication notices
 * (`You are not authenticated.`) as well as default and listed models.
 */
export function parseGrokModelsOutput(rawOutput: string): ParsedGrokModelsOutput {
  const unauthNotice = /(you are not authenticated|not logged in|please run ['"]?grok login)/i.test(
    rawOutput
  );
  let defaultModel: string | undefined;
  const seen = new Set<string>();
  const models: BackendModelInfo[] = [];

  for (const rawLine of rawOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const defMatch = /^default model:\s*([a-zA-Z0-9._:/-]+)/i.exec(line);
    if (defMatch?.[1]) {
      defaultModel = defMatch[1].trim();
      continue;
    }

    const bulletMatch = /^[*-]\s+([a-zA-Z0-9._:/-]+)(?:\s+\(([^)]+)\))?/.exec(line);
    if (bulletMatch?.[1]) {
      const slug = bulletMatch[1].trim();
      const key = slug.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        models.push({
          slug,
          displayName: slug,
          supportedReasoningEfforts: [...DEFAULT_GROK_EFFORTS]
        });
      }
    }
  }

  if (defaultModel && !seen.has(defaultModel.toLowerCase())) {
    models.unshift({
      slug: defaultModel,
      displayName: defaultModel,
      supportedReasoningEfforts: [...DEFAULT_GROK_EFFORTS]
    });
  }

  return {
    authenticated: !unauthNotice,
    ...(defaultModel ? { defaultModel } : {}),
    models
  };
}

/**
 * Parses one NDJSON line emitted by `grok --output-format streaming-json`.
 */
export function parseGrokStreamJsonLine(line: string): ParsedGrokEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  const obj = asRecord(parsed);
  if (!obj) return null;

  const threadId =
    typeof obj.session_id === "string"
      ? obj.session_id
      : typeof obj.sessionId === "string"
        ? obj.sessionId
        : typeof obj.conversation_id === "string"
          ? obj.conversation_id
          : undefined;
  const type = typeof obj.type === "string" ? obj.type : typeof obj.event === "string" ? obj.event : "";
  const usage = parseGrokUsage(obj.usage ?? asRecord(obj.message)?.usage);
  const events: AdapterStreamEvent[] = [];

  if (type === "error" || obj.is_error === true) {
    const errObj = asRecord(obj.error);
    const errMsg =
      typeof obj.error === "string"
        ? obj.error
        : typeof errObj?.message === "string"
          ? errObj.message
          : typeof obj.message === "string"
            ? obj.message
            : typeof obj.result === "string"
              ? obj.result
              : "Grok Build CLI reported an error.";
    return {
      ...(threadId ? { threadId } : {}),
      ...(usage ? { usage } : {}),
      errorMessage: errMsg,
      events: [{ type: "error", message: errMsg }]
    };
  }

  if (type === "system" || type === "init" || type === "session") {
    return {
      ...(threadId ? { threadId } : {}),
      ...(usage ? { usage } : {}),
      events: [{ type: "phase", message: "grok.init" }]
    };
  }

  // Incremental text / thinking delta events
  const deltaObj = asRecord(obj.delta);
  const deltaText =
    typeof obj.text === "string"
      ? obj.text
      : typeof obj.text_delta === "string"
        ? obj.text_delta
        : typeof deltaObj?.text === "string"
          ? deltaObj.text
          : typeof obj.delta === "string"
            ? obj.delta
            : undefined;
  const thinkingDelta =
    typeof obj.thinking === "string"
      ? obj.thinking
      : typeof obj.thinking_delta === "string"
        ? obj.thinking_delta
        : typeof deltaObj?.thinking === "string"
          ? deltaObj.thinking
          : undefined;

  if (thinkingDelta) {
    events.push({ type: "thinking", message: thinkingDelta });
  }
  if (deltaText && type !== "result") {
    events.push({ type: "delta", message: deltaText });
  }

  if (type === "tool_use" || type === "tool_start" || type === "tool_call") {
    const name =
      typeof obj.name === "string"
        ? obj.name
        : typeof obj.tool_name === "string"
          ? obj.tool_name
          : "tool";
    events.push({ type: "tool_start", message: name });
  } else if (type === "tool_result" || type === "tool_end") {
    const name =
      typeof obj.name === "string"
        ? obj.name
        : typeof obj.tool_name === "string"
          ? obj.tool_name
          : "tool";
    events.push({ type: "tool_end", message: name });
  }

  // Whole assistant message content blocks
  if (type === "assistant") {
    const msg = asRecord(obj.message) ?? obj;
    const content = msg.content;
    if (typeof content === "string" && content.trim()) {
      return {
        ...(threadId ? { threadId } : {}),
        ...(usage ? { usage } : {}),
        assistantText: content,
        events: events.length > 0 ? events : [{ type: "delta", message: content }]
      };
    }
    if (Array.isArray(content)) {
      const textParts: string[] = [];
      for (const block of content) {
        const b = asRecord(block);
        if (!b) continue;
        if (b.type === "text" && typeof b.text === "string") {
          textParts.push(b.text);
        } else if (b.type === "thinking" && typeof b.thinking === "string") {
          events.push({ type: "thinking", message: b.thinking });
        } else if (b.type === "tool_use" && typeof b.name === "string") {
          events.push({ type: "tool_start", message: b.name });
        }
      }
      const joined = textParts.join("");
      if (joined) {
        events.push({ type: "delta", message: joined });
      }
      return {
        ...(threadId ? { threadId } : {}),
        ...(usage ? { usage } : {}),
        ...(joined ? { assistantText: joined } : {}),
        events
      };
    }
  }

  if (type === "result") {
    const resultText =
      typeof obj.result === "string"
        ? obj.result
        : typeof obj.response === "string"
          ? obj.response
          : typeof obj.text === "string"
            ? obj.text
            : undefined;
    return {
      ...(threadId ? { threadId } : {}),
      ...(resultText !== undefined ? { assistantText: resultText } : {}),
      ...(usage ? { usage } : {}),
      events: [...events, { type: "phase", message: "grok.completed" }]
    };
  }

  if (events.length === 0 && !threadId && !usage) {
    return null;
  }

  return {
    ...(threadId ? { threadId } : {}),
    ...(usage ? { usage } : {}),
    events
  };
}

export class GrokCliAdapter implements BackendAdapter {
  public readonly id = "grok";
  public steeringMethod() { return "interrupt_resume" as const; }
  public readonly supportedPermissions: readonly PermissionLevel[] = [
    "read-only",
    "workspace-write",
    "workspace-exec",
    "full-access"
  ];

  private readonly explicitBinaryPath?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly cacheTtlMs: number;
  private readonly probeTimeoutMs: number;
  private readonly enableLoginShellFallback: boolean;
  private cachedProbe?: { result: BackendProbeResult; expiresAt: number };
  private lastReadyProbe?: LastReadyProbeRecord;

  public constructor(options: GrokAdapterOptions = {}) {
    if (options.binaryPath !== undefined) this.explicitBinaryPath = options.binaryPath;
    this.env = options.env ?? process.env;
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
    const home = this.env.HOME ?? os.homedir();
    const binaryPath = await resolveCliBinary({
      binaryName: "grok",
      ...(this.explicitBinaryPath ? { explicitPath: this.explicitBinaryPath } : {}),
      envVarName: "SUBMUX_GROK_PATH",
      extraCandidateDirs: [path.join(home, ".local", "bin"), path.join(home, ".grok", "bin")],
      env: this.env,
      enableLoginShellFallback: this.enableLoginShellFallback,
      probeTimeoutMs: this.probeTimeoutMs
    });

    if (!binaryPath) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "not_installed",
        authHint: "grok login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Grok Build CLI ('grok') was not found in PATH.",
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
        authHint: "grok login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Grok Build CLI", binaryPath, ver),
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }
    const version = ver.stdout.trim().split(/\r?\n/)[0]?.trim() || "unknown";

    const modelsRun = await runProbeCommand(binaryPath, ["models"], {
      timeoutMs: this.probeTimeoutMs,
      env: this.env
    });
    const combined = `${modelsRun.stdout}\n${modelsRun.stderr}`;
    const parsed = parseGrokModelsOutput(combined);
    const hasEnvKey = Boolean(this.env.XAI_API_KEY?.trim() || this.env.GROK_API_KEY?.trim());
    const hasAuth = parsed.authenticated && (hasEnvKey || hasNonEmptyGrokAuthFile(home));

    if (modelsRun.timedOut || (modelsRun.code !== 0 && parsed.authenticated && hasAuth)) {
      if (canReuseLastReadyProbe(this.lastReadyProbe, now, opts.force)) {
        const preserved = structuredClone(this.lastReadyProbe.result);
        this.cachedProbe = {
          result: preserved,
          expiresAt: now + Math.min(this.cacheTtlMs, STALE_READY_RECHECK_TTL_MS)
        };
        return structuredClone(preserved);
      }
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "error",
        configuredProviders: [],
        authHint: "grok login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Grok Build CLI", binaryPath, modelsRun, "model list check"),
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, TRANSIENT_PROBE_ERROR_TTL_MS)
      };
      return structuredClone(res);
    }

    if (!parsed.authenticated || (!hasAuth && modelsRun.code !== 0)) {
      this.lastReadyProbe = undefined;
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "unauthenticated",
        configuredProviders: [],
        authHint: "grok login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Grok Build CLI is not authenticated. Run 'grok login'.",
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, STALE_READY_RECHECK_TTL_MS)
      };
      return structuredClone(res);
    }

    if (parsed.models.length === 0) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: hasAuth ? "error" : "unauthenticated",
        configuredProviders: [],
        authHint: "grok login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: hasAuth
          ? "Grok Build CLI returned an empty model list. Retry probe or check network connectivity."
          : "Grok Build CLI returned no available models. Run 'grok login'.",
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, TRANSIENT_PROBE_ERROR_TTL_MS)
      };
      return structuredClone(res);
    }

    const res: BackendProbeResult = {
      backend: this.id,
      available: true,
      status: "ready",
      configuredProviders: ["xAI"],
      authHint: "grok login",
      binaryPath,
      version,
      supportedPermissions: [...this.supportedPermissions],
      models: parsed.models,
      probedAt
    };
    this.lastReadyProbe = { result: structuredClone(res), capturedAt: now };
    this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
    return structuredClone(res);
  }

  public async run(
    req: AdapterRunRequest,
    onEvent: (ev: AdapterStreamEvent) => void,
    signal: AbortSignal
  ): Promise<AdapterRunResult> {
    if (req.registerSteer) {
      return runInterruptible(req, onEvent, signal, this.run.bind(this));
    }
    if (signal.aborted) {
      throw new SubmuxError("CANCELLED", "Run aborted before starting grok.", 499);
    }

    const probeResult = await this.probe();
    checkBackendInstance(req.backendInstance, probeResult);
    if (!probeResult.available || !probeResult.binaryPath) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probeResult.error ?? "Grok Build CLI is unavailable.",
        503,
        { backend: this.id }
      );
    }

    const args: string[] = [
      "--cwd",
      req.cwd,
      "--output-format",
      "streaming-json",
      "--include-partial-messages",
      "--no-subagents",
      "--model",
      req.model
    ];
    if (req.reasoningEffort.trim()) {
      args.push("--reasoning-effort", req.reasoningEffort.trim());
    }

    switch (req.permission) {
      case "read-only":
        args.push("--permission-mode", "plan");
        break;
      case "workspace-write":
        args.push("--permission-mode", "acceptEdits");
        break;
      case "workspace-exec":
        args.push("--permission-mode", "auto");
        break;
      case "full-access":
        args.push("--permission-mode", "bypassPermissions", "--always-approve");
        break;
    }

    if (req.backendThreadId) {
      args.push("--resume", req.backendThreadId);
    }
    args.push("--single", req.prompt);

    let threadId = req.backendThreadId;
    let finalText: string | undefined;
    let streamedText = "";
    let usage: RunUsage | undefined;
    let streamError: string | undefined;

    req.checkSteering?.();
    const outcome = await runStreamingCliProcess({
      binaryPath: probeResult.binaryPath,
      args,
      cwd: req.cwd,
      env: this.env,
      signal,
      ...(req.registerChildPid ? { registerChildPid: req.registerChildPid } : {}),
      onEvent,
      onLine: (line) => {
        const parsed = parseGrokStreamJsonLine(line);
        if (!parsed) return;
        if (parsed.threadId) threadId = parsed.threadId;
        const saved = parsed.events.some(ev => ["tool_start", "tool_end", "delta"].includes(ev.type));
        if (threadId && !parsed.errorMessage && (parsed.threadId || saved)) req.observeSession?.(threadId, saved);
        if (parsed.assistantText !== undefined) finalText = parsed.assistantText;
        if (parsed.usage) {
          usage = parsed.usage;
          if (req.observeSession) onEvent({ type: "usage", data: usage });
        }
        if (parsed.errorMessage) streamError = parsed.errorMessage;
        for (const ev of parsed.events) {
          if (ev.type === "delta" && ev.message) {
            streamedText += ev.message;
          }
          onEvent(ev);
        }
      }
    });

    if (outcome.aborted) {
      throw new SubmuxError("CANCELLED", "Grok Build CLI run was cancelled.", 499);
    }
    if (outcome.code !== 0) {
      throw new SubmuxError(
        "INTERNAL_ERROR",
        streamError ||
          outcome.stderr ||
          `Grok Build CLI exited with code ${outcome.code ?? outcome.signal}.`,
        500
      );
    }
    if (streamError) {
      throw new SubmuxError("INTERNAL_ERROR", streamError, 500);
    }

    return {
      resultText: (finalText ?? streamedText).trim(),
      ...(threadId ? { backendThreadId: threadId } : {}),
      ...(usage ? { usage } : {})
    };
  }
}
