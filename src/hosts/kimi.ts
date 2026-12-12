import path from "node:path";
import { inspectHost } from "./managed.js";
import { mergeJsonMcpServer, readSharedSkillMd } from "./fs-utils.js";
import type { HostInstallContext, HostInstallStatus, HostIntegration, InitTargetResult } from "./types.js";

export const kimiHost: HostIntegration = {
  id: "kimi",
  displayName: "Kimi Code CLI / App",
  uiCapability: "web-console",
  uiSummary: "MCP + Skill integration; full control plane via localhost Web Console (submux ui)",
  pluginDir: "plugins/kimi",

  install(ctx: HostInstallContext): InitTargetResult {
    const kimiDir = path.join(ctx.homeDir, ".kimi-code");
    const mcpJsonPath = path.join(kimiDir, "mcp.json");
    const skillPath = path.join(kimiDir, "skills", "submux", "SKILL.md");

    return {
      target: this.id,
      files: [
        mergeJsonMcpServer(
          mcpJsonPath,
          { transport: "stdio", command: ctx.mcpCommand.command, args: ctx.mcpCommand.args },
          { dryRun: ctx.dryRun, mode: 0o600 }
        ),
        ...(ctx.skill ? [ctx.writeTemplate(skillPath, readSharedSkillMd(ctx.pluginsRootDir))] : [])
      ]
    };
  },

  inspect(homeDir: string): HostInstallStatus {
    const configPath = path.join(homeDir, ".kimi-code", "mcp.json");
    const skillPath = path.join(homeDir, ".kimi-code", "skills", "submux", "SKILL.md");
    return inspectHost(this, homeDir, configPath, skillPath);
  }
};
