#!/usr/bin/env node
import fs from "node:fs";
import { createDefaultAdapterRegistry } from "../adapters/registry.js";
import { previewAutoRoute } from "../daemon/auto-router.js";
import { CapabilityCatalog } from "../daemon/capability-catalog.js";
import {
  ensureDaemonRunning,
  probeDaemonHealth,
  readDaemonLock,
  resolveSubmuxHome
} from "../daemon/lifecycle.js";
import { runRoutingReplay } from "../daemon/replay.js";
import { createDaemonServer } from "../daemon/server.js";
import { RunStore } from "../daemon/store.js";
import { TelemetryLedger } from "../daemon/telemetry.js";
import { DaemonClient } from "../mcp/daemon-client.js";
import { resolveDefaultUiHtmlPath, runStdioMcpServer } from "../mcp/server.js";
import { openLoopbackUrlInBrowser } from "../shared/browser-open.js";
import {
  AUTO_ROUTING_STRATEGIES,
  AutoRoutingStrategySchema,
  BENCHMARK_PRESETS,
  BenchmarkPresetSchema,
  PermissionLevelSchema,
  SUBMUX_VERSION
} from "../shared/schema.js";
import {
  INIT_TARGETS,
  inspectHostInstallations,
  runInit,
  type InitTarget
} from "./init.js";

function parseFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) {
    return undefined;
  }
  return args[idx + 1];
}

async function runDaemonCommand(args: string[]): Promise<void> {
  const dataDir = resolveSubmuxHome(parseFlagValue(args, "--data-dir"));
  const portRaw = parseFlagValue(args, "--port");
  const idleRaw = parseFlagValue(args, "--idle-exit-ms");
  const version = parseFlagValue(args, "--version-override") ?? SUBMUX_VERSION;

  const port = portRaw !== undefined ? Number.parseInt(portRaw, 10) : 0;
  const idleExitMsOverride =
    idleRaw !== undefined ? Number.parseInt(idleRaw, 10) : undefined;

  const adapters = createDefaultAdapterRegistry();

  const daemon = createDaemonServer({
    dataDir,
    port: Number.isFinite(port) ? port : 0,
    version,
    adapters,
    uiHtmlPath: resolveDefaultUiHtmlPath(),
    ...(idleExitMsOverride !== undefined && Number.isFinite(idleExitMsOverride)
      ? { idleExitMsOverride }
      : {}),
    onShutdown: () => {
      process.exitCode = 0;
    }
  });

  const handleSignal = (): void => {
    void daemon.stop("signal");
  };
  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);

  await daemon.start();
}

async function runMcpCommand(args: string[]): Promise<void> {
  const dataDir = parseFlagValue(args, "--data-dir");
  await runStdioMcpServer({
    ...(dataDir ? { dataDir: resolveSubmuxHome(dataDir) } : {}),
    uiHtmlPath: resolveDefaultUiHtmlPath()
  });
}

async function runUiCommand(args: string[]): Promise<void> {
  const dataDir = resolveSubmuxHome(parseFlagValue(args, "--data-dir"));
  const noOpen = args.includes("--no-open");
  const { lock } = await ensureDaemonRunning({ dataDir });
  const url = `http://127.0.0.1:${lock.port}/#token=${lock.token}`;
  console.log(`Submux Localhost Web UI: ${url}`);
  if (!noOpen) {
    openLoopbackUrlInBrowser(url);
  }
}

async function runInitCommand(args: string[]): Promise<void> {
  const rawArg = parseFlagValue(args, "--target") ?? "antigravity";
  const targetRaw = rawArg === "agy" ? "antigravity" : rawArg;
  const homeDir = parseFlagValue(args, "--home");
  const dryRun = args.includes("--dry-run");
  const local = args.includes("--local");

  if (targetRaw !== "all" && !INIT_TARGETS.includes(targetRaw as InitTarget)) {
    throw new Error(
      `Invalid --target '${rawArg}'. Expected one of: ${INIT_TARGETS.join(", ")}, agy, all.`
    );
  }

  const results = runInit({
    target: targetRaw as InitTarget | "all",
    ...(homeDir ? { homeDir } : {}),
    local,
    dryRun
  });

  console.log(
    JSON.stringify(
      {
        dryRun,
        local,
        results
      },
      null,
      2
    )
  );
}

async function runDoctorCommand(args: string[]): Promise<void> {
  const dataDir = resolveSubmuxHome(parseFlagValue(args, "--data-dir"));
  const homeDir = parseFlagValue(args, "--home");
  const uiPath = resolveDefaultUiHtmlPath();
  const uiExists = fs.existsSync(uiPath);
  const uiBytes = uiExists ? fs.statSync(uiPath).size : 0;

  const lock = readDaemonLock(dataDir);
  const health = lock ? await probeDaemonHealth(lock) : undefined;

  const adapters = createDefaultAdapterRegistry();
  const backends = await adapters.probeAll({ force: true });

  const hosts = inspectHostInstallations(homeDir);

  console.log(
    JSON.stringify(
      {
        version: SUBMUX_VERSION,
        node: process.version,
        platform: process.platform,
        dataDir,
        uiBundle: {
          path: uiPath,
          built: uiExists,
          bytes: uiBytes
        },
        daemon: health
          ? { running: true, pid: health.pid, port: health.port, version: health.version }
          : { running: false, staleLock: Boolean(lock) },
        backends,
        hosts
      },
      null,
      2
    )
  );
}

async function runStatusCommand(args: string[]): Promise<void> {
  const dataDir = resolveSubmuxHome(parseFlagValue(args, "--data-dir"));
  const lock = readDaemonLock(dataDir);
  if (!lock) {
    console.log(JSON.stringify({ running: false, dataDir }, null, 2));
    return;
  }
  const health = await probeDaemonHealth(lock);
  if (!health) {
    console.log(JSON.stringify({ running: false, staleLock: true, dataDir }, null, 2));
    return;
  }
  console.log(JSON.stringify({ running: true, dataDir, health }, null, 2));
}

async function runSyncBenchmarksCommand(args: string[]): Promise<void> {
  const dataDir = resolveSubmuxHome(parseFlagValue(args, "--data-dir"));
  const url = parseFlagValue(args, "--url");
  const filePath = parseFlagValue(args, "--file");
  const presetRaw = parseFlagValue(args, "--preset");
  const preset = presetRaw ? BenchmarkPresetSchema.parse(presetRaw) : undefined;
  const req = {
    ...(preset ? { preset } : {}),
    ...(url ? { url } : {}),
    ...(filePath ? { filePath } : {})
  };

  // When a live submuxd instance is running for this dataDir, route through it so connected UIs refresh immediately.
  const lock = readDaemonLock(dataDir);
  const health = lock ? await probeDaemonHealth(lock) : undefined;
  if (lock && health) {
    const client = new DaemonClient({ dataDir, lock });
    const res = await client.syncBenchmarks(req);
    console.log(
      JSON.stringify(
        {
          dataDir,
          viaDaemon: true,
          syncedCount: res.syncedCount,
          syncedAt: res.syncedAt,
          syncSource: res.syncSource,
          syncSourceLabel: res.syncSourceLabel
        },
        null,
        2
      )
    );
    return;
  }

  const catalog = new CapabilityCatalog(dataDir);
  const result = await catalog.syncBenchmarks(req);
  console.log(
    JSON.stringify(
      {
        dataDir,
        viaDaemon: false,
        filePath: catalog.filePath,
        ...result
      },
      null,
      2
    )
  );
}

async function runPreviewCommand(args: string[]): Promise<void> {
  const dataDir = resolveSubmuxHome(parseFlagValue(args, "--data-dir"));
  const permissionRaw = parseFlagValue(args, "--permission");
  const permission = permissionRaw ? PermissionLevelSchema.parse(permissionRaw) : undefined;
  const promptFlag = parseFlagValue(args, "--prompt");
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === "--data-dir" || token === "--permission" || token === "--prompt") {
      i++;
      continue;
    }
    if (!token.startsWith("--")) {
      positional.push(token);
    }
  }
  const prompt = (promptFlag ?? positional.join(" ")).trim();
  if (!prompt) {
    throw new Error("Usage: submux preview \"<prompt>\" [--permission read-only|workspace-write|workspace-exec]");
  }

  const req = {
    prompt,
    ...(permission ? { permission } : {})
  };

  // Prefer the live daemon when running so probes, synced benchmarks, and telemetry match identically.
  const lock = readDaemonLock(dataDir);
  const health = lock ? await probeDaemonHealth(lock) : undefined;
  if (lock && health) {
    const client = new DaemonClient({ dataDir, lock });
    const { preview } = await client.previewRouting(req);
    console.log(JSON.stringify(preview, null, 2));
    return;
  }

  const store = new RunStore({ dataDir, recoverOnLoad: false });
  const config = store.loadOrCreateConfig();
  const catalog = new CapabilityCatalog(dataDir);
  const telemetry = new TelemetryLedger(dataDir);
  const adapters = createDefaultAdapterRegistry();
  const allProbes = await adapters.probeAll({ force: false });

  const preview = await previewAutoRoute({
    config,
    request: req,
    catalog,
    getBackendProbe: (id) => allProbes[id],
    getAllBackendProbes: () => allProbes,
    telemetrySummary: telemetry.getSummary(),
    telemetryRecords: telemetry.listRecent(200)
  });
  console.log(JSON.stringify(preview, null, 2));
}

async function runReplayCommand(args: string[]): Promise<void> {
  const dataDir = resolveSubmuxHome(parseFlagValue(args, "--data-dir"));
  const strategyRaw = parseFlagValue(args, "--strategy");
  const strategy = strategyRaw ? AutoRoutingStrategySchema.parse(strategyRaw) : undefined;
  const noEmpirical = args.includes("--no-empirical");

  const store = new RunStore({ dataDir, recoverOnLoad: false });
  const config = store.loadOrCreateConfig();
  const catalog = new CapabilityCatalog(dataDir);
  const telemetry = new TelemetryLedger(dataDir);
  const adapters = createDefaultAdapterRegistry();
  const allProbes = await adapters.probeAll({ force: false }).catch(() => ({}));

  const report = await runRoutingReplay({
    config,
    catalog,
    ...(Object.keys(allProbes).length > 0 ? { allProbes } : {}),
    telemetrySummary: telemetry.getSummary(),
    telemetryRecords: telemetry.listRecent(200),
    ...(strategy ? { strategy } : {}),
    ...(noEmpirical ? { useEmpiricalCalibration: false } : {})
  });
  console.log(JSON.stringify(report, null, 2));
}

async function main(): Promise<void> {
  const [, , command = "help", ...rest] = process.argv;
  const versionHeader = `submux v${SUBMUX_VERSION}`;

  switch (command) {
    case "--version":
    case "-v":
      console.log(versionHeader);
      return;
    case "daemon":
      await runDaemonCommand(rest);
      return;
    case "mcp":
      await runMcpCommand(rest);
      return;
    case "ui":
      await runUiCommand(rest);
      return;
    case "init":
      await runInitCommand(rest);
      return;
    case "status":
      await runStatusCommand(rest);
      return;
    case "doctor":
      await runDoctorCommand(rest);
      return;
    case "sync-benchmarks":
      await runSyncBenchmarksCommand(rest);
      return;
    case "preview":
      await runPreviewCommand(rest);
      return;
    case "replay":
      await runReplayCommand(rest);
      return;
    default:
      console.log(
        [
          versionHeader,
          "Usage:",
          "  submux --version | -v",
          "  submux daemon [--data-dir <dir>] [--port <port>] [--idle-exit-ms <ms>]",
          "  submux mcp [--data-dir <dir>]",
          "  submux ui [--data-dir <dir>] [--no-open]",
          `  submux init --target <${INIT_TARGETS.join("|")}|all> [--local] [--dry-run]`,
          "  submux status [--data-dir <dir>]",
          "  submux doctor [--data-dir <dir>]",
          `  submux sync-benchmarks [--preset ${BENCHMARK_PRESETS.join("|")}] [--url <url>] [--file <path>] [--data-dir <dir>]`,
          "  submux preview \"<prompt>\" [--permission <level>] [--data-dir <dir>]",
          `  submux replay [--strategy ${AUTO_ROUTING_STRATEGIES.join("|")}] [--no-empirical] [--data-dir <dir>]`
        ].join("\n")
      );
  }
}

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
