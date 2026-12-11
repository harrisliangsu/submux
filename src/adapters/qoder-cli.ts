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

export interface QoderAdapterOptions {
  binaryPath?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  cacheTtlMs?: number;
  probeTimeoutMs?: number;
  enableLoginShellFallback?: boolean;
}

export interface ParsedQoderStreamEvent {
  threadId?: string;
  resultText?: string;
  deltaText?: string;
  usage?: RunUsage;
  errorMessage?: string;
  events: AdapterStreamEvent[];
}

function parseQoderUsage(raw: unknown): RunUsage | undefined {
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

export function parseQoderStreamJsonLine(line: string): ParsedQoderStreamEvent | undefined {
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
    usage = parseQoderUsage(message.usage) ?? usage;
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
    usage = parseQoderUsage(obj.usage ?? obj.stats) ?? usage;
    if (obj.is_error === true) {
      const errObj =
        obj.error && typeof obj.error === "object"
          ? (obj.error as Record<string, unknown>)
          : undefined;
      errorMessage =
        (typeof errObj?.message === "string" && errObj.message.trim()) ||
        (typeof obj.result === "string" && obj.result.trim()) ||
        "Qoder CLI returned an error result.";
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
          : "Qoder CLI reported an error.";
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

export function parseQoderListModelsOutput(stdout: string): BackendModelInfo[] {
  const models: BackendModelInfo[] = [];
  const seen = new Set<string>();
  const lines = stdout.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^model$/i.test(line) || /^[-=]+/.test(line)) continue;
    if (/^(error|warning|please\s+login|not\s+logged\s+in|unauthorized)/i.test(line)) continue;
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

  public constructor(options: QoderAdapterOptions = {}) {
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

    let threadId = req.backendThreadId;
    let finalResultText: string | undefined;
    const deltaParts: string[] = [];
    let usage: RunUsage | undefined;
    let streamError: string | undefined;

    const outcome = await runStreamingCliProcess({
      binaryPath: probeResult.binaryPath,
      args,
      cwd: req.cwd,
      env: this.env,
      signal,
      ...(req.registerChildPid ? { registerChildPid: req.registerChildPid } : {}),
      onEvent,
      onLine: (line) => {
        const parsed = parseQoderStreamJsonLine(line);
        if (!parsed) return;
        if (parsed.threadId) threadId = parsed.threadId;
        if (parsed.resultText !== undefined) finalResultText = parsed.resultText;
        if (parsed.deltaText !== undefined) deltaParts.push(parsed.deltaText);
        if (parsed.usage) usage = parsed.usage;
        if (parsed.errorMessage) streamError = parsed.errorMessage;
        for (const ev of parsed.events) {
          onEvent(ev);
        }
      }
    });

    if (outcome.aborted) {
      throw new SubmuxError("CANCELLED", "Qoder CLI run was cancelled.", 499);
    }
    if (outcome.code !== 0) {
      throw new SubmuxError(
        "INTERNAL_ERROR",
        streamError ||
          outcome.stderr ||
          `Qoder CLI exited with code ${outcome.code ?? outcome.signal}.`,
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
}
