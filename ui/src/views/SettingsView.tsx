import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_SUPERVISION_CONFIG,
  DEFAULT_EVOLUTION_CONFIG,
  KNOWN_BACKENDS,
  DEFAULT_PRUNE_INFERIOR_EFFORTS,
  DEFAULT_TOP_MODELS_PER_PROVIDER
} from "../../../src/shared/schema.js";
import type {
  BackendProbeResult,
  PermissionLevel,
  SubmuxConfig,
  TelemetrySummary,
  UiLocale
} from "../../../src/shared/types.js";
import type { UiMessages } from "../i18n.js";
import type { TransportMode } from "../transport/index.js";

export interface SettingsViewProps {
  config: SubmuxConfig;
  backends?: Record<string, BackendProbeResult>;
  telemetry?: TelemetrySummary;
  messages: UiMessages;
  mode: TransportMode;
  saving: boolean;
  onSaveConfig: (next: SubmuxConfig) => Promise<boolean>;
  onResetTelemetry: () => Promise<void>;
  onOpenWebUi?: () => Promise<void>;
}

const PERMISSION_OPTIONS: PermissionLevel[] = [
  "read-only",
  "workspace-write",
  "workspace-exec",
  "full-access"
];

const LOCALE_OPTIONS: UiLocale[] = ["zh-CN", "en", "auto"];

export function SettingsView({
  config,
  backends,
  telemetry,
  messages,
  mode,
  saving,
  onSaveConfig,
  onResetTelemetry,
  onOpenWebUi
}: SettingsViewProps) {
  const [resetting, setResetting] = useState(false);
  const [selectedHostId, setSelectedHostId] = useState("antigravity");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const s = messages.settings;
  const pm = messages.profiles;
  const currentLocale: UiLocale = config.ui?.locale ?? "zh-CN";
  const supervision = config.supervision ?? DEFAULT_SUPERVISION_CONFIG;
  const evolution = config.evolution ?? DEFAULT_EVOLUTION_CONFIG;
  const perf = messages.performance;
  const catalogSeconds = config.ui?.catalogRefreshSeconds ?? 60;
  const changeEvolution = (patch: Partial<typeof evolution>) =>
    onSaveConfig({ ...config, evolution: { ...evolution, ...patch } });
  const updateSupervision = (patch: Partial<typeof supervision>) =>
    onSaveConfig({ ...config, supervision: { ...supervision, ...patch } });
  const intervals = Array.from(new Set([0, 5000, 15000, 30000, 60000, 120000, supervision.watchIntervalMs])).sort((a, b) => a - b);
  const methods = (["native", "interrupt_resume"] as const).map(method => ({
    method,
    agents: KNOWN_BACKENDS.filter(({ id }) => backends?.[id]?.available && backends[id].steeringMethod === method)
  }));
  const recordedRuns = telemetry?.totalRuns ?? 0;
  const poolCustomCount =
    (config.routing.topModelsPerProvider !== DEFAULT_TOP_MODELS_PER_PROVIDER ? 1 : 0) +
    (config.routing.pruneInferiorEfforts !== DEFAULT_PRUNE_INFERIOR_EFFORTS ? 1 : 0) +
    config.routing.disabledBackends.length +
    Object.keys(config.routing.modelOverrides).length;

  const handleResetPoolDefaults = async (): Promise<void> => {
    await onSaveConfig({
      ...config,
      routing: {
        ...config.routing,
        topModelsPerProvider: DEFAULT_TOP_MODELS_PER_PROVIDER,
        pruneInferiorEfforts: DEFAULT_PRUNE_INFERIOR_EFFORTS,
        disabledBackends: [],
        modelOverrides: {}
      }
    });
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const selectedHost =
    s.hostItems.find((item) => item.id === selectedHostId) ?? s.hostItems[0]!;

  const handleCopyText = async (key: string, text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedKey(null);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // Clipboard may be unavailable inside restricted iframes; ignore safely.
    }
  };

  const handleReset = async (): Promise<void> => {
    setResetting(true);
    try {
      await onResetTelemetry();
    } finally {
      setResetting(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <section className="smx-panel" id="panel-settings-scheduling">
        <div className="smx-section-head">
          <h2 className="smx-section-title">{s.schedulingTitle}</h2>
          {saving && <span className="smx-badge smx-badge-info">{s.saving}</span>}
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.maxConcurrentTitle}</strong>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <input
              id="input-max-concurrent"
              type="number"
              min={1}
              max={32}
              className="smx-input smx-mono"
              style={{ width: "74px" }}
              value={config.concurrency.maxConcurrent}
              onChange={(e) => {
                const parsed = Math.max(1, Math.min(32, Number.parseInt(e.target.value, 10) || 1));
                void onSaveConfig({
                  ...config,
                  concurrency: {
                    ...config.concurrency,
                    maxConcurrent: parsed
                  }
                });
              }}
            />
          </div>
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.serializeWritesTitle}</strong>
            <span className="smx-muted">{s.serializeWritesDesc}</span>
          </div>
          <label className="smx-switch">
            <input
              id="toggle-serialize-writes"
              type="checkbox"
              checked={config.concurrency.serializeSameWorkspaceWrites}
              onChange={(e) =>
                void onSaveConfig({
                  ...config,
                  concurrency: {
                    ...config.concurrency,
                    serializeSameWorkspaceWrites: e.target.checked
                  }
                })
              }
            />
            <span className="smx-switch-track" />
          </label>
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.permissionCeilingTitle}</strong>
            <span className="smx-muted">{s.permissionCeilingDesc}</span>
          </div>
          <select
            id="select-permission-ceiling"
            className="smx-select"
            style={{ width: "215px", maxWidth: "100%" }}
            value={config.defaults.permissionCeiling}
            onChange={(e) =>
              void onSaveConfig({
                ...config,
                defaults: {
                  ...config.defaults,
                  permissionCeiling: e.target.value as PermissionLevel
                }
              })
            }
          >
            {PERMISSION_OPTIONS.map((perm) => (
              <option key={perm} value={perm}>
                {messages.permissions[perm]}
              </option>
            ))}
          </select>
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.callerOverrideTitle}</strong>
          </div>
          <label className="smx-switch">
            <input
              id="toggle-caller-override"
              type="checkbox"
              checked={config.defaults.allowCallerOverride}
              onChange={(e) =>
                void onSaveConfig({
                  ...config,
                  defaults: {
                    ...config.defaults,
                    allowCallerOverride: e.target.checked
                  }
                })
              }
            />
            <span className="smx-switch-track" />
          </label>
        </div>
      </section>

      <section className="smx-panel" id="panel-settings-evolution">
        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{perf.evolution}</strong>
            <span className="smx-muted">{perf.about}</span>
          </div>
          <label className="smx-switch">
            <input type="checkbox" id="toggle-evolution" aria-label={perf.evolution}
              disabled={saving} checked={evolution.enabled}
              onChange={e => void changeEvolution({ enabled: e.target.checked })} />
            <span className="smx-switch-track" />
          </label>
        </div>
        {evolution.enabled && <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{perf.crossTask}</strong>
            <span className="smx-muted">{perf.crossTaskHelp}</span>
          </div>
          <label className="smx-switch">
            <input type="checkbox" id="toggle-cross-task" aria-label={perf.crossTask}
              disabled={saving} checked={evolution.crossTask !== false}
              onChange={e => void changeEvolution({ crossTask: e.target.checked })} />
            <span className="smx-switch-track" />
          </label>
        </div>}
        {evolution.enabled && <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{perf.planFeedback}</strong>
            <span className="smx-muted">{perf.planHelp}</span>
          </div>
          <label className="smx-switch">
            <input type="checkbox" id="toggle-plan-feedback" aria-label={perf.planFeedback}
              disabled={saving} checked={evolution.planFeedback !== false}
              onChange={e => void changeEvolution({ planFeedback:e.target.checked })} />
            <span className="smx-switch-track" />
          </label>
        </div>}
        {evolution.enabled && (["intervalSeconds", "minBatches"] as const).map(key => {
          const label = key === "intervalSeconds" ? perf.interval : perf.minimum;
          const options = key === "intervalSeconds" ? [10, 60, 300, 900, 3600, 21600, 43200, 86400, 259200, 604800] : [2, 3, 5, 10, 20];
          return <label key={key} className="smx-setting-row">
            <strong>{label}</strong>
            <select className="smx-select" id={"evolution-" + key} value={evolution[key]} disabled={saving}
              onChange={e => void changeEvolution({ [key]: Number(e.target.value) })}>
              {[...new Set([...options, evolution[key]])].sort((a,b) => a-b).map(n => (
                <option key={n} value={n}>{key === "intervalSeconds" ? perf.durationLabel(n) : n}</option>
              ))}
            </select>
          </label>;
        })}
      </section>

      <section className="smx-panel" id="panel-settings-supervision">
        <div className="smx-section-head">
          <h2 className="smx-section-title">{s.supervisionTitle}</h2>
        </div>
        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.steeringTitle}</strong>
            <span className="smx-muted">{s.steeringDesc}</span>
          </div>
          <select id="select-steering" className="smx-select" aria-label={s.steeringTitle}
            value={supervision.steering} disabled={saving}
            onChange={e => void updateSupervision({ steering: e.target.value as typeof supervision.steering })}>
            {Object.entries(s.steeringModes).map(([mode, label]) => <option value={mode} key={mode}>{label}</option>)}
          </select>
        </div>
        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.allowInterruptTitle}</strong>
            <span className="smx-muted">{s.allowInterruptDesc}</span>
          </div>
          <label className="smx-switch">
            <input type="checkbox" id="toggle-interrupt-resume" aria-label={s.allowInterruptTitle}
              disabled={saving || supervision.steering === "off"} checked={supervision.allowInterruptResume}
              onChange={e => void updateSupervision({ allowInterruptResume: e.target.checked })} />
            <span className="smx-switch-track" />
          </label>
        </div>
        {methods.map(({ method, agents }) => agents.length > 0 && (
          <div key={method} className="smx-agent-methods">
            <span className="smx-muted">{method === "native" ? s.nativeTitle : s.resumeTitle}</span>
            <div>
              {agents.map(({ id, name }) => <span className="smx-badge" key={id}>{name}</span>)}
              {(supervision.steering === "off" || (method === "interrupt_resume" && !supervision.allowInterruptResume)) &&
                <span className="smx-muted">({s.steeringModes.off})</span>}
            </div>
          </div>
        ))}
        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.intervalTitle}</strong>
            <span className="smx-muted">{s.intervalDesc}</span>
          </div>
          <select id="select-watch-interval" className="smx-select" aria-label={s.intervalTitle}
            value={supervision.watchIntervalMs} disabled={saving}
            onChange={e => void updateSupervision({ watchIntervalMs: Number(e.target.value) })}>
            {intervals.map(ms => <option key={ms} value={ms}>{ms === 0 ? s.manual : s.seconds(ms / 1000)}</option>)}
          </select>
        </div>
        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.excerptTitle}</strong>
            <span className="smx-muted">{s.excerptDesc}</span>
          </div>
          <label className="smx-switch">
            <input type="checkbox" id="toggle-worker-text" aria-label={s.excerptTitle}
              disabled={saving} checked={supervision.includeWorkerText}
              onChange={e => void updateSupervision({ includeWorkerText: e.target.checked })} />
            <span className="smx-switch-track" />
          </label>
        </div>
        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.checkSourceTitle}</strong>
            <span className="smx-muted">{s.checkSourceDesc}</span>
          </div>
          <label className="smx-switch">
            <input type="checkbox" id="toggle-source-check" aria-label={s.checkSourceTitle}
              disabled={saving} checked={supervision.checkSourceLines === true}
              onChange={e => void updateSupervision({ checkSourceLines: e.target.checked })} />
            <span className="smx-switch-track" />
          </label>
        </div>
      </section>

      <section className="smx-panel" id="panel-settings-candidate-pool">
        <div className="smx-section-head">
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <h2 className="smx-section-title">{s.poolSettingsTitle}</h2>
            <span className={`smx-badge${poolCustomCount > 0 ? " smx-badge-info" : ""}`}>
              {poolCustomCount > 0
                ? pm.poolResetCustomCount(poolCustomCount)
                : s.poolAtDefaultBadge}
            </span>
          </div>
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.poolTopNTitle}</strong>
            <span className="smx-muted">{s.poolTopNDesc}</span>
          </div>
          <select
            id="select-settings-top-n"
            className="smx-select"
            style={{ width: "215px", maxWidth: "100%" }}
            value={config.routing.topModelsPerProvider}
            disabled={saving}
            onChange={(e) =>
              void onSaveConfig({
                ...config,
                routing: {
                  ...config.routing,
                  topModelsPerProvider: Number.parseInt(e.target.value, 10) || 0
                }
              })
            }
          >
            {pm.poolTopNOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.poolPruneTitle}</strong>
            <span className="smx-muted">{s.poolPruneDesc}</span>
          </div>
          <label className="smx-switch">
            <input
              id="toggle-settings-prune-efforts"
              type="checkbox"
              checked={config.routing.pruneInferiorEfforts}
              disabled={saving}
              onChange={(e) =>
                void onSaveConfig({
                  ...config,
                  routing: {
                    ...config.routing,
                    pruneInferiorEfforts: e.target.checked
                  }
                })
              }
            />
            <span className="smx-switch-track" />
          </label>
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.poolResetTitle}</strong>
            <span className="smx-muted">{s.poolResetDesc(poolCustomCount)}</span>
          </div>
          <button
            type="button"
            id="btn-settings-reset-pool"
            className="smx-btn"
            disabled={saving || poolCustomCount === 0}
            onClick={() => void handleResetPoolDefaults()}
          >
            {s.poolResetButton}
          </button>
        </div>
      </section>

      <section className="smx-panel" id="panel-settings-preferences">
        <label className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{messages.agents.freshness}</strong>
            <span className="smx-muted">{messages.agents.refreshHelp}</span>
          </div>
          <select id="catalog-refresh-seconds" className="smx-select" value={catalogSeconds} disabled={saving}
            onChange={e => void onSaveConfig({ ...config, ui:{...config.ui, catalogRefreshSeconds:Number(e.target.value)} })}>
            {[...new Set([60,120,300,600,1800,3600,catalogSeconds])].sort((a,b) => a-b)
              .map(n => <option key={n} value={n}>{perf.durationLabel(n)}</option>)}
          </select>
        </label>
        <div className="smx-section-head">
          <h2 className="smx-section-title">{s.preferencesTitle}</h2>
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.languageTitle}</strong>
          </div>
          <select
            id="select-ui-locale"
            className="smx-select"
            style={{ width: "215px", maxWidth: "100%" }}
            value={currentLocale}
            onChange={(e) =>
              void onSaveConfig({
                ...config,
                ui: {
                  ...config.ui,
                  locale: e.target.value as UiLocale
                }
              })
            }
          >
            {LOCALE_OPTIONS.map((loc) => (
              <option key={loc} value={loc}>
                {s.languageOptions[loc]}
              </option>
            ))}
          </select>
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.idleExitTitle}</strong>
          </div>
          <select
            id="select-idle-exit"
            className="smx-select"
            style={{ width: "215px", maxWidth: "100%" }}
            value={config.daemon.idleExitMs}
            onChange={(e) =>
              void onSaveConfig({
                ...config,
                daemon: {
                  ...config.daemon,
                  idleExitMs: Number.parseInt(e.target.value, 10)
                }
              })
            }
          >
            {!s.idleExitOptions.some((o) => o.ms === config.daemon.idleExitMs) && (
              <option value={config.daemon.idleExitMs}>
                {s.idleExitCustom(Math.max(1, Math.round(config.daemon.idleExitMs / 1000)))}
              </option>
            )}
            {s.idleExitOptions.map((opt) => (
              <option key={opt.ms} value={opt.ms}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.telemetryTitle}</strong>
            <span className="smx-muted">
              {s.telemetryDescBeforeCode}
              <code className="smx-mono">~/.submux/telemetry.ndjson</code>
              {s.telemetryDescAfterCode(recordedRuns)}
            </span>
          </div>
          <button
            type="button"
            id="btn-reset-telemetry"
            className="smx-btn"
            disabled={recordedRuns === 0 || resetting}
            onClick={() => void handleReset()}
          >
            {resetting ? s.resettingTelemetry : s.resetTelemetry}
          </button>
        </div>
      </section>

      <section className="smx-panel" id="panel-settings-hosts">
        <div className="smx-section-head">
          <h2 className="smx-section-title">{s.hostsTitle}</h2>
        </div>

        <div className="smx-agent-row" style={{ marginBottom: "10px" }}>
          <div className="smx-agent-main">
            <div className="smx-agent-info">
              <div className="smx-agent-title-line">
                <strong>{s.webUiCardTitle}</strong>
                {mode === "http-daemon" && (
                  <span className="smx-badge smx-badge-success">
                    <span className="smx-dot" />
                    {s.webUiAlreadyInBrowser}
                  </span>
                )}
              </div>
            </div>
            {onOpenWebUi && (
              <button
                type="button"
                id="btn-settings-open-web-ui"
                className="smx-btn smx-btn-primary"
                onClick={() => void onOpenWebUi()}
              >
                {s.webUiOpenButton}
              </button>
            )}
          </div>
          <code className="smx-code-block" style={{ padding: "6px 8px" }}>
            submux ui
          </code>
        </div>

        <div className="smx-agent-row" id="host-integration-picker">
          <div className="smx-agent-main">
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <strong>{s.hostSelectLabel}</strong>
              <span className="smx-badge">{selectedHost.modeTag}</span>
            </div>
            <select
              id="select-host-integration"
              className="smx-select"
              style={{ width: "260px", maxWidth: "100%" }}
              value={selectedHost.id}
              onChange={(e) => {
                setSelectedHostId(e.target.value);
                setCopiedKey(null);
              }}
            >
              {s.hostItems.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.host}
                </option>
              ))}
            </select>
          </div>

          {selectedHost.cmd && (
            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                <span className="smx-muted" style={{ fontSize: "11.5px" }}>
                  {s.hostCliCommandLabel}
                </span>
                <button
                  type="button"
                  className="smx-btn smx-btn-ghost"
                  style={{ padding: "2px 7px", fontSize: "11px" }}
                  onClick={() => void handleCopyText("cmd", selectedHost.cmd!)}
                >
                  {copiedKey === "cmd" ? `✓ ${s.copiedButton}` : s.copyButton}
                </button>
              </div>
              <code className="smx-code-block" style={{ padding: "6px 8px" }}>
                {selectedHost.cmd}
              </code>
            </div>
          )}

          {selectedHost.snippet ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                <span className="smx-muted" style={{ fontSize: "11.5px" }}>
                  {s.hostConfigLabel(selectedHost.configPath)}
                </span>
                <button
                  type="button"
                  className="smx-btn smx-btn-ghost"
                  style={{ padding: "2px 7px", fontSize: "11px" }}
                  onClick={() => void handleCopyText("snippet", selectedHost.snippet!)}
                >
                  {copiedKey === "snippet" ? `✓ ${s.copiedButton}` : s.copyButton}
                </button>
              </div>
              <pre className="smx-code-block" style={{ padding: "7px 9px" }}>
                {selectedHost.snippet}
              </pre>
            </div>
          ) : (
            <span className="smx-muted smx-mono" style={{ fontSize: "11px" }}>
              {selectedHost.configPath}
            </span>
          )}
        </div>
      </section>
    </div>
  );
}
