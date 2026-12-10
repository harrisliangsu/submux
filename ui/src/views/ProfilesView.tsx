import { useState } from "react";
import type {
  BackendProbeResult,
  PermissionLevel,
  ProfileConfig,
  SubmuxConfig,
  TriggerMode
} from "../../../src/shared/types.js";

export interface ProfilesViewProps {
  config: SubmuxConfig;
  backends: Record<string, BackendProbeResult>;
  saving: boolean;
  onSaveConfig: (next: SubmuxConfig) => Promise<void>;
}

const PERMISSION_OPTIONS: PermissionLevel[] = [
  "read-only",
  "workspace-write",
  "workspace-exec",
  "full-access"
];

const FALLBACK_EFFORTS = ["minimal", "low", "medium", "high", "max"];

const TRIGGER_MODE_META: Array<{
  mode: TriggerMode;
  label: string;
  desc: string;
}> = [
  {
    mode: "explicit",
    label: "Explicit Only",
    desc: "Delegate only when the user explicitly requests an external subagent."
  },
  {
    mode: "profile",
    label: "Profile Routing (Recommended)",
    desc: "Only enabled profiles may run; disabled profiles are hard-rejected with PROFILE_DISABLED."
  },
  {
    mode: "auto",
    label: "Autonomous",
    desc: "Host agent decides when to delegate following the installed SKILL.md policy."
  }
];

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

export function ProfilesView({
  config,
  backends,
  saving,
  onSaveConfig
}: ProfilesViewProps) {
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
    const trimmedId = editingProfile.id.trim();
    const trimmedName = editingProfile.name.trim();
    if (!trimmedId || !trimmedName) return;

    const normalized: ProfileConfig = {
      ...editingProfile,
      id: trimmedId,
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
            <h2 className="smx-section-title">Trigger Mode</h2>
            <div className="smx-muted">
              Controls when host agents are permitted to delegate tasks through submux.
            </div>
          </div>
          {saving && <span className="smx-badge smx-badge-info">Saving...</span>}
        </div>

        <div className="smx-grid-3">
          {TRIGGER_MODE_META.map((item) => (
            <button
              key={item.mode}
              type="button"
              id={`trigger-mode-${item.mode}`}
              className={`smx-mode-card${config.triggerMode === item.mode ? " is-selected" : ""}`}
              onClick={() => void updateTriggerMode(item.mode)}
            >
              <strong style={{ fontSize: "12.5px" }}>{item.label}</strong>
              <span className="smx-muted">{item.desc}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">Routing Profiles ({config.profiles.length})</h2>
            <div className="smx-muted">
              Each Profile pins backend, model, reasoning effort, and permission ceiling with zero silent fallback.
            </div>
          </div>
          <button
            type="button"
            id="btn-new-profile"
            className="smx-btn smx-btn-primary"
            onClick={openCreateModal}
          >
            + New Profile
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
                      <code className="smx-badge smx-mono">{profile.id}</code>
                      {profile.builtin && <span className="smx-badge">Built-in</span>}
                    </div>
                    {profile.whenToUse && (
                      <div className="smx-muted" style={{ marginTop: "3px" }}>
                        {profile.whenToUse}
                      </div>
                    )}
                  </div>

                  <label className="smx-switch" title="Enable or disable this profile">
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
                    Model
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
                    Reasoning Effort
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
                    Permission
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
                          {perm}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="smx-muted smx-mono">backend: {profile.backend}</span>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button
                      type="button"
                      className="smx-btn smx-btn-ghost"
                      onClick={() => openEditModal(profile)}
                    >
                      Edit
                    </button>
                    {!profile.builtin && (
                      <button
                        type="button"
                        className="smx-btn smx-btn-danger"
                        onClick={() => void deleteCustomProfile(profile.id)}
                      >
                        Delete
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
              {isNewProfile ? "Create Custom Profile" : `Edit Profile: ${editingProfile.id}`}
            </h3>

            <label className="smx-label">
              Profile ID (slug)
              <input
                id="modal-profile-id"
                className="smx-input smx-mono"
                value={editingProfile.id}
                disabled={!isNewProfile}
                placeholder="e.g. docs-writer"
                onChange={(e) =>
                  setEditingProfile({ ...editingProfile, id: e.target.value })
                }
              />
            </label>

            <label className="smx-label">
              Display Name
              <input
                id="modal-profile-name"
                className="smx-input"
                value={editingProfile.name}
                placeholder="e.g. Documentation & Release Notes"
                onChange={(e) =>
                  setEditingProfile({ ...editingProfile, name: e.target.value })
                }
              />
            </label>

            <label className="smx-label">
              When To Use
              <textarea
                id="modal-profile-when"
                className="smx-textarea"
                rows={2}
                value={editingProfile.whenToUse}
                placeholder="Guidance shown to host agents when selecting this profile"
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
                    Model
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
                    Reasoning Effort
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
              Permission Level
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
                    {perm}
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
                Cancel
              </button>
              <button
                type="button"
                id="btn-save-profile-modal"
                className="smx-btn smx-btn-primary"
                disabled={!editingProfile.id.trim() || !editingProfile.name.trim() || saving}
                onClick={() => void saveModalProfile()}
              >
                {saving ? "Saving..." : "Save Profile"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
