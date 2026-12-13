import http from "node:http";
import {
  ensureDaemonRunning,
  resolveSubmuxHome,
  type DaemonHealthResponse
} from "../daemon/lifecycle.js";
import type { CancelResult, WaitResult } from "../daemon/scheduler.js";
import type { ClearFinishedResult } from "../daemon/store.js";
import {
  SubmuxError,
  type BackendProbeResult,
  type CapabilityCatalogSnapshot,
  type ConsolePanel,
  type DaemonLock,
  type DaemonSnapshot,
  type EnqueueRunRequest,
  type PlanRecord,
  type PreviewRoutingRequest,
  type ReplayRoutingRequest,
  type RoutingPreviewResult,
  type RoutingReplayReport,
  type RunRecord,
  type RunStreamEvent,
  type SessionRecord,
  type SubmitFeedbackRequest,
  type SubmuxConfig,
  type SubmuxErrorCode,
  type SyncBenchmarksRequest,
  type SyncPlanRequest,
  type TelemetryRecord,
  type HistoryHealth,
  type PerformanceHistory,
  type TelemetrySummary,
  type WaitRunsRequest
} from "../shared/types.js";

export interface DaemonClientOptions {
  dataDir?: string;
  lock?: DaemonLock;
  ensureDaemon?: () => Promise<DaemonLock>;
  keepAliveSse?: boolean;
}

interface DaemonErrorBody {
  error?: {
    code?: SubmuxErrorCode;
    message?: string;
    details?: Record<string, unknown>;
  };
}

export class DaemonClient {
  private readonly dataDir: string;
  private readonly ensureDaemonFn: () => Promise<DaemonLock>;
  private readonly keepAliveSse: boolean;

  private lock?: DaemonLock;
  private connecting?: Promise<DaemonLock>;
  private sseReq?: http.ClientRequest;
  private closed = false;
  private deferred = false;

  constructor(options: DaemonClientOptions = {}) {
    this.dataDir = resolveSubmuxHome(options.dataDir);
    this.lock = options.lock ? { ...options.lock } : undefined;
    this.keepAliveSse = options.keepAliveSse ?? false;
    this.ensureDaemonFn =
      options.ensureDaemon ??
      (async () => {
        const res = await ensureDaemonRunning({ dataDir: this.dataDir });
        this.deferred = res.upgradeDeferred === true;
        return res.lock;
      });
  }

  public get upgradeDeferred(): boolean {
    return this.deferred;
  }

  public async connect(): Promise<DaemonLock> {
    return this.getLock();
  }

  public close(): void {
    this.closed = true;
    if (this.sseReq) {
      this.sseReq.destroy();
      this.sseReq = undefined;
    }
  }

  private openKeepAliveStream(lock: DaemonLock): void {
    if (this.closed) return;
    const req = http.request(
      {
        host: "127.0.0.1",
        port: lock.port,
        path: "/api/events",
        method: "GET",
        headers: {
          Authorization: `Bearer ${lock.token}`
        }
      },
      (res) => {
        // Drain SSE stream so TCP socket stays healthy and keeps daemon alive.
        res.resume();
        res.once("close", () => {
          if (this.sseReq === req) {
            this.sseReq = undefined;
          }
        });
      }
    );
    req.on("error", () => {
      if (this.sseReq === req) {
        this.sseReq = undefined;
      }
    });
    req.end();
    this.sseReq = req;
  }

  private async getLock(forceRefresh = false): Promise<DaemonLock> {
    if (forceRefresh || !this.lock || this.deferred) {
      // The stdio handshake and first app request may overlap on a cold launch.
      this.connecting ??= this.ensureDaemonFn().finally(() => { this.connecting = undefined; });
      this.lock = await this.connecting;
    }
    // A new client must let an older daemon drain and exit naturally.
    if (!this.deferred && this.keepAliveSse && !this.sseReq && !this.closed) {
      this.openKeepAliveStream(this.lock);
    }
    return this.lock;
  }

  private async requestJson<T>(
    method: string,
    pathname: string,
    options: {
      body?: unknown;
      signal?: AbortSignal;
      retryOnConnectError?: boolean;
      configRevision?: string;
    } = {}
  ): Promise<T> {
    const maxAttempts = options.retryOnConnectError === false ? 1 : 2;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const lock = await this.getLock(attempt > 0);
      if (this.deferred && (pathname === "/api/config" && method === "PUT" ||
          pathname === "/api/runs" && (options.body as EnqueueRunRequest | undefined)?.requestId)) {
        throw new SubmuxError("BACKEND_UNAVAILABLE",
          "Daemon upgrade pending. Let existing work finish and close older clients before saving settings or submitting a requestId.", 503);
      }
      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${lock.token}`
        };
        if (options.body !== undefined) {
          headers["Content-Type"] = "application/json";
        }
        if (options.configRevision) headers["If-Match"] = `"${options.configRevision}"`;

        const res = await fetch(`http://127.0.0.1:${lock.port}${pathname}`, {
          method,
          redirect: "error",
          headers,
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          ...(options.signal ? { signal: options.signal } : {})
        });

        const text = await res.text();
        let parsed: unknown = {};
        if (text.trim()) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = { raw: text };
          }
        }

        if (!res.ok) {
          if (res.status === 401 && attempt + 1 < maxAttempts) {
            this.lock = undefined;
            continue;
          }
          const errBody = parsed as DaemonErrorBody;
          throw new SubmuxError(
            errBody.error?.code ?? "INTERNAL_ERROR",
            errBody.error?.message ?? `Daemon returned HTTP ${res.status}`,
            res.status,
            errBody.error?.details
          );
        }

        return parsed as T;
      } catch (err) {
        if (err instanceof SubmuxError) {
          throw err;
        }
        if (options.signal?.aborted) {
          throw err;
        }
        if (attempt + 1 < maxAttempts) {
          this.lock = undefined;
          continue;
        }
        const msg = err instanceof Error ? err.message : String(err);
        throw new SubmuxError(
          "BACKEND_UNAVAILABLE",
          `Unable to reach submux daemon: ${msg}`,
          503
        );
      }
    }

    throw new SubmuxError("INTERNAL_ERROR", "Daemon request exhausted retries.", 500);
  }

  public async getWebUiUrl(): Promise<{ url: string; port: number }> {
    const lock = await this.getLock();
    return {
      url: `http://127.0.0.1:${lock.port}/#token=${lock.token}`,
      port: lock.port
    };
  }

  public async getHealth(): Promise<DaemonHealthResponse> {
    return this.requestJson<DaemonHealthResponse>("GET", "/health");
  }

  public async getSnapshot(options?: { view: "status"; includeModels: boolean } | { view: "console"; panel?: ConsolePanel }): Promise<DaemonSnapshot> {
    // Older daemons ignore these query parameters and return a full snapshot.
    const query = options?.view === "console" ? "?view=console" + (options.panel ? "&panel=" + encodeURIComponent(options.panel) : "")
      : options ? `?view=status&includeModels=${options.includeModels}` : "";
    return this.requestJson<DaemonSnapshot>("GET", `/api/snapshot${query}`);
  }

  public async getConfig(): Promise<SubmuxConfig> {
    const res = await this.requestJson<{ config: SubmuxConfig }>("GET", "/api/config");
    return res.config;
  }

  public async saveConfig(config: SubmuxConfig, configRevision?: string): Promise<SubmuxConfig> {
    const res = await this.requestJson<{ config: SubmuxConfig }>("PUT", "/api/config", {
      body: config, configRevision
    });
    return res.config;
  }

  public async refreshCatalog(): Promise<{ backends: Record<string, BackendProbeResult>; pending: string[] }> {
    return this.requestJson("POST", "/api/backends/probe", { body: { incremental: true } });
  }

  public async probeBackends(opts: {
    force?: boolean;
    backend?: string;
  } = {}): Promise<Record<string, BackendProbeResult>> {
    const res = await this.requestJson<{ backends: Record<string, BackendProbeResult> }>(
      "POST",
      "/api/backends/probe",
      { body: opts }
    );
    return res.backends;
  }

  public async enqueueRun(
    req: EnqueueRunRequest,
    opts?: { signal?: AbortSignal }
  ): Promise<{
    run: RunRecord;
    deduplicated?: boolean;
    session: SessionRecord;
    plan?: PlanRecord;
    cancelledRunIds?: string[];
  }> {
    return this.requestJson<{
      run: RunRecord;
      deduplicated?: boolean;
      session: SessionRecord;
      plan?: PlanRecord;
      cancelledRunIds?: string[];
    }>(
      "POST",
      "/api/runs",
      {
        body: req,
        ...(opts?.signal ? { signal: opts.signal } : {}),
        retryOnConnectError: false
      }
    );
  }

  public async syncPlan(
    req: SyncPlanRequest,
    opts?: { signal?: AbortSignal }
  ): Promise<{ plan: PlanRecord; cancelledRunIds: string[] }> {
    return this.requestJson<{ plan: PlanRecord; cancelledRunIds: string[] }>(
      "POST",
      "/api/plans/sync",
      {
        body: req,
        ...(opts?.signal ? { signal: opts.signal } : {}),
        retryOnConnectError: false
      }
    );
  }

  public async getRunDetail(
    runId: string,
    opts: { includeEvents?: boolean; afterSeq?: number; limit?: number } = {}
  ): Promise<{ run: RunRecord; events?: RunStreamEvent[] }> {
    const params = new URLSearchParams();
    if (opts.includeEvents) {
      params.set("includeEvents", "true");
    }
    if (opts.afterSeq !== undefined) {
      params.set("afterSeq", String(opts.afterSeq));
    }
    if (opts.limit !== undefined) {
      params.set("limit", String(opts.limit));
    }
    const qs = params.toString();
    const pathname = `/api/runs/${encodeURIComponent(runId)}${qs ? `?${qs}` : ""}`;
    return this.requestJson<{ run: RunRecord; events?: RunStreamEvent[] }>("GET", pathname);
  }

  public async waitRuns(
    req: WaitRunsRequest,
    opts?: { signal?: AbortSignal }
  ): Promise<WaitResult> {
    return this.requestJson<WaitResult>("POST", "/api/runs/wait", {
      body: req,
      ...(opts?.signal ? { signal: opts.signal } : {}),
      retryOnConnectError: false
    });
  }

  public async steerRun(runId: string, requestId: string, prompt: string) {
    return this.requestJson<{ runId: string; steeringMethod: "native" | "interrupt_resume"; delivery: "accepted" | "rejected" | "uncertain"; deduplicated: boolean }>(
      "POST", `/api/runs/${encodeURIComponent(runId)}/steer`,
      { body: { requestId, prompt }, retryOnConnectError: false }
    );
  }

  public async cancelRun(runId: string): Promise<CancelResult> {
    return this.requestJson<CancelResult>(
      "POST",
      `/api/runs/${encodeURIComponent(runId)}/cancel`,
      { retryOnConnectError: false }
    );
  }

  public async clearFinished(): Promise<ClearFinishedResult> {
    return this.requestJson<ClearFinishedResult>("POST", "/api/runs/clear-finished", {
      retryOnConnectError: false
    });
  }

  public async submitFeedback(
    runId: string,
    req: SubmitFeedbackRequest
  ): Promise<{ run: RunRecord; telemetry: TelemetrySummary }> {
    return this.requestJson<{ run: RunRecord; telemetry: TelemetrySummary }>(
      "POST",
      `/api/runs/${encodeURIComponent(runId)}/feedback`,
      {
        body: req,
        retryOnConnectError: false
      }
    );
  }

  public async getPerformance(limit: number) {
    return this.requestJson<PerformanceHistory>("GET", `/api/telemetry?view=performance&limit=${limit}`);
  }

  public async getTelemetry(
    opts: { limit?: number } = {}
  ): Promise<{ summary: TelemetrySummary; recent: TelemetryRecord[]; health?: HistoryHealth }> {
    const params = new URLSearchParams();
    if (opts.limit !== undefined) {
      params.set("limit", String(opts.limit));
    }
    const qs = params.toString();
    return this.requestJson<{ summary: TelemetrySummary; recent: TelemetryRecord[] }>(
      "GET",
      `/api/telemetry${qs ? `?${qs}` : ""}`
    );
  }

  public async resetTelemetry(): Promise<{ clearedEntries: number; telemetry: TelemetrySummary }> {
    return this.requestJson<{ clearedEntries: number; telemetry: TelemetrySummary }>(
      "POST",
      "/api/telemetry/reset",
      { retryOnConnectError: false }
    );
  }

  public async getCapabilities(): Promise<{ capabilities: CapabilityCatalogSnapshot }> {
    return this.requestJson<{ capabilities: CapabilityCatalogSnapshot }>("GET", "/api/capabilities");
  }

  public async syncBenchmarks(
    req: SyncBenchmarksRequest = {}
  ): Promise<{
    syncedCount: number;
    syncedAt: string;
    syncSource: string;
    syncSourceLabel: string;
    capabilities: CapabilityCatalogSnapshot;
  }> {
    return this.requestJson<{
      syncedCount: number;
      syncedAt: string;
      syncSource: string;
      syncSourceLabel: string;
      capabilities: CapabilityCatalogSnapshot;
    }>("POST", "/api/capabilities/sync", {
      body: req,
      retryOnConnectError: false
    });
  }

  public async previewRouting(
    req: PreviewRoutingRequest
  ): Promise<{ preview: RoutingPreviewResult }> {
    return this.requestJson<{ preview: RoutingPreviewResult }>("POST", "/api/routing/preview", {
      body: req,
      retryOnConnectError: false
    });
  }

  public async replayRouting(
    req: ReplayRoutingRequest = {}
  ): Promise<{ report: RoutingReplayReport }> {
    return this.requestJson<{ report: RoutingReplayReport }>("POST", "/api/routing/replay", {
      body: req,
      retryOnConnectError: false
    });
  }
}
