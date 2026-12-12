import { runOpenCodeLive } from "./opencode-live.js";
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
import { validateModelEffort } from "./model-effort.js";
import { addOpenCodeVariants, findOpenCodeModel, isOpenCodeVariant } from "./opencode-models.js";
import {
  canReuseLastReadyProbe,
  formatProbeFailure,
  resolveCliBinary,
  runProbeCommand,
  runStreamingCliProcess,
  STALE_READY_RECHECK_TTL_MS,
  summarizeToolArgs,
  TRANSIENT_PROBE_ERROR_TTL_MS,
  type StreamingCliProcessOptions,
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
const OPAQUE_MODE_ALIAS_REGEX = /^mode-[0-9a-f]{24,}\//i;

// Cache invocation options with the catalog so a background refresh cannot mix CLI versions.
const supportsPrivateService = (version: string) => /(?:^|\s)v?2\.(?:[4-9]|[1-9]\d+)\./.test(version);

type OpenCodeProbe = BackendProbeResult & {
  runFlags?: { auto: boolean; variant?: "selector" | "flag" };
};

export interface OpenCodeAdapterOptions {
  binaryPath?: string;
  env?: NodeJS.ProcessEnv;
  cacheTtlMs?: number;
  probeTimeoutMs?: number;
  enableLoginShellFallback?: boolean;
}

export function parseOpenCodeAuthList(stdout: string): string[] {
  const providers: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^(no\s+credentials|provider\s+|---|===)/i.test(line)) continue;
    // Columns separated by 2+ spaces, e.g. `OpenAI   OPENAI_API_KEY   environment`
    const firstCol = line.split(/\s{2,}/)[0]?.trim();
    if (firstCol && !providers.includes(firstCol)) {
      providers.push(firstCol);
    }
  }
  return providers;
}

export function parseOpenCodeModelsOutput(stdout: string, supportsVariants = true): {
  models: BackendModelInfo[];
  providers: string[];
  hasFreeModels: boolean;
} {
  const models = new Map<string, BackendModelInfo>();
  const providers = new Set<string>();
  let hasFreeModels = false;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /\s/.test(line)) continue;
    if (OPAQUE_MODE_ALIAS_REGEX.test(line)) continue;
    const hash = line.indexOf("#");
    const slug = hash === -1 ? line : line.slice(0, hash);
    const variant = hash === -1 ? undefined : line.slice(hash + 1);
    if (variant !== undefined && (!supportsVariants || !isOpenCodeVariant(variant))) continue;
    const slashIdx = slug.indexOf("/");
    if (slashIdx < 1) continue;
    const provider = slug.slice(0, slashIdx);
    const modelId = slug.slice(slashIdx + 1);
    if (!modelId) continue;

    if (provider.toLowerCase() === "opencode" && /-free$/i.test(modelId)) {
      hasFreeModels = true;
    } else {
      providers.add(provider);
    }

    const model: BackendModelInfo = models.get(slug) ?? {
      slug,
      displayName: modelId,
      supportedReasoningEfforts: []
    };
    const efforts = model.supportedReasoningEfforts;
    if (!efforts.includes(variant ?? "default")) {
      if (variant) efforts.push(variant);
      else efforts.unshift("default");
    }
    models.set(slug, model);
  }

  return {
    models: Array.from(models.values()),
    providers: Array.from(providers).sort(),
    hasFreeModels
  };
}

export interface ParsedOpenCodeEvent {
  threadId?: string;
  textChunk?: string;
  usage?: RunUsage;
  errorMessage?: string;
  events: AdapterStreamEvent[];
}

export function parseOpenCodeJsonLine(line: string): ParsedOpenCodeEvent | undefined {
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(line) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    obj = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }

  const type = typeof obj.type === "string" ? obj.type : "";
  const part =
    obj.part && typeof obj.part === "object"
      ? (obj.part as Record<string, unknown>)
      : undefined;
  const threadId =
    typeof obj.sessionID === "string" && obj.sessionID.trim()
      ? obj.sessionID.trim()
      : typeof part?.sessionID === "string" && part.sessionID.trim()
        ? part.sessionID.trim()
        : undefined;

  const events: AdapterStreamEvent[] = [];
  let textChunk: string | undefined;
  let usage: RunUsage | undefined;
  let errorMessage: string | undefined;

  if (type === "step_start") {
    events.push({ type: "phase", message: "step_start" });
  } else if (type === "text" && typeof part?.text === "string") {
    textChunk = part.text;
    events.push({ type: "delta", message: part.text });
  } else if (type === "reasoning" && typeof part?.text === "string") {
    events.push({ type: "thinking", message: part.text.slice(0, 300) });
  } else if (type === "tool_use") {
    const tool =
      typeof part?.tool === "string"
        ? part.tool
        : typeof part?.name === "string"
          ? part.name
          : "tool";
    const summary = summarizeToolArgs(part?.state ?? part?.input);
    events.push({
      type: "tool_start",
      message: summary ? `${tool}: ${summary}` : tool,
      data: { tool }
    });
  } else if (type === "step_finish") {
    const tokens =
      part?.tokens && typeof part.tokens === "object"
        ? (part.tokens as Record<string, unknown>)
        : undefined;
    if (tokens) {
      const input = typeof tokens.input === "number" ? tokens.input : undefined;
      const output = typeof tokens.output === "number" ? tokens.output : undefined;
      const cacheObj =
        tokens.cache && typeof tokens.cache === "object"
          ? (tokens.cache as Record<string, unknown>)
          : undefined;
      const cacheRead = typeof cacheObj?.read === "number" ? cacheObj.read : undefined;
      if (input !== undefined || output !== undefined) {
        usage = {
          ...(input !== undefined ? { inputTokens: Math.max(0, Math.round(input)) } : {}),
          ...(output !== undefined ? { outputTokens: Math.max(0, Math.round(output)) } : {}),
          ...(cacheRead !== undefined
            ? { cachedInputTokens: Math.max(0, Math.round(cacheRead)) }
            : {}),
          totalTokens: Math.max(0, Math.round((input ?? 0) + (output ?? 0)))
        };
      }
    }
    events.push({ type: "phase", message: "step_finish" });
  } else if (type === "error") {
    errorMessage =
      typeof obj.error === "string"
        ? obj.error
        : typeof (obj.error as Record<string, unknown> | undefined)?.message === "string"
          ? String((obj.error as Record<string, unknown>).message)
          : "OpenCode reported an execution error.";
    events.push({ type: "error", message: errorMessage });
  }

  return {
    ...(threadId ? { threadId } : {}),
    ...(textChunk !== undefined ? { textChunk } : {}),
    ...(usage ? { usage } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    events
  };
}

export class OpenCodeCliAdapter implements BackendAdapter {
  public readonly id = "opencode";
  public steeringMethod(probe: Pick<BackendProbeResult, "version">) {
    return supportsPrivateService(probe.version ?? "") ? "native" as const : "interrupt_resume" as const;
  }
  // OpenCode CLI does not expose a hard CLI-enforced read-only tool sandbox flag on `run`,
  // so only write/exec permissions are advertised (never routed read-only isolation tasks).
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
  private cachedProbe?: { result: OpenCodeProbe; expiresAt: number };
  private lastReadyProbe?: LastReadyProbeRecord;

  public constructor(options: OpenCodeAdapterOptions = {}) {
    if (options.binaryPath !== undefined) this.explicitBinaryPath = options.binaryPath;
    this.env = options.env ?? process.env;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.enableLoginShellFallback = options.enableLoginShellFallback ?? true;
  }

  public async probe(opts: { force?: boolean } = {}): Promise<BackendProbeResult> {
    const { runFlags: _internal, ...result } = await this.probeCli(opts);
    return result;
  }

  private async probeCli(opts: { force?: boolean } = {}): Promise<OpenCodeProbe> {
    const now = Date.now();
    if (!opts.force && this.cachedProbe && now < this.cachedProbe.expiresAt) {
      return structuredClone(this.cachedProbe.result);
    }

    const probedAt = new Date(now).toISOString();
    const home = this.env.HOME ?? os.homedir();
    const binaryPath = await resolveCliBinary({
      binaryName: "opencode",
      ...(this.explicitBinaryPath ? { explicitPath: this.explicitBinaryPath } : {}),
      envVarName: "SUBMUX_OPENCODE_PATH",
      extraCandidateDirs: [path.join(home, ".opencode", "bin")],
      env: this.env,
      enableLoginShellFallback: this.enableLoginShellFallback,
      probeTimeoutMs: this.probeTimeoutMs
    });

    if (!binaryPath) {
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "not_installed",
        authHint: "opencode auth login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "OpenCode CLI ('opencode') was not found in PATH.",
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
        authHint: "opencode auth login",
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("OpenCode CLI", binaryPath, ver),
        probedAt
      };
      this.cachedProbe = { result: res, expiresAt: now + this.cacheTtlMs };
      return structuredClone(res);
    }
    const version = ver.stdout.trim().split(/\r?\n/)[0]?.trim() || "unknown";

    // The managed service may be running under a different environment.
    const isolated = supportsPrivateService(version) ? ["--standalone"] : [];
    const [authRun, modelsRun, helpRun] = await Promise.all([
      runProbeCommand(binaryPath, ["auth", "list", ...isolated], {
        timeoutMs: this.probeTimeoutMs,
        env: this.env
      }),
      runProbeCommand(binaryPath, ["models", ...isolated], {
        timeoutMs: Math.max(15_000, this.probeTimeoutMs),
        env: this.env
      }),
      runProbeCommand(binaryPath, ["run", "--help"], {
        timeoutMs: this.probeTimeoutMs,
        env: this.env
      })
    ]);

    const modelsCombined = `${modelsRun.stdout}\n${modelsRun.stderr}`;
    const modelsUnauth =
      !modelsRun.timedOut &&
      /(not\s+logged\s+in|please\s+login|unauthorized|authentication\s+required|opencode\s+auth\s+login)/i.test(
        modelsCombined
      );

    if (modelsRun.timedOut || (modelsRun.code !== 0 && !modelsUnauth)) {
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
        authHint: "opencode auth login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: formatProbeFailure("OpenCode CLI", binaryPath, modelsRun, "model list check"),
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, TRANSIENT_PROBE_ERROR_TTL_MS)
      };
      return structuredClone(res);
    }

    const authProviders = authRun.code === 0 ? parseOpenCodeAuthList(authRun.stdout) : [];
    const help = helpRun.code === 0 && !helpRun.timedOut ? `${helpRun.stdout}\n${helpRun.stderr}` : "";
    let variant: "selector" | "flag" | undefined;
    if (/provider\/model#variant/i.test(help)) variant = "selector";
    else if (/(?:^|\s)--variant(?:\s|=|$)/.test(help)) variant = "flag";
    const parsedModels =
      modelsRun.code === 0
        ? parseOpenCodeModelsOutput(modelsRun.stdout, variant !== undefined)
        : { models: [], providers: [], hasFreeModels: false };

    const configuredProviders = Array.from(
      new Set([
        ...authProviders,
        ...parsedModels.providers.filter(
          (p) => !(parsedModels.hasFreeModels && p.toLowerCase() === "opencode")
        ),
        ...(parsedModels.hasFreeModels ? ["opencode (free)"] : [])
      ])
    );

    if (parsedModels.models.length === 0) {
      this.lastReadyProbe = undefined;
      const res: BackendProbeResult = {
        backend: this.id,
        available: false,
        status: "unauthenticated",
        configuredProviders: [],
        authHint: "opencode auth login",
        binaryPath,
        version,
        supportedPermissions: [...this.supportedPermissions],
        models: [],
        error: "OpenCode CLI has no usable models configured. Run 'opencode auth login'.",
        probedAt
      };
      this.cachedProbe = {
        result: res,
        expiresAt: now + Math.min(this.cacheTtlMs, STALE_READY_RECHECK_TTL_MS)
      };
      return structuredClone(res);
    }

    if (variant === "flag") {
      const verbose = await runProbeCommand(binaryPath, ["models", "--verbose"], {
        timeoutMs: this.probeTimeoutMs,
        env: this.env
      });
      if (verbose.code === 0 && !verbose.timedOut) {
        addOpenCodeVariants(parsedModels.models, verbose.stdout);
      }
    }
    const res: OpenCodeProbe = {
      runFlags: { auto: /(?:^|\s)--auto(?:\s|$)/.test(help), variant },
      backend: this.id,
      available: true,
      status: "ready",
      configuredProviders,
      authHint: "opencode auth login",
      binaryPath,
      version,
      supportedPermissions: [...this.supportedPermissions],
      models: parsedModels.models,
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
    if (req.registerSteer && req.steeringMethod === "interrupt_resume") {
      return runInterruptible(req, onEvent, signal, this.run.bind(this));
    }
    if (signal.aborted) {
      throw new SubmuxError("CANCELLED", "Run aborted before starting opencode.", 499);
    }
    const probeResult = await this.probeCli();
    checkBackendInstance(req.backendInstance, probeResult);
    const { runFlags } = probeResult;
    if (!probeResult.available || !probeResult.binaryPath || !runFlags) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probeResult.error ?? "OpenCode CLI is unavailable.",
        503,
        { backend: this.id }
      );
    }

    validateModelEffort(this.id, req, findOpenCodeModel(probeResult.models, req.model));
    const [slug = req.model, explicitVariant] = req.model.split("#");
    const variant = explicitVariant ??
      (req.reasoningEffort === "default" ? undefined : req.reasoningEffort);
    const model = variant && runFlags.variant === "selector" ? `${slug}#${variant}` : slug;
    const args: string[] = ["run", "--format", "json", "--model", model];
    if (variant && runFlags.variant === "flag") args.push("--variant", variant);
    if (runFlags.auto) args.push("--auto");
    if (req.backendThreadId) {
      args.push("--session", req.backendThreadId);
    }
    args.push("--", req.prompt);

    let threadId = req.backendThreadId;
    const chunks: string[] = [];
    let usage: RunUsage | undefined;
    let streamError: string | undefined;

    req.checkSteering?.();
    const options: StreamingCliProcessOptions = {
      binaryPath: probeResult.binaryPath,
      args,
      cwd: req.cwd,
      env: this.env,
      signal,
      ...(req.registerChildPid ? { registerChildPid: req.registerChildPid } : {}),
      onEvent,
      onLine: (line) => {
        const parsed = parseOpenCodeJsonLine(line);
        if (!parsed) return;
        if (parsed.threadId) {
          threadId = parsed.threadId;
          if (!parsed.errorMessage) req.observeSession?.(threadId);
        }
        if (parsed.textChunk !== undefined) chunks.push(parsed.textChunk);
        if (parsed.usage) {
          usage = parsed.usage;
          if (req.observeSession) onEvent({ type: "usage", data: usage });
        }
        if (parsed.errorMessage) streamError = parsed.errorMessage;
        for (const ev of parsed.events) {
          onEvent(ev);
        }
      }
    };
    const outcome = req.registerSteer
      ? await runOpenCodeLive(req, options, () => { chunks.length = 0; })
      : await runStreamingCliProcess(options);

    if (outcome.aborted) {
      throw new SubmuxError("CANCELLED", "OpenCode CLI run was cancelled.", 499);
    }
    if (outcome.code !== 0) {
      throw new SubmuxError(
        "INTERNAL_ERROR",
        streamError ||
          outcome.stderr ||
          `OpenCode CLI exited with code ${outcome.code ?? outcome.signal}.`,
        500
      );
    }
    if (streamError) {
      throw new SubmuxError("INTERNAL_ERROR", streamError, 500);
    }

    return {
      resultText: chunks.join("").trim(),
      ...(threadId ? { backendThreadId: threadId } : {}),
      ...(usage ? { usage } : {})
    };
  }
}
