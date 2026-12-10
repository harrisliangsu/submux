import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BackendProbeResult,
  DaemonSnapshot,
  SubmuxConfig
} from "../../src/shared/types.js";
import {
  detectTransportMode,
  extractHashToken,
  type SubmuxViewId,
  type TransportAdapter
} from "./transport/index.js";
import { HttpDaemonTransport } from "./transport/http-daemon.js";
import { McpAppTransport } from "./transport/mcp-app.js";
import { ProfilesView } from "./views/ProfilesView.js";
import { QueueView } from "./views/QueueView.js";
import { SettingsView } from "./views/SettingsView.js";

export function App() {
  const initialToken = useMemo(() => extractHashToken(), []);
  const mode = useMemo(() => detectTransportMode(initialToken), [initialToken]);

  const [manualToken, setManualToken] = useState(initialToken ?? "");
  const [authToken, setAuthToken] = useState(initialToken ?? "");
  const [activeView, setActiveView] = useState<SubmuxViewId>("queue");
  const [selectedRunId, setSelectedRunId] = useState<string | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<DaemonSnapshot | null>(null);
  const [backends, setBackends] = useState<Record<string, BackendProbeResult>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const transportRef = useRef<TransportAdapter | null>(null);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((current) => (current === msg ? null : current));
    }, 2_600);
  }, []);

  const refreshSnapshot = useCallback(async () => {
    const transport = transportRef.current;
    if (!transport) return;
    try {
      const next = await transport.getSnapshot();
      setSnapshot(next);
      if (next.backends && Object.keys(next.backends).length > 0) {
        setBackends((prev) => ({ ...prev, ...next.backends }));
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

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
      unsubs.push(
        transport.onInitialOpen((ctx) => {
          if (cancelled) return;
          if (ctx.view) setActiveView(ctx.view);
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
            void refreshSnapshot();
          }
        })
      );
    }

    const bootstrap = async (): Promise<void> => {
      try {
        await transport.connect();
        if (cancelled) return;
        await refreshSnapshot();
        const probed = await transport.probeBackends(false).catch(() => ({}));
        if (!cancelled && Object.keys(probed).length > 0) {
          setBackends(probed);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    };

    void bootstrap();

    // Light polling fallback for MCP App mode (where host mediates calls without raw SSE).
    const pollInterval =
      mode === "mcp-app"
        ? setInterval(() => {
            if (!cancelled) {
              void refreshSnapshot();
            }
          }, 2_500)
        : undefined;

    return () => {
      cancelled = true;
      if (pollInterval) clearInterval(pollInterval);
      for (const unsub of unsubs) unsub();
      transport.disconnect();
      if (transportRef.current === transport) {
        transportRef.current = null;
      }
    };
  }, [mode, authToken, refreshSnapshot]);

  const handleSaveConfig = useCallback(
    async (nextConfig: SubmuxConfig) => {
      const transport = transportRef.current;
      if (!transport) return;
      setSaving(true);
      setError(null);
      try {
        const saved = await transport.saveConfig(nextConfig);
        setSnapshot((prev) => (prev ? { ...prev, config: saved } : prev));
        showNotice("Configuration saved");
        await refreshSnapshot();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    },
    [refreshSnapshot, showNotice]
  );

  const handleProbeBackends = useCallback(
    async (force: boolean) => {
      const transport = transportRef.current;
      if (!transport) return;
      setError(null);
      try {
        const probed = await transport.probeBackends(force);
        setBackends(probed);
        showNotice("Backend probe updated");
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [showNotice]
  );

  const handleCancelRun = useCallback(
    async (runId: string) => {
      const transport = transportRef.current;
      if (!transport) return;
      setError(null);
      try {
        await transport.cancelRun(runId);
        showNotice(`Stopped ${runId}`);
        await refreshSnapshot();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshSnapshot, showNotice]
  );

  const handleClearFinished = useCallback(async () => {
    const transport = transportRef.current;
    if (!transport) return;
    setError(null);
    try {
      const res = await transport.clearFinished();
      showNotice(`Cleared ${res.removedRunIds.length} finished run(s)`);
      await refreshSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [refreshSnapshot, showNotice]);

  const handleFetchRunDetail = useCallback(async (runId: string) => {
    const transport = transportRef.current;
    if (!transport) {
      throw new Error("Transport not connected.");
    }
    return transport.getRunDetail(runId);
  }, []);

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
            <h1>Submux Local Console</h1>
          </div>
          <p className="smx-muted" style={{ margin: 0 }}>
            Open via <code className="smx-mono">submux ui</code> to authenticate automatically, or paste the Bearer token from{" "}
            <code className="smx-mono">~/.submux/daemon.lock</code>.
          </p>
          <label className="smx-label">
            Daemon Bearer Token
            <input
              id="input-daemon-token"
              type="password"
              className="smx-input smx-mono"
              value={manualToken}
              placeholder="64-character hex token"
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
            Connect to Local Daemon
          </button>
        </section>
      </main>
    );
  }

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
            {mode === "mcp-app" ? "MCP App" : "Localhost UI"}
          </span>
        </div>

        <div className="smx-header-actions">
          {snapshot && (
            <label className="smx-switch" title="Global submux enable switch">
              <input
                id="toggle-global-enabled"
                type="checkbox"
                checked={snapshot.config.enabled}
                onChange={(e) =>
                  void handleSaveConfig({
                    ...snapshot.config,
                    enabled: e.target.checked
                  })
                }
              />
              <span className="smx-switch-track" />
              <span>{snapshot.config.enabled ? "Enabled" : "Paused"}</span>
            </label>
          )}
        </div>
      </header>

      <nav className="smx-tabs" role="tablist" aria-label="Submux views">
        <button
          type="button"
          role="tab"
          id="tab-queue"
          className="smx-tab"
          aria-selected={activeView === "queue"}
          onClick={() => setActiveView("queue")}
        >
          Queue &amp; Runs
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
          Profiles &amp; Routing
        </button>
        <button
          type="button"
          role="tab"
          id="tab-settings"
          className="smx-tab"
          aria-selected={activeView === "settings"}
          onClick={() => setActiveView("settings")}
        >
          Settings &amp; Backends
        </button>
      </nav>

      {error && (
        <div className="smx-banner smx-banner-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="smx-btn smx-btn-ghost"
            onClick={() => setError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {notice && (
        <div className="smx-banner smx-banner-ok" role="status">
          <span>{notice}</span>
        </div>
      )}

      {loading && !snapshot ? (
        <div className="smx-panel smx-muted">Connecting to submux daemon...</div>
      ) : snapshot ? (
        <>
          {activeView === "queue" && (
            <QueueView
              snapshot={snapshot}
              initialSelectedRunId={selectedRunId}
              onRefresh={refreshSnapshot}
              onCancelRun={handleCancelRun}
              onClearFinished={handleClearFinished}
              onFetchRunDetail={handleFetchRunDetail}
            />
          )}
          {activeView === "profiles" && (
            <ProfilesView
              config={snapshot.config}
              backends={backends}
              saving={saving}
              onSaveConfig={handleSaveConfig}
            />
          )}
          {activeView === "settings" && (
            <SettingsView
              config={snapshot.config}
              backends={backends}
              saving={saving}
              onSaveConfig={handleSaveConfig}
              onProbeBackends={handleProbeBackends}
            />
          )}
        </>
      ) : (
        <div className="smx-panel">
          <p className="smx-muted" style={{ marginTop: 0 }}>
            Unable to load daemon snapshot. Ensure <code className="smx-mono">submuxd</code> is running.
          </p>
          <button type="button" className="smx-btn" onClick={() => void refreshSnapshot()}>
            Retry
          </button>
        </div>
      )}
    </main>
  );
}
