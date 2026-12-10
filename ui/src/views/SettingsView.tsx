import { useState } from "react";
import type {
  PermissionLevel,
  SubmuxConfig,
  TelemetrySummary,
  UiLocale
} from "../../../src/shared/types.js";
import type { UiMessages } from "../i18n.js";
import type { TransportMode } from "../transport/index.js";

export interface SettingsViewProps {
  config: SubmuxConfig;
  telemetry?: TelemetrySummary;
  messages: UiMessages;
  mode: TransportMode;
  saving: boolean;
  onSaveConfig: (next: SubmuxConfig) => Promise<void>;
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
  telemetry,
  messages,
  mode,
  saving,
  onSaveConfig,
  onResetTelemetry,
  onOpenWebUi
}: SettingsViewProps) {
  const [resetting, setResetting] = useState(false);
  const s = messages.settings;
  const currentLocale: UiLocale = config.ui?.locale ?? "zh-CN";
  const recordedRuns = telemetry?.totalRuns ?? 0;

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
      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">{s.policyTitle}</h2>
            <div className="smx-muted">
              {s.policyDescBeforeCode}
              <code className="smx-mono">~/.submux/config.json</code>
              {s.policyDescAfterCode}
            </div>
          </div>
          {saving && <span className="smx-badge smx-badge-info">{s.saving}</span>}
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.languageTitle}</strong>
            <span className="smx-muted">{s.languageDesc}</span>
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
            <strong>{s.maxConcurrentTitle}</strong>
            <span className="smx-muted">{s.maxConcurrentDesc}</span>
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
                    maxConcurrent: parsed,
                    backendLimits: {
                      ...config.concurrency.backendLimits,
                      codex: Math.max(parsed, config.concurrency.backendLimits.codex ?? parsed)
                    }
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
            <span className="smx-muted">{s.callerOverrideDesc}</span>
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

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>{s.idleExitTitle}</strong>
            <span className="smx-muted">{s.idleExitDesc}</span>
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

      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">{s.hostsTitle}</h2>
            <div className="smx-muted">{s.hostsDesc}</div>
          </div>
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
              <span className="smx-muted">{s.webUiCardDesc}</span>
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
            npx submux ui
          </code>
        </div>

        <div className="smx-grid-hosts">
          {s.hostItems.map((entry) => (
            <div key={entry.host} className="smx-profile-card" style={{ gap: "6px" }}>
              <strong style={{ fontSize: "12px" }}>{entry.host}</strong>
              <code className="smx-code-block" style={{ padding: "6px 8px" }}>
                {entry.cmd}
              </code>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
