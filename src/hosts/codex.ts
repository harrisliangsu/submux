import fs from "node:fs";
import path from "node:path";
import { mergeCodexTomlMcpServer, readSharedSkillMd, writeFileIdempotent } from "./fs-utils.js";
import type { HostInstallContext, HostInstallStatus, HostIntegration, InitTargetResult } from "./types.js";

export const codexHost: HostIntegration = {
  id: "codex",
  displayName: "Codex Desktop App / CLI",
  uiCapability: "mcp-app-desktop-and-web",
  uiSummary: "Standard MCP Apps in Codex Desktop App + localhost Web Console in Codex CLI",
  pluginDir: "plugins/codex",

  install(ctx: HostInstallContext): InitTargetResult {
    const codexDir = path.join(ctx.homeDir, ".codex");
    const configTomlPath = path.join(codexDir, "config.toml");
    const skillPath = path.join(codexDir, "skills", "submux", "SKILL.md");

    const existingToml = fs.existsSync(configTomlPath)
      ? fs.readFileSync(configTomlPath, "utf8")
      : "";
    const mergedToml = mergeCodexTomlMcpServer(existingToml, ctx.mcpCommand);
    const skillMd = readSharedSkillMd(ctx.pluginsRootDir);

    return {
      target: this.id,
      files: [
        writeFileIdempotent(configTomlPath, mergedToml, { dryRun: ctx.dryRun, mode: 0o600 }),
        writeFileIdempotent(skillPath, skillMd, { dryRun: ctx.dryRun })
      ]
    };
  },

  inspect(homeDir: string): HostInstallStatus {
    const configPath = path.join(homeDir, ".codex", "config.toml");
    const skillPath = path.join(homeDir, ".codex", "skills", "submux", "SKILL.md");
    const installed =
      fs.existsSync(configPath) &&
      /^\s*\[mcp_servers\.submux\]/m.test(fs.readFileSync(configPath, "utf8"));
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
