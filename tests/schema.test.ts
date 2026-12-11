import { describe, expect, it } from "vitest";
import {
  DaemonLockSchema,
  EnqueueRunRequestSchema,
  RoutingDecisionSchema,
  SubmuxConfigSchema,
  WaitRunsRequestSchema,
  createDefaultConfig,
  migrateLegacySubmuxConfig
} from "../src/shared/schema.js";

describe("SubmuxConfigSchema", () => {
  it("creates a valid default config with orthogonal trigger/routing and 4 builtin rules", () => {
    const cfg = createDefaultConfig();
    expect(cfg.schemaVersion).toBe(1);
    expect(cfg.enabled).toBe(true);
    expect(cfg.triggerMode).toBe("auto");
    expect(cfg.routing.mode).toBe("smart");
    expect(cfg.routing.unmatchedPolicy).toBe("smart");
    expect(cfg.concurrency.maxConcurrent).toBe(2);
    expect(cfg.concurrency.serializeSameWorkspaceWrites).toBe(true);
    expect(cfg.defaults.permissionCeiling).toBe("workspace-write");
    expect(cfg.defaults.allowCallerOverride).toBe(false);
    expect(cfg.daemon.idleExitMs).toBe(600_000);
    expect(cfg.ui.locale).toBe("zh-CN");
    expect(cfg.profiles.map((p) => p.id)).toEqual([
      "coding",
      "review",
      "research",
      "testing"
    ]);
    expect(cfg.profiles.find((p) => p.id === "review")?.permission).toBe("read-only");
    expect(cfg.profiles.find((p) => p.id === "research")?.permission).toBe("read-only");
  });

  it("migrates legacy v0.1-v0.4 triggerMode configs cleanly without losing behavior", () => {
    const base = {
      schemaVersion: 1,
      enabled: true,
      concurrency: {
        maxConcurrent: 2,
        serializeSameWorkspaceWrites: true,
        backendLimits: { codex: 2 }
      },
      defaults: {
        backend: "codex",
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
        permissionCeiling: "workspace-write",
        allowCallerOverride: false
      },
      profiles: createDefaultConfig().profiles
    };

    const migratedProfile = SubmuxConfigSchema.parse(
      migrateLegacySubmuxConfig({ ...base, triggerMode: "profile" })
    );
    expect(migratedProfile.triggerMode).toBe("auto");
    expect(migratedProfile.routing.mode).toBe("rules");
    expect(migratedProfile.routing.unmatchedPolicy).toBe("reject");
    expect(migratedProfile.daemon.idleExitMs).toBe(600_000);
    expect(migratedProfile.ui.locale).toBe("zh-CN");

    const migratedExplicit = SubmuxConfigSchema.parse(
      migrateLegacySubmuxConfig({ ...base, triggerMode: "explicit" })
    );
    expect(migratedExplicit.triggerMode).toBe("explicit");
    expect(migratedExplicit.routing.mode).toBe("rules");
    expect(migratedExplicit.routing.unmatchedPolicy).toBe("default");

    const migratedAuto = SubmuxConfigSchema.parse(
      migrateLegacySubmuxConfig({ ...base, triggerMode: "auto" })
    );
    expect(migratedAuto.triggerMode).toBe("auto");
    expect(migratedAuto.routing.mode).toBe("smart");
    expect(migratedAuto.routing.unmatchedPolicy).toBe("smart");

    // Historical RoutingDecision records containing triggerMode="profile" still parse safely.
    const historicalDecision = RoutingDecisionSchema.parse({
      triggerMode: "profile",
      source: "profile",
      decisionMs: 1,
      permissionClampedTo: "read-only",
      reason: "legacy record",
      candidates: []
    });
    expect(historicalDecision.triggerMode).toBe("auto");
  });

  it("strips legacy removed backend ids and deduplicates disabledBackends on parse", () => {
    const cfg = createDefaultConfig();
    cfg.routing.disabledBackends = [
      "claude",
      "kimi",
      "OMP",
      "gemini",
      "qwen",
      "KIMI",
      "pi"
    ];
    const parsed = SubmuxConfigSchema.parse(cfg);
    expect(parsed.routing.disabledBackends).toEqual(["kimi", "pi"]);
  });

  it("rejects duplicate profile ids case-insensitively", () => {
    const cfg = createDefaultConfig();
    cfg.profiles.push({
      ...cfg.profiles[0]!,
      id: "CODING",
      builtin: false
    });
    const res = SubmuxConfigSchema.safeParse(cfg);
    expect(res.success).toBe(false);
  });

  it("rejects unknown or plaintext secret fields in config (Invariant 8)", () => {
    const cfgWithApiKey = {
      ...createDefaultConfig(),
      apiKey: "sk-secret"
    };
    expect(SubmuxConfigSchema.safeParse(cfgWithApiKey).success).toBe(false);

    const cfgWithNestedSecret = {
      ...createDefaultConfig(),
      defaults: {
        ...createDefaultConfig().defaults,
        token: "secret-token"
      }
    };
    expect(SubmuxConfigSchema.safeParse(cfgWithNestedSecret).success).toBe(false);

    const cfgWithSecretLimitKey = {
      ...createDefaultConfig(),
      concurrency: {
        ...createDefaultConfig().concurrency,
        backendLimits: {
          codex: 2,
          apiKey: 1
        }
      }
    };
    expect(SubmuxConfigSchema.safeParse(cfgWithSecretLimitKey).success).toBe(false);

    const cfgWithSecretInUi = {
      ...createDefaultConfig(),
      ui: {
        locale: "en",
        token: "secret"
      }
    };
    expect(SubmuxConfigSchema.safeParse(cfgWithSecretInUi).success).toBe(false);
  });
});

describe("RPC & DaemonLock schemas", () => {
  it("enforces waitMs bounds (0 or 50..150000ms)", () => {
    expect(
      WaitRunsRequestSchema.safeParse({ runIds: ["run_1"], waitMs: 0 }).success
    ).toBe(true);
    expect(
      WaitRunsRequestSchema.safeParse({ runIds: ["run_1"], waitMs: 50 }).success
    ).toBe(true);
    expect(
      WaitRunsRequestSchema.safeParse({ runIds: ["run_1"], waitMs: 150_000 }).success
    ).toBe(true);

    expect(
      WaitRunsRequestSchema.safeParse({ runIds: ["run_1"], waitMs: 49 }).success
    ).toBe(false);
    expect(
      WaitRunsRequestSchema.safeParse({ runIds: ["run_1"], waitMs: 150_001 }).success
    ).toBe(false);
    expect(WaitRunsRequestSchema.safeParse({ waitMs: 0 }).success).toBe(false);
  });

  it("validates EnqueueRunRequestSchema and DaemonLockSchema", () => {
    expect(
      EnqueueRunRequestSchema.safeParse({
        prompt: "Implement feature X",
        cwd: "/tmp/repo",
        profile: "coding",
        waitMs: 0
      }).success
    ).toBe(true);

    expect(
      DaemonLockSchema.safeParse({
        pid: 12345,
        port: 41234,
        token: "a".repeat(64),
        version: "0.1.0",
        startedAt: new Date().toISOString()
      }).success
    ).toBe(true);

    expect(
      DaemonLockSchema.safeParse({
        pid: 12345,
        port: 41234,
        token: "too-short",
        version: "0.1.0",
        startedAt: new Date().toISOString()
      }).success
    ).toBe(false);
  });
});
