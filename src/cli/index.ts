#!/usr/bin/env node
import fs from "node:fs";
import { CodexCliAdapter } from "../adapters/codex-cli.js";
import { AdapterRegistry } from "../adapters/types.js";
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
import { resolveDefaultUiHtmlPath, runStdioMcpServer } from "../mcp/server.js";
import { openLoopbackUrlInBrowser } from "../shared/browser-open.js";
import { AutoRoutingStrategySchema, SUBMUX_VERSION } from "../shared/schema.js";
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

  const adapters = new AdapterRegistry();
  adapters.register(new CodexCliAdapter());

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
  const targetRaw = parseFlagValue(args, "--target") ?? "antigravity";
  const homeDir = parseFlagValue(args, "--home");
  const dryRun = args.includes("--dry-run");
  const local = args.includes("--local");

  if (targetRaw !== "all" && !INIT_TARGETS.includes(targetRaw as InitTarget)) {
    throw new Error(
      `Invalid --target '${targetRaw}'. Expected one of: ${INIT_TARGETS.join(", ")}, all.`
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

  const codex = new CodexCliAdapter();
  const codexProbe = await codex.probe({ force: true });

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
        backends: {
          codex: codexProbe
        },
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
  const catalog = new CapabilityCatalog(dataDir);
  const result = await catalog.syncBenchmarks({
    ...(presetRaw === "swe-bench" ? { preset: "swe-bench" } : {}),
    ...(url ? { url } : {}),
    ...(filePath ? { filePath } : {})
  });
  console.log(
    JSON.stringify(
      {
        dataDir,
        filePath: catalog.filePath,
        ...result
      },
      null,
      2
    )
  );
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
  const codex = new CodexCliAdapter();
  const probe = await codex.probe({ force: false }).catch(() => undefined);

  const report = await runRoutingReplay({
    config,
    catalog,
    ...(probe?.available ? { probe } : {}),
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
          "  submux init --target <antigravity|codex|claude|cursor|all> [--local] [--dry-run]",
          "  submux status [--data-dir <dir>]",
          "  submux doctor [--data-dir <dir>]",
          "  submux sync-benchmarks [--preset swe-bench] [--url <url>] [--file <path>] [--data-dir <dir>]",
          "  submux replay [--strategy balanced|quality|fast] [--no-empirical] [--data-dir <dir>]"
        ].join("\n")
      );
  }
}

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
