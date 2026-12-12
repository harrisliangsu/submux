import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AdapterRegistry, type BackendAdapter } from "../src/adapters/types.js";
import { CapabilityCatalog } from "../src/daemon/capability-catalog.js";
import { seedFreshConfigFromProbes } from "../src/daemon/config-seed.js";
import { createDaemonServer, type DaemonServer } from "../src/daemon/server.js";
import { createDefaultConfig } from "../src/shared/schema.js";
import type { BackendProbeResult, PermissionLevel } from "../src/shared/types.js";

const tempDirs: string[] = [];
const activeServers: DaemonServer[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-seed-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeProbe(overrides: Partial<BackendProbeResult> & { backend: string }): BackendProbeResult {
  return {
    available: true,
    status: "ready",
    supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
    models: [],
    probedAt: new Date().toISOString(),
    ...overrides
  };
}

function makeStubAdapter(probeResult: BackendProbeResult): BackendAdapter {
  return {
    id: probeResult.backend,
    supportedPermissions: probeResult.supportedPermissions as readonly PermissionLevel[],
    probe: async () => structuredClone(probeResult),
    run: async () => ({ resultText: "ok" })
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.stop("manual");
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Dynamic first-run config seeding", () => {
  it("seeds defaults and built-in profiles to OpenCode when Codex is not installed", () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const config = createDefaultConfig();

    const probes: Record<string, BackendProbeResult> = {
      codex: makeProbe({ backend: "codex", available: false, status: "not_installed", models: [] }),
      opencode: makeProbe({
        backend: "opencode",
        supportedPermissions: ["workspace-write", "workspace-exec", "full-access"],
        models: [
          { slug: "opencode/qwen3.6-plus-free", displayName: "qwen3.6-plus-free", supportedReasoningEfforts: [] },
          { slug: "opencode/glm-5.3-free", displayName: "glm-5.3-free", supportedReasoningEfforts: [] }
        ]
      })
    };

    const result = seedFreshConfigFromProbes(config, probes, catalog);
    expect(result.seeded).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.config.defaults.backend).toBe("opencode");
    expect(["opencode/qwen3.6-plus-free", "opencode/glm-5.3-free"]).toContain(
      result.config.defaults.model
    );
    expect(result.config.concurrency.backendLimits).toEqual({ opencode: 2 });

    // Built-in profiles should all point to opencode with valid supported permissions
    for (const profile of result.config.profiles) {
      expect(profile.backend).toBe("opencode");
      expect(probes.opencode!.supportedPermissions).toContain(profile.permission);
    }
    // Since opencode doesn't support read-only, review/research clamp to workspace-write (never exceeding ceiling)
    expect(result.config.profiles.find((p) => p.id === "review")?.permission).toBe("workspace-write");
    expect(result.config.profiles.find((p) => p.id === "research")?.permission).toBe("workspace-write");
  });

  it("seeds read-only built-in profiles to a read-only capable CLI when primary CLI lacks read-only", () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const config = createDefaultConfig();

    const probes: Record<string, BackendProbeResult> = {
      codex: makeProbe({ backend: "codex", available: false, status: "not_installed", models: [] }),
      kimi: makeProbe({
        backend: "kimi",
        supportedPermissions: ["workspace-write", "workspace-exec", "full-access"],
        models: [
          { slug: "kimi-k2.5", displayName: "kimi-k2.5", supportedReasoningEfforts: ["low", "medium", "high"] }
        ]
      }),
      agy: makeProbe({
        backend: "agy",
        supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
        models: [
          { slug: "gemini-3.5-pro", displayName: "gemini-3.5-pro", supportedReasoningEfforts: ["low", "medium", "high"] }
        ]
      })
    };

    const result = seedFreshConfigFromProbes(config, probes, catalog);
    expect(result.seeded).toBe(true);
    expect(result.changed).toBe(true);
    const review = result.config.profiles.find((p) => p.id === "review")!;
    const research = result.config.profiles.find((p) => p.id === "research")!;
    expect(review.backend).toBe("agy");
    expect(review.permission).toBe("read-only");
    expect(research.backend).toBe("agy");
    expect(research.permission).toBe("read-only");
  });

  it("re-seeds models for Codex users whose account exposes gpt-5.4 instead of gpt-6.2-sol", () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const config = createDefaultConfig();

    const probes: Record<string, BackendProbeResult> = {
      codex: makeProbe({
        backend: "codex",
        models: [
          { slug: "gpt-5.4", displayName: "gpt-5.4", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] },
          { slug: "gpt-5.4-mini", displayName: "gpt-5.4-mini", supportedReasoningEfforts: ["low", "medium", "high"] }
        ]
      })
    };

    const result = seedFreshConfigFromProbes(config, probes, catalog);
    expect(result.seeded).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.config.defaults.backend).toBe("codex");
    expect(["gpt-5.4", "gpt-5.4-mini"]).toContain(result.config.defaults.model);
    for (const p of result.config.profiles) {
      expect(p.backend).toBe("codex");
      const m = probes.codex!.models.find((item) => item.slug === p.model)!;
      expect(m).toBeDefined();
      expect(m.supportedReasoningEfforts).toContain(p.reasoningEffort);
    }
  });

  it("keeps default config untouched when Codex already exposes default catalog models", () => {
    const dir = makeTempDir();
    const catalog = new CapabilityCatalog(dir);
    const config = createDefaultConfig();

    const probes: Record<string, BackendProbeResult> = {
      codex: makeProbe({
        backend: "codex",
        models: [
          { slug: "gpt-6.2-sol", displayName: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"] },
          { slug: "gpt-6.2-astra", displayName: "gpt-6.2-astra", supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"] }
        ]
      })
    };

    const result = seedFreshConfigFromProbes(config, probes, catalog);
    expect(result.seeded).toBe(true);
    expect(result.changed).toBe(false);
    expect(result.config.defaults.model).toBe("gpt-6.2-sol");
  });

  it.each(["", "?view=status"])("seeds only fresh configs on /api/snapshot%s", async (query) => {
    const dir = makeTempDir();
    const dataDir = path.join(dir, "fresh-data");

    const registry = new AdapterRegistry();
    registry.register(
      makeStubAdapter(
        makeProbe({ backend: "codex", available: false, status: "not_installed", models: [] })
      )
    );
    registry.register(
      makeStubAdapter(
        makeProbe({
          backend: "agy",
          models: [
            { slug: "gemini-3.5-pro", displayName: "gemini-3.5-pro", supportedReasoningEfforts: ["low", "medium", "high"] }
          ]
        })
      )
    );

    // 1. Fresh install: no config.json on disk -> auto-seeds to agy!
    const daemon1 = createDaemonServer({
      dataDir,
      adapters: registry,
      idleExitMsOverride: 60_000
    });
    activeServers.push(daemon1);
    const lock1 = await daemon1.start();
    const snapRes = await fetch(`http://127.0.0.1:${lock1.port}/api/snapshot${query}`, {
      headers: { Authorization: `Bearer ${lock1.token}` }
    });
    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as {
      config: { defaults: { backend: string; model: string }; profiles: Array<{ backend: string; model: string }> };
    };
    if (query) expect(snap).not.toHaveProperty("backends");
    expect(snap.config.defaults.backend).toBe("agy");
    expect(snap.config.defaults.model).toBe("gemini-3.5-pro");
    expect(snap.config.profiles.every((p) => p.backend === "agy" && p.model === "gemini-3.5-pro")).toBe(true);
    await daemon1.stop("manual");

    // 2. Existing user config.json: explicitly saved as codex -> restarting daemon MUST NOT overwrite!
    const existingDir = path.join(dir, "existing-data");
    fs.mkdirSync(existingDir, { recursive: true });
    const customConfig = createDefaultConfig();
    customConfig.defaults.backend = "codex";
    customConfig.defaults.model = "my-custom-pinned-model";
    fs.writeFileSync(path.join(existingDir, "config.json"), JSON.stringify(customConfig, null, 2));

    const daemon2 = createDaemonServer({
      dataDir: existingDir,
      adapters: registry,
      idleExitMsOverride: 60_000
    });
    activeServers.push(daemon2);
    const lock2 = await daemon2.start();
    const snapRes2 = await fetch(`http://127.0.0.1:${lock2.port}/api/snapshot${query}`, {
      headers: { Authorization: `Bearer ${lock2.token}` }
    });
    expect(snapRes2.status).toBe(200);
    const snap2 = (await snapRes2.json()) as {
      config: { defaults: { backend: string; model: string } };
    };
    expect(snap2.config.defaults.backend).toBe("codex");
    expect(snap2.config.defaults.model).toBe("my-custom-pinned-model");
  });
});
