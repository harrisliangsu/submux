import path from "node:path";
import { inspectHost } from "./managed.js";
import { mergeOpenCodeMcpServer, readSharedSkillMd } from "./fs-utils.js";
import type { HostInstallContext, HostInstallStatus, HostIntegration, InitTargetResult } from "./types.js";

export const opencodeHost: HostIntegration = {
  id: "opencode",
  displayName: "OpenCode",
  uiCapability: "mcp-app-desktop-and-web",
  uiSummary: "Standard MCP Apps in OpenCode Desktop/Web + localhost Web Console in OpenCode TUI",
  pluginDir: "plugins/opencode",

  install(ctx: HostInstallContext): InitTargetResult {
    const opencodeDir = path.join(ctx.homeDir, ".config", "opencode");
    const configPath = path.join(opencodeDir, "opencode.json");
    const skillPath = path.join(opencodeDir, "skills", "submux", "SKILL.md");

    return {
      target: this.id,
      files: [
        mergeOpenCodeMcpServer(configPath, ctx.mcpCommand, { dryRun: ctx.dryRun, mode: 0o600 }),
        ...(ctx.skill ? [ctx.writeTemplate(skillPath, readSharedSkillMd(ctx.pluginsRootDir))] : [])
      ]
    };
  },

  inspect(homeDir: string): HostInstallStatus {
    const configPath = path.join(homeDir, ".config", "opencode", "opencode.json");
    const skillPath = path.join(homeDir, ".config", "opencode", "skills", "submux", "SKILL.md");
    return inspectHost(this, homeDir, configPath, skillPath);
  }
};
