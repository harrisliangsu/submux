import { useState } from "react";
import type {
  BackendProbeResult,
  PermissionLevel,
  SubmuxConfig
} from "../../../src/shared/types.js";

export interface SettingsViewProps {
  config: SubmuxConfig;
  backends: Record<string, BackendProbeResult>;
  saving: boolean;
  onSaveConfig: (next: SubmuxConfig) => Promise<void>;
  onProbeBackends: (force: boolean) => Promise<void>;
}

const PERMISSION_OPTIONS: PermissionLevel[] = [
  "read-only",
  "workspace-write",
  "workspace-exec",
  "full-access"
];

const IDLE_EXIT_OPTIONS = [
  { label: "1 minute", ms: 60_000 },
  { label: "5 minutes", ms: 300_000 },
  { label: "10 minutes (Default)", ms: 600_000 },
  { label: "30 minutes", ms: 1_800_000 },
  { label: "60 minutes", ms: 3_600_000 }
];

const HOST_INSTALL_COMMANDS = [
  { host: "Antigravity (Native MCP App Plugin)", cmd: "npx submux init --target antigravity" },
  { host: "Codex CLI (MCP + SKILL.md)", cmd: "npx submux init --target codex" },
  { host: "Claude Code (MCP + SKILL.md)", cmd: "npx submux init --target claude" },
  { host: "Cursor (MCP + Rules)", cmd: "npx submux init --target cursor" }
];

export function SettingsView({
  config,
  backends,
  saving,
  onSaveConfig,
  onProbeBackends
}: SettingsViewProps) {
  const [probing, setProbing] = useState(false);

  const handleProbe = async (): Promise<void> => {
    setProbing(true);
    try {
      await onProbeBackends(true);
    } finally {
      setProbing(false);
    }
  };

  const codexProbe = backends.codex;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">Concurrency & Safety Policies</h2>
            <div className="smx-muted">
              Changes are persisted eagerly to <code className="smx-mono">~/.submux/config.json</code>.
            </div>
          </div>
          {saving && <span className="smx-badge smx-badge-info">Saving...</span>}
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>Max Concurrent Subagents</strong>
            <span className="smx-muted">
              Global execution slot cap shared across all connected IDE and CLI windows.
            </span>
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
            <strong>Serialize Same-Workspace Writes</strong>
            <span className="smx-muted">
              Normalizes paths via realpath + nearest .git root and prevents overlapping parent/child writes while letting read-only runs bypass locks.
            </span>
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
            <strong>Global Permission Ceiling</strong>
            <span className="smx-muted">
              Hard upper bound across all profiles. Omitting permission on launch always defaults to workspace-write even when set to full-access.
            </span>
          </div>
          <select
            id="select-permission-ceiling"
            className="smx-select"
            style={{ width: "175px" }}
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
                {perm}
              </option>
            ))}
          </select>
        </div>

        <div className="smx-setting-row">
          <div className="smx-setting-info">
            <strong>Allow Caller Model/Effort Override</strong>
            <span className="smx-muted">
              When disabled, callers must use each Profile&apos;s pinned model and reasoning effort.
            </span>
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
            <strong>Daemon Idle Auto-Exit</strong>
            <span className="smx-muted">
              Automatically stops submuxd once no queued/running tasks or connected MCP/UI sessions remain.
            </span>
          </div>
          <select
            id="select-idle-exit"
            className="smx-select"
            style={{ width: "175px" }}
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
            {!IDLE_EXIT_OPTIONS.some((o) => o.ms === config.daemon.idleExitMs) && (
              <option value={config.daemon.idleExitMs}>
                {Math.max(1, Math.round(config.daemon.idleExitMs / 1000))}s (Custom)
              </option>
            )}
            {IDLE_EXIT_OPTIONS.map((opt) => (
              <option key={opt.ms} value={opt.ms}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </section>

      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">Execution Backends (v0.1: Codex CLI)</h2>
            <div className="smx-muted">
              Daemon probes binaries in a clean environment without exposing plaintext API keys in config.
            </div>
          </div>
          <button
            type="button"
            id="btn-probe-backends"
            className="smx-btn"
            disabled={probing}
            onClick={() => void handleProbe()}
          >
            {probing ? "Probing..." : "Refresh Probe"}
          </button>
        </div>

        {codexProbe ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <strong>Codex CLI</strong>
              <span
                className={`smx-badge ${
                  codexProbe.available ? "smx-badge-success" : "smx-badge-danger"
                }`}
              >
                <span className="smx-dot" />
                {codexProbe.available ? `Available (${codexProbe.version ?? "ok"})` : "Unavailable"}
              </span>
              {codexProbe.binaryPath && (
                <code className="smx-muted smx-mono">{codexProbe.binaryPath}</code>
              )}
            </div>

            {codexProbe.error && (
              <div className="smx-muted" style={{ color: "var(--smx-danger)" }}>
                {codexProbe.error}
              </div>
            )}

            {codexProbe.models.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                {codexProbe.models.map((m) => (
                  <span key={m.slug} className="smx-badge smx-mono">
                    {m.slug}
                    {m.supportedReasoningEfforts.length > 0
                      ? ` (${m.supportedReasoningEfforts.join("/")})`
                      : ""}
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="smx-muted">
            Click <strong>Refresh Probe</strong> to inspect local Codex CLI binary &amp; model catalog.
          </div>
        )}
      </section>

      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">Multi-Host Integration</h2>
            <div className="smx-muted">
              Idempotent installers merge cleanly without overwriting existing MCP entries.
            </div>
          </div>
        </div>

        <div className="smx-grid-2">
          {HOST_INSTALL_COMMANDS.map((entry) => (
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
