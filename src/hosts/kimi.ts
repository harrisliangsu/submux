import fs from "node:fs";
import path from "node:path";
import { mergeJsonMcpServer, readSharedSkillMd, writeFileIdempotent } from "./fs-utils.js";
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
    const skillMd = readSharedSkillMd(ctx.pluginsRootDir);

    return {
      target: this.id,
      files: [
        mergeJsonMcpServer(
          mcpJsonPath,
          { transport: "stdio", command: ctx.mcpCommand.command, args: ctx.mcpCommand.args },
          { dryRun: ctx.dryRun, mode: 0o600 }
        ),
        writeFileIdempotent(skillPath, skillMd, { dryRun: ctx.dryRun })
      ]
    };
  },

  inspect(homeDir: string): HostInstallStatus {
    const configPath = path.join(homeDir, ".kimi-code", "mcp.json");
    const skillPath = path.join(homeDir, ".kimi-code", "skills", "submux", "SKILL.md");
    let installed = false;
    if (fs.existsSync(configPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
          mcpServers?: Record<string, unknown>;
        };
        installed = Boolean(parsed.mcpServers?.submux);
      } catch {
        installed = false;
      }
    }
    return {
      target: this.id,
      displayName: this.displayName,
      uiCapability: this.uiCapability,
      uiSummary: this.uiSummary,
      pluginDir: this.pluginDir,
      installed,
      configPath,
      skillPath
    };
  }
};
