import { describe, expect, it } from "vitest";
import {
  DaemonLockSchema,
  EnqueueRunRequestSchema,
  SubmuxConfigSchema,
  WaitRunsRequestSchema,
  createDefaultConfig
} from "../src/shared/schema.js";

describe("SubmuxConfigSchema", () => {
  it("creates a valid default config with the 4 builtin profiles", () => {
    const cfg = createDefaultConfig();
    expect(cfg.schemaVersion).toBe(1);
    expect(cfg.enabled).toBe(true);
    expect(cfg.triggerMode).toBe("profile");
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

  it("parses the exact config shape from ARCHITECTURE.md without an explicit daemon block", () => {
    const raw = {
      schemaVersion: 1,
      enabled: true,
      triggerMode: "profile",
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

    const parsed = SubmuxConfigSchema.parse(raw);
    expect(parsed.daemon.idleExitMs).toBe(600_000);
    expect(parsed.daemon.cancelGraceMs).toBe(3_000);
    expect(parsed.ui.locale).toBe("zh-CN");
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
