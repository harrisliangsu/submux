import {
  App,
  PostMessageTransport,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables
} from "@modelcontextprotocol/ext-apps";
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
import type {
  InitialOpenContext,
  RunDetailResponse,
  SubmuxViewId,
  TransportAdapter
} from "./index.js";

type HostContext = ReturnType<App["getHostContext"]>;

function parseToolResultJson<T>(res: {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}): T {
  const textBlock = res.content?.find((c) => c.type === "text")?.text;
  let parsed: unknown = res.structuredContent;
  if (parsed === undefined && textBlock) {
    try {
      parsed = JSON.parse(textBlock);
    } catch {
      parsed = { message: textBlock };
    }
  }

  if (res.isError) {
    const errObj = (parsed as { error?: { code?: string; message?: string } })?.error;
    const msg = errObj?.message ?? (textBlock || "MCP tool call failed.");
    throw new Error(errObj?.code ? `[${errObj.code}] ${msg}` : msg);
  }

  return parsed as T;
}

function applyHostContextStyles(ctx: HostContext): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (ctx.styles?.css?.fonts) {
    applyHostFonts(ctx.styles.css.fonts);
  }
}

export class McpAppTransport implements TransportAdapter {
  public readonly mode = "mcp-app" as const;

  private app?: App;
  private connectingApp?: App;
  private connectPromise?: Promise<void>;
  private connectionGeneration = 0;
  private initialOpenListeners = new Set<(ctx: InitialOpenContext) => void>();
  private hostLocaleListeners = new Set<(locale: string) => void>();
  private pendingInitialOpen?: InitialOpenContext;
  private lastHostLocale?: string;
  private connected = false;

  public async connect(): Promise<void> {
    if (this.connected && this.app) return;
    if (this.connectPromise) return this.connectPromise;

    const generation = ++this.connectionGeneration;
    const app = new App(
      { name: "submux", version: "0.24.0" },
      {},
      { autoResize: true }
    );
    this.connectingApp = app;

    // Register handlers BEFORE connect() so initial tool result & theme are never missed.
    app.onhostcontextchanged = (ctx) => {
      if (this.connectionGeneration !== generation) return;
      applyHostContextStyles(ctx);
      if (ctx?.locale) {
        this.emitHostLocale(ctx.locale);
      }
    };

    app.ontoolresult = (result) => {
      if (this.connectionGeneration !== generation) return;
      try {
        const parsed = parseToolResultJson<{
          view?: SubmuxViewId;
          runId?: string;
          snapshot?: DaemonSnapshot;
        }>(result as Parameters<typeof parseToolResultJson>[0]);

        const openCtx: InitialOpenContext = {
          ...(parsed.view ? { view: parsed.view } : {}),
          ...(parsed.runId ? { runId: parsed.runId } : {}),
          ...(parsed.snapshot ? { snapshot: parsed.snapshot } : {})
        };
        this.pendingInitialOpen = openCtx;
        for (const listener of this.initialOpenListeners) {
          listener(openCtx);
        }
      } catch {
        // Ignore malformed initial tool result; App will fetch fresh snapshot.
      }
    };

    const transport = new PostMessageTransport(window.parent, window.parent);
    const pending: Promise<void> = (async () => {
      try {
        await app.connect(transport);
        // If disconnect() or a newer connect() occurred mid-handshake, tear down immediately
        // so stale listeners never leak (e.g. React StrictMode double-mount).
        if (this.connectionGeneration !== generation) {
          void app.close().catch(() => {});
          return;
        }
        this.app = app;
        this.connected = true;

        const hostCtx = app.getHostContext();
        applyHostContextStyles(hostCtx);
        if (hostCtx?.locale) {
          this.emitHostLocale(hostCtx.locale);
        }
      } finally {
        if (this.connectingApp === app) {
          this.connectingApp = undefined;
        }
        if (this.connectionGeneration === generation) {
          this.connectPromise = undefined;
        }
      }
    })();

    this.connectPromise = pending;
    return pending;
  }

  private emitHostLocale(locale: string): void {
    this.lastHostLocale = locale;
    for (const listener of this.hostLocaleListeners) {
      listener(locale);
    }
  }

  public onHostLocaleChange(listener: (locale: string) => void): () => void {
    this.hostLocaleListeners.add(listener);
    if (this.lastHostLocale) {
      listener(this.lastHostLocale);
    }
    return () => {
      this.hostLocaleListeners.delete(listener);
    };
  }

  public disconnect(): void {
    this.connectionGeneration++;
    this.connected = false;
    const active = this.app;
    const inflight = this.connectingApp;
    this.app = undefined;
    this.connectingApp = undefined;
    this.connectPromise = undefined;
    if (active) {
      void active.close().catch(() => {});
    }
    if (inflight && inflight !== active) {
      void inflight.close().catch(() => {});
    }
  }

  public onInitialOpen(listener: (ctx: InitialOpenContext) => void): () => void {
    this.initialOpenListeners.add(listener);
    if (this.pendingInitialOpen) {
      listener(this.pendingInitialOpen);
    }
    return () => {
      this.initialOpenListeners.delete(listener);
    };
  }

  private async callTool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    if (!this.app) {
      await this.connect();
    }
    const res = await this.app!.callServerTool({ name, arguments: args });
    return parseToolResultJson<T>(res as Parameters<typeof parseToolResultJson>[0]);
  }

  public async getPerformance() {
    return this.callTool<PerformanceHistory>("app_get_telemetry", { performance: true, limit: 100 });
  }

  public async getSnapshot(panel?: SubmuxViewId): Promise<DaemonSnapshot> {
    return this.callTool<DaemonSnapshot>("app_get_snapshot", { cached: true, panel });
  }

  public async getRunDetail(
    runId: string,
    opts?: { afterSeq?: number; limit?: number }
  ): Promise<RunDetailResponse> {
    return this.callTool<RunDetailResponse>("app_get_run_detail", {
      runId,
      ...(opts?.afterSeq !== undefined ? { afterSeq: opts.afterSeq } : {}),
      ...(opts?.limit !== undefined ? { limit: opts.limit } : {})
    });
  }

  public async saveConfig(config: SubmuxConfig, configRevision?: string): Promise<SubmuxConfig> {
    const res = await this.callTool<{ config: SubmuxConfig }>("app_save_config", { config, configRevision });
    return res.config;
  }

  public async refreshCatalog(): Promise<string[]> {
    return (await this.callTool<{ pending?: string[] }>("app_probe_backends", { incremental: true })).pending ?? [];
  }

  public async probeBackends(force = false, backend?: string): Promise<Record<string, BackendProbeResult>> {
    const res = await this.callTool<{ backends: Record<string, BackendProbeResult> }>(
      "app_probe_backends",
      { force, ...(backend ? { backend } : {}) }
    );
    return res.backends;
  }

  public async cancelRun(runId: string): Promise<{ cancelled: boolean; run: RunRecord }> {
    return this.callTool<{ cancelled: boolean; run: RunRecord }>("app_cancel_run", { runId });
  }

  public async clearFinished(): Promise<{
    removedRunIds: string[];
    removedSessionIds: string[];
  }> {
    return this.callTool<{ removedRunIds: string[]; removedSessionIds: string[] }>(
      "app_clear_finished",
      {}
    );
  }

  public async submitFeedback(
    runId: string,
    req: SubmitFeedbackRequest
  ): Promise<{ run: RunRecord; telemetry: TelemetrySummary }> {
    return this.callTool<{ run: RunRecord; telemetry: TelemetrySummary }>("app_submit_feedback", {
      runId,
      rating: req.rating,
      ...(req.tags !== undefined ? { tags: req.tags } : {}),
      ...(req.note !== undefined ? { note: req.note } : {})
    });
  }

  public async resetTelemetry(): Promise<{
    clearedEntries: number;
    telemetry: TelemetrySummary;
  }> {
    return this.callTool<{ clearedEntries: number; telemetry: TelemetrySummary }>(
      "app_reset_telemetry",
      {}
    );
  }

  public async syncBenchmarks(req: SyncBenchmarksRequest = {}): Promise<{
    syncedCount: number;
    syncedAt: string;
    syncSource: string;
    syncSourceLabel?: string;
    capabilities: CapabilityCatalogSnapshot;
  }> {
    return this.callTool<{
      syncedCount: number;
      syncedAt: string;
      syncSource: string;
      syncSourceLabel?: string;
      capabilities: CapabilityCatalogSnapshot;
    }>("app_sync_benchmarks", { ...req });
  }

  public async previewRouting(
    req: PreviewRoutingRequest
  ): Promise<{ preview: RoutingPreviewResult }> {
    return this.callTool<{ preview: RoutingPreviewResult }>("app_preview_routing", {
      prompt: req.prompt,
      ...(req.permission !== undefined ? { permission: req.permission } : {}),
      ...(req.taskScenario !== undefined ? { taskScenario: req.taskScenario } : {}),
      ...(req.taskComplexity !== undefined ? { taskComplexity: req.taskComplexity } : {}),
      ...(req.decisionConfidence !== undefined
        ? { decisionConfidence: req.decisionConfidence }
        : {}),
      ...(req.decisionSource !== undefined ? { decisionSource: req.decisionSource } : {}),
      ...(req.decisionReason !== undefined ? { decisionReason: req.decisionReason } : {})
    });
  }

  public async replayRouting(
    req: ReplayRoutingRequest = {}
  ): Promise<{ report: RoutingReplayReport }> {
    return this.callTool<{ report: RoutingReplayReport }>("app_replay_routing", { ...req });
  }

  public async openWebUi(): Promise<{ url: string; opened: boolean }> {
    if (!this.app) {
      await this.connect();
    }
    const info = await this.callTool<{ url: string; port: number; launched: boolean }>(
      "app_open_web_ui",
      { launchBrowser: false }
    );

    if (this.app?.getHostCapabilities()?.openLinks) {
      try {
        const res = await this.app.openLink({ url: info.url });
        if (!res?.isError) {
          return { url: info.url, opened: true };
        }
      } catch {
        // Fall through to local OS browser launch when host rejects loopback URLs.
      }
    }

    const fallback = await this.callTool<{ url: string; port: number; launched: boolean }>(
      "app_open_web_ui",
      { launchBrowser: true }
    );
    return { url: fallback.url, opened: fallback.launched };
  }
}
