import { runPiLive } from "./pi-live.js";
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
  resolveCliBinary,
  runProbeCommand,
  runStreamingCliProcess,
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
const DEFAULT_PROBE_TIMEOUT_MS = 15_000;

const PI_ALL_THINKING_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
const PI_READ_ONLY_TOOLS = "read,grep,find,ls";
const PI_WRITE_TOOLS = "read,edit,write,grep,find,ls";

export interface ParsedPiEvent {
  threadId?: string;
  agentMessageText?: string;
  usage?: RunUsage;
  errorMessage?: string;
  events: AdapterStreamEvent[];
}

function parsePiUsage(raw: unknown): RunUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const input = typeof u.input === "number" ? u.input : undefined;
  const output = typeof u.output === "number" ? u.output : undefined;
  const cacheRead = typeof u.cacheRead === "number" ? u.cacheRead : undefined;
  const total = typeof u.totalTokens === "number" ? u.totalTokens : undefined;
  if (input === undefined && output === undefined && total === undefined) return undefined;
  return {
    ...(input !== undefined ? { inputTokens: Math.max(0, Math.round(input)) } : {}),
    ...(output !== undefined ? { outputTokens: Math.max(0, Math.round(output)) } : {}),
    ...(cacheRead !== undefined ? { cachedInputTokens: Math.max(0, Math.round(cacheRead)) } : {}),
    ...(total !== undefined
      ? { totalTokens: Math.max(0, Math.round(total)) }
      : input !== undefined || output !== undefined
        ? { totalTokens: Math.max(0, Math.round((input ?? 0) + (output ?? 0))) }
        : {})
  };
}

export function parsePiFamilyJsonLine(line: string): ParsedPiEvent | undefined {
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
  let agentMessageText: string | undefined;
  let usage: RunUsage | undefined;
  let errorMessage: string | undefined;

  if (type === "session" && typeof obj.id === "string" && obj.id.trim()) {
    threadId = obj.id.trim();
    events.push({ type: "phase", message: "session.started", data: { sessionId: threadId } });
  } else if (type === "agent_start" || type === "turn_start" || type === "agent_settled") {
    events.push({ type: "phase", message: type });
  } else if (type === "tool_execution_start") {
    const toolName =
      typeof obj.toolName === "string"
        ? obj.toolName
        : typeof obj.name === "string"
          ? obj.name
          : "tool";
    const summary = summarizeToolArgs(obj.args);
    events.push({
      type: "tool_start",
      message: summary ? `${toolName}: ${summary}` : toolName,
      data: { tool: toolName }
    });
  } else if (type === "tool_execution_end") {
    const toolName =
      typeof obj.toolName === "string"
        ? obj.toolName
        : typeof obj.name === "string"
          ? obj.name
          : "tool";
    const isError = obj.isError === true;
    events.push({
      type: "tool_end",
      message: isError ? `${toolName} (error)` : toolName,
      data: { tool: toolName, isError }
    });
  } else if (type === "message_update") {
    const ev =
      obj.assistantMessageEvent && typeof obj.assistantMessageEvent === "object"
        ? (obj.assistantMessageEvent as Record<string, unknown>)
        : undefined;
    if (ev?.type === "text_delta" && typeof ev.delta === "string" && ev.delta) {
      events.push({ type: "delta", message: ev.delta });
    } else if (ev?.type === "thinking_delta" && typeof ev.delta === "string" && ev.delta) {
      events.push({ type: "thinking", message: ev.delta.slice(0, 300) });
    }
  } else if (type === "message_end" && obj.message && typeof obj.message === "object") {
    const msg = obj.message as Record<string, unknown>;
    if (msg.role === "assistant") {
      const text = extractTextFromContentBlocks(msg.content).trim();
      if (text) agentMessageText = text;
      usage = parsePiUsage(msg.usage) ?? usage;
      if (msg.stopReason === "error") {
        errorMessage =
          typeof msg.errorMessage === "string" && msg.errorMessage.trim()
            ? msg.errorMessage.trim()
            : "Assistant returned error stopReason.";
      }
    }
  } else if (type === "agent_end" && Array.isArray(obj.messages)) {
    for (const rawMsg of obj.messages) {
      if (!rawMsg || typeof rawMsg !== "object") continue;
      const msg = rawMsg as Record<string, unknown>;
      if (msg.role !== "assistant") continue;
      const text = extractTextFromContentBlocks(msg.content).trim();
      if (text) agentMessageText = text;
      usage = parsePiUsage(msg.usage) ?? usage;
      if (msg.stopReason === "error") {
        errorMessage =
          typeof msg.errorMessage === "string" && msg.errorMessage.trim()
            ? msg.errorMessage.trim()
            : "Assistant turn ended with error.";
      }
    }
    events.push({ type: "phase", message: "agent_end" });
  } else if (type === "error") {
    const msg =
      typeof obj.message === "string"
        ? obj.message
        : typeof obj.error === "string"
          ? obj.error
          : "Agent CLI reported an error.";
    errorMessage = msg;
    events.push({ type: "error", message: msg });
  }

  return {
    ...(threadId ? { threadId } : {}),
    ...(agentMessageText !== undefined ? { agentMessageText } : {}),
    ...(usage ? { usage } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    events
  };
}

export function parsePiListModelsOutput(stdout: string): Array<{
  provider: string;
  model: string;
  slug: string;
  thinking: boolean;
}> {
  const rows: Array<{ provider: string; model: string; slug: string; thinking: boolean }> = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^provider\s+model\b/i.test(line) || /^[-=]+/.test(line)) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 2) continue;
    const provider = cols[0]!.trim();
    const model = cols[1]!.trim();
    if (!provider || !model || provider.startsWith("Error") || provider.startsWith("No ")) continue;
    const slug = `${provider}/${model}`;
    if (seen.has(slug)) continue;
    seen.add(slug);
    const thinkingCol = (cols[4] ?? "").toLowerCase();
    const thinking = thinkingCol === "yes" || thinkingCol === "true";
    rows.push({ provider, model, slug, thinking });
  }
  return rows;
}

export interface PiFamilyAdapterOptions {
  binaryPath?: string;
  env?: NodeJS.ProcessEnv;
  cacheTtlMs?: number;
  probeTimeoutMs?: number;
  enableLoginShellFallback?: boolean;
}

export class PiCliAdapter implements BackendAdapter {
  public readonly id = "pi";
  public steeringMethod() { return "native" as const; }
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

  public constructor(options: PiFamilyAdapterOptions = {}) {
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
    const binaryPath = await resolveCliBinary({
      binaryName: "pi",
      ...(this.explicitBinaryPath ? { explicitPath: this.explicitBinaryPath } : {}),
      envVarName: "SUBMUX_PI_PATH",
      env: this.env,
      enableLoginShellFallback: this.enableLoginShellFallback,
      probeTimeoutMs: this.probeTimeoutMs
    });

    if (!binaryPath) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "not_installed",
        authHint: "pi auth login <provider>",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Pi CLI ('pi') was not found in PATH.",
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
        authHint: "pi auth login <provider>",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Pi CLI", binaryPath, ver),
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
        authHint: "pi auth login <provider>",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Pi CLI", binaryPath, listRun, "model list check"),
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, TRANSIENT_PROBE_ERROR_TTL_MS)
      };
      return structuredClone(res);
    }

    const parsedRows = parsePiListModelsOutput(listRun.stdout);
    const candidateProviders = Array.from(new Set(parsedRows.map((r) => r.provider))).slice(0, 12);

    // Verify provider readiness via `pi auth check --provider <p> --json` (allow OAuth refresh
    // verification so expired/revoked OAuth grants report `status: "invalid"` instead of false `ready`).
    const readyProviders = new Set<string>();
    let timedOutChecks = 0;
    if (candidateProviders.length > 0) {
      const checks = await Promise.all(
        candidateProviders.map(async (provider) => {
          const chk = await runProbeCommand(
            binaryPath,
            ["auth", "check", "--provider", provider, "--json"],
            { timeoutMs: Math.min(12_000, this.probeTimeoutMs), env: this.env }
          );
          if (chk.timedOut) {
            timedOutChecks += 1;
            return undefined;
          }
          if (chk.code === 0 && chk.stdout.trim()) {
            try {
              const payload = JSON.parse(chk.stdout.trim()) as { status?: string };
              if (payload.status === "ready") return provider;
            } catch {
              // Treat malformed auth check as not ready.
            }
          }
          return undefined;
        })
      );
      for (const p of checks) {
        if (p) readyProviders.add(p);
      }
    }

    const readyModels: BackendModelInfo[] = parsedRows
      .filter((r) => readyProviders.has(r.provider))
      .map((r) => ({
        slug: r.slug,
        displayName: r.model,
        supportedReasoningEfforts: r.thinking ? [...PI_ALL_THINKING_EFFORTS] : ["off"]
      }));

    if (readyModels.length === 0) {
      if (candidateProviders.length > 0 && timedOutChecks === candidateProviders.length) {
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
          authHint: "pi auth login <provider>",
          binaryPath,
          version,
          supportedPermissions: [...this.supportedPermissions],
          models: [],
          error: `Pi CLI at '${binaryPath}' timed out during provider auth check.`,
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
        authHint: "pi auth login <provider>",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Pi CLI has no authenticated model provider. Run 'pi auth login <provider>'.",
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
      configuredProviders: Array.from(readyProviders).sort(),
      authHint: "pi auth login <provider>",
      binaryPath,
      version,
      supportedPermissions: [...this.supportedPermissions],
      models: readyModels,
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
    if (signal.aborted) {
      throw new SubmuxError("CANCELLED", "Run aborted before starting pi.", 499);
    }
    const probeResult = await this.probe();
    checkBackendInstance(req.backendInstance, probeResult);
    if (!probeResult.available || !probeResult.binaryPath) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probeResult.error ?? "Pi CLI is unavailable.",
        503,
        { backend: this.id }
      );
    }

    const args: string[] = [
      ...(req.registerSteer ? ["--mode", "rpc"] : ["-p", "--mode", "json"]),
      "--no-mcp",
      "--model",
      req.model,
      "--thinking",
      req.reasoningEffort || "medium"
    ];

    if (req.backendThreadId) {
      args.push(req.registerSteer ? "--session" : "--session-id", req.backendThreadId);
    }
    if (req.permission === "read-only") {
      args.push("--no-extensions", "--tools", PI_READ_ONLY_TOOLS);
    } else if (req.permission === "workspace-write") {
      args.push("--tools", PI_WRITE_TOOLS);
    }
    if (req.registerSteer) {
      return runPiLive(req, probeResult.binaryPath, args, this.env, onEvent, signal, parsePiFamilyJsonLine);
    }
    args.push("--", req.prompt);

    let threadId = req.backendThreadId;
    let lastText: string | undefined;
    let deltaText = "";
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
        const parsed = parsePiFamilyJsonLine(line);
        if (!parsed) return;
        if (parsed.threadId) threadId = parsed.threadId;
        if (parsed.agentMessageText !== undefined) lastText = parsed.agentMessageText;
        if (parsed.usage) usage = parsed.usage;
        if (parsed.errorMessage) streamError = parsed.errorMessage;
        for (const ev of parsed.events) {
          if (ev.type === "delta" && ev.message) deltaText += ev.message;
          onEvent(ev);
        }
      }
    });

    if (outcome.aborted) {
      throw new SubmuxError("CANCELLED", "Pi CLI run was cancelled.", 499);
    }
    if (outcome.code !== 0) {
      throw new SubmuxError(
        "INTERNAL_ERROR",
        streamError || outcome.stderr || `Pi CLI exited with code ${outcome.code ?? outcome.signal}.`,
        500
      );
    }
    if (streamError) {
      throw new SubmuxError("INTERNAL_ERROR", streamError, 500);
    }

    return {
      resultText: (lastText ?? deltaText.trim()) || "",
      ...(threadId ? { backendThreadId: threadId } : {}),
      ...(usage ? { usage } : {})
    };
  }
}
