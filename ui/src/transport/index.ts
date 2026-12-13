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
  RunStreamEvent,
  SubmitFeedbackRequest,
  SubmuxConfig,
  SyncBenchmarksRequest,
  TelemetrySummary
} from "../../../src/shared/types.js";

export type TransportMode = "mcp-app" | "http-daemon";
export type SubmuxViewId = "queue" | "profiles" | "agents" | "performance" | "settings";

export interface RunDetailResponse {
  run: RunRecord;
  events: RunStreamEvent[];
}

export interface InitialOpenContext {
  view?: SubmuxViewId;
  runId?: string;
  snapshot?: DaemonSnapshot;
}

export interface TransportAdapter {
  readonly mode: TransportMode;
  connect(): Promise<void>;
  disconnect(): void;
  onInitialOpen?(listener: (ctx: InitialOpenContext) => void): () => void;
  onLiveUpdate?(listener: () => void): () => void;
  onHostLocaleChange?(listener: (locale: string) => void): () => void;
  getSnapshot(): Promise<DaemonSnapshot>;
  getPerformance(): Promise<PerformanceHistory>;
  getRunDetail(
    runId: string,
    opts?: { afterSeq?: number; limit?: number }
  ): Promise<RunDetailResponse>;
  saveConfig(config: SubmuxConfig, configRevision?: string): Promise<SubmuxConfig>;
  refreshCatalog(): Promise<string[]>;
  probeBackends(force?: boolean, backend?: string): Promise<Record<string, BackendProbeResult>>;
  cancelRun(runId: string): Promise<{ cancelled: boolean; run: RunRecord }>;
  clearFinished(): Promise<{ removedRunIds: string[]; removedSessionIds: string[] }>;
  submitFeedback(
    runId: string,
    req: SubmitFeedbackRequest
  ): Promise<{ run: RunRecord; telemetry: TelemetrySummary }>;
  resetTelemetry(): Promise<{ clearedEntries: number; telemetry: TelemetrySummary }>;
  syncBenchmarks(req?: SyncBenchmarksRequest): Promise<{
    syncedCount: number;
    syncedAt: string;
    syncSource: string;
    syncSourceLabel?: string;
    capabilities: CapabilityCatalogSnapshot;
  }>;
  previewRouting(req: PreviewRoutingRequest): Promise<{ preview: RoutingPreviewResult }>;
  replayRouting(req?: ReplayRoutingRequest): Promise<{ report: RoutingReplayReport }>;
  openWebUi?(): Promise<{ url: string; opened: boolean }>;
}

interface BrowserWindowLike {
  location: {
    hash: string;
    pathname: string;
    search: string;
  };
  history: {
    replaceState(data: unknown, unused: string, url?: string): void;
  };
  parent?: unknown;
}

function getBrowserWindow(): BrowserWindowLike | undefined {
  const g = globalThis as { window?: BrowserWindowLike };
  return g.window;
}

export function extractHashToken(): string | undefined {
  const win = getBrowserWindow();
  if (!win) return undefined;
  const rawHash = win.location.hash.replace(/^#/, "");
  if (!rawHash) return undefined;
  const params = new URLSearchParams(rawHash);
  const token = params.get("token")?.trim();
  if (token) {
    // Scrub bearer token from browser URL bar immediately without touching localStorage.
    try {
      win.history.replaceState(null, "", `${win.location.pathname}${win.location.search}`);
    } catch {
      // Ignore history restrictions inside sandboxed iframes.
    }
    return token;
  }
  return undefined;
}

export function detectTransportMode(initialToken?: string): TransportMode {
  const win = getBrowserWindow();
  if (!win) {
    return "http-daemon";
  }
  const searchParams = new URLSearchParams(win.location.search);
  const forced = searchParams.get("mode");
  if (forced === "mcp") return "mcp-app";
  if (forced === "http") return "http-daemon";
  if (initialToken) return "http-daemon";

  try {
    if (win.parent && win.parent !== win) {
      return "mcp-app";
    }
  } catch {
    return "mcp-app";
  }
  return "http-daemon";
}
