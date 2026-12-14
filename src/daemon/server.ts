import { steeringAllowed } from "../shared/supervision.js";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { isDeepStrictEqual } from "node:util";
import type { AddressInfo } from "node:net";
import { ZodError } from "zod";
import type { AdapterRegistry } from "../adapters/types.js";
import {
  AssistRequestSchema,
  EnqueueRunRequestSchema,
  PreviewRoutingRequestSchema,
  ReplayRoutingRequestSchema,
  SUBMUX_VERSION,
  SubmitFeedbackRequestSchema,
  SubmuxConfigSchema,
  SyncBenchmarksRequestSchema,
  SyncPlanRequestSchema,
  SteerRequestSchema,
  WaitRunsRequestSchema,
  migrateLegacySubmuxConfig
} from "../shared/schema.js";
import {
  SubmuxError,
  type BackendModelInfo,
  type BackendProbeResult,
  type CapabilityCatalogSnapshot,
  type DaemonLock,
  type DaemonSnapshot,
  type EnqueueRunRequest,
  type PlanRecord,
  type PlanStepStatus,
  type RunExecutor,
  type SchedulerNotification,
  type SubmuxConfig,
  type TaskScenario
} from "../shared/types.js";
import { isSmartDispatchRequest, previewAutoRoute, routeAutoTask } from "./auto-router.js";
import { seedFreshConfigFromProbes } from "./config-seed.js";
import { CapabilityCatalog } from "./capability-catalog.js";
import { discoverLocalDecisionTools } from "./decision-tools.js";
import {
  IdleShutdownMonitor,
  generateDaemonToken,
  removeDaemonLockIfOwned,
  resolveSubmuxHome,
  writeDaemonLock,
  type DaemonHealthResponse
} from "./lifecycle.js";
import { clampPermission } from "./policy.js";
import { runRoutingReplay } from "./replay.js";
import { RunScheduler } from "./scheduler.js";
import { MAX_PLAN_STEPS, resolveSingleTargetPlanId, RunStore } from "./store.js";
import { TelemetryLedger } from "./telemetry.js";

const LOOPBACK_HOST = "127.0.0.1";
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB

interface PreviewedPlanAndStep {
  effectivePlanId?: string;
  targetPaths?: string[];
  writePaths?: string[];
  writePathsBaseDir?: string;
  scenario?: TaskScenario;
}

function previewPlanAndStepForEnqueue(
  scheduler: RunScheduler,
  parsed: EnqueueRunRequest,
  preallocatedPlanId?: string,
  requireExistingPlan?: boolean
): PreviewedPlanAndStep {
  const effectivePlanId = resolveSingleTargetPlanId(parsed, preallocatedPlanId);
  const existingPlan = effectivePlanId ? scheduler.getPlan(effectivePlanId) : undefined;

  if (requireExistingPlan && effectivePlanId && !existingPlan) {
    throw new SubmuxError(
      "INVALID_REQUEST",
      `Plan '${effectivePlanId}' was closed or removed before run dispatch.`,
      409,
      { planId: effectivePlanId }
    );
  }

  if (parsed.planPatch && !parsed.plan) {
    if (!effectivePlanId) {
      throw new SubmuxError(
        "INVALID_REQUEST",
        "planId is required when applying planPatch without an inline plan declaration.",
        400
      );
    }
    if (!existingPlan) {
      throw new SubmuxError("INVALID_REQUEST", `Plan '${effectivePlanId}' does not exist.`, 404, {
        planId: effectivePlanId
      });
    }
  }

  // Pre-validate total step ceiling (including implicit step creation) before mutating store or cancelling active runs.
  const knownStepIds = new Set<string>(existingPlan?.steps.map((s) => s.stepId) ?? []);
  if (parsed.plan) {
    for (const s of parsed.plan.steps) {
      knownStepIds.add(s.stepId.trim());
    }
  }
  if (parsed.planPatch?.appendSteps) {
    for (const s of parsed.planPatch.appendSteps) {
      knownStepIds.add(s.stepId.trim());
    }
  }
  if (effectivePlanId && parsed.stepId && (existingPlan || parsed.plan)) {
    knownStepIds.add(parsed.stepId.trim());
  }
  const effectiveStepCeiling = Math.max(MAX_PLAN_STEPS, existingPlan?.steps.length ?? 0);
  if (knownStepIds.size > effectiveStepCeiling) {
    throw new SubmuxError(
      "INVALID_REQUEST",
      `Plan '${effectivePlanId ?? "new"}' exceeds maximum limit of ${MAX_PLAN_STEPS} steps (${knownStepIds.size}).`,
      400,
      { stepCount: knownStepIds.size, maxSteps: MAX_PLAN_STEPS }
    );
  }

  if (!effectivePlanId || !parsed.stepId) {
    return { ...(effectivePlanId ? { effectivePlanId } : {}) };
  }

  const targetStepId = parsed.stepId.trim();
  const existingStep = existingPlan?.steps.find((s) => s.stepId === targetStepId);
  let targetPaths: string[] | undefined =
    existingStep && existingStep.targetPaths.length > 0 ? existingStep.targetPaths : undefined;
  let writePaths: string[] | undefined =
    existingStep && existingStep.writePaths.length > 0 ? existingStep.writePaths : undefined;
  let writePathsBaseDir: string | undefined = existingStep?.writePathsNormalized
    ? existingPlan?.workspaceKey
    : existingPlan?.cwd;
  let scenario: TaskScenario | undefined = existingStep?.scenario;
  let stepStatus: PlanStepStatus | undefined = existingStep?.status;

  if (parsed.plan) {
    for (const declStep of parsed.plan.steps) {
      if (declStep.stepId.trim() !== targetStepId) continue;
      if (declStep.targetPaths !== undefined) {
        targetPaths =
          declStep.targetPaths.length > 0 ? [...new Set(declStep.targetPaths)] : undefined;
      }
      if (declStep.writePaths !== undefined) {
        writePaths = declStep.writePaths.length > 0 ? [...new Set(declStep.writePaths)] : undefined;
        writePathsBaseDir = parsed.cwd;
      }
      if (declStep.scenario !== undefined) {
        scenario = declStep.scenario;
      }
      stepStatus = declStep.status ?? stepStatus ?? "planned";
    }
  }

  if (parsed.planPatch) {
    if (parsed.planPatch.updateSteps) {
      for (const updStep of parsed.planPatch.updateSteps) {
        if (updStep.stepId.trim() !== targetStepId) continue;
        if (updStep.targetPaths !== undefined) {
          targetPaths =
            updStep.targetPaths.length > 0 ? [...new Set(updStep.targetPaths)] : undefined;
        }
        if (updStep.writePaths !== undefined) {
          writePaths = updStep.writePaths.length > 0 ? [...new Set(updStep.writePaths)] : undefined;
          writePathsBaseDir = parsed.cwd;
        }
        if (updStep.scenario !== undefined) {
          scenario = updStep.scenario;
        }
        if (updStep.status !== undefined) {
          stepStatus = updStep.status;
        }
      }
    }
    if (parsed.planPatch.appendSteps) {
      for (const appStep of parsed.planPatch.appendSteps) {
        if (appStep.stepId.trim() !== targetStepId) continue;
        if (appStep.targetPaths !== undefined) {
          targetPaths =
            appStep.targetPaths.length > 0 ? [...new Set(appStep.targetPaths)] : undefined;
        }
        if (appStep.writePaths !== undefined) {
          writePaths = appStep.writePaths.length > 0 ? [...new Set(appStep.writePaths)] : undefined;
          writePathsBaseDir = parsed.cwd;
        }
        if (appStep.scenario !== undefined) {
          scenario = appStep.scenario;
        }
        stepStatus = appStep.status ?? stepStatus ?? "planned";
      }
    }
    if (parsed.planPatch.skipStepIds?.some((id) => id.trim() === targetStepId)) {
      stepStatus = "skipped";
    }
    if (parsed.planPatch.supersedeStepIds?.some((id) => id.trim() === targetStepId)) {
      stepStatus = "superseded";
    }
  }

  if (stepStatus === "skipped" || stepStatus === "superseded") {
    throw new SubmuxError(
      "INVALID_REQUEST",
      `Cannot dispatch run for plan step '${targetStepId}' because its status is '${stepStatus}'.`,
      409,
      {
        planId: effectivePlanId,
        stepId: targetStepId,
        stepStatus
      }
    );
  }

  return {
    effectivePlanId,
    ...(targetPaths ? { targetPaths } : {}),
    ...(writePaths ? { writePaths } : {}),
    ...(writePaths && writePathsBaseDir ? { writePathsBaseDir } : {}),
    ...(scenario ? { scenario } : {})
  };
}

export type DaemonShutdownReason = "manual" | "idle" | "signal";

export interface DaemonServerOptions {
  dataDir?: string;
  /**
   * Must be `127.0.0.1` (Invariant 8). Any other host is rejected.
   */
  host?: string;
  port?: number;
  version?: string;
  adapters?: AdapterRegistry;
  executor?: RunExecutor;
  getBackendProbe?: (backendId: string) => BackendProbeResult | undefined;
  uiHtmlPath?: string;
  idleExitMsOverride?: number;
  onShutdown?: (reason: DaemonShutdownReason) => void;
}

const defaultUnconfiguredExecutor: RunExecutor = async (ctx) => {
  throw new SubmuxError(
    "BACKEND_UNAVAILABLE",
    `No execution adapter registered for backend '${ctx.backend}'.`,
    503,
    { backend: ctx.backend }
  );
};

function timingSafeBearerEquals(headerValue: string | undefined, expectedToken: string): boolean {
  if (!headerValue) {
    return false;
  }
  const prefix = "Bearer ";
  if (!headerValue.startsWith(prefix)) {
    return false;
  }
  const provided = headerValue.slice(prefix.length);
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expectedToken, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new SubmuxError(
        "INVALID_REQUEST",
        `Request body exceeds ${MAX_BODY_BYTES} bytes limit.`,
        413
      );
    }
    chunks.push(buf);
  }

  if (totalBytes === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new SubmuxError("INVALID_REQUEST", "Request body is not valid JSON.", 400);
  }
}

function configRevision(config: SubmuxConfig): string {
  return crypto.createHash("sha256").update(JSON.stringify(config)).digest("hex");
}

function seedTargets({ defaults, concurrency, profiles }: SubmuxConfig) {
  const { backend, model, reasoningEffort } = defaults;
  return { backend, model, reasoningEffort, profiles, backendLimits: concurrency.backendLimits };
}

function fingerprintSubmission(req: EnqueueRunRequest) {
  const { requestId, waitMs, async, op, ...payload } = req;
  if (!requestId) return undefined;
  // Schema parsing fixes property order. Wait options never change the submitted work.
  return {
    key: crypto.createHash("sha256").update(requestId).digest("hex"),
    payload: crypto.createHash("sha256").update(JSON.stringify(op === "assist" ? { op, ...payload } : payload)).digest("hex")
  };
}

function sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function writeSseEvent(res: http.ServerResponse, eventName: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

export class DaemonServer {
  public readonly dataDir: string;
  public readonly version: string;
  private runtime?: ReturnType<DaemonServer["loadRuntime"]>;
  private readonly executor: RunExecutor;

  public get store(): RunStore { return this.runtime!.store; }
  public get telemetry(): TelemetryLedger { return this.runtime!.telemetry; }
  public get capabilities(): CapabilityCatalog { return this.runtime!.capabilities; }
  public get scheduler(): RunScheduler { return this.runtime!.scheduler; }
  public readonly idleMonitor: IdleShutdownMonitor;

  private readonly host: string;
  private readonly requestedPort: number;
  private readonly adapters?: AdapterRegistry;
  private readonly getBackendProbe?: (backendId: string) => BackendProbeResult | undefined;
  private readonly uiHtmlPath?: string;
  private readonly idleExitMsOverride?: number;
  private readonly onShutdown?: (reason: DaemonShutdownReason) => void;

  private readonly server: http.Server;
  private readonly sseClients = new Set<http.ServerResponse>();
  private catalogRefresh?: DaemonSnapshot["catalogRefresh"];
  private readonly catalogReaders = new Set<string>();
  private readonly catalogErrors = new Map<string, number>();
  private nextSeedAttempt = 0;
  private catalogNotice?: ReturnType<typeof setTimeout>;

  private lock?: DaemonLock;
  private startedAtMs = 0;
  private stopPromise?: Promise<void>;
  private closing = false;
  private pendingRequests = 0;

  constructor(options: DaemonServerOptions = {}) {
    const host = options.host ?? LOOPBACK_HOST;
    if (host !== LOOPBACK_HOST) {
      throw new SubmuxError(
        "INVALID_REQUEST",
        `submuxd must bind strictly to ${LOOPBACK_HOST}; refusing host '${host}'.`,
        400
      );
    }

    this.host = host;
    this.requestedPort = options.port ?? 0;
    this.dataDir = resolveSubmuxHome(options.dataDir);
    this.version = options.version ?? SUBMUX_VERSION;
    this.adapters = options.adapters;
    this.getBackendProbe = options.getBackendProbe;
    this.uiHtmlPath = options.uiHtmlPath;
    this.idleExitMsOverride = options.idleExitMsOverride;
    this.onShutdown = options.onShutdown;

    this.idleMonitor = new IdleShutdownMonitor({
      getIdleExitMs: () =>
        this.idleExitMsOverride ?? this.scheduler.getConfig().daemon.idleExitMs,
      hasActiveWork: () =>
        this.pendingRequests > 0 || this.scheduler.getActiveCount() > 0 || this.getActiveConnectionCount() > 0,
      onIdleExit: async () => {
        await this.stop("idle");
      }
    });

    this.executor =
      options.executor ??
      (this.adapters ? this.adapters.createRunExecutor() : defaultUnconfiguredExecutor);

    this.server = http.createServer((req, res) => {
      if (this.closing) {
        sendJson(res, 503, { error: { code: "BACKEND_UNAVAILABLE", message: "Daemon is stopping." } });
        return;
      }
      void this.handleRequest(req, res).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : "Unexpected daemon error.";
        sendJson(res, 500, {
          error: {
            code: "INTERNAL_ERROR",
            message
          }
        });
      });
    });
  }

  // Read persisted state only after obtaining exclusive ownership. A competing
  // launcher can be constructed long before the previous owner's final write.
  private loadRuntime() {
    const store = new RunStore({ dataDir: this.dataDir, recoverOnLoad: false });
    const telemetry = new TelemetryLedger(this.dataDir, { background: true });
    const capabilities = new CapabilityCatalog(this.dataDir);
    const scheduler = new RunScheduler({
      store,
      config: store.loadOrCreateConfig(),
      executor: this.executor,
      getBackendProbe: this.getBackendProbe ?? (id => this.adapters?.getCachedProbe(id)),
      telemetry,
      onActivity: () => this.idleMonitor.touch()
    });
    const unsubscribe = scheduler.subscribe(notification => this.broadcastNotification(notification));
    return { store, telemetry, capabilities, scheduler, unsubscribe };
  }

  public getLock(): DaemonLock | undefined {
    return this.lock ? { ...this.lock } : undefined;
  }

  public getActiveConnectionCount(): number {
    return this.sseClients.size;
  }

  public async start(): Promise<DaemonLock> {
    if (this.lock) {
      return { ...this.lock };
    }

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        this.server.off("listening", onListening);
        reject(err);
      };
      const onListening = (): void => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.requestedPort, this.host);
    });

    const address = this.server.address() as AddressInfo | null;
    if (!address || typeof address === "string") {
      throw new Error("Failed to determine bound daemon address.");
    }

    this.startedAtMs = Date.now();
    const lock: DaemonLock = {
      pid: process.pid,
      port: address.port,
      token: generateDaemonToken(),
      version: this.version,
      startedAt: new Date(this.startedAtMs).toISOString()
    };
    try {
      this.lock = writeDaemonLock(this.dataDir, lock);
      this.runtime = this.loadRuntime();
      for (const stale of this.store.recoverStaleRuns()) {
        try {
          this.telemetry.recordRunOutcome(stale);
        } catch {
          // Recovery must not depend on telemetry availability.
        }
      }
    } catch (err) {
      await this.stop();
      throw err;
    }
    this.idleMonitor.evaluate();

    // Warm only eligible routing adapters. First-run seeding still needs the full inventory.
    if (this.adapters && this.store.isFreshConfigPendingSeed()) {
      // Share the first complete pass with the console. Re-probing every fast
      // backend when the directory opens would reset its progress to zero.
      this.refreshConsoleCatalog();
    } else if (this.adapters) {
      void this.probeRoutingBackends(this.scheduler.getConfig()).catch(() => {
        // Probe failures are captured inside each BackendProbeResult.
      });
    }

    return { ...this.lock };
  }

  public async stop(reason: DaemonShutdownReason = "manual"): Promise<void> {
    if (this.stopPromise) {
      return this.stopPromise;
    }

    this.closing = true;
    this.stopPromise = (async () => {
      this.idleMonitor.stop();
      this.runtime?.unsubscribe();

      for (const client of this.sseClients) {
        try {
          client.end();
        } catch {
          // Ignore stream errors during shutdown.
        }
      }
      this.sseClients.clear();

      if (this.server.listening) {
        await new Promise<void>((resolve) => {
          this.server.close(() => resolve());
          this.server.closeAllConnections?.();
        });
      }

      // Signals bypass the HTTP idle guard. Keep exclusive ownership through
      // process-group termination and the final writes to the run ledger.
      await this.runtime?.scheduler.cancelAllActive();
      await this.runtime?.telemetry.close();
      if (this.lock) {
        removeDaemonLockIfOwned(this.dataDir, this.lock);
        this.lock = undefined;
      }

      this.onShutdown?.(reason);
    })();

    return this.stopPromise;
  }

  private maybeSeedFreshConfig(probes: Record<string, BackendProbeResult>): void {
    if (this.closing) return;
    if (!this.store.isFreshConfigPendingSeed()) return;
    const result = seedFreshConfigFromProbes(
      this.scheduler.getConfig(),
      probes,
      this.capabilities
    );
    if (!result.seeded) {
      // No usable agent yet. An automatic snapshot must not restart a complete
      // warm-up on every progress event. Manual refresh can still retry now.
      this.nextSeedAttempt = Date.now() + (result.config.ui.catalogRefreshSeconds ?? 60) * 1000;
      return;
    }
    if (this.catalogRefresh === "failed") this.catalogRefresh = undefined;
    if (result.changed) {
      const saved = this.store.saveConfig(result.config);
      this.scheduler.updateConfig(saved);
    } else {
      this.store.markFreshConfigSeeded();
    }
  }

  private returnPriorSubmission(
    res: http.ServerResponse,
    fingerprint: ReturnType<typeof fingerprintSubmission>
  ): boolean {
    if (!fingerprint) return false;
    const prior = this.store.findSubmission(fingerprint.key);
    if (!prior) return false;
    if (prior.requestFingerprint?.payload !== fingerprint.payload) {
      throw new SubmuxError("INVALID_REQUEST", "The requestId already identifies different work.", 409);
    }
    sendJson(res, 200, {
      run: this.scheduler.getRun(prior.runId),
      session: this.store.getSession(prior.sessionId),
      ...(prior.planId ? { plan: this.scheduler.getPlan(prior.planId) } : {}),
      deduplicated: true
    });
    return true;
  }

  private async probeRoutingBackends(config: SubmuxConfig): Promise<Record<string, BackendProbeResult>> {
    if (!this.adapters) return {};
    const exclude = config.routing.disabledBackends;
    if (!exclude.length || this.store.isFreshConfigPendingSeed()) return this.ensureAllBackendsProbed();
    return this.adapters.probeAll({ force: false, exclude });
  }

  private notifyCatalog = () => {
    if (!this.sseClients.size || this.closing || this.catalogNotice) return;
    // Coalesce adapters that complete together into a single console read.
    this.catalogNotice = setTimeout(() => {
      this.catalogNotice = undefined;
      if (!this.closing) {
        for (const client of this.sseClients) writeSseEvent(client, "backends_updated", {});
      }
    }, 80).unref();
  };

  private async ensureAllBackendsProbed(onProgress?: (id: string) => void): Promise<Record<string, BackendProbeResult>> {
    if (!this.adapters) return {};
    // Always delegate to probeAll({ force: false }) so each adapter's in-memory TTL cache
    // (60s default) serves instant hits while properly expiring stale auth/model states.
    const probes = await this.adapters.probeAll({ force: false, ...(onProgress ? { onProgress } : {}) });
    this.maybeSeedFreshConfig(probes);
    return probes;
  }

  // The console never awaits CLI discovery. A slow adapter must not serialize
  // subsequent app calls behind a full probe on the host's MCP connection.
  private refreshConsoleCatalog(seconds = 60, manual = false): void {
    const registry = this.adapters;
    if (!registry || this.catalogRefresh === "initializing" || this.closing) return;
    if (this.store.isFreshConfigPendingSeed()) {
      // A new profile must see the complete inventory exactly once.
      if (!manual && this.nextSeedAttempt > Date.now()) return;
      this.catalogRefresh = "initializing";
      void registry.probeAll({ force: manual, onProgress: this.notifyCatalog }).then(backends => {
        this.maybeSeedFreshConfig(backends);
        this.catalogRefresh = undefined;
      }).catch(() => {
        this.catalogRefresh = "failed";
        this.nextSeedAttempt = Date.now() + 60_000;
      }).finally(this.notifyCatalog);
      return;
    }

    // Each backend has its own clock. A blocked provider cannot delay the next
    // check of an unrelated entry. Join pending discovery, even on a manual retry.
    const pending = new Set(registry.pendingIds());
    for (const id of registry.listIds()) {
      if (this.catalogReaders.has(id)) continue;
      const cached = registry.getCachedProbe(id);
      const current = registry.isCurrent(id, seconds * 1000);
      const retry = manual && (this.catalogErrors.has(id) || !cached?.available || !current);
      if (!pending.has(id) && !retry && (current ||
          (this.catalogErrors.get(id) ?? 0) > Date.now())) continue;
      this.catalogReaders.add(id);
      void registry.probe(id, { force: retry && !pending.has(id) }).then(
        () => {
          // Adapters may preserve an older ready result on a transient error.
          // Keep its original age and avoid an SSE retry loop on that same result.
          if (registry.isCurrent(id, seconds * 1000)) this.catalogErrors.delete(id);
          else this.catalogErrors.set(id, Date.now() + 15_000);
        },
        () => this.catalogErrors.set(id, Date.now() + 60_000)
      ).finally(() => {
        this.catalogReaders.delete(id);
        this.notifyCatalog();
      });
    }
  }

  private getCapabilitiesSnapshot(config: SubmuxConfig): CapabilityCatalogSnapshot {
    const probedModels: BackendModelInfo[] = [];
    const seen = new Set<string>();
    const cachedProbes = this.adapters ? this.adapters.getAllCachedProbes() : {};
    for (const probe of Object.values(cachedProbes)) {
      if (!probe.available) continue;
      for (const m of probe.models) {
        if (!seen.has(m.slug)) {
          seen.add(m.slug);
          probedModels.push(m);
        }
      }
    }
    return this.capabilities.getSnapshot(probedModels, config.routing.modelOverrides);
  }

  private broadcastNotification(notification: SchedulerNotification): void {
    for (const client of this.sseClients) {
      writeSseEvent(client, notification.type, notification);
    }
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const receivedAtMs = Date.now();
    let admitted = false;

    try {
      let url: URL;
      try {
        url = new URL(req.url ?? "/", `http://${this.host}`);
      } catch {
        throw new SubmuxError("INVALID_REQUEST", "Malformed request URL.", 400);
      }
      const pathname = url.pathname;
      if (method === "GET" && pathname === "/favicon.ico") {
        res.writeHead(204, { "Cache-Control": "public, max-age=3600" });
        res.end();
        return;
      }

      // Optional static Web UI entrypoint (populated in M3).
      if (method === "GET" && pathname === "/") {
        if (this.uiHtmlPath && fs.existsSync(this.uiHtmlPath)) {
          const html = fs.readFileSync(this.uiHtmlPath, "utf8");
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store"
          });
          res.end(html);
          this.idleMonitor.touch();
          return;
        }
        sendJson(res, 404, {
          error: {
            code: "INVALID_REQUEST",
            message: "Web UI bundle is not built yet."
          }
        });
        return;
      }

      // Invariant 8: enforce strict Bearer token auth on every API & health endpoint.
      if (!this.lock || !timingSafeBearerEquals(req.headers.authorization, this.lock.token)) {
        throw new SubmuxError("UNAUTHORIZED", "Missing or invalid Bearer token.", 401);
      }

      this.pendingRequests++;
      admitted = true;
      this.idleMonitor.touch();

      if (method === "GET" && pathname === "/health") {
        const health: DaemonHealthResponse = {
          ok: true,
          pid: process.pid,
          port: this.lock.port,
          version: this.version,
          startedAt: this.lock.startedAt,
          uptimeMs: Date.now() - this.startedAtMs,
          activeRuns: this.scheduler.getActiveCount(),
          runningRuns: this.scheduler.getRunningCount(),
          queuedRuns: this.scheduler.getQueuedCount(),
          guardedShutdown: true,
          activeConnections: this.getActiveConnectionCount(),
          recoveredStaleRunIds: this.store.getRecoveredStaleRunIds()
        };
        sendJson(res, 200, health);
        return;
      }

      if (method === "GET" && pathname === "/api/snapshot") {
        const statusOnly = url.searchParams.get("view") === "status";
        const consoleView = url.searchParams.get("view") === "console";
        const panel = consoleView ? url.searchParams.get("panel") : null;
        const coreOnly = panel === "queue" || panel === "performance";
        const includeModels = !coreOnly && (!statusOnly || url.searchParams.get("includeModels") === "true");
        // Model-visible status and the full API still wait for valid profiles.
        const backends = coreOnly ? undefined : consoleView ? this.adapters?.getAllCachedProbes()
          : this.adapters && (includeModels || this.store.isFreshConfigPendingSeed())
          ? await this.ensureAllBackendsProbed() : undefined;
        const snapshot = this.scheduler.getSnapshot(statusOnly ? "status" : panel ? "panel" : "full");
        if (consoleView && !coreOnly && this.adapters) {
          this.refreshConsoleCatalog(snapshot.config.ui.catalogRefreshSeconds);
          const pending = this.adapters.pendingIds();
          if (pending.length) snapshot.catalogPending = pending;
          const progress = this.catalogRefresh ?? (pending.length ? "refreshing" : this.catalogErrors.size ? "failed" : undefined);
          if (progress) snapshot.catalogRefresh = progress;
        }
        if (statusOnly && snapshot.config.evolution.enabled) snapshot.adjustments = this.telemetry.adjustments();
        snapshot.configRevision = configRevision(snapshot.config);
        if (includeModels && backends) snapshot.backends = backends;
        if (!statusOnly && !coreOnly && panel !== "settings") {
          snapshot.capabilities = this.getCapabilitiesSnapshot(snapshot.config);
          if (!panel || panel === "profiles") snapshot.decisionTools = discoverLocalDecisionTools();
        }
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === "GET" && pathname === "/api/decision-tools") {
        sendJson(res, 200, { decisionTools: discoverLocalDecisionTools() });
        return;
      }

      if (method === "GET" && pathname === "/api/capabilities") {
        const cfg = this.scheduler.getConfig();
        sendJson(res, 200, { capabilities: this.getCapabilitiesSnapshot(cfg) });
        return;
      }

      if (method === "POST" && pathname === "/api/capabilities/sync") {
        const raw = await readJsonBody(req);
        const parsed = SyncBenchmarksRequestSchema.parse(raw);
        const result = await this.capabilities.syncBenchmarks(parsed);
        const cfg = this.scheduler.getConfig();
        this.broadcastNotification({
          type: "config_updated",
          timestamp: new Date().toISOString()
        });
        sendJson(res, 200, {
          ...result,
          capabilities: this.getCapabilitiesSnapshot(cfg)
        });
        return;
      }

      if (method === "POST" && pathname === "/api/routing/preview") {
        const raw = await readJsonBody(req);
        const parsed = PreviewRoutingRequestSchema.parse(raw);
        const cfg = this.scheduler.getConfig();
        let probeLookup = this.getBackendProbe;
        let allProbes: Record<string, BackendProbeResult> | undefined;
        if (!probeLookup && this.adapters) {
          allProbes = await this.probeRoutingBackends(cfg);
          probeLookup = (id) => allProbes?.[id];
        }
        const preview = await previewAutoRoute({
          config: cfg,
          request: parsed,
          catalog: this.capabilities,
          ...(probeLookup ? { getBackendProbe: probeLookup } : {}),
          ...(allProbes ? { getAllBackendProbes: () => allProbes! } : {}),
          telemetryRecords: this.telemetry.listRecent(200, { executedOnly: true })
        });
        sendJson(res, 200, { preview });
        return;
      }

      if (method === "POST" && pathname === "/api/routing/replay") {
        const raw = await readJsonBody(req);
        const parsed = ReplayRoutingRequestSchema.parse(raw);
        const cfg = this.scheduler.getConfig();
        let probe: BackendProbeResult | undefined;
        let allProbes: Record<string, BackendProbeResult> | undefined;
        if (this.getBackendProbe) {
          probe = this.getBackendProbe(cfg.defaults.backend);
        } else if (this.adapters) {
          allProbes = await this.ensureAllBackendsProbed();
          probe = allProbes[cfg.defaults.backend];
        }
        const report = await runRoutingReplay({
          config: cfg,
          catalog: this.capabilities,
          ...(probe ? { probe } : {}),
          ...(allProbes ? { allProbes } : {}),
          telemetryRecords: this.telemetry.listRecent(200, { executedOnly: true }),
          ...(parsed.strategy ? { strategy: parsed.strategy } : {}),
          ...(parsed.useEmpiricalCalibration !== undefined
            ? { useEmpiricalCalibration: parsed.useEmpiricalCalibration }
            : {})
        });
        sendJson(res, 200, { report });
        return;
      }

      if (method === "GET" && pathname === "/api/backends") {
        const backends = this.adapters ? await this.ensureAllBackendsProbed() : {};
        sendJson(res, 200, { backends });
        return;
      }

      if (method === "POST" && pathname === "/api/backends/probe") {
        const raw = (await readJsonBody(req)) as { force?: boolean; backend?: string; incremental?: boolean };
        const force = raw.force === true;
        if (!this.adapters) {
          sendJson(res, 200, { backends: {} });
          return;
        }
        if (typeof raw.backend === "string" && raw.backend.trim()) {
          const id = raw.backend.trim();
          const probed = await this.adapters.probe(id, { force });
          this.catalogErrors.delete(id);
          this.notifyCatalog();
          sendJson(res, 200, { backends: { [id]: probed } });
          return;
        }
        if (!force && raw.incremental === true) {
          this.refreshConsoleCatalog(this.scheduler.getConfig().ui.catalogRefreshSeconds, true);
          sendJson(res, 200, { backends: this.adapters.getAllCachedProbes(), pending: this.adapters.pendingIds() });
          return;
        }
        const backends = await this.adapters.probeAll({ force, onProgress: this.notifyCatalog });
        this.maybeSeedFreshConfig(backends);
        this.catalogErrors.clear();
        if (this.catalogRefresh === "failed") this.catalogRefresh = undefined;
        sendJson(res, 200, { backends });
        return;
      }

      if (method === "GET" && pathname === "/api/config") {
        if (this.store.isFreshConfigPendingSeed() && this.adapters) {
          await this.ensureAllBackendsProbed();
        }
        const config = this.scheduler.getConfig();
        const revision = configRevision(config);
        res.setHeader("ETag", `"${revision}"`);
        sendJson(res, 200, { config, configRevision: revision });
        return;
      }

      if (method === "PUT" && pathname === "/api/config") {
        const raw = await readJsonBody(req);
        const validated: SubmuxConfig = SubmuxConfigSchema.parse(migrateLegacySubmuxConfig(raw));
        const expected = req.headers["if-match"];
        if (expected && expected !== "*" && expected !== `"${configRevision(this.scheduler.getConfig())}"`) {
          throw new SubmuxError("CONFIG_CONFLICT", "Settings changed in another client. Refresh and try again.", 412);
        }
        // Saving a preference on first open must not cancel initial discovery.
        // Explicit edits to a field the seeder owns always win.
        const keepFreshSeedPending = this.store.isFreshConfigPendingSeed() && !!expected &&
          isDeepStrictEqual(seedTargets(validated), seedTargets(this.scheduler.getConfig()));
        const saved = this.store.saveConfig(validated, { keepFreshSeedPending });
        this.scheduler.updateConfig(saved);
        this.idleMonitor.touch();
        const revision = configRevision(saved);
        res.setHeader("ETag", `"${revision}"`);
        sendJson(res, 200, { config: saved, configRevision: revision });
        return;
      }

      if (method === "GET" && pathname === "/api/events") {
        this.handleSseStream(res);
        return;
      }

      if (method === "POST" && pathname === "/api/shutdown") {
        // Admission and this check share the same synchronous tick. Count requests
        // still reading their body, probing or routing before they enter the queue.
        if (this.scheduler.getActiveCount() > 0 || this.pendingRequests > 1) {
          sendJson(res, 409, { error: { code: "INVALID_REQUEST", message: "Daemon has pending work." } });
          return;
        }
        this.closing = true;
        sendJson(res, 200, { ok: true, shuttingDown: true });
        setImmediate(() => {
          void this.stop("manual");
        });
        return;
      }

      if (method === "GET" && pathname === "/api/runs") {
        sendJson(res, 200, {
          runs: this.scheduler.listRuns(),
          sessions: this.store.listSessions(),
          plans: this.scheduler.listPlans()
        });
        return;
      }

      if (method === "GET" && pathname === "/api/plans") {
        sendJson(res, 200, {
          plans: this.scheduler.listPlans()
        });
        return;
      }

      if (method === "POST" && pathname === "/api/plans/sync") {
        const raw = await readJsonBody(req);
        const parsed = SyncPlanRequestSchema.parse(raw);
        const synced = await this.scheduler.syncPlan(parsed);
        sendJson(res, 200, synced);
        return;
      }

      if (method === "POST" && pathname === "/api/runs") {
        const raw = await readJsonBody(req);
        if (
          raw &&
          typeof raw === "object" &&
          !Array.isArray(raw) &&
          (raw as Record<string, unknown>).op === "sync_plan"
        ) {
          const parsedSync = SyncPlanRequestSchema.parse(raw);
          const synced = await this.scheduler.syncPlan(parsedSync);
          sendJson(res, 200, { synced: true, ...synced });
          return;
        }
        const parsed: EnqueueRunRequest = raw && typeof raw === "object" && "op" in raw && raw.op === "assist"
          ? AssistRequestSchema.parse(raw) : EnqueueRunRequestSchema.parse(raw);
        const fingerprint = fingerprintSubmission(parsed);
        if (this.returnPriorSubmission(res, fingerprint)) return;

        let currentConfig = this.scheduler.getConfig();
        if (!currentConfig.enabled) {
          throw new SubmuxError(
            "SUBMUX_DISABLED",
            "submux is currently disabled in configuration.",
            403
          );
        }

        if (parsed.op === "assist") this.scheduler.checkAssistCapacity();
        let inheritedProfileId: string | undefined;
        if (parsed.sessionId) {
          const session = this.store.getSession(parsed.sessionId);
          if (!session) {
            throw new SubmuxError(
              "SESSION_NOT_FOUND",
              `Session '${parsed.sessionId}' does not exist.`,
              404,
              { sessionId: parsed.sessionId }
            );
          }
          inheritedProfileId = session.profileId;
        }

        const preallocatedPlanId =
          parsed.plan && !parsed.plan.planId && !parsed.planId && !parsed.planPatch?.planId
            ? `plan_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`
            : undefined;
        const previewed = previewPlanAndStepForEnqueue(
          this.scheduler,
          parsed,
          preallocatedPlanId
        );

        const effectivePlanId = previewed.effectivePlanId;
        const hadExistingPlanAtStart = Boolean(
          effectivePlanId && this.scheduler.getPlan(effectivePlanId)
        );
        const initialTargetPaths = parsed.targetPaths ?? previewed.targetPaths;
        const initialWritePaths = parsed.writePaths ?? previewed.writePaths;
        const effectiveTaskScenario = parsed.taskScenario ?? previewed.scenario;

        const routingRequest = {
          ...parsed,
          ...(effectivePlanId ? { planId: effectivePlanId } : {}),
          ...(initialTargetPaths ? { targetPaths: initialTargetPaths } : {}),
          ...(initialWritePaths ? { writePaths: initialWritePaths } : {}),
          ...(effectiveTaskScenario ? { taskScenario: effectiveTaskScenario } : {})
        };

        const probeStart = Date.now();
        let probeLookup = this.getBackendProbe;
        let allProbes: Record<string, BackendProbeResult> | undefined;
        if (!probeLookup && this.adapters) {
          if (this.store.isFreshConfigPendingSeed()) {
            allProbes = await this.ensureAllBackendsProbed();
            currentConfig = this.scheduler.getConfig();
          }
          const isSmartRun = isSmartDispatchRequest(currentConfig, routingRequest, inheritedProfileId);

          if (isSmartRun) {
            allProbes ??= await this.probeRoutingBackends(currentConfig);
            currentConfig = this.scheduler.getConfig();
            // A concurrent edit can enable a skipped backend or switch to a static rule.
            // Fall back to a complete read on that race, never to stale cached credentials.
            const disabled = currentConfig.routing.disabledBackends;
            if (!isSmartDispatchRequest(currentConfig, routingRequest, inheritedProfileId) ||
                this.adapters.listIds().some(id => !disabled.includes(id) && !allProbes![id])) {
              allProbes = await this.ensureAllBackendsProbed();
              currentConfig = this.scheduler.getConfig();
            }
            probeLookup = (id) => allProbes?.[id] ?? this.adapters?.getCachedProbe(id);
          } else {
            const probedByBackend = new Map<string, BackendProbeResult>();
            // Re-read live config after awaiting probe() so policy/permission tightening
            // saved concurrently cannot be bypassed by a stale config snapshot.
            for (let attempt = 0; attempt < 2; attempt++) {
              const targetProfileId = parsed.profile ?? inheritedProfileId;
              const targetProfile = targetProfileId
                ? currentConfig.profiles.find((p) => p.id === targetProfileId)
                : undefined;
              const targetBackend = targetProfile?.backend ?? currentConfig.defaults.backend;
              if (!probedByBackend.has(targetBackend)) {
                probedByBackend.set(targetBackend, await this.adapters.probe(targetBackend));
              }
              const refreshedConfig = this.scheduler.getConfig();
              const refreshedProfile = targetProfileId
                ? refreshedConfig.profiles.find((p) => p.id === targetProfileId)
                : undefined;
              const refreshedBackend = refreshedProfile?.backend ?? refreshedConfig.defaults.backend;
              currentConfig = refreshedConfig;
              if (probedByBackend.has(refreshedBackend)) {
                break;
              }
            }
            probeLookup = (id) => probedByBackend.get(id) ?? this.adapters?.getCachedProbe(id);
          }
        }

        const routeStart = Date.now();
        const resolvedPolicy = await routeAutoTask({
          config: currentConfig,
          request: routingRequest,
          catalog: this.capabilities,
          ...(probeLookup ? { getBackendProbe: probeLookup } : {}),
          ...(allProbes ? { getAllBackendProbes: () => allProbes! } : {}),
          telemetryRecords: this.telemetry.listRecent(200, { executedOnly: true }),
          ...(inheritedProfileId ? { inheritedProfileId } : {})
        });
        const routeEnd = Date.now();

        // Another caller can commit the same request while probes or routing are pending.
        // From this check through plan mutation and enqueue there must be no await.
        if (this.closing) throw new SubmuxError("BACKEND_UNAVAILABLE", "Daemon is stopping.", 503);
        if (this.returnPriorSubmission(res, fingerprint)) return;
        // Re-check live config (enabled, matched profile enabled/permission, and global ceiling)
        // after any async decision call so concurrent tightening cannot be bypassed.
        const latestConfig = this.scheduler.getConfig();
        if (!latestConfig.enabled) {
          throw new SubmuxError(
            "SUBMUX_DISABLED",
            "submux is currently disabled in configuration.",
            403
          );
        }
        // Recheck after probes and routing, in the synchronous commit section.
        if (parsed.op === "assist") this.scheduler.checkAssistCapacity(resolvedPolicy.backend);
        let liveProfilePermission = resolvedPolicy.permission;
        if (resolvedPolicy.profileId) {
          const latestProfile = latestConfig.profiles.find((p) => p.id === resolvedPolicy.profileId);
          if (!latestProfile || !latestProfile.enabled) {
            throw new SubmuxError(
              "PROFILE_DISABLED",
              `Routing rule '${resolvedPolicy.profileId}' was disabled before enqueue.`,
              403,
              { profileId: resolvedPolicy.profileId }
            );
          }
          liveProfilePermission = latestProfile.permission;
        }
        const finalProbe = probeLookup?.(resolvedPolicy.backend);
        const finalPermission = clampPermission({
          requested: resolvedPolicy.permission,
          profilePermission: liveProfilePermission,
          permissionCeiling: latestConfig.defaults.permissionCeiling,
          supportedPermissions: finalProbe?.supportedPermissions ?? [
            "read-only",
            "workspace-write",
            "workspace-exec",
            "full-access"
          ]
        });
        if (finalPermission !== resolvedPolicy.permission) {
          resolvedPolicy.decision.permissionClampedFrom =
            resolvedPolicy.decision.permissionClampedFrom ?? resolvedPolicy.permission;
          resolvedPolicy.decision.permissionClampedTo = finalPermission;
          resolvedPolicy.permission = finalPermission;
        }

        const settings = latestConfig.supervision;
        const method = finalProbe?.steeringMethod;
        const permitted = steeringAllowed(settings, method);
        if (parsed.steerable && !permitted) {
          throw new SubmuxError("INVALID_REQUEST", "Steering is unavailable for this route under current settings. No run started.", 409);
        }
        const steerable = parsed.steerable ?? (settings.steering === "always" && permitted);

        // Re-verify session and target step non-obsolescence right before committing any
        // piggybacked plan/planPatch so failed requests never mutate plans or kill active runs.
        if (parsed.sessionId && !this.store.getSession(parsed.sessionId)) {
          throw new SubmuxError(
            "SESSION_NOT_FOUND",
            `Session '${parsed.sessionId}' does not exist.`,
            404,
            { sessionId: parsed.sessionId }
          );
        }
        const refreshedPreview = previewPlanAndStepForEnqueue(
          this.scheduler,
          parsed,
          preallocatedPlanId,
          hadExistingPlanAtStart
        );
        let finalTargetPaths = parsed.targetPaths ?? refreshedPreview.targetPaths;
        let finalWritePaths = parsed.writePaths ?? refreshedPreview.writePaths;
        let finalWritePathsBaseDir =
          parsed.writePaths === undefined ? refreshedPreview.writePathsBaseDir : undefined;

        // Atomically commit plan/planPatch AND enqueue the run in the same synchronous tick
        // BEFORE awaiting process termination so concurrent config toggles never leave partial mutations.
        let syncTx: ReturnType<RunScheduler["beginSyncPlanSync"]> | undefined;
        if (parsed.plan || parsed.planPatch) {
          syncTx = this.scheduler.beginSyncPlanSync({
            cwd: parsed.cwd,
            ...(effectivePlanId ? { planId: effectivePlanId } : {}),
            ...(parsed.plan
              ? {
                  plan:
                    !parsed.plan.planId && effectivePlanId
                      ? { ...parsed.plan, planId: effectivePlanId }
                      : parsed.plan
                }
              : {}),
            ...(parsed.planPatch
              ? {
                  planPatch:
                    !parsed.planPatch.planId && effectivePlanId
                      ? { ...parsed.planPatch, planId: effectivePlanId }
                      : parsed.planPatch
                }
              : {})
          });

          const committedPlan = syncTx.plan;
          if (parsed.stepId && committedPlan) {
            const committedStep = committedPlan.steps.find(
              (s) => s.stepId === parsed.stepId!.trim()
            );
            if (parsed.targetPaths === undefined) {
              finalTargetPaths =
                committedStep && committedStep.targetPaths.length > 0
                  ? committedStep.targetPaths
                  : undefined;
            }
            if (parsed.writePaths === undefined) {
              finalWritePaths =
                committedStep && committedStep.writePaths.length > 0
                  ? committedStep.writePaths
                  : undefined;
              finalWritePathsBaseDir = committedStep?.writePathsNormalized
                ? committedPlan.workspaceKey
                : committedPlan.cwd;
            }
          }
        }

        const enqueued = this.scheduler.enqueue({
          receivedAtMs,
          ...(parsed.op === "assist" ? { assist: true as const } : {}),
          probeMs: Math.max(0, routeStart - probeStart),
          routingMs: Math.max(0, routeEnd - routeStart),
          requestFingerprint: fingerprint,
          steerable,
          steeringMethod: steerable ? method : undefined,
          prompt: parsed.prompt,
          cwd: parsed.cwd,
          ...(resolvedPolicy.profileId !== undefined
            ? { profileId: resolvedPolicy.profileId }
            : {}),
          backend: resolvedPolicy.backend,
          model: resolvedPolicy.model,
          reasoningEffort: resolvedPolicy.reasoningEffort,
          permission: resolvedPolicy.permission,
          routingDecision: resolvedPolicy.decision,
          ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
          ...(parsed.batchId !== undefined ? { batchId: parsed.batchId } : {}),
          ...(effectivePlanId !== undefined ? { planId: effectivePlanId } : {}),
          ...(parsed.stepId !== undefined ? { stepId: parsed.stepId } : {}),
          ...(hadExistingPlanAtStart || Boolean(parsed.plan || parsed.planPatch)
            ? { requireExistingPlan: true }
            : {}),
          ...(finalTargetPaths !== undefined ? { targetPaths: finalTargetPaths } : {}),
          ...(finalWritePaths !== undefined ? { writePaths: finalWritePaths } : {}),
          ...(finalWritePaths !== undefined && finalWritePathsBaseDir
            ? { writePathsBaseDir: finalWritePathsBaseDir }
            : {}),
          ...(parsed.writePaths === undefined && finalWritePaths !== undefined
            ? { usedInheritedStepWritePaths: true }
            : {}),
          ...(parsed.timeoutMs !== undefined ? { timeoutMs: parsed.timeoutMs } : {}),
          ...(parsed.idleTimeoutMs !== undefined
            ? { idleTimeoutMs: parsed.idleTimeoutMs }
            : {})
        });

        let syncedCancelledRunIds: string[] = [];
        if (syncTx) {
          const completedSync = await syncTx.completeCancellation();
          syncedCancelledRunIds = completedSync.cancelledRunIds;
        }

        const latestRun = this.scheduler.getRun(enqueued.run.runId) ?? enqueued.run;
        const latestPlan = effectivePlanId ? this.scheduler.getPlan(effectivePlanId) : undefined;

        const shouldWait = !parsed.async && parsed.waitMs !== undefined && parsed.waitMs > 0;
        if (shouldWait) {
          const waitAbort = new AbortController();
          res.once("close", () => {
            if (!res.writableEnded) {
              waitAbort.abort();
            }
          });
          const waited = await this.scheduler.wait({
            runIds: [enqueued.run.runId],
            waitMs: parsed.waitMs,
            signal: waitAbort.signal
          });
          const postWaitPlan = effectivePlanId
            ? this.scheduler.getPlan(effectivePlanId)
            : undefined;
          sendJson(res, 201, {
            run: waited.runs[0] ?? enqueued.run,
            session: this.store.getSession(enqueued.session.sessionId) ?? enqueued.session,
            ...(postWaitPlan ? { plan: postWaitPlan } : {}),
            ...(syncedCancelledRunIds.length > 0
              ? { cancelledRunIds: syncedCancelledRunIds }
              : {}),
            waited: {
              done: waited.done,
              timedOut: waited.timedOut,
              aborted: waited.aborted
            }
          });
          return;
        }

        sendJson(res, 201, {
          ...enqueued,
          run: latestRun,
          ...(latestPlan ? { plan: latestPlan } : {}),
          ...(syncedCancelledRunIds.length > 0
            ? { cancelledRunIds: syncedCancelledRunIds }
            : {})
        });
        return;
      }

      if (method === "POST" && pathname === "/api/runs/wait") {
        const raw = await readJsonBody(req);
        const parsed = WaitRunsRequestSchema.parse(raw);

        const waitAbort = new AbortController();
        res.once("close", () => {
          if (!res.writableEnded) {
            waitAbort.abort();
          }
        });

        const result = await this.scheduler.wait({
          watch: parsed.watch,
          ...(parsed.runIds ? { runIds: parsed.runIds } : {}),
          ...(parsed.batchId ? { batchId: parsed.batchId } : {}),
          ...(parsed.planId ? { planId: parsed.planId } : {}),
          until: parsed.until,
          waitMs: parsed.waitMs ?? (parsed.watch ? this.scheduler.getConfig().supervision.watchIntervalMs : 0),
          signal: waitAbort.signal
        });
        sendJson(res, 200, parsed.watch
          ? { ...result, watchIntervalMs: this.scheduler.getConfig().supervision.watchIntervalMs }
          : result);
        return;
      }

      if (method === "POST" && pathname === "/api/runs/clear-finished") {
        const cleared = this.store.clearFinished();
        if (cleared.removedRunIds.length > 0 || cleared.removedSessionIds.length > 0) {
          this.broadcastNotification({
            type: "queue_updated",
            timestamp: new Date().toISOString()
          });
        }
        sendJson(res, 200, cleared);
        return;
      }

      if (method === "GET" && pathname === "/api/telemetry") {
        const limitRaw = url.searchParams.get("limit");
        const parsedLimit = limitRaw !== null ? Number.parseInt(limitRaw, 10) : 50;
        const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50;
        if (url.searchParams.get("view") === "performance") {
          const recent = this.telemetry.listRecent(Math.min(100, limit)).filter(r => r.kind === "run_outcome")
            .map(({ recordedAt, runId, batchKey, status, backend, model, reasoningEffort,
              executionStarted, timing, usage, activity, attempt, scopeResult, planVerdict }) => ({
              recordedAt, runId, batchKey, status, backend, model, reasoningEffort,
              executionStarted, timing, usage, activity, attempt, scopeResult, planVerdict
            }));
          sendJson(res, 200, { recent, health: this.telemetry.health() });
          return;
        }
        sendJson(res, 200, {
          summary: this.telemetry.getSummary(),
          recent: this.telemetry.listRecent(limit),
          health: this.telemetry.health()
        });
        return;
      }

      if (method === "POST" && pathname === "/api/telemetry/reset") {
        const result = await this.scheduler.resetTelemetry();
        sendJson(res, 200, {
          ...result,
          telemetry: this.telemetry.getSummary()
        });
        return;
      }

      const feedbackMatch = /^\/api\/runs\/([^/]+)\/feedback$/.exec(pathname);
      if (method === "POST" && feedbackMatch) {
        const runId = decodeURIComponent(feedbackMatch[1]!);
        const raw = await readJsonBody(req);
        const parsed = SubmitFeedbackRequestSchema.parse(raw);
        const run = this.scheduler.submitFeedback(runId, parsed);
        sendJson(res, 200, {
          run,
          telemetry: this.telemetry.getSummary()
        });
        return;
      }

      const steerMatch = /^\/api\/runs\/([^/]+)\/steer$/.exec(pathname);
      if (method === "POST" && steerMatch) {
        const { requestId, prompt } = SteerRequestSchema.parse(await readJsonBody(req));
        const result = await this.scheduler.steer(decodeURIComponent(steerMatch[1]!), requestId, prompt);
        sendJson(res, 200, result);
        return;
      }

      const cancelMatch = /^\/api\/runs\/([^/]+)\/cancel$/.exec(pathname);
      if (method === "POST" && cancelMatch) {
        const runId = decodeURIComponent(cancelMatch[1]!);
        const result = await this.scheduler.cancel(runId);
        sendJson(res, 200, result);
        return;
      }

      const runDetailMatch = /^\/api\/runs\/([^/]+)$/.exec(pathname);
      if (method === "GET" && runDetailMatch) {
        const runId = decodeURIComponent(runDetailMatch[1]!);
        const run = this.scheduler.getRun(runId);
        if (!run) {
          throw new SubmuxError("RUN_NOT_FOUND", `Run '${runId}' not found.`, 404, { runId });
        }
        const includeEvents = url.searchParams.get("includeEvents") === "true";
        if (!includeEvents) {
          sendJson(res, 200, { run });
          return;
        }
        const afterSeqRaw = url.searchParams.get("afterSeq");
        const limitRaw = url.searchParams.get("limit");
        const afterSeq = afterSeqRaw !== null ? Number.parseInt(afterSeqRaw, 10) : undefined;
        const limit = limitRaw !== null ? Number.parseInt(limitRaw, 10) : undefined;
        const events = this.scheduler.getEvents(runId, {
          ...(afterSeq !== undefined && Number.isFinite(afterSeq) ? { afterSeq } : {}),
          ...(limit !== undefined && Number.isFinite(limit) && limit > 0 ? { limit } : {})
        });
        sendJson(res, 200, { run, events });
        return;
      }

      throw new SubmuxError("INVALID_REQUEST", `Unknown route: ${method} ${pathname}`, 404);
    } catch (err) {
      if (err instanceof SubmuxError) {
        sendJson(res, err.httpStatus, err.toJSON());
        return;
      }
      if (err instanceof ZodError) {
        sendJson(res, 400, {
          error: {
            code: "INVALID_REQUEST",
            message: "Request validation failed.",
            details: { issues: err.issues }
          }
        });
        return;
      }
      const message = err instanceof Error ? err.message : "Unexpected daemon error.";
      sendJson(res, 500, {
        error: {
          code: "INTERNAL_ERROR",
          message
        }
      });
    } finally {
      if (admitted) {
        this.pendingRequests--;
        this.idleMonitor.evaluate();
      }
    }
  }

  private handleSseStream(res: http.ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive"
    });
    res.flushHeaders?.();
    res.write(": connected\n\n");

    this.sseClients.add(res);
    this.idleMonitor.touch();

    writeSseEvent(res, "ready", {
      pid: process.pid,
      version: this.version,
      timestamp: new Date().toISOString()
    });

    res.once("close", () => {
      this.sseClients.delete(res);
      this.idleMonitor.touch();
    });
  }
}

export function createDaemonServer(options?: DaemonServerOptions): DaemonServer {
  return new DaemonServer(options);
}
