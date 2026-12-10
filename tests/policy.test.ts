import { describe, expect, it } from "vitest";
import { clampPermission, resolveRunPolicy } from "../src/daemon/policy.js";
import { createDefaultConfig } from "../src/shared/schema.js";
import { SubmuxError, type BackendProbeResult } from "../src/shared/types.js";

function makeProbe(overrides: Partial<BackendProbeResult> = {}): BackendProbeResult {
  return {
    backend: "codex",
    available: true,
    binaryPath: "/usr/local/bin/codex",
    version: "0.20.0",
    supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
    models: [
      {
        slug: "gpt-6.2-sol",
        supportedReasoningEfforts: ["low", "medium", "high"]
      },
      {
        slug: "gpt-6.2-astra",
        supportedReasoningEfforts: ["medium", "high", "max"]
      }
    ],
    probedAt: new Date().toISOString(),
    ...overrides
  };
}

function expectSubmuxErrorCode(fn: () => unknown, code: string): void {
  try {
    fn();
    expect.fail(`Expected SubmuxError(${code}) but succeeded`);
  } catch (err) {
    expect(err).toBeInstanceOf(SubmuxError);
    expect((err as SubmuxError).code).toBe(code);
  }
}

describe("clampPermission (Invariant 7)", () => {
  it("defaults to workspace-write when permission is omitted even if ceiling and profile are full-access", () => {
    const effective = clampPermission({
      profilePermission: "full-access",
      permissionCeiling: "full-access",
      supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"]
    });
    expect(effective).toBe("workspace-write");
  });

  it("clamps by profile.permission, defaults.permissionCeiling, and adapter.supportedPermissions", () => {
    // Profile restricts review to read-only even if caller requests full-access.
    expect(
      clampPermission({
        requested: "full-access",
        profilePermission: "read-only",
        permissionCeiling: "full-access",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"]
      })
    ).toBe("read-only");

    // Global ceiling restricts workspace-exec down to workspace-write.
    expect(
      clampPermission({
        requested: "workspace-exec",
        profilePermission: "workspace-exec",
        permissionCeiling: "workspace-write",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"]
      })
    ).toBe("workspace-write");

    // Adapter supportedPermissions clamps further down to read-only.
    expect(
      clampPermission({
        requested: "workspace-write",
        profilePermission: "workspace-write",
        permissionCeiling: "full-access",
        supportedPermissions: ["read-only"]
      })
    ).toBe("read-only");
  });
});

describe("resolveRunPolicy (Invariants 6 & 7)", () => {
  it("hard-rejects disabled rules and rejects unmatched requests when rules mode uses unmatchedPolicy='reject'", () => {
    const cfg = createDefaultConfig();
    cfg.routing.mode = "rules";
    cfg.routing.unmatchedPolicy = "reject";
    cfg.profiles.find((p) => p.id === "coding")!.enabled = false;

    expectSubmuxErrorCode(
      () =>
        resolveRunPolicy(cfg, {
          prompt: "write code",
          cwd: "/tmp/repo",
          profile: "coding"
        }),
      "PROFILE_DISABLED"
    );

    expectSubmuxErrorCode(
      () =>
        resolveRunPolicy(cfg, {
          prompt: "write code",
          cwd: "/tmp/repo"
        }),
      "PROFILE_NOT_FOUND"
    );
  });

  it("never silently falls back when backend is unavailable or model/effort is invalid", () => {
    const cfg = createDefaultConfig();

    expectSubmuxErrorCode(
      () =>
        resolveRunPolicy(
          cfg,
          { prompt: "code", cwd: "/tmp/repo", profile: "coding" },
          { getBackendProbe: () => makeProbe({ available: false, error: "codex not found" }) }
        ),
      "BACKEND_UNAVAILABLE"
    );

    expectSubmuxErrorCode(
      () =>
        resolveRunPolicy(
          cfg,
          { prompt: "code", cwd: "/tmp/repo", profile: "coding" },
          {
            getBackendProbe: () =>
              makeProbe({
                models: [{ slug: "different-model", supportedReasoningEfforts: ["high"] }]
              })
          }
        ),
      "INVALID_MODEL"
    );

    expectSubmuxErrorCode(
      () =>
        resolveRunPolicy(
          cfg,
          { prompt: "review", cwd: "/tmp/repo", profile: "review" },
          {
            getBackendProbe: () =>
              makeProbe({
                models: [{ slug: "gpt-6.2-astra", supportedReasoningEfforts: ["low"] }]
              })
          }
        ),
      "INVALID_REASONING_EFFORT"
    );
  });

  it("enforces allowCallerOverride and supports valid overrides when enabled", () => {
    const cfg = createDefaultConfig();
    cfg.defaults.allowCallerOverride = false;

    expectSubmuxErrorCode(
      () =>
        resolveRunPolicy(
          cfg,
          {
            prompt: "code",
            cwd: "/tmp/repo",
            profile: "coding",
            model: "gpt-6.2-astra"
          },
          { getBackendProbe: () => makeProbe() }
        ),
      "CALLER_OVERRIDE_DISABLED"
    );

    cfg.defaults.allowCallerOverride = true;
    const resolved = resolveRunPolicy(
      cfg,
      {
        prompt: "code",
        cwd: "/tmp/repo",
        profile: "coding",
        model: "gpt-6.2-astra",
        reasoningEffort: "max"
      },
      { getBackendProbe: () => makeProbe() }
    );
    expect(resolved.model).toBe("gpt-6.2-astra");
    expect(resolved.reasoningEffort).toBe("max");
    expect(resolved.permission).toBe("workspace-write");
    expect(resolved.decision.source).toBe("profile");
    expect(resolved.decision.callerOverrodeModel).toBe(true);
    expect(resolved.decision.callerOverrodeEffort).toBe(true);
    expect(resolved.decision.candidates).toHaveLength(2);
    expect(resolved.decision.candidates[0]?.selected).toBe(true);
    expect(resolved.decision.candidates[1]?.selected).toBe(false);
  });

  it("records structured routingDecision provenance and permission clamping accurately", () => {
    const cfg = createDefaultConfig();
    cfg.defaults.permissionCeiling = "workspace-write";

    // Read-only research profile with omitted permission is NOT clamped.
    const research = resolveRunPolicy(
      cfg,
      { prompt: "scan", cwd: "/tmp/repo", profile: "research" },
      { getBackendProbe: () => makeProbe() }
    );
    expect(research.decision.source).toBe("profile");
    expect(research.decision.permissionClampedFrom).toBeUndefined();
    expect(research.decision.permissionClampedTo).toBe("read-only");

    // Testing profile (workspace-exec) with omitted permission IS clamped to workspace-write.
    const testing = resolveRunPolicy(
      cfg,
      { prompt: "run tests", cwd: "/tmp/repo", profile: "testing" },
      { getBackendProbe: () => makeProbe() }
    );
    expect(testing.permission).toBe("workspace-write");
    expect(testing.decision.permissionClampedFrom).toBe("workspace-exec");
    expect(testing.decision.permissionClampedTo).toBe("workspace-write");

    // Inherited session profile sets source = session_inherit.
    const inherited = resolveRunPolicy(
      cfg,
      { prompt: "follow up", cwd: "/tmp/repo", permission: "full-access" },
      { getBackendProbe: () => makeProbe(), inheritedProfileId: "coding" }
    );
    expect(inherited.decision.source).toBe("session_inherit");
    expect(inherited.decision.permissionClampedFrom).toBe("full-access");
    expect(inherited.decision.permissionClampedTo).toBe("workspace-write");
  });

  it("falls back to defaults in rules mode when unmatchedPolicy='default' and clamps permission", () => {
    const cfg = createDefaultConfig();
    cfg.triggerMode = "explicit";
    cfg.routing.mode = "rules";
    cfg.routing.unmatchedPolicy = "default";
    cfg.defaults.permissionCeiling = "full-access";

    const resolved = resolveRunPolicy(
      cfg,
      { prompt: "explore", cwd: "/tmp/repo" },
      { getBackendProbe: () => makeProbe() }
    );
    expect(resolved.profileId).toBeUndefined();
    expect(resolved.backend).toBe("codex");
    expect(resolved.permission).toBe("workspace-write");
    expect(resolved.decision.source).toBe("explicit");
    expect(resolved.decision.triggerMode).toBe("explicit");
    expect(resolved.decision.routingMode).toBe("rules");
  });
});
