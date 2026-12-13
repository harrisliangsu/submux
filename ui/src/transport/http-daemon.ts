import type {
  BackendProbeResult,
  CapabilityCatalogSnapshot,
  DaemonSnapshot,
  PerformanceHistory,
  PreviewRoutingRequest,
  ReplayRoutingRequest,
  RoutingPreviewResult,
  RoutingReplayReport,
  RunRecord,
  SubmitFeedbackRequest,
  SubmuxConfig,
  SyncBenchmarksRequest,
  TelemetrySummary
} from "../../../src/shared/types.js";
import type { RunDetailResponse, SubmuxViewId, TransportAdapter } from "./index.js";

export class HttpDaemonTransport implements TransportAdapter {
  public readonly mode = "http-daemon" as const;

  private readonly baseUrl: string;
  private token: string;
  private sseAbort?: AbortController;
  private liveListeners = new Set<() => void>();
  private disconnected = false;

  constructor(options: { baseUrl?: string; token: string }) {
    this.baseUrl = (options.baseUrl ?? "").replace(/\/$/, "");
    this.token = options.token;
  }

  public setToken(token: string): void {
    this.token = token.trim();
  }

  public async connect(): Promise<void> {
    this.disconnected = false;
    this.startSseLoop();
  }

  public disconnect(): void {
    this.disconnected = true;
    this.sseAbort?.abort();
    this.sseAbort = undefined;
  }

  public onLiveUpdate(listener: () => void): () => void {
    this.liveListeners.add(listener);
    return () => {
      this.liveListeners.delete(listener);
    };
  }

  private emitLiveUpdate(): void {
    for (const listener of this.liveListeners) {
      listener();
    }
  }

  private startSseLoop(): void {
    if (this.disconnected || !this.token) return;
    this.sseAbort?.abort();
    const abort = new AbortController();
    this.sseAbort = abort;

    const runStream = async (): Promise<void> => {
      try {
        const res = await fetch(`${this.baseUrl}/api/events`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: "text/event-stream"
          },
          signal: abort.signal
        });
        if (!res.ok || !res.body) {
          throw new Error(`SSE stream failed with HTTP ${res.status}`);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!this.disconnected) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const blocks = buffer.split("\n\n");
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            if (block.includes("event:")) {
              this.emitLiveUpdate();
            }
          }
        }
      } catch {
        // Reconnect below unless intentionally disconnected.
      }

      if (!this.disconnected && this.sseAbort === abort) {
        setTimeout(() => {
          if (!this.disconnected) {
            this.startSseLoop();
          }
        }, 2_000);
      }
    };

    void runStream();
  }

  private async request<T>(method: string, pathname: string, body?: unknown, configRevision?: string): Promise<T> {
    if (!this.token) {
      throw new Error("Missing daemon Bearer token.");
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (configRevision) headers["If-Match"] = `"${configRevision}"`;

    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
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
      const errObj = (parsed as { error?: { code?: string; message?: string } })?.error;
      const msg = errObj?.message ?? `Daemon returned HTTP ${res.status}`;
      throw new Error(errObj?.code ? `[${errObj.code}] ${msg}` : msg);
    }

    return parsed as T;
  }

  public async getPerformance() {
    return this.request<PerformanceHistory>("GET", "/api/telemetry?view=performance&limit=100");
  }

  public async getSnapshot(panel?: SubmuxViewId): Promise<DaemonSnapshot> {
    return this.request<DaemonSnapshot>("GET", "/api/snapshot?view=console" + (panel ? "&panel=" + encodeURIComponent(panel) : ""));
  }

  public async getRunDetail(
    runId: string,
    opts?: { afterSeq?: number; limit?: number }
  ): Promise<RunDetailResponse> {
    const params = new URLSearchParams({ includeEvents: "true" });
    if (opts?.afterSeq !== undefined) params.set("afterSeq", String(opts.afterSeq));
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    const res = await this.request<{ run: RunRecord; events?: RunDetailResponse["events"] }>(
      "GET",
      `/api/runs/${encodeURIComponent(runId)}?${params.toString()}`
    );
    return {
      run: res.run,
      events: res.events ?? []
    };
  }

  public async saveConfig(config: SubmuxConfig, configRevision?: string): Promise<SubmuxConfig> {
    const res = await this.request<{ config: SubmuxConfig }>("PUT", "/api/config", config, configRevision);
    return res.config;
  }

  public async refreshCatalog(): Promise<string[]> {
    return (await this.request<{ pending?: string[] }>("POST", "/api/backends/probe", { incremental: true })).pending ?? [];
  }

  public async probeBackends(force = false, backend?: string): Promise<Record<string, BackendProbeResult>> {
    const res = await this.request<{ backends: Record<string, BackendProbeResult> }>(
      "POST",
      "/api/backends/probe",
      { force, ...(backend ? { backend } : {}) }
    );
    return res.backends;
  }

  public async cancelRun(runId: string): Promise<{ cancelled: boolean; run: RunRecord }> {
    return this.request<{ cancelled: boolean; run: RunRecord }>(
      "POST",
      `/api/runs/${encodeURIComponent(runId)}/cancel`
    );
  }

  public async clearFinished(): Promise<{
    removedRunIds: string[];
    removedSessionIds: string[];
  }> {
    return this.request<{ removedRunIds: string[]; removedSessionIds: string[] }>(
      "POST",
      "/api/runs/clear-finished"
    );
  }

  public async submitFeedback(
    runId: string,
    req: SubmitFeedbackRequest
  ): Promise<{ run: RunRecord; telemetry: TelemetrySummary }> {
    return this.request<{ run: RunRecord; telemetry: TelemetrySummary }>(
      "POST",
      `/api/runs/${encodeURIComponent(runId)}/feedback`,
      req
    );
  }

  public async resetTelemetry(): Promise<{
    clearedEntries: number;
    telemetry: TelemetrySummary;
  }> {
    return this.request<{ clearedEntries: number; telemetry: TelemetrySummary }>(
      "POST",
      "/api/telemetry/reset"
    );
  }

  public async syncBenchmarks(req: SyncBenchmarksRequest = {}): Promise<{
    syncedCount: number;
    syncedAt: string;
    syncSource: string;
    syncSourceLabel?: string;
    capabilities: CapabilityCatalogSnapshot;
  }> {
    return this.request<{
      syncedCount: number;
      syncedAt: string;
      syncSource: string;
      syncSourceLabel?: string;
      capabilities: CapabilityCatalogSnapshot;
    }>("POST", "/api/capabilities/sync", req);
  }

  public async previewRouting(
    req: PreviewRoutingRequest
  ): Promise<{ preview: RoutingPreviewResult }> {
    return this.request<{ preview: RoutingPreviewResult }>("POST", "/api/routing/preview", req);
  }

  public async replayRouting(
    req: ReplayRoutingRequest = {}
  ): Promise<{ report: RoutingReplayReport }> {
    return this.request<{ report: RoutingReplayReport }>("POST", "/api/routing/replay", req);
  }
}
