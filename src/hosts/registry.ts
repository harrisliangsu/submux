import os from "node:os";
import path from "node:path";
import { antigravityHost } from "./antigravity.js";
import { codexHost } from "./codex.js";
import { classifyCommand, resolveLaunchMode, resolveMcpCommand } from "./binding.js";
import { DEFAULT_MCP_COMMAND, resolvePluginsRootDir } from "./fs-utils.js";
import { manageTemplates } from "./managed.js";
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
    options.mcpCommand ?? resolveMcpCommand(options.local ? "local" : resolveLaunchMode());
  const dryRun = options.dryRun ?? false;

  const targets: HostId[] =
    options.target === "all" ? [...HOST_IDS] : [options.target];

  return targets.map((target) => {
    const host = getHostIntegration(target);
    const status = host.inspect(homeDir);
    const skip = (reason: string): InitTargetResult => ({
      target, files: [{ path: status.configPath, action: "skipped", reason }]
    });
    const unsafe = status.drift.find((reason) =>
      ["invalid", "custom", "linked", "unreadable-state"].includes(reason)
    );
    if (unsafe) return skip(unsafe);
    if (status.pinnedVersion && (options.update || !options.migratePinned)) return skip("version-pinned");

    let command = mcpCommand;
    if (options.update) {
      if (status.binding === "missing") return skip("not-installed");
      if (status.binding === "local") return skip("local");
      if (!status.managed) return skip("unmanaged");
      if (status.binding === "npx") command = DEFAULT_MCP_COMMAND;
      if (status.binding === "global" && classifyCommand(command) !== "global") {
        return skip("global-required");
      }
    }
    const templates = manageTemplates(homeDir, target, command, options);
    const result = host.install({
      homeDir, pluginsRootDir, mcpCommand: command, dryRun,
      skill: templates.skill, writeTemplate: templates.writeTemplate
    });
    result.files.push(templates.save());
    return result;
  });
}

export function inspectAllHosts(homeDir = os.homedir()): HostInstallStatus[] {
  const resolvedHome = path.resolve(homeDir);
  return HOST_LIST.map((host) => host.inspect(resolvedHome));
}
