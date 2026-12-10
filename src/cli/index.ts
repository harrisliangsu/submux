#!/usr/bin/env node
import { spawn } from "node:child_process";
import { CodexCliAdapter } from "../adapters/codex-cli.js";
import { AdapterRegistry } from "../adapters/types.js";
import {
  ensureDaemonRunning,
  probeDaemonHealth,
  readDaemonLock,
  resolveSubmuxHome
} from "../daemon/lifecycle.js";
import { createDaemonServer } from "../daemon/server.js";
import { resolveDefaultUiHtmlPath, runStdioMcpServer } from "../mcp/server.js";
import { SUBMUX_VERSION } from "../shared/schema.js";

function parseFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) {
    return undefined;
  }
  return args[idx + 1];
}

function tryOpenBrowser(url: string): void {
  const [cmd, cmdArgs] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, cmdArgs, {
      detached: true,
      stdio: "ignore",
      shell: false,
      windowsHide: true
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // URL is already printed to stdout as fallback.
  }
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
    tryOpenBrowser(url);
  }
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

async function main(): Promise<void> {
  const [, , command = "help", ...rest] = process.argv;

  switch (command) {
    case "daemon":
      await runDaemonCommand(rest);
      return;
    case "mcp":
      await runMcpCommand(rest);
      return;
    case "ui":
      await runUiCommand(rest);
      return;
    case "status":
      await runStatusCommand(rest);
      return;
    case "init":
    case "doctor":
      console.error(`submux ${command} is scheduled for milestone M4.`);
      process.exitCode = 1;
      return;
    default:
      console.log(
        `submux v${SUBMUX_VERSION}\nUsage: submux <daemon|mcp|ui|status|init|doctor>`
      );
  }
}

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
