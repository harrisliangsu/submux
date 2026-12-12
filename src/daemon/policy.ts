import { findOpenCodeModel } from "../adapters/opencode-models.js";
import {
  DEFAULT_LAUNCH_PERMISSION,
  PERMISSION_LEVELS
} from "../shared/schema.js";
import {
  SubmuxError,
  type BackendProbeResult,
  type EnqueueRunRequest,
  type PermissionLevel,
  type ProfileConfig,
  type RoutingDecision,
  type RoutingDecisionCandidate,
  type RoutingDecisionSource,
  type SubmuxConfig
} from "../shared/types.js";

const PERMISSION_RANK: Record<PermissionLevel, number> = {
  "read-only": 0,
  "workspace-write": 1,
  "workspace-exec": 2,
  "full-access": 3
};

export interface ClampPermissionInput {
  requested?: PermissionLevel;
  profilePermission: PermissionLevel;
  permissionCeiling: PermissionLevel;
  supportedPermissions: readonly PermissionLevel[];
}

export interface ResolvedRunPolicy {
  profileId?: string;
  backend: string;
  model: string;
  reasoningEffort: string;
  permission: PermissionLevel;
  decision: RoutingDecision;
}

export function findProbedModel(probe: BackendProbeResult, model: string) {
  return probe.backend === "opencode"
    ? findOpenCodeModel(probe.models, model)
    : probe.models.find(m => m.slug === model);
}

/**
 * Enforces Invariant 7:
 * effective = clamp(requested ?? "workspace-write", profile.permission,
 *                   defaults.permissionCeiling, adapter.supportedPermissions).
 * Omitting permission on launch always caps at `workspace-write`, even if the
 * profile or global permissionCeiling is `full-access`.
 */
export function clampPermission(input: ClampPermissionInput): PermissionLevel {
  const launchPermission = input.requested ?? DEFAULT_LAUNCH_PERMISSION;
  const maxAllowedRank = Math.min(
    PERMISSION_RANK[launchPermission],
    PERMISSION_RANK[input.profilePermission],
    PERMISSION_RANK[input.permissionCeiling]
  );

  let chosen: PermissionLevel | undefined;
  let chosenRank = -1;

  for (const supported of input.supportedPermissions) {
    const rank = PERMISSION_RANK[supported];
    if (rank <= maxAllowedRank && rank > chosenRank) {
      chosen = supported;
      chosenRank = rank;
    }
  }

  if (!chosen) {
    throw new SubmuxError(
      "PERMISSION_DENIED",
      `Backend does not support any permission at or below '${PERMISSION_LEVELS[maxAllowedRank] ?? "read-only"}'.`,
      403
    );
  }

  return chosen;
}

export interface ResolveRunPolicyOptions {
  /**
   * Optional probe result for the resolved backend. When supplied, enforces
   * Invariant 6 (no silent fallback on unavailable backend or invalid model/effort).
   */
  getBackendProbe?: (backendId: string) => BackendProbeResult | undefined;
  /**
   * Fallback profileId inherited from an existing session during resume when
   * the caller omits `profile`.
   */
  inheritedProfileId?: string;
}

export function resolveRunPolicy(
  config: SubmuxConfig,
  request: EnqueueRunRequest,
  options: ResolveRunPolicyOptions = {}
): ResolvedRunPolicy {
  const decisionStartMs = Date.now();
  if (!config.enabled) {
    throw new SubmuxError(
      "SUBMUX_DISABLED",
      "submux is currently disabled in configuration.",
      403
    );
  }

  const rawRequestedProfile = request.profile === "auto" ? undefined : request.profile;
  const requestedProfileId = rawRequestedProfile ?? options.inheritedProfileId;
  let profile: ProfileConfig | undefined;

  if (requestedProfileId !== undefined) {
    profile = config.profiles.find((p) => p.id === requestedProfileId);
    if (!profile) {
      throw new SubmuxError(
        "PROFILE_NOT_FOUND",
        `Routing rule '${requestedProfileId}' does not exist.`,
        404,
        { profileId: requestedProfileId }
      );
    }
    if (!profile.enabled) {
      throw new SubmuxError(
        "PROFILE_DISABLED",
        `Routing rule '${profile.id}' is disabled.`,
        403,
        { profileId: profile.id }
      );
    }
  } else if (config.routing.mode === "rules" && config.routing.unmatchedPolicy === "reject") {
    throw new SubmuxError(
      "PROFILE_NOT_FOUND",
      "Routing mode is 'rules' with unmatchedPolicy='reject'; specify an enabled routing rule or handle directly.",
      400
    );
  }

  const baseBackend = profile ? profile.backend : config.defaults.backend;
  const baseModel = profile ? profile.model : config.defaults.model;
  const baseReasoningEffort = profile
    ? profile.reasoningEffort
    : config.defaults.reasoningEffort;

  if (!config.defaults.allowCallerOverride) {
    if (request.model !== undefined && request.model !== baseModel) {
      throw new SubmuxError(
        "CALLER_OVERRIDE_DISABLED",
        `Caller model override ('${request.model}') is disallowed when allowCallerOverride is false (configured model: '${baseModel}').`,
        403,
        { requestedModel: request.model, configuredModel: baseModel }
      );
    }
    if (
      request.reasoningEffort !== undefined &&
      request.reasoningEffort !== baseReasoningEffort
    ) {
      throw new SubmuxError(
        "CALLER_OVERRIDE_DISABLED",
        `Caller reasoningEffort override ('${request.reasoningEffort}') is disallowed when allowCallerOverride is false (configured reasoningEffort: '${baseReasoningEffort}').`,
        403,
        {
          requestedReasoningEffort: request.reasoningEffort,
          configuredReasoningEffort: baseReasoningEffort
        }
      );
    }
  }

  const backend = baseBackend;
  const model = request.model ?? baseModel;
  const reasoningEffort = request.reasoningEffort ?? baseReasoningEffort;

  let supportedPermissions: readonly PermissionLevel[] = PERMISSION_LEVELS;

  if (options.getBackendProbe) {
    const probe = options.getBackendProbe(backend);
    if (!probe || !probe.available) {
      throw new SubmuxError(
        "BACKEND_UNAVAILABLE",
        probe?.error
          ? `Backend '${backend}' is unavailable: ${probe.error}`
          : `Backend '${backend}' is unavailable.`,
        503,
        { backend }
      );
    }

    supportedPermissions = probe.supportedPermissions;

    if (probe.models.length > 0) {
      const modelInfo = findProbedModel(probe, model);
      if (!modelInfo) {
        throw new SubmuxError(
          "INVALID_MODEL",
          `Model '${model}' is not supported by backend '${backend}'.`,
          400,
          {
            backend,
            model,
            availableModels: probe.models.map((m) => m.slug)
          }
        );
      }

      if (
        modelInfo.supportedReasoningEfforts.length > 0 &&
        !modelInfo.supportedReasoningEfforts.includes(reasoningEffort)
      ) {
        throw new SubmuxError(
          "INVALID_REASONING_EFFORT",
          `Reasoning effort '${reasoningEffort}' is not supported by model '${model}'. Available: ${modelInfo.supportedReasoningEfforts.join(", ")}.`,
          400,
          {
            backend,
            model,
            reasoningEffort,
            supportedReasoningEfforts: modelInfo.supportedReasoningEfforts
          }
        );
      }
    }
  }

  const profilePermission = profile
    ? profile.permission
    : config.defaults.permissionCeiling;

  const permission = clampPermission({
    ...(request.permission !== undefined ? { requested: request.permission } : {}),
    profilePermission,
    permissionCeiling: config.defaults.permissionCeiling,
    supportedPermissions
  });

  const source: RoutingDecisionSource =
    rawRequestedProfile !== undefined
      ? "profile"
      : options.inheritedProfileId !== undefined
        ? "session_inherit"
        : "explicit";

  const callerOverrodeModel = request.model !== undefined && request.model !== baseModel;
  const callerOverrodeEffort =
    request.reasoningEffort !== undefined && request.reasoningEffort !== baseReasoningEffort;

  let permissionClampedFrom: PermissionLevel | undefined;
  if (request.permission !== undefined && request.permission !== permission) {
    permissionClampedFrom = request.permission;
  } else if (
    request.permission === undefined &&
    PERMISSION_RANK[profilePermission] > PERMISSION_RANK[permission]
  ) {
    permissionClampedFrom = profilePermission;
  }

  const candidates: RoutingDecisionCandidate[] = [
    {
      ...(profile ? { profileId: profile.id } : {}),
      backend,
      model,
      reasoningEffort,
      selected: true,
      reason:
        callerOverrodeModel || callerOverrodeEffort
          ? "caller_override"
          : source
    }
  ];

  if (profile && (callerOverrodeModel || callerOverrodeEffort)) {
    candidates.push({
      profileId: profile.id,
      backend: baseBackend,
      model: baseModel,
      reasoningEffort: baseReasoningEffort,
      selected: false,
      reason: "profile_default"
    });
  }

  const reasonParts: string[] = [];
  if (source === "profile" && profile) {
    reasonParts.push(`Rule '${profile.id}' (${backend}/${model}, effort=${reasoningEffort})`);
  } else if (source === "session_inherit" && profile) {
    reasonParts.push(
      `Inherited rule '${profile.id}' from session (${backend}/${model}, effort=${reasoningEffort})`
    );
  } else {
    reasonParts.push(
      `Default fallback (${backend}/${model}, effort=${reasoningEffort})`
    );
  }
  if (callerOverrodeModel || callerOverrodeEffort) {
    reasonParts.push("caller override applied");
  }
  if (permissionClampedFrom) {
    reasonParts.push(`permission clamped ${permissionClampedFrom} -> ${permission}`);
  }

  const decision: RoutingDecision = {
    triggerMode: config.triggerMode,
    routingMode: config.routing.mode,
    source,
    decisionMs: Math.max(0, Date.now() - decisionStartMs),
    ...(profile ? { scenario: profile.id } : {}),
    callerOverrodeModel,
    callerOverrodeEffort,
    ...(permissionClampedFrom ? { permissionClampedFrom } : {}),
    permissionClampedTo: permission,
    reason: reasonParts.join("; "),
    candidates
  };

  return {
    ...(profile ? { profileId: profile.id } : {}),
    backend,
    model,
    reasoningEffort,
    permission,
    decision
  };
}
