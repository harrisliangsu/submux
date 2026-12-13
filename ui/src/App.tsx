import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BackendProbeResult,
  DaemonSnapshot,
  PreviewRoutingRequest,
  ReplayRoutingRequest,
  RoutingPreviewResult,
  RoutingReplayReport,
  SubmitFeedbackRequest,
  SubmuxConfig,
  SyncBenchmarksRequest
} from "../../src/shared/types.js";
import { getUiMessages, resolveUiLocale } from "./i18n.js";
import {
  detectTransportMode,
  extractHashToken,
  type SubmuxViewId,
  type TransportAdapter
} from "./transport/index.js";
import { HttpDaemonTransport } from "./transport/http-daemon.js";
import { McpAppTransport } from "./transport/mcp-app.js";
import { AgentsView } from "./views/AgentsView.js";
import { ProfilesView } from "./views/ProfilesView.js";
import { QueueView } from "./views/QueueView.js";
import { PerformanceView } from "./views/PerformanceView.js";
import { SettingsView } from "./views/SettingsView.js";

function initialPanel(): SubmuxViewId {
  const view = new URLSearchParams(window.location.search).get("view");
  return view === "agents" || view === "profiles" || view === "settings" || view === "performance" ? view : "queue";
}

function LoadingPanel({ label }: { label: string }) {
  return <section className="smx-panel smx-loading-rows" role="status">
    <div><i className="smx-spinner" aria-hidden="true" />{label}</div>
    {[0, 1, 2].map(i => <div key={i} aria-hidden="true"><i /><i /><i /></div>)}
  </section>;
}

export function App() {
  const initialToken = useMemo(() => extractHashToken(), []);
  const mode = useMemo(() => detectTransportMode(initialToken), [initialToken]);

  const [manualToken, setManualToken] = useState(initialToken ?? "");
  const [authToken, setAuthToken] = useState(initialToken ?? "");
  const [hostLocale, setHostLocale] = useState<string | undefined>(undefined);
  const [activeView, renderView] = useState<SubmuxViewId>(initialPanel);
  const panel = useRef(activeView);
  const chosenByUser = useRef(false);
  const connected = useRef(false);
  const [catalogSeen, setCatalogSeen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<DaemonSnapshot | null>(null);
  const [backends, setBackends] = useState<Record<string, BackendProbeResult>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const transportRef = useRef<TransportAdapter | null>(null);
  const snapshotSeqRef = useRef(0);
  const pendingSnapshot = useRef<number | null>(null);
  const liveDirty = useRef(false);
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());

  const resolvedLocale = useMemo(
    () => resolveUiLocale(snapshot?.config.ui?.locale, hostLocale),
    [snapshot?.config.ui?.locale, hostLocale]
  );
  const t = useMemo(() => getUiMessages(resolvedLocale), [resolvedLocale]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = resolvedLocale;
    }
  }, [resolvedLocale]);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((current) => (current === msg ? null : current));
    }, 2_600);
  }, []);

  const refreshSnapshot = useCallback(async () => {
    const transport = transportRef.current;
    if (!transport) return;
    const reqSeq = ++snapshotSeqRef.current;
    pendingSnapshot.current = reqSeq;
    const requested = panel.current;
    try {
      const next = await transport.getSnapshot(requested);
      // Discard out-of-order / stale snapshot responses superseded by a newer save or poll.
      if (reqSeq !== snapshotSeqRef.current) return;
      setSnapshot(next);
      if (requested === "agents" || next.backends) setCatalogSeen(true);
      if (next.backends && Object.keys(next.backends).length > 0) {
        setBackends((prev) => ({ ...prev, ...next.backends }));
      }
      setError(null);
    } catch (err) {
      if (reqSeq !== snapshotSeqRef.current) return;
      if (requested === "agents") setCatalogSeen(true);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (pendingSnapshot.current === reqSeq) {
        pendingSnapshot.current = null;
        if (liveDirty.current && transportRef.current === transport) {
          liveDirty.current = false;
          void refreshSnapshot();
        }
      }
      if (reqSeq === snapshotSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const setActiveView = useCallback((view: SubmuxViewId, fromHost = false) => {
    if (fromHost && chosenByUser.current) return;
    if (!fromHost) chosenByUser.current = true;
    if (panel.current === view) return;
    panel.current = view;
    renderView(view);
    // A pending snapshot already has the queue and config. Coalesce requests
    // for a new panel's optional data instead of cancelling the first paint.
    if (!connected.current || view === "queue" || view === "performance") return;
    if (pendingSnapshot.current !== null) liveDirty.current = true;
    else void refreshSnapshot();
  }, [refreshSnapshot]);

  useEffect(() => {
    if (mode === "http-daemon" && !authToken) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    const transport: TransportAdapter =
      mode === "mcp-app"
        ? new McpAppTransport()
        : new HttpDaemonTransport({ token: authToken });

    transportRef.current = transport;
    setLoading(true);

    const unsubs: Array<() => void> = [];

    if (transport.onInitialOpen) {
      let first = true;
      unsubs.push(
        transport.onInitialOpen((ctx) => {
          if (cancelled) return;
          if (!first) chosenByUser.current = false;
          first = false;
          if (ctx.view) setActiveView(ctx.view, true);
          if (ctx.runId) setSelectedRunId(ctx.runId);
          if (ctx.snapshot) {
            setSnapshot(ctx.snapshot);
            setLoading(false);
          }
        })
      );
    }

    if (transport.onLiveUpdate) {
      unsubs.push(
        transport.onLiveUpdate(() => {
          if (!cancelled) {
            if (pendingSnapshot.current !== null) liveDirty.current = true;
            else void refreshSnapshot();
          }
        })
      );
    }

    if (transport.onHostLocaleChange) {
      unsubs.push(
        transport.onHostLocaleChange((locale) => {
          if (!cancelled) {
            setHostLocale(locale);
          }
        })
      );
    }

    let connecting = true;
    const bootstrap = async (): Promise<void> => {
      try {
        await transport.connect();
        if (cancelled) return;
        connected.current = true;
        await refreshSnapshot();
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      } finally {
        connecting = false;
      }
    };

    void bootstrap();

    // Light polling fallback for MCP App mode (where host mediates calls without raw SSE).
    const pollInterval =
      mode === "mcp-app"
        ? setInterval(() => {
            // A slow bridge can take longer than a poll interval. Never
            // invalidate the only response that can make the queue usable.
            if (!cancelled && !connecting && pendingSnapshot.current === null) {
              void refreshSnapshot();
            }
          }, 2_500)
        : undefined;

    return () => {
      cancelled = true;
      connected.current = false;
      snapshotSeqRef.current++;
      pendingSnapshot.current = null;
      liveDirty.current = false;
      if (pollInterval) clearInterval(pollInterval);
      for (const unsub of unsubs) unsub();
      transport.disconnect();
      if (transportRef.current === transport) {
        transportRef.current = null;
      }
    };
  }, [mode, authToken, refreshSnapshot, setActiveView]);

  // Only an open directory needs the fast part of discovery. Keep ordinary
  // queue polling unchanged and never overlap a slow host response.
  useEffect(() => {
    if (mode !== "mcp-app" || activeView !== "agents" || !snapshot?.catalogPending?.length) return;
    const timer = setTimeout(() => {
      if (pendingSnapshot.current === null) void refreshSnapshot();
    }, snapshot.catalogPending.length > 2 ? 450 : 1250);
    return () => clearTimeout(timer);
  }, [activeView, mode, snapshot, refreshSnapshot]);

  // Web receives changes via SSE. An idle, open directory still needs a
  // freshness check when there are no queue events.
  const catalogSeconds = snapshot?.config.ui?.catalogRefreshSeconds ?? 60;
  useEffect(() => {
    if (mode !== "http-daemon" || activeView !== "agents") return;
    const timer = setInterval(() => {
      if (!document.hidden && pendingSnapshot.current === null) void refreshSnapshot();
    }, catalogSeconds * 1000);
    return () => clearInterval(timer);
  }, [mode, activeView, catalogSeconds, refreshSnapshot]);

  const handleSaveConfig = useCallback(
    async (nextConfig: SubmuxConfig): Promise<boolean> => {
      const transport = transportRef.current;
      if (!transport) return false;
      const revision = snapshot?.configRevision;
      if (revision === "partial") {
        setSaveError(t.app.partialConfig);
        return false;
      }

      const task = saveChainRef.current.then(async (): Promise<boolean> => {
        // Invalidate any in-flight poll snapshot started prior to this save.
        snapshotSeqRef.current++;
        setSaving(true);
        setNotice(null);
        setSaveError(null);
        setError(null);
        try {
          const saved = await transport.saveConfig(nextConfig, revision);
          snapshotSeqRef.current++;
          setSnapshot((prev) => (prev ? { ...prev, config: saved } : prev));
          const nextMessages = getUiMessages(resolveUiLocale(saved.ui?.locale, hostLocale));
          showNotice(nextMessages.app.noticeSaved);
          await refreshSnapshot();
          return true;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (message.includes("[CONFIG_CONFLICT]")) {
            await refreshSnapshot();
            setSaveError(t.app.configConflict);
          } else {
            setSaveError(message);
          }
          return false;
        } finally {
          setSaving(false);
        }
      });

      saveChainRef.current = task.catch(() => false);
      return task;
    },
    [hostLocale, refreshSnapshot, showNotice, snapshot?.configRevision, t.app]
  );

  const handleProbeBackends = useCallback(
    async (force: boolean, backend?: string) => {
      const transport = transportRef.current;
      if (!transport) return;
      setError(null);
      try {
        if (!force && !backend) {
          const pending = await transport.refreshCatalog();
          await refreshSnapshot();
          showNotice(t.agents.refreshNotice(pending.length));
          return;
        }
        const probed = await transport.probeBackends(force, backend);
        setBackends(prev => ({ ...prev, ...probed }));
        await refreshSnapshot();
        showNotice(t.app.noticeProbeUpdated);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshSnapshot, showNotice, t.app.noticeProbeUpdated, t.agents.refreshNotice]
  );

  const handleCancelRun = useCallback(
    async (runId: string) => {
      const transport = transportRef.current;
      if (!transport) return;
      setError(null);
      try {
        await transport.cancelRun(runId);
        showNotice(t.app.noticeStopped(runId));
        await refreshSnapshot();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshSnapshot, showNotice, t.app]
  );

  const handleClearFinished = useCallback(async () => {
    const transport = transportRef.current;
    if (!transport) return;
    setError(null);
    try {
      const res = await transport.clearFinished();
      showNotice(t.app.noticeCleared(res.removedRunIds.length));
      await refreshSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [refreshSnapshot, showNotice, t.app]);

  const handleFetchRunDetail = useCallback(
    async (runId: string) => {
      const transport = transportRef.current;
      if (!transport) {
        throw new Error(t.app.transportDisconnected);
      }
      return transport.getRunDetail(runId);
    },
    [t.app.transportDisconnected]
  );

  const handleOpenWebUi = useCallback(async () => {
    const transport = transportRef.current;
    if (!transport?.openWebUi) return;
    setError(null);
    try {
      const res = await transport.openWebUi();
      showNotice(res.opened ? t.app.noticeWebOpened : t.app.noticeWebFallback);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [showNotice, t.app.noticeWebFallback, t.app.noticeWebOpened]);

  const handleSubmitFeedback = useCallback(
    async (runId: string, req: SubmitFeedbackRequest) => {
      const transport = transportRef.current;
      if (!transport) return;
      setError(null);
      try {
        const res = await transport.submitFeedback(runId, req);
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                runs: prev.runs.map((r) => (r.runId === runId ? res.run : r)),
                telemetry: res.telemetry
              }
            : prev
        );
        showNotice(t.app.noticeFeedbackSaved);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [showNotice, t.app.noticeFeedbackSaved]
  );

  const handleResetTelemetry = useCallback(async () => {
    const transport = transportRef.current;
    if (!transport) return;
    setError(null);
    try {
      const res = await transport.resetTelemetry();
      setSnapshot((prev) => (prev ? { ...prev, telemetry: res.telemetry } : prev));
      showNotice(t.app.noticeTelemetryReset(res.clearedEntries));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [showNotice, t.app]);

  const handleSyncBenchmarks = useCallback(
    async (req?: SyncBenchmarksRequest) => {
      const transport = transportRef.current;
      if (!transport) return;
      setError(null);
      try {
        const res = await transport.syncBenchmarks(req);
        setSnapshot((prev) => (prev ? { ...prev, capabilities: res.capabilities } : prev));
        showNotice(t.app.noticeBenchmarksSynced(res.syncedCount, res.syncSourceLabel ?? res.syncSource));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [showNotice, t.app]
  );

  const handlePreviewRouting = useCallback(
    async (req: PreviewRoutingRequest): Promise<RoutingPreviewResult | null> => {
      const transport = transportRef.current;
      if (!transport) {
        setError(t.app.transportDisconnected);
        return null;
      }
      setError(null);
      try {
        const res = await transport.previewRouting(req);
        return res.preview;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [t.app.transportDisconnected]
  );

  const handleReplayRouting = useCallback(
    async (req?: ReplayRoutingRequest): Promise<RoutingReplayReport | null> => {
      const transport = transportRef.current;
      if (!transport) {
        setError(t.app.transportDisconnected);
        return null;
      }
      setError(null);
      try {
        const res = await transport.replayRouting(req);
        return res.report;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [t.app.transportDisconnected]
  );

  if (mode === "http-daemon" && !authToken) {
    return (
      <main className="smx-shell" style={{ maxWidth: "460px", justifyContent: "center" }}>
        <section className="smx-panel" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          <div className="smx-brand">
            <span className="smx-brand-icon" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <path d="M2 4h12M2 8h8M2 12h12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </span>
            <h1>{t.app.authTitle}</h1>
          </div>
          <p className="smx-muted" style={{ margin: 0 }}>
            {t.app.authDescPart1}
            <code className="smx-mono">submux ui</code>
            {t.app.authDescPart2}
            <code className="smx-mono">~/.submux/daemon.lock</code>
            {t.app.authDescPart3}
          </p>
          <label className="smx-label">
            {t.app.authTokenLabel}
            <input
              id="input-daemon-token"
              type="password"
              className="smx-input smx-mono"
              value={manualToken}
              placeholder={t.app.authTokenPlaceholder}
              onChange={(e) => setManualToken(e.target.value)}
            />
          </label>
          <button
            type="button"
            id="btn-connect-daemon"
            className="smx-btn smx-btn-primary"
            disabled={!manualToken.trim()}
            onClick={() => setAuthToken(manualToken.trim())}
          >
            {t.app.authConnectButton}
          </button>
        </section>
      </main>
    );
  }

  const loadingAgents = activeView === "agents" && !catalogSeen && !error;
  const activeCount = snapshot
    ? snapshot.concurrency.running + snapshot.concurrency.queued
    : 0;

  return (
    <main className="smx-shell">
      <header className="smx-header">
        <div className="smx-brand">
          <span className="smx-brand-icon" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M2 3.5h5.5L10 8l-2.5 4.5H2M10 8h4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <h1>submux</h1>
          <span className="smx-badge">
            <span className="smx-dot" style={{ color: "var(--smx-success)" }} />
            {mode === "mcp-app" ? t.app.modeMcpApp : t.app.modeLocalhost}
          </span>
        </div>

        <div className="smx-header-actions">
          {snapshot && (
            <>
              {mode === "mcp-app" && (
                <button
                  type="button"
                  id="btn-open-web-ui"
                  className="smx-btn"
                  title={t.app.openWebTitle}
                  onClick={() => void handleOpenWebUi()}
                >
                  {t.app.openWebButton}
                </button>
              )}
              <button
                type="button"
                id="btn-toggle-locale"
                className="smx-btn smx-btn-ghost"
                title={t.app.switchLangTitle}
                disabled={saving}
                onClick={() =>
                  void handleSaveConfig({
                    ...snapshot.config,
                    ui: {
                      ...snapshot.config.ui,
                      locale: resolvedLocale === "zh-CN" ? "en" : "zh-CN"
                    }
                  })
                }
              >
                {t.app.switchLangLabel}
              </button>
              <label className="smx-switch" title={t.app.globalSwitchTitle}>
                <input
                  id="toggle-global-enabled"
                  type="checkbox"
                  disabled={saving}
                  checked={snapshot.config.enabled}
                  onChange={(e) =>
                    void handleSaveConfig({
                      ...snapshot.config,
                      enabled: e.target.checked
                    })
                  }
                />
                <span className="smx-switch-track" />
                <span>{snapshot.config.enabled ? t.app.enabled : t.app.paused}</span>
              </label>
            </>
          )}
        </div>
      </header>

      <nav className="smx-tabs" role="tablist" aria-label={t.app.tabsAriaLabel}>
        <button
          type="button"
          role="tab"
          id="tab-queue"
          className="smx-tab"
          aria-selected={activeView === "queue"}
          onClick={() => setActiveView("queue")}
        >
          {t.app.tabQueue}
          {activeCount > 0 && <span className="smx-tab-count">{activeCount}</span>}
        </button>
        <button
          type="button"
          role="tab"
          id="tab-profiles"
          className="smx-tab"
          aria-selected={activeView === "profiles"}
          onClick={() => setActiveView("profiles")}
        >
          {t.app.tabProfiles}
        </button>
        <button
          type="button"
          role="tab"
          id="tab-agents"
          className="smx-tab"
          aria-selected={activeView === "agents"}
          onClick={() => setActiveView("agents")}
        >
          {t.app.tabAgents}
        </button>
        <button type="button" role="tab" id="tab-performance" className="smx-tab"
          aria-selected={activeView === "performance"} onClick={() => setActiveView("performance")}>
          {t.performance.title}
        </button>
        <button
          type="button"
          role="tab"
          id="tab-settings"
          className="smx-tab"
          aria-selected={activeView === "settings"}
          onClick={() => setActiveView("settings")}
        >
          {t.app.tabSettings}
        </button>
      </nav>

      {(saveError || error) && (
        <div className="smx-banner smx-banner-error" role="alert">
          <span>{saveError ?? error}</span>
          <button
            type="button"
            className="smx-btn smx-btn-ghost"
            onClick={() => saveError ? setSaveError(null) : setError(null)}
          >
            {t.app.dismiss}
          </button>
        </div>
      )}

      {notice && (
        <div className="smx-toast" role="status" aria-live="polite">
          <span className="smx-toast-check" aria-hidden="true">✓</span>
          <span>{notice}</span>
        </div>
      )}

      {(loading && !snapshot) || loadingAgents ? (
        <LoadingPanel label={activeView === "agents" ? t.agents.loading : t.app.connecting} />
      ) : snapshot ? (
        <>
          {snapshot.catalogRefresh === "failed" && (activeView === "agents" || activeView === "profiles") && (
            <div className="smx-panel smx-muted" role="alert">
              {t.app.catalogFailed}
            </div>
          )}
          {activeView === "queue" && (
            <QueueView
              snapshot={snapshot}
              messages={t}
              initialSelectedRunId={selectedRunId}
              onRefresh={refreshSnapshot}
              onCancelRun={handleCancelRun}
              onClearFinished={handleClearFinished}
              onFetchRunDetail={handleFetchRunDetail}
              onSubmitFeedback={handleSubmitFeedback}
            />
          )}
          {activeView === "profiles" && (
            <ProfilesView
              config={snapshot.config}
              backends={backends}
              capabilities={snapshot.capabilities}
              telemetry={snapshot.telemetry}
              decisionTools={snapshot.decisionTools ?? []}
              messages={t}
              saving={saving}
              onSaveConfig={handleSaveConfig}
              onPreviewRouting={handlePreviewRouting}
              onReplayRouting={handleReplayRouting}
              onSyncBenchmarks={handleSyncBenchmarks}
              onRefreshSnapshot={refreshSnapshot}
            />
          )}
          {activeView === "agents" && (
            <AgentsView
              pending={snapshot.catalogPending}
              config={snapshot.config}
              backends={backends}
              telemetry={snapshot.telemetry}
              capabilities={snapshot.capabilities}
              messages={t}
              saving={saving}
              onProbeBackends={handleProbeBackends}
              onSaveConfig={handleSaveConfig}
            />
          )}
          {activeView === "performance" && transportRef.current && (
            <PerformanceView transport={transportRef.current} snapshot={snapshot} messages={t}
              onSettings={() => setActiveView("settings")} />
          )}
          {activeView === "settings" && (
            <SettingsView
              backends={backends}
              config={snapshot.config}
              telemetry={snapshot.telemetry}
              messages={t}
              mode={mode}
              saving={saving}
              onSaveConfig={handleSaveConfig}
              onResetTelemetry={handleResetTelemetry}
              onOpenWebUi={mode === "mcp-app" ? handleOpenWebUi : undefined}
            />
          )}
        </>
      ) : (
        <div className="smx-panel">
          <p className="smx-muted" style={{ marginTop: 0 }}>
            {t.app.snapshotFailedBeforeCode}
            <code className="smx-mono">submuxd</code>
            {t.app.snapshotFailedAfterCode}
          </p>
          <button type="button" className="smx-btn" onClick={() => void refreshSnapshot()}>
            {t.app.retry}
          </button>
        </div>
      )}
    </main>
  );
}
