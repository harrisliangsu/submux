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
  it("hard-rejects disabled profiles and missing profiles in profile triggerMode", () => {
    const cfg = createDefaultConfig();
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
  });

  it("allows omitting profile in auto/explicit modes using defaults with permission clamping", () => {
    const cfg = createDefaultConfig();
    cfg.triggerMode = "auto";
    cfg.defaults.permissionCeiling = "full-access";

    const resolved = resolveRunPolicy(
      cfg,
      { prompt: "explore", cwd: "/tmp/repo" },
      { getBackendProbe: () => makeProbe() }
    );
    expect(resolved.profileId).toBeUndefined();
    expect(resolved.backend).toBe("codex");
    expect(resolved.permission).toBe("workspace-write");
  });
});
