import fs from "node:fs";
import path from "node:path";
import { inspectHost } from "./managed.js";
import {
  mergeCodexTomlMcpServer,
  readPluginTemplateFile,
  readSharedSkillMd,
  writeFileIdempotent
} from "./fs-utils.js";
import type { HostInstallContext, HostInstallStatus, HostIntegration, InitTargetResult } from "./types.js";

export const grokHost: HostIntegration = {
  id: "grok",
  displayName: "Grok Build",
  uiCapability: "web-console",
  uiSummary: "MCP + Skill + /submux-ui command; full control plane via localhost Web Console",
  pluginDir: "plugins/grok",

  install(ctx: HostInstallContext): InitTargetResult {
    const grokDir = path.join(ctx.homeDir, ".grok");
    const configTomlPath = path.join(grokDir, "config.toml");
    const skillPath = path.join(grokDir, "skills", "submux", "SKILL.md");
    const commandPath = path.join(grokDir, "commands", "submux-ui.md");

    const existingToml = fs.existsSync(configTomlPath)
      ? fs.readFileSync(configTomlPath, "utf8")
      : "";
    const mergedToml = mergeCodexTomlMcpServer(existingToml, ctx.mcpCommand);

    return {
      target: this.id,
      files: [
        writeFileIdempotent(configTomlPath, mergedToml, { dryRun: ctx.dryRun, mode: 0o600 }),
        ...(ctx.skill ? [
          ctx.writeTemplate(skillPath, readSharedSkillMd(ctx.pluginsRootDir)),
          ctx.writeTemplate(commandPath, readPluginTemplateFile(ctx.pluginsRootDir, "grok", "commands", "submux-ui.md"))
        ] : [])
      ]
    };
  },

  inspect(homeDir: string): HostInstallStatus {
    const configPath = path.join(homeDir, ".grok", "config.toml");
    const skillPath = path.join(homeDir, ".grok", "skills", "submux", "SKILL.md");
    return inspectHost(this, homeDir, configPath, skillPath);
  }
};
