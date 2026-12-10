import { useState } from "react";
import type {
  BackendProbeResult,
  PermissionLevel,
  ProfileConfig,
  SubmuxConfig,
  TriggerMode
} from "../../../src/shared/types.js";

import type { UiMessages } from "../i18n.js";

export interface ProfilesViewProps {
  config: SubmuxConfig;
  backends: Record<string, BackendProbeResult>;
  messages: UiMessages;
  saving: boolean;
  onSaveConfig: (next: SubmuxConfig) => Promise<void>;
}

const PERMISSION_OPTIONS: PermissionLevel[] = [
  "read-only",
  "workspace-write",
  "workspace-exec",
  "full-access"
];

const TRIGGER_MODES_ORDER: TriggerMode[] = ["explicit", "profile", "auto"];

const FALLBACK_EFFORTS = ["minimal", "low", "medium", "high", "max"];

function getModelChoices(
  backendId: string,
  currentModel: string,
  backends: Record<string, BackendProbeResult>
): Array<{ slug: string; efforts: string[] }> {
  const probe = backends[backendId];
  const list = (probe?.models ?? []).map((m) => ({
    slug: m.slug,
    efforts: m.supportedReasoningEfforts.length > 0 ? m.supportedReasoningEfforts : FALLBACK_EFFORTS
  }));
  if (!list.some((m) => m.slug === currentModel)) {
    list.unshift({ slug: currentModel, efforts: FALLBACK_EFFORTS });
  }
  return list;
}

function formatAgentLabel(backendId: string): string {
  if (backendId === "codex") return "Codex CLI";
  if (backendId === "claude") return "Claude Code CLI";
  if (backendId === "direct-api") return "Direct-API";
  return backendId;
}

function generateProfileId(name: string, existingProfiles: ProfileConfig[]): string {
  const used = new Set(existingProfiles.map((p) => p.id.toLowerCase()));
  const asciiSlug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

  const base = asciiSlug.length >= 2 && /^[a-z0-9]/.test(asciiSlug) ? asciiSlug : "custom";
  if (!used.has(base)) {
    return base;
  }
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const candidate = `${base}-${suffix}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  return `custom-${Date.now().toString(36)}`;
}

export function ProfilesView({
  config,
  backends,
  messages,
  saving,
  onSaveConfig
}: ProfilesViewProps) {
  const pm = messages.profiles;
  const [editingProfile, setEditingProfile] = useState<ProfileConfig | null>(null);
  const [isNewProfile, setIsNewProfile] = useState(false);

  const updateTriggerMode = async (mode: TriggerMode): Promise<void> => {
    if (config.triggerMode === mode) return;
    await onSaveConfig({ ...config, triggerMode: mode });
  };

  const updateProfile = async (
    id: string,
    patch: Partial<ProfileConfig>
  ): Promise<void> => {
    const nextProfiles = config.profiles.map((p) =>
      p.id === id ? { ...p, ...patch } : p
    );
    await onSaveConfig({ ...config, profiles: nextProfiles });
  };

  const deleteCustomProfile = async (id: string): Promise<void> => {
    const nextProfiles = config.profiles.filter((p) => p.id !== id);
    if (nextProfiles.length === 0) return;
    await onSaveConfig({ ...config, profiles: nextProfiles });
  };

  const openCreateModal = (): void => {
    setIsNewProfile(true);
    setEditingProfile({
      id: "",
      name: "",
      builtin: false,
      enabled: true,
      whenToUse: "",
      backend: config.defaults.backend,
      model: config.defaults.model,
      reasoningEffort: config.defaults.reasoningEffort,
      permission: "workspace-write"
    });
  };

  const openEditModal = (profile: ProfileConfig): void => {
    setIsNewProfile(false);
    setEditingProfile({ ...profile });
  };

  const saveModalProfile = async (): Promise<void> => {
    if (!editingProfile) return;
    const trimmedName = editingProfile.name.trim();
    if (!trimmedName) return;

    const resolvedId = isNewProfile
      ? generateProfileId(trimmedName, config.profiles)
      : editingProfile.id.trim();

    const normalized: ProfileConfig = {
      ...editingProfile,
      id: resolvedId,
      name: trimmedName,
      whenToUse: editingProfile.whenToUse.trim()
    };

    const nextProfiles = isNewProfile
      ? [...config.profiles, normalized]
      : config.profiles.map((p) => (p.id === normalized.id ? normalized : p));

    await onSaveConfig({ ...config, profiles: nextProfiles });
    setEditingProfile(null);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">{pm.triggerTitle}</h2>
            <div className="smx-muted">{pm.triggerDesc}</div>
          </div>
          {saving && <span className="smx-badge smx-badge-info">{pm.saving}</span>}
        </div>

        <div className="smx-grid-3">
          {TRIGGER_MODES_ORDER.map((mode) => {
            const item = pm.triggerModes[mode];
            return (
              <button
                key={mode}
                type="button"
                id={`trigger-mode-${mode}`}
                className={`smx-mode-card${config.triggerMode === mode ? " is-selected" : ""}`}
                onClick={() => void updateTriggerMode(mode)}
              >
                <strong style={{ fontSize: "12.5px" }}>{item.label}</strong>
                <span className="smx-muted">{item.desc}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">{pm.profilesTitle(config.profiles.length)}</h2>
            <div className="smx-muted">{pm.profilesDesc}</div>
          </div>
          <button
            type="button"
            id="btn-new-profile"
            className="smx-btn smx-btn-primary"
            onClick={openCreateModal}
          >
            {pm.newProfile}
          </button>
        </div>

        <div className="smx-grid-2">
          {config.profiles.map((profile) => {
            const models = getModelChoices(profile.backend, profile.model, backends);
            const selectedModel = models.find((m) => m.slug === profile.model) ?? models[0];
            const efforts = selectedModel?.efforts.includes(profile.reasoningEffort)
              ? selectedModel.efforts
              : [profile.reasoningEffort, ...(selectedModel?.efforts ?? FALLBACK_EFFORTS)];

            return (
              <div
                key={profile.id}
                className={`smx-profile-card${profile.enabled ? "" : " is-disabled"}`}
                data-profile-id={profile.id}
              >
                <div className="smx-profile-card-head">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      <strong>{profile.name}</strong>
                      {profile.builtin && <span className="smx-badge">{pm.builtinBadge}</span>}
                    </div>
                    {profile.whenToUse && (
                      <div className="smx-muted" style={{ marginTop: "3px" }}>
                        {profile.whenToUse}
                      </div>
                    )}
                  </div>

                  <label className="smx-switch" title={pm.toggleProfileTitle}>
                    <input
                      type="checkbox"
                      id={`toggle-profile-${profile.id}`}
                      checked={profile.enabled}
                      onChange={(e) =>
                        void updateProfile(profile.id, { enabled: e.target.checked })
                      }
                    />
                    <span className="smx-switch-track" />
                  </label>
                </div>

                <div className="smx-grid-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}>
                  <label className="smx-label">
                    {pm.modelLabel}
                    <select
                      className="smx-select smx-mono"
                      value={profile.model}
                      onChange={(e) => {
                        const nextSlug = e.target.value;
                        const nextModel = models.find((m) => m.slug === nextSlug);
                        const nextEffort =
                          nextModel && !nextModel.efforts.includes(profile.reasoningEffort)
                            ? (nextModel.efforts[0] ?? profile.reasoningEffort)
                            : profile.reasoningEffort;
                        void updateProfile(profile.id, {
                          model: nextSlug,
                          reasoningEffort: nextEffort
                        });
                      }}
                    >
                      {models.map((m) => (
                        <option key={m.slug} value={m.slug}>
                          {m.slug}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="smx-label">
                    {pm.effortLabel}
                    <select
                      className="smx-select smx-mono"
                      value={profile.reasoningEffort}
                      onChange={(e) =>
                        void updateProfile(profile.id, { reasoningEffort: e.target.value })
                      }
                    >
                      {efforts.map((eff) => (
                        <option key={eff} value={eff}>
                          {eff}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="smx-label">
                    {pm.permissionLabel}
                    <select
                      className="smx-select"
                      value={profile.permission}
                      onChange={(e) =>
                        void updateProfile(profile.id, {
                          permission: e.target.value as PermissionLevel
                        })
                      }
                    >
                      {PERMISSION_OPTIONS.map((perm) => (
                        <option key={perm} value={perm}>
                          {messages.permissions[perm]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="smx-muted">
                    {pm.backendPrefix}: {formatAgentLabel(profile.backend)}
                  </span>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button
                      type="button"
                      className="smx-btn smx-btn-ghost"
                      data-action="edit-profile"
                      onClick={() => openEditModal(profile)}
                    >
                      {pm.edit}
                    </button>
                    {!profile.builtin && (
                      <button
                        type="button"
                        className="smx-btn smx-btn-danger"
                        data-action="delete-profile"
                        onClick={() => void deleteCustomProfile(profile.id)}
                      >
                        {pm.delete}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {editingProfile && (
        <div className="smx-modal-backdrop" role="dialog" aria-modal="true">
          <div className="smx-modal">
            <h3 className="smx-section-title">
              {isNewProfile ? pm.modalCreateTitle : pm.modalEditTitle(editingProfile.name)}
            </h3>

            <label className="smx-label">
              {pm.modalNameLabel}
              <input
                id="modal-profile-name"
                className="smx-input"
                value={editingProfile.name}
                placeholder={pm.modalNamePlaceholder}
                autoFocus
                onChange={(e) =>
                  setEditingProfile({ ...editingProfile, name: e.target.value })
                }
              />
            </label>

            <label className="smx-label">
              {pm.modalWhenLabel}
              <textarea
                id="modal-profile-when"
                className="smx-textarea"
                rows={2}
                value={editingProfile.whenToUse}
                placeholder={pm.modalWhenPlaceholder}
                onChange={(e) =>
                  setEditingProfile({ ...editingProfile, whenToUse: e.target.value })
                }
              />
            </label>

            {(() => {
              const modalModels = getModelChoices(
                editingProfile.backend,
                editingProfile.model,
                backends
              );
              const selectedModalModel =
                modalModels.find((m) => m.slug === editingProfile.model) ?? modalModels[0];
              const modalEfforts = selectedModalModel?.efforts.includes(
                editingProfile.reasoningEffort
              )
                ? selectedModalModel.efforts
                : [
                    editingProfile.reasoningEffort,
                    ...(selectedModalModel?.efforts ?? FALLBACK_EFFORTS)
                  ];

              return (
                <div className="smx-grid-3" style={{ gridTemplateColumns: "1fr 1fr" }}>
                  <label className="smx-label">
                    {pm.modelLabel}
                    <select
                      className="smx-select smx-mono"
                      value={editingProfile.model}
                      onChange={(e) => {
                        const nextSlug = e.target.value;
                        const nextModel = modalModels.find((m) => m.slug === nextSlug);
                        const nextEffort =
                          nextModel && !nextModel.efforts.includes(editingProfile.reasoningEffort)
                            ? (nextModel.efforts[0] ?? editingProfile.reasoningEffort)
                            : editingProfile.reasoningEffort;
                        setEditingProfile({
                          ...editingProfile,
                          model: nextSlug,
                          reasoningEffort: nextEffort
                        });
                      }}
                    >
                      {modalModels.map((m) => (
                        <option key={m.slug} value={m.slug}>
                          {m.slug}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="smx-label">
                    {pm.effortLabel}
                    <select
                      className="smx-select smx-mono"
                      value={editingProfile.reasoningEffort}
                      onChange={(e) =>
                        setEditingProfile({
                          ...editingProfile,
                          reasoningEffort: e.target.value
                        })
                      }
                    >
                      {modalEfforts.map((eff) => (
                        <option key={eff} value={eff}>
                          {eff}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              );
            })()}

            <label className="smx-label">
              {pm.modalPermissionLabel}
              <select
                className="smx-select"
                value={editingProfile.permission}
                onChange={(e) =>
                  setEditingProfile({
                    ...editingProfile,
                    permission: e.target.value as PermissionLevel
                  })
                }
              >
                {PERMISSION_OPTIONS.map((perm) => (
                  <option key={perm} value={perm}>
                    {messages.permissions[perm]}
                  </option>
                ))}
              </select>
            </label>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
              <button
                type="button"
                className="smx-btn"
                onClick={() => setEditingProfile(null)}
              >
                {pm.cancel}
              </button>
              <button
                type="button"
                id="btn-save-profile-modal"
                className="smx-btn smx-btn-primary"
                disabled={!editingProfile.name.trim() || saving}
                onClick={() => void saveModalProfile()}
              >
                {saving ? pm.saving : pm.saveProfile}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
