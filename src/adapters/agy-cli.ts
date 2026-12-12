import { runAcpLive } from "./acp-live.js";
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
  formatProbeFailure,
  resolveCliBinary,
  runProbeCommand,
  runStreamingCliProcess,
  sleepMs,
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
const DEFAULT_PROBE_TIMEOUT_MS = 20_000;
const AGY_AUTH_ERR_RE =
  /(not\s+logged\s+in|please\s+sign\s+in|unauthenticated|agy\s+login|unauthorized|authentication\s+required)/i;
const EFFORT_SUFFIX_RE = /^(.*)-(none|low|medium|high|xhigh|max)$/i;
const EFFORT_ORDER = ["none", "low", "medium", "high", "xhigh", "max"];
const ANSI_CSI_RE = /\x1b\[[0-9;?]*[a-zA-Z]/g;

export interface AgyAdapterOptions {
  binaryPath?: string;
  env?: NodeJS.ProcessEnv;
  cacheTtlMs?: number;
  probeTimeoutMs?: number;
  enableLoginShellFallback?: boolean;
}

export interface ParsedAgyModelsResult {
  models: BackendModelInfo[];
  /**
   * Maps `baseSlug.toLowerCase()` -> set of effort suffixes that exist as explicit
   * suffixed model IDs in `agy models` (e.g. `gemini-4-neon` -> `{"low","medium","high","xhigh"}`).
   */
  suffixedEfforts: Map<string, Set<string>>;
  providers: string[];
}

export interface ParsedAgyEvent {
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

function parseAgyUsage(raw: unknown): RunUsage | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const inputTokens = toFiniteNumber(obj.input_tokens) ?? toFiniteNumber(obj.inputTokens);
  const outputTokens = toFiniteNumber(obj.output_tokens) ?? toFiniteNumber(obj.outputTokens);
  const cachedInputTokens =
    toFiniteNumber(obj.cache_read_tokens) ??
    toFiniteNumber(obj.cache_read_input_tokens) ??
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

function stripAnsiAndSpinners(raw: string): string {
  return raw
    .replace(ANSI_CSI_RE, "")
    .split("\n")
    .map((line) => {
      const parts = line.split("\r");
      return parts[parts.length - 1] ?? "";
    })
    .join("\n");
}

function inferProviderLabelFromAgySlug(slug: string): string {
  const lower = slug.toLowerCase();
  if (lower.startsWith("gemini-")) return "Google";
  if (lower.startsWith("claude-")) return "Anthropic";
  if (/^(gpt-|o1|o3|o4)/.test(lower)) return "OpenAI";
  return "Antigravity";
}

/**
 * Parses `agy models` output, aggregating effort-suffixed variants such as
 * `gemini-4-neon-low/medium/high/xhigh` into one canonical model entry with
 * `supportedReasoningEfforts` so Top-N vendor ranking stays clean and maps
 * directly to public benchmark leaderboards.
 */
export function parseAgyModelsOutput(rawOutput: string): ParsedAgyModelsResult {
  const cleaned = stripAnsiAndSpinners(rawOutput);
  const grouped = new Map<
    string,
    { slug: string; displayName: string; efforts: Set<string>; order: number }
  >();
  const suffixedEfforts = new Map<string, Set<string>>();
  const providerSet = new Set<string>();

  let orderCounter = 0;
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(fetching|loading|available models|usage:|error:|warning:)/i.test(line)) {
      continue;
    }
    const match = /^([a-zA-Z0-9._:/-]+)(?:\s{2,}(.+)|\s+(.+))?$/.exec(line);
    if (!match?.[1]) continue;
    const rawSlug = match[1].trim();
    if (!rawSlug.includes("-") && !rawSlug.includes(".")) continue;
    const rawDisplay = (match[2] ?? match[3] ?? rawSlug).trim();

    const suffixMatch = EFFORT_SUFFIX_RE.exec(rawSlug);
    if (suffixMatch?.[1] && suffixMatch[2]) {
      const baseSlug = suffixMatch[1];
      const effort = suffixMatch[2].toLowerCase();
      const key = baseSlug.toLowerCase();
      const baseDisplay = rawDisplay.replace(/\s*\((none|low|medium|high|xhigh|max)\)\s*$/i, "").trim();

      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          slug: baseSlug,
          displayName: baseDisplay || baseSlug,
          efforts: new Set<string>(),
          order: orderCounter++
        };
        grouped.set(key, entry);
      }
      entry.efforts.add(effort);

      let suffixSet = suffixedEfforts.get(key);
      if (!suffixSet) {
        suffixSet = new Set<string>();
        suffixedEfforts.set(key, suffixSet);
      }
      suffixSet.add(effort);
      providerSet.add(inferProviderLabelFromAgySlug(baseSlug));
      continue;
    }

    const key = rawSlug.toLowerCase();
    if (!grouped.has(key)) {
      grouped.set(key, {
        slug: rawSlug,
        displayName: rawDisplay || rawSlug,
        efforts: new Set<string>(["low", "medium", "high"]),
        order: orderCounter++
      });
    }
    providerSet.add(inferProviderLabelFromAgySlug(rawSlug));
  }

  const models: BackendModelInfo[] = Array.from(grouped.values())
    .sort((a, b) => a.order - b.order)
    .map((item) => ({
      slug: item.slug,
      displayName: item.displayName,
      supportedReasoningEfforts: Array.from(item.efforts).sort(
        (a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b)
      )
    }));

  return {
    models,
    suffixedEfforts,
    providers: Array.from(providerSet)
  };
}

/**
 * Parses one NDJSON line emitted by `agy --output-format stream-json`.
 */
export function parseAgyStreamJsonLine(line: string): ParsedAgyEvent | null {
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

  const eventName = typeof obj.event === "string" ? obj.event : "";
  const topConvId = typeof obj.conversation_id === "string" ? obj.conversation_id : undefined;

  if (eventName === "init") {
    const initObj = asRecord(obj.init);
    const model = typeof initObj?.model === "string" ? initObj.model : undefined;
    return {
      ...(topConvId ? { threadId: topConvId } : {}),
      events: [
        {
          type: "phase",
          message: model ? `agy.init (${model})` : "agy.init",
          ...(initObj ? { data: { model, cwd: initObj.cwd } } : {})
        }
      ]
    };
  }

  if (eventName === "step_update") {
    const step = asRecord(obj.step_update);
    if (!step) return null;
    const convId =
      typeof step.conversation_id === "string" ? step.conversation_id : topConvId;
    const stepType = typeof step.step_type === "string" ? step.step_type : "";
    const state = typeof step.state === "string" ? step.state.toUpperCase() : "";
    const usage = parseAgyUsage(step.usage);
    const events: AdapterStreamEvent[] = [];

    if (stepType === "agent_response") {
      const textDelta = typeof step.text_delta === "string" ? step.text_delta : "";
      const thinkingDelta =
        typeof step.thinking_delta === "string" ? step.thinking_delta : "";
      if (thinkingDelta) {
        events.push({ type: "thinking", message: thinkingDelta });
      }
      if (textDelta) {
        events.push({ type: "delta", message: textDelta });
      }
      return {
        ...(convId ? { threadId: convId } : {}),
        ...(usage ? { usage } : {}),
        events
      };
    }

    if (stepType === "user_input" || stepType === "system_message") {
      return {
        ...(convId ? { threadId: convId } : {}),
        ...(usage ? { usage } : {}),
        events: []
      };
    }

    const toolName =
      typeof step.tool_name === "string"
        ? step.tool_name
        : stepType || "tool";
    if (state === "ACTIVE" || state === "RUNNING" || state === "PENDING") {
      events.push({ type: "tool_start", message: toolName, data: { stepType, state } });
    } else if (state === "DONE" || state === "COMPLETED") {
      events.push({ type: "tool_end", message: toolName, data: { stepType, state } });
    } else if (state === "ERROR" || state === "FAILED") {
      const errMsg =
        typeof step.error === "string"
          ? step.error
          : `agy step '${toolName}' failed`;
      events.push({ type: "error", message: errMsg });
      return {
        ...(convId ? { threadId: convId } : {}),
        ...(usage ? { usage } : {}),
        errorMessage: errMsg,
        events
      };
    }

    return {
      ...(convId ? { threadId: convId } : {}),
      ...(usage ? { usage } : {}),
      events
    };
  }

  if (eventName === "result") {
    const res = asRecord(obj.result);
    if (!res) return null;
    const convId =
      typeof res.conversation_id === "string" ? res.conversation_id : topConvId;
    const status = typeof res.status === "string" ? res.status.toUpperCase() : "SUCCESS";
    const responseText = typeof res.response === "string" ? res.response : undefined;
    const usage = parseAgyUsage(res.usage);

    if (status !== "SUCCESS" && status !== "OK" && status !== "COMPLETED") {
      const errMsg =
        typeof res.error === "string"
          ? res.error
          : typeof res.message === "string"
            ? res.message
            : `agy run finished with status ${status}`;
      return {
        ...(convId ? { threadId: convId } : {}),
        ...(usage ? { usage } : {}),
        errorMessage: errMsg,
        events: [{ type: "error", message: errMsg }]
      };
    }

    return {
      ...(convId ? { threadId: convId } : {}),
      ...(responseText !== undefined ? { assistantText: responseText } : {}),
      ...(usage ? { usage } : {}),
      events: [{ type: "phase", message: "agy.completed" }]
    };
  }

  if (eventName === "error" || typeof obj.error === "string") {
    const errMsg =
      typeof obj.error === "string"
        ? obj.error
        : typeof obj.message === "string"
          ? obj.message
          : "agy returned an error event.";
    return {
      ...(topConvId ? { threadId: topConvId } : {}),
      errorMessage: errMsg,
      events: [{ type: "error", message: errMsg }]
    };
  }

  return null;
}

export class AgyCliAdapter implements BackendAdapter {
  public readonly id = "agy";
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
  private suffixedEfforts = new Map<string, Set<string>>();

  public constructor(options: AgyAdapterOptions = {}) {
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
      binaryName: "agy",
      ...(this.explicitBinaryPath ? { explicitPath: this.explicitBinaryPath } : {}),
      envVarName: "SUBMUX_AGY_PATH",
      extraCandidateDirs: [path.join(home, ".local", "bin")],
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
        authHint: "agy login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Antigravity CLI ('agy') was not found in PATH.",
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }

    const versionPromise = runProbeCommand(binaryPath, ["--version"], {
      timeoutMs: Math.min(6_000, this.probeTimeoutMs),
      env: this.env
    }).then((verRun) => {
      if (verRun.code !== 0) return undefined;
      const line = verRun.stdout.trim().split(/\r?\n/)[0]?.trim();
      return line && line.length <= 48 && !/error|usage/i.test(line) ? line : undefined;
    });

    const probeModelsOnce = () =>
      runProbeCommand(binaryPath, ["models"], {
        timeoutMs: this.probeTimeoutMs,
        env: this.env
      });

    let modelsRun = await probeModelsOnce();
    let combinedText = `${modelsRun.stdout}\n${modelsRun.stderr}`;
    let isAuthErr = !modelsRun.timedOut && AGY_AUTH_ERR_RE.test(combinedText);
    let parsed =
      modelsRun.code === 0 && !isAuthErr ? parseAgyModelsOutput(modelsRun.stdout) : undefined;

    // Retry once on transient timeout, non-auth RPC failure, empty output, or a 1-shot
    // token-refresh auth race after previously succeeding.
    const shouldRetry =
      modelsRun.timedOut ||
      (modelsRun.code !== 0 && !isAuthErr) ||
      (modelsRun.code === 0 && !isAuthErr && (parsed?.models.length ?? 0) === 0) ||
      (isAuthErr && this.lastReadyProbe !== undefined);

    if (shouldRetry) {
      await sleepMs(this.probeTimeoutMs > 1_000 ? 250 : 0);
      modelsRun = await probeModelsOnce();
      combinedText = `${modelsRun.stdout}\n${modelsRun.stderr}`;
      isAuthErr = !modelsRun.timedOut && AGY_AUTH_ERR_RE.test(combinedText);
      parsed =
        modelsRun.code === 0 && !isAuthErr ? parseAgyModelsOutput(modelsRun.stdout) : undefined;
    }

    const version = await versionPromise;

    if (isAuthErr) {
      this.lastReadyProbe = undefined;
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "unauthenticated",
        configuredProviders: [],
        authHint: "agy login",
        binaryPath,
        ...(version ? { version } : {}),
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Antigravity CLI is not signed in. Run 'agy login'.",
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, STALE_READY_RECHECK_TTL_MS)
      };
      return structuredClone(res);
    }

    if (modelsRun.timedOut || modelsRun.code !== 0 || !parsed || parsed.models.length === 0) {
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
        authHint: "agy login",
        binaryPath,
        ...(version ? { version } : {}),
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error:
          modelsRun.timedOut || modelsRun.code !== 0
            ? formatProbeFailure("Antigravity CLI", binaryPath, modelsRun, "model list check")
            : "Antigravity CLI returned an empty model list. Retry probe or check network connectivity.",
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, TRANSIENT_PROBE_ERROR_TTL_MS)
      };
      return structuredClone(res);
    }

    this.suffixedEfforts = parsed.suffixedEfforts;

    const res: BackendProbeResult = {
      backend: this.id,
      available: true,
      status: "ready",
      configuredProviders: parsed.providers.length > 0 ? parsed.providers : ["Antigravity"],
      authHint: "agy login",
      binaryPath,
      ...(version ? { version } : {}),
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
    if (signal.aborted) {
      throw new SubmuxError("CANCELLED", "Run aborted before starting agy.", 499);
    }

    const probeResult = await this.probe();
    checkBackendInstance(req.backendInstance, probeResult);
    if (!probeResult.available || !probeResult.binaryPath) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probeResult.error ?? "Antigravity CLI is unavailable.",
        503,
        { backend: this.id }
      );
    }

    const requestedEffort = req.reasoningEffort.trim().toLowerCase();
    if (req.registerSteer) {
      const mode = req.permission === "read-only" ? "plan" : req.permission === "workspace-write" ? "accept-edits" : "auto";
      return runAcpLive(req, probeResult.binaryPath, this.env, onEvent, signal, {
        args: ["acp", "--stdio", ...(mode === "accept-edits" ? ["--sandbox"] : []),
          ...(req.permission === "full-access" ? ["--dangerously-skip-permissions"] : [])],
        settings: { model: req.model, thought_level: requestedEffort, mode },
        concurrentPrompt: true
      });
    }
    const baseKey = req.model.trim().toLowerCase();
    const knownSuffixes = this.suffixedEfforts.get(baseKey);
    const useSuffixedModel = Boolean(knownSuffixes?.has(requestedEffort));
    const cliModel = useSuffixedModel ? `${req.model}-${requestedEffort}` : req.model;

    const args: string[] = ["--output-format", "stream-json", "--model", cliModel];
    if (!useSuffixedModel && requestedEffort) {
      args.push("--effort", requestedEffort);
    }

    switch (req.permission) {
      case "read-only":
        args.push("--mode", "plan");
        break;
      case "workspace-write":
        args.push("--mode", "accept-edits", "--sandbox");
        break;
      case "workspace-exec":
        args.push("--mode", "auto");
        break;
      case "full-access":
        args.push("--mode", "auto", "--dangerously-skip-permissions");
        break;
    }

    if (req.backendThreadId) {
      args.push("--resume", req.backendThreadId);
    }
    // `agy` binds `--print` to its immediate value, so attach prompt explicitly as the final flag.
    args.push("--print", req.prompt);

    let threadId = req.backendThreadId;
    let finalText: string | undefined;
    let streamedText = "";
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
        const parsed = parseAgyStreamJsonLine(line);
        if (!parsed) return;
        if (parsed.threadId) threadId = parsed.threadId;
        if (parsed.assistantText !== undefined) finalText = parsed.assistantText;
        if (parsed.usage) usage = parsed.usage;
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
      throw new SubmuxError("CANCELLED", "Antigravity CLI run was cancelled.", 499);
    }
    if (outcome.code !== 0) {
      throw new SubmuxError(
        "INTERNAL_ERROR",
        streamError ||
          outcome.stderr ||
          `Antigravity CLI exited with code ${outcome.code ?? outcome.signal}.`,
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
