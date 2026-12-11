import fs from "node:fs";
import path from "node:path";
import { mergeOpenCodeMcpServer, readSharedSkillMd, writeFileIdempotent } from "./fs-utils.js";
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
    const skillMd = readSharedSkillMd(ctx.pluginsRootDir);

    return {
      target: this.id,
      files: [
        mergeOpenCodeMcpServer(configPath, ctx.mcpCommand, { dryRun: ctx.dryRun, mode: 0o600 }),
        writeFileIdempotent(skillPath, skillMd, { dryRun: ctx.dryRun })
      ]
    };
  },

  inspect(homeDir: string): HostInstallStatus {
    const configPath = path.join(homeDir, ".config", "opencode", "opencode.json");
    const skillPath = path.join(homeDir, ".config", "opencode", "skills", "submux", "SKILL.md");
    let installed = false;
    if (fs.existsSync(configPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
          mcp?: { servers?: Record<string, unknown>; submux?: unknown };
        };
        installed = Boolean(parsed.mcp?.servers?.submux || parsed.mcp?.submux);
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
