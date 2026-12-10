import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build as viteBuild } from "vite";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { AdapterRegistry } from "../src/adapters/types.js";
import { createDaemonServer, type DaemonServer } from "../src/daemon/server.js";
import { HttpDaemonTransport } from "../ui/src/transport/http-daemon.js";
import type { BackendProbeResult, RunExecutionResult } from "../src/shared/types.js";

const APP_HTML_PATH = path.resolve("dist/ui/app.html");

beforeAll(async () => {
  if (!fs.existsSync(APP_HTML_PATH)) {
    await viteBuild({
      configFile: path.resolve("ui/vite.config.ts"),
      logLevel: "silent"
    });
  }
});

const tempDirs: string[] = [];
const activeServers: DaemonServer[] = [];

function makeTempDir(prefix = "submux-ui-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.stop("manual");
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Single-file UI bundle & HttpDaemonTransport E2E (Invariant 9)", () => {
  it("builds a self-contained single-file dist/ui/app.html compatible with default-src 'none' CSP", () => {
    const appHtmlPath = path.resolve("dist/ui/app.html");
    expect(fs.existsSync(appHtmlPath)).toBe(true);

    const html = fs.readFileSync(appHtmlPath, "utf8");
    const sizeBytes = Buffer.byteLength(html, "utf8");

    // Well below 10 MiB MCP App limit.
    expect(sizeBytes).toBeGreaterThan(10_000);
    expect(sizeBytes).toBeLessThan(3 * 1024 * 1024);

    // Zero external scripts, stylesheets, or font links (strict default-src 'none' CSP).
    expect(/<script[^>]+src=/i.test(html)).toBe(false);
    expect(/<link[^>]+href=/i.test(html)).toBe(false);

    // Inherits official MCP App host CSS variables.
    expect(html).toContain("--color-background-primary");
    expect(html).toContain("--color-text-primary");
    expect(html).toContain("--font-sans");

    // Never relies on localStorage (Invariant 9).
    expect(html).not.toContain("localStorage");
  });

  it("executes all interactive UI transport actions against live DaemonServer and serves HTML + 204 favicon", async () => {
    const dataDir = makeTempDir();
    const runGate = createDeferred<RunExecutionResult>();
    const registry = new AdapterRegistry();

    registry.register({
      id: "codex",
      supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
      async probe(): Promise<BackendProbeResult> {
        return {
          backend: "codex",
          available: true,
          binaryPath: "/usr/local/bin/codex",
          version: "0.42.0-ui-test",
          supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
          models: [
            { slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high"] },
            { slug: "gpt-6.2-astra", supportedReasoningEfforts: ["medium", "high", "max"] }
          ],
          probedAt: new Date().toISOString()
        };
      },
      async run(req, onEvent) {
        onEvent({ type: "phase", message: `started:${req.prompt}` });
        if (req.prompt.includes("HOLD")) {
          return runGate.promise;
        }
        onEvent({ type: "diff_summary", message: "update: src/app.ts" });
        return {
          resultText: `ok:${req.prompt}`,
          diffSummary: "update: src/app.ts"
        };
      }
    });

    const daemon = createDaemonServer({
      dataDir,
      adapters: registry,
      uiHtmlPath: path.resolve("dist/ui/app.html"),
      idleExitMsOverride: 60_000
    });
    activeServers.push(daemon);
    const lock = await daemon.start();

    // GET / serves single-file HTML; GET /favicon.ico returns 204 without auth noise.
    const indexRes = await fetch(`http://127.0.0.1:${lock.port}/`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("content-type")).toContain("text/html");
    expect(await indexRes.text()).toContain("Submux Control Plane");

    const favRes = await fetch(`http://127.0.0.1:${lock.port}/favicon.ico`);
    expect(favRes.status).toBe(204);

    // Connect HttpDaemonTransport and test every interactive flow.
    const transport = new HttpDaemonTransport({
      baseUrl: `http://127.0.0.1:${lock.port}`,
      token: lock.token
    });
    let liveUpdates = 0;
    const unsub = transport.onLiveUpdate(() => {
      liveUpdates++;
    });
    await transport.connect();

    try {
      // 1. Probe backends.
      const probed = await transport.probeBackends(true);
      expect(probed.codex?.available).toBe(true);
      expect(probed.codex?.models.map((m) => m.slug)).toContain("gpt-6.2-sol");

      // 2. Seed completed, running, and queued runs.
      const done = daemon.scheduler.enqueue({
        prompt: "completed task",
        cwd: dataDir,
        profileId: "review",
        backend: "codex",
        model: "gpt-6.2-astra",
        reasoningEffort: "max",
        permission: "read-only"
      });
      await daemon.scheduler.wait({ runIds: [done.run.runId], waitMs: 2_000 });

      const active = daemon.scheduler.enqueue({
        prompt: "HOLD active write",
        cwd: dataDir,
        profileId: "coding",
        backend: "codex",
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
        permission: "workspace-write"
      });
      const queued = daemon.scheduler.enqueue({
        prompt: "HOLD queued write",
        cwd: dataDir,
        profileId: "coding",
        backend: "codex",
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
        permission: "workspace-write"
      });

      const snap = await transport.getSnapshot();
      expect(snap.concurrency.running).toBe(1);
      expect(snap.concurrency.queued).toBe(1);

      // 3. On-demand run detail loads streaming logs & diff.
      const detail = await transport.getRunDetail(done.run.runId);
      expect(detail.run.diffSummary).toBe("update: src/app.ts");
      expect(detail.events.some((e) => e.type === "phase")).toBe(true);

      // 4. Stop queued run via transport.
      const stopRes = await transport.cancelRun(queued.run.runId);
      expect(stopRes.cancelled).toBe(true);
      expect(stopRes.run.status).toBe("cancelled");

      // 5. Eager config save (disable profile + add custom profile `docs`).
      const nextCfg = structuredClone(snap.config);
      nextCfg.profiles.find((p) => p.id === "research")!.enabled = false;
      nextCfg.profiles.push({
        id: "docs",
        name: "Documentation",
        builtin: false,
        enabled: true,
        whenToUse: "Write API docs",
        backend: "codex",
        model: "gpt-6.2-sol",
        reasoningEffort: "medium",
        permission: "workspace-write"
      });
      const saved = await transport.saveConfig(nextCfg);
      expect(saved.profiles.find((p) => p.id === "research")?.enabled).toBe(false);
      expect(saved.profiles.some((p) => p.id === "docs")).toBe(true);

      // 6. Clear finished protects running task while removing completed/cancelled runs.
      const cleared = await transport.clearFinished();
      expect(cleared.removedRunIds).toContain(done.run.runId);
      expect(cleared.removedRunIds).not.toContain(active.run.runId);

      // Complete active run and confirm SSE received live notifications.
      runGate.resolve({ resultText: "finished" });
      await daemon.scheduler.wait({ runIds: [active.run.runId], waitMs: 2_000 });
      await sleep(30);
      expect(liveUpdates).toBeGreaterThan(0);
    } finally {
      unsub();
      transport.disconnect();
    }
  });

  it("tears down McpAppTransport cleanly when disconnect() is called mid-handshake", async () => {
    const listeners = new Set<(...args: unknown[]) => void>();
    const posted: unknown[] = [];
    const fakeWindow = {
      parent: {
        postMessage(msg: unknown) {
          posted.push(msg);
        }
      },
      addEventListener(type: string, fn: (...args: unknown[]) => void) {
        if (type === "message") listeners.add(fn);
      },
      removeEventListener(type: string, fn: (...args: unknown[]) => void) {
        if (type === "message") listeners.delete(fn);
      }
    };

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = fakeWindow;
    try {
      const mcpTransportModulePath = "../ui/src/transport/mcp-app.js";
      const { McpAppTransport } = (await import(mcpTransportModulePath)) as {
        McpAppTransport: new () => { connect(): Promise<void>; disconnect(): void };
      };
      const transport = new McpAppTransport();
      const connectPromise = transport.connect().catch(() => {});
      await sleep(10);
      expect(listeners.size).toBeGreaterThan(0);

      // Disconnect while ui/initialize handshake is still pending.
      transport.disconnect();
      await connectPromise;
      expect(listeners.size).toBe(0);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
