import path from "node:path";
import { inspectHost } from "./managed.js";
import {
  mergeJsonMcpServer,
  readPluginTemplateFile,
  readSharedLogoSvg,
  readSharedSkillMd
} from "./fs-utils.js";
import type { HostInstallContext, HostInstallStatus, HostIntegration, InitTargetResult } from "./types.js";

export const antigravityHost: HostIntegration = {
  id: "antigravity",
  displayName: "Antigravity IDE / agy",
  uiCapability: "mcp-app-native",
  uiSummary: "Native embedded MCP App panel (aux_pane + global) & localhost Web Console",
  pluginDir: "plugins/antigravity",

  install(ctx: HostInstallContext): InitTargetResult {
    const pluginDir = path.join(ctx.homeDir, ".gemini", "config", "plugins", "submux");
    const pluginJson = readPluginTemplateFile(ctx.pluginsRootDir, "antigravity", "plugin.json");
    const agentsRuleMd = readPluginTemplateFile(
      ctx.pluginsRootDir,
      "antigravity",
      "rules",
      "AGENTS.md"
    );
    const logoSvg = readSharedLogoSvg(ctx.pluginsRootDir);
    const skillMd = readSharedSkillMd(ctx.pluginsRootDir);

    const { writeTemplate: writeFileIdempotent } = ctx;
    const files = [
      writeFileIdempotent(path.join(pluginDir, "plugin.json"), pluginJson, { dryRun: ctx.dryRun }),
      mergeJsonMcpServer(
        path.join(pluginDir, "mcp_config.json"),
        { command: ctx.mcpCommand.command, args: ctx.mcpCommand.args },
        { dryRun: ctx.dryRun }
      ),
      writeFileIdempotent(path.join(pluginDir, "assets", "logo.svg"), logoSvg, { dryRun: ctx.dryRun }),
      writeFileIdempotent(path.join(pluginDir, "rules", "AGENTS.md"), agentsRuleMd, {
        dryRun: ctx.dryRun
      }),
      writeFileIdempotent(path.join(pluginDir, "skills", "submux", "SKILL.md"), skillMd, {
        dryRun: ctx.dryRun
      })
    ];

    return { target: this.id, files };
  },

  inspect(homeDir: string): HostInstallStatus {
    const pluginDir = path.join(homeDir, ".gemini", "config", "plugins", "submux");
    const configPath = path.join(pluginDir, "mcp_config.json");
    const skillPath = path.join(pluginDir, "skills", "submux", "SKILL.md");
    return inspectHost(this, homeDir, configPath, skillPath);
  }
};
