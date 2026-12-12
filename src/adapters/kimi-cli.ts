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
import { validateModelEffort } from "./model-effort.js";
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
const DEFAULT_PROBE_TIMEOUT_MS = 12_000;

export interface KimiAdapterOptions {
  binaryPath?: string;
  env?: NodeJS.ProcessEnv;
  cacheTtlMs?: number;
  probeTimeoutMs?: number;
  enableLoginShellFallback?: boolean;
}

export function parseKimiProviderListJson(stdout: string): {
  providers: string[];
  models: BackendModelInfo[];
} {
  const parsed = JSON.parse(stdout) as Record<string, unknown>;
  const providersObj =
    parsed.providers && typeof parsed.providers === "object" && !Array.isArray(parsed.providers)
      ? (parsed.providers as Record<string, unknown>)
      : {};
  const modelsObj =
    parsed.models && typeof parsed.models === "object" && !Array.isArray(parsed.models)
      ? (parsed.models as Record<string, unknown>)
      : {};

  const providers = Object.keys(providersObj)
    .map((p) => p.replace(/^managed:/i, "").trim())
    .filter(Boolean);

  const models: BackendModelInfo[] = [];
  for (const [alias, meta] of Object.entries(modelsObj)) {
    const slug = alias.trim();
    if (!slug) continue;
    const rec = meta && typeof meta === "object" ? (meta as Record<string, unknown>) : {};
    const displayName =
      typeof rec.model === "string" && rec.model.trim() ? rec.model.trim() : slug;
    models.push({
      slug,
      displayName,
      // Prompt mode accepts a model alias but has no per-run effort switch.
      supportedReasoningEfforts: ["default"]
    });
  }

  return { providers, models };
}

export interface ParsedKimiEvent {
  threadId?: string;
  assistantText?: string;
  usage?: RunUsage;
  errorMessage?: string;
  events: AdapterStreamEvent[];
}

export function parseKimiJsonLine(line: string): ParsedKimiEvent | undefined {
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(line) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    obj = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }

  const role = typeof obj.role === "string" ? obj.role : "";
  const type = typeof obj.type === "string" ? obj.type : "";
  const events: AdapterStreamEvent[] = [];
  let threadId: string | undefined;
  let assistantText: string | undefined;
  let usage: RunUsage | undefined;
  let errorMessage: string | undefined;

  if (typeof obj.session_id === "string" && obj.session_id.trim()) {
    threadId = obj.session_id.trim();
  }

  if (role === "meta") {
    if (type) events.push({ type: "phase", message: type });
  } else if (role === "assistant") {
    const text = extractTextFromContentBlocks(obj.content).trim();
    if (text) {
      assistantText = text;
      events.push({ type: "delta", message: text });
    }
    if (Array.isArray(obj.tool_calls)) {
      for (const tc of obj.tool_calls) {
        if (!tc || typeof tc !== "object") continue;
        const rec = tc as Record<string, unknown>;
        const fn =
          rec.function && typeof rec.function === "object"
            ? (rec.function as Record<string, unknown>)
            : rec;
        const name = typeof fn.name === "string" ? fn.name : "tool";
        const summary = summarizeToolArgs(fn.arguments);
        events.push({
          type: "tool_start",
          message: summary ? `${name}: ${summary}` : name,
          data: { tool: name }
        });
      }
    }
  } else if (role === "tool") {
    const name = typeof obj.name === "string" ? obj.name : "tool";
    events.push({ type: "tool_end", message: name, data: { tool: name } });
  } else if (type === "error" || obj.is_error === true) {
    errorMessage =
      typeof obj.message === "string"
        ? obj.message
        : typeof obj.error === "string"
          ? obj.error
          : "Kimi Code CLI reported an error.";
    events.push({ type: "error", message: errorMessage });
  }

  if (obj.usage && typeof obj.usage === "object") {
    const u = obj.usage as Record<string, unknown>;
    const input = typeof u.input_tokens === "number" ? u.input_tokens : undefined;
    const output = typeof u.output_tokens === "number" ? u.output_tokens : undefined;
    if (input !== undefined || output !== undefined) {
      usage = {
        ...(input !== undefined ? { inputTokens: Math.max(0, Math.round(input)) } : {}),
        ...(output !== undefined ? { outputTokens: Math.max(0, Math.round(output)) } : {}),
        totalTokens: Math.max(0, Math.round((input ?? 0) + (output ?? 0)))
      };
    }
  }

  return {
    ...(threadId ? { threadId } : {}),
    ...(assistantText !== undefined ? { assistantText } : {}),
    ...(usage ? { usage } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    events
  };
}

export class KimiCliAdapter implements BackendAdapter {
  public readonly id = "kimi";
  public steeringMethod() { return "interrupt_resume" as const; }
  // Kimi CLI forbids combining `-p/--prompt` with `--plan`, so strict CLI-enforced
  // read-only isolation is not advertised for non-interactive headless runs.
  public readonly supportedPermissions: readonly PermissionLevel[] = [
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

  public constructor(options: KimiAdapterOptions = {}) {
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
      binaryName: "kimi",
      ...(this.explicitBinaryPath ? { explicitPath: this.explicitBinaryPath } : {}),
      envVarName: "SUBMUX_KIMI_PATH",
      extraCandidateDirs: [path.join(home, ".kimi-code", "bin")],
      env: this.env,
      enableLoginShellFallback: this.enableLoginShellFallback,
      probeTimeoutMs: this.probeTimeoutMs
    });

    if (!binaryPath) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "not_installed",
        authHint: "kimi login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Kimi Code CLI ('kimi') was not found in PATH.",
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
        authHint: "kimi login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Kimi Code CLI", binaryPath, ver),
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }
    const version = ver.stdout.trim().split(/\r?\n/)[0]?.trim() || "unknown";

    const provRun = await runProbeCommand(binaryPath, ["provider", "list", "--json"], {
      timeoutMs: this.probeTimeoutMs,
      env: this.env
    });

    const provCombined = `${provRun.stdout}\n${provRun.stderr}`;
    const provUnauth =
      !provRun.timedOut &&
      /(not\s+logged\s+in|please\s+login|unauthorized|authentication\s+required|kimi\s+login)/i.test(
        provCombined
      );

    if (provRun.timedOut || (provRun.code !== 0 && !provUnauth)) {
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
        authHint: "kimi login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("Kimi Code CLI", binaryPath, provRun, "provider list check"),
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, TRANSIENT_PROBE_ERROR_TTL_MS)
      };
      return structuredClone(res);
    }

    let providers: string[] = [];
    let models: BackendModelInfo[] = [];
    if (provRun.code === 0 && provRun.stdout.trim()) {
      try {
        const parsed = parseKimiProviderListJson(provRun.stdout);
        providers = parsed.providers;
        models = parsed.models;
      } catch {
        // Malformed output falls through to unauthenticated.
      }
    }

    if (providers.length === 0 || models.length === 0) {
      this.lastReadyProbe = undefined;
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "unauthenticated",
        configuredProviders: [],
        authHint: "kimi login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "Kimi Code CLI has no authenticated provider configured. Run 'kimi login'.",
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
      configuredProviders: providers,
      authHint: "kimi login",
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
    if (signal.aborted) {
      throw new SubmuxError("CANCELLED", "Run aborted before starting kimi.", 499);
    }
    const probeResult = await this.probe();
    checkBackendInstance(req.backendInstance, probeResult);
    if (!probeResult.available || !probeResult.binaryPath) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probeResult.error ?? "Kimi Code CLI is unavailable.",
        503,
        { backend: this.id }
      );
    }

    validateModelEffort(this.id, req, probeResult.models.find((entry) => entry.slug === req.model));
    // Print mode only gives us a resume hint at the end. ACP binds the session up front.
    if (req.registerSteer) return runAcpLive(req, probeResult.binaryPath, this.env, onEvent, signal, {
      args: ["acp"], settings: { model: req.model }, concurrentPrompt: false
    });
    const args: string[] = ["-p", req.prompt, "--output-format", "stream-json", "-m", req.model];
    if (req.backendThreadId) {
      args.push("--session", req.backendThreadId);
    }

    let threadId = req.backendThreadId;
    let lastText: string | undefined;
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
        const parsed = parseKimiJsonLine(line);
        if (!parsed) return;
        if (parsed.threadId) threadId = parsed.threadId;
        if (parsed.assistantText !== undefined) lastText = parsed.assistantText;
        if (parsed.usage) usage = parsed.usage;
        if (parsed.errorMessage) streamError = parsed.errorMessage;
        for (const ev of parsed.events) {
          onEvent(ev);
        }
      }
    });

    if (outcome.aborted) {
      throw new SubmuxError("CANCELLED", "Kimi Code CLI run was cancelled.", 499);
    }
    if (outcome.code !== 0) {
      throw new SubmuxError(
        "INTERNAL_ERROR",
        streamError ||
          outcome.stderr ||
          `Kimi Code CLI exited with code ${outcome.code ?? outcome.signal}.`,
        500
      );
    }
    if (streamError && !lastText) {
      throw new SubmuxError("INTERNAL_ERROR", streamError, 500);
    }

    return {
      resultText: lastText ?? "",
      ...(threadId ? { backendThreadId: threadId } : {}),
      ...(usage ? { usage } : {})
    };
  }
}
