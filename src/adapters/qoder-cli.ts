import { runInterruptible } from "./interrupt-resume.js";
import { checkBackendInstance } from "../shared/backend-instance.js";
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
  extractTextFromContentBlocks,
  formatProbeFailure,
  hasNonEmptyFile,
  resolveCliBinary,
  runProbeCommand,
  runStreamingCliProcess,
  sleepMs,
  STALE_READY_RECHECK_TTL_MS,
  summarizeToolArgs,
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
const DEFAULT_PROBE_TIMEOUT_MS = 20_000;
const QODER_AUTH_ERR_RE =
  /(not\s+logged\s+in|please\s+login|unauthorized|authentication\s+required|qoder(?:cli)?\s+login)/i;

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
  public steeringMethod() { return "interrupt_resume" as const; }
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
  private lastReadyProbe?: LastReadyProbeRecord;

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
      this.lastReadyProbe = undefined;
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

    const probeListOnce = () =>
      runProbeCommand(binaryPath, ["--list-models"], {
        timeoutMs: this.probeTimeoutMs,
        env: this.env
      });
    const [ver, firstList] = await Promise.all([
      runProbeCommand(binaryPath, ["--version"], { timeoutMs: Math.min(8_000, this.probeTimeoutMs), env: this.env }),
      probeListOnce()
    ]);
    if (ver.code !== 0) {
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
        binaryPath,
        authHint: "qoder login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Qoder CLI", binaryPath, ver, "version check"),
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, TRANSIENT_PROBE_ERROR_TTL_MS)
      };
      return structuredClone(res);
    }
    const version = ver.stdout.trim().split(/\r?\n/)[0]?.trim() || "unknown";

    let listRun = firstList;
    let combinedList = `${listRun.stdout}\n${listRun.stderr}`;
    let looksUnauth = !listRun.timedOut && QODER_AUTH_ERR_RE.test(combinedList);
    let models =
      listRun.code === 0 && !looksUnauth ? parseQoderListModelsOutput(listRun.stdout) : [];

    // Retry once on transient timeout, non-auth network/RPC error, empty output, or a 1-shot
    // token-refresh auth race after previously succeeding.
    const shouldRetry =
      listRun.timedOut ||
      (listRun.code !== 0 && !looksUnauth) ||
      (listRun.code === 0 && !looksUnauth && models.length === 0) ||
      (looksUnauth && this.lastReadyProbe !== undefined);

    if (shouldRetry) {
      await sleepMs(this.probeTimeoutMs > 1_000 ? 250 : 0);
      listRun = await probeListOnce();
      combinedList = `${listRun.stdout}\n${listRun.stderr}`;
      looksUnauth = !listRun.timedOut && QODER_AUTH_ERR_RE.test(combinedList);
      models =
        listRun.code === 0 && !looksUnauth ? parseQoderListModelsOutput(listRun.stdout) : [];
    }

    if (looksUnauth) {
      this.lastReadyProbe = undefined;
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
        error: "Qoder CLI is not signed in. Run 'qoder login'.",
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, STALE_READY_RECHECK_TTL_MS)
      };
      return structuredClone(res);
    }

    if (listRun.timedOut || listRun.code !== 0) {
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
        authHint: "qoder login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Qoder CLI", binaryPath, listRun, "model list check"),
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, TRANSIENT_PROBE_ERROR_TTL_MS)
      };
      return structuredClone(res);
    }

    if (models.length === 0) {
      const hasLocalAuth = hasNonEmptyFile(path.join(this.homeDir, ".qoder", ".auth", "user"));
      if (hasLocalAuth) {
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
          authHint: "qoder login",
          binaryPath,
          version,
          supportedPermissions: [...this.supportedPermissions],
          models: [],
          error: "Qoder CLI returned an empty model list. Retry probe or check network connectivity.",
          probedAt
        };
        this.cachedProbe = {
          result: res,
          expiresAt: now + Math.min(this.cacheTtlMs, TRANSIENT_PROBE_ERROR_TTL_MS)
        };
        return structuredClone(res);
      }
      this.lastReadyProbe = undefined;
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
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, STALE_READY_RECHECK_TTL_MS)
      };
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
      throw new SubmuxError("CANCELLED", "Run aborted before starting qoder.", 499);
    }
    const probeResult = await this.probe();
    checkBackendInstance(req.backendInstance, probeResult);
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
      if (req.lockMode === "shared-cooperative" && req.writePaths && req.writePaths.length > 0) {
        args.push("--disallowed-tools", "Bash");
      }
    } else {
      args.push("--permission-mode", "bypass_permissions");
    }

    let threadId = req.backendThreadId;
    let finalResultText: string | undefined;
    const deltaParts: string[] = [];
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
        const parsed = parseQoderStreamJsonLine(line);
        if (!parsed) return;
        if (parsed.threadId) threadId = parsed.threadId;
        // system.init precedes the first saved message. Interrupting that early
        // leaves no conversation for --resume to open.
        const saved = parsed.events.some(ev => ["tool_start", "tool_end", "delta"].includes(ev.type));
        if (threadId && !parsed.errorMessage && (parsed.threadId || saved)) req.observeSession?.(threadId, saved);
        if (parsed.resultText !== undefined) finalResultText = parsed.resultText;
        if (parsed.deltaText !== undefined) deltaParts.push(parsed.deltaText);
        if (parsed.usage) {
          usage = parsed.usage;
          if (req.observeSession) onEvent({ type: "usage", data: usage });
        }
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
