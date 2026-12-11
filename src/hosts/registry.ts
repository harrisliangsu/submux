import os from "node:os";
import path from "node:path";
import { antigravityHost } from "./antigravity.js";
import { codexHost } from "./codex.js";
import {
  DEFAULT_MCP_COMMAND,
  createLocalMcpCommand,
  resolvePluginsRootDir
} from "./fs-utils.js";
import { grokHost } from "./grok.js";
import { kimiHost } from "./kimi.js";
import { opencodeHost } from "./opencode.js";
import {
  HOST_IDS,
  type HostId,
  type HostInstallStatus,
  type HostIntegration,
  type InitTargetOptions,
  type InitTargetResult
} from "./types.js";

const HOST_LIST: readonly HostIntegration[] = [
  antigravityHost,
  codexHost,
  kimiHost,
  grokHost,
  opencodeHost
];

const HOST_MAP = new Map<HostId, HostIntegration>(HOST_LIST.map((h) => [h.id, h]));

export function listHostIntegrations(): readonly HostIntegration[] {
  return HOST_LIST;
}

export function getHostIntegration(id: HostId): HostIntegration {
  const host = HOST_MAP.get(id);
  if (!host) {
    throw new Error(`Unsupported host integration: ${id}`);
  }
  return host;
}

export function installHostTargets(options: InitTargetOptions): InitTargetResult[] {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const pluginsRootDir = path.resolve(options.pluginTemplateDir ?? resolvePluginsRootDir());
  const mcpCommand =
    options.mcpCommand ?? (options.local ? createLocalMcpCommand() : DEFAULT_MCP_COMMAND);
  const dryRun = options.dryRun ?? false;

  const targets: HostId[] =
    options.target === "all" ? [...HOST_IDS] : [options.target];

  return targets.map((targetId) =>
    getHostIntegration(targetId).install({
      homeDir,
      pluginsRootDir,
      mcpCommand,
      dryRun
    })
  );
}

export function inspectAllHosts(homeDir = os.homedir()): HostInstallStatus[] {
  const resolvedHome = path.resolve(homeDir);
  return HOST_LIST.map((host) => host.inspect(resolvedHome));
}
