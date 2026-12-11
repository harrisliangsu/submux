import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWriteFileSync } from "../daemon/store.js";

export const INIT_TARGETS = ["antigravity", "codex", "kimi", "grok", "opencode"] as const;
export type InitTarget = (typeof INIT_TARGETS)[number];

export interface McpCommandSpec {
  command: string;
  args: string[];
}

export interface InitTargetOptions {
  target: InitTarget | "all";
  homeDir?: string;
  pluginTemplateDir?: string;
  mcpCommand?: McpCommandSpec;
  local?: boolean;
  dryRun?: boolean;
}

export interface InitFileAction {
  path: string;
  action: "created" | "updated" | "unchanged";
}

export interface InitTargetResult {
  target: InitTarget;
  files: InitFileAction[];
}

export interface HostInstallStatus {
  target: InitTarget;
  installed: boolean;
  configPath: string;
  skillPath: string;
}

const DEFAULT_MCP_COMMAND: McpCommandSpec = {
  command: "npx",
  args: ["-y", "submux", "mcp"]
};

export function resolveLocalCliEntryPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, "index.js"),
    path.resolve(currentDir, "../../dist/cli/index.js")
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[1]!;
}

export function createLocalMcpCommand(cliEntryPath = resolveLocalCliEntryPath()): McpCommandSpec {
  return {
    command: "node",
    args: [path.resolve(cliEntryPath), "mcp"]
  };
}

export function resolvePluginTemplateDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, "../../plugin"),
    path.resolve(currentDir, "../../../plugin")
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "plugin.json"))) {
      return dir;
    }
  }
  return candidates[0]!;
}

function writeFileIdempotent(
  targetPath: string,
  content: string,
  opts: { dryRun?: boolean; mode?: number } = {}
): InitFileAction {
  const exists = fs.existsSync(targetPath);
  if (exists) {
    const existing = fs.readFileSync(targetPath, "utf8");
    if (existing === content) {
      return { path: targetPath, action: "unchanged" };
    }
  }

  if (!opts.dryRun) {
    atomicWriteFileSync(targetPath, content, opts.mode ?? 0o644);
  }

  return {
    path: targetPath,
    action: exists ? "updated" : "created"
  };
}

function mergeJsonMcpServer(
  filePath: string,
  entry: Record<string, unknown>,
  opts: { dryRun?: boolean; mode?: number } = {}
): InitFileAction {
  let root: Record<string, unknown> = {};
  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Expected JSON object in ${filePath}; refusing to overwrite.`);
      }
      root = parsed as Record<string, unknown>;
    }
  }

  const existingServers =
    root.mcpServers && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)
      ? (root.mcpServers as Record<string, unknown>)
      : {};

  const merged: Record<string, unknown> = {
    ...root,
    mcpServers: {
      ...existingServers,
      submux: entry
    }
  };

  const nextContent = `${JSON.stringify(merged, null, 2)}\n`;
  return writeFileIdempotent(filePath, nextContent, opts);
}

/**
 * Non-destructively merges `[mcp_servers.submux]` into Codex CLI's `config.toml`,
 * preserving all unrelated tables, keys, and comments verbatim (Invariant 10).
 */
export function mergeCodexTomlMcpServer(
  existingToml: string,
  mcpCommand: McpCommandSpec
): string {
  const sectionLines = [
    "[mcp_servers.submux]",
    `command = ${JSON.stringify(mcpCommand.command)}`,
    `args = [${mcpCommand.args.map((a) => JSON.stringify(a)).join(", ")}]`
  ];

  const normalized = existingToml.replace(/\r\n/g, "\n");
  if (!normalized.trim()) {
    return `${sectionLines.join("\n")}\n`;
  }

  const lines = normalized.split("\n");
  // Drop trailing single empty element caused by final newline while editing.
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const headerRegex = /^\s*\[mcp_servers\.submux\]\s*(?:#.*)?$/;
  const anyTableRegex = /^\s*\[[^\]]+\]\s*(?:#.*)?$/;

  const startIdx = lines.findIndex((line) => headerRegex.test(line));
  if (startIdx !== -1) {
    let endIdx = startIdx + 1;
    while (endIdx < lines.length && !anyTableRegex.test(lines[endIdx]!)) {
      endIdx++;
    }

    // Preserve any trailing blank lines before the next table header cleanly.
    const hadTrailingBlank = endIdx < lines.length && lines[endIdx - 1]?.trim() === "";
    const replacement = hadTrailingBlank ? [...sectionLines, ""] : sectionLines;
    const nextLines = [...lines.slice(0, startIdx), ...replacement, ...lines.slice(endIdx)];
    return `${nextLines.join("\n")}\n`;
  }

  const needsSpacer = lines.length > 0 && lines[lines.length - 1]?.trim() !== "";
  const nextLines = needsSpacer ? [...lines, "", ...sectionLines] : [...lines, ...sectionLines];
  return `${nextLines.join("\n")}\n`;
}

function readTemplateFile(templateDir: string, relativePath: string): string {
  const fullPath = path.join(templateDir, relativePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing plugin template file: ${fullPath}`);
  }
  return fs.readFileSync(fullPath, "utf8");
}

function installAntigravity(
  homeDir: string,
  templateDir: string,
  mcpCommand: McpCommandSpec,
  dryRun: boolean
): InitTargetResult {
  const pluginDir = path.join(homeDir, ".gemini", "config", "plugins", "submux");
  const files: InitFileAction[] = [];

  const pluginJson = readTemplateFile(templateDir, "plugin.json");
  const logoSvg = readTemplateFile(templateDir, path.join("assets", "logo.svg"));
  const skillMd = readTemplateFile(templateDir, path.join("skills", "submux", "SKILL.md"));

  files.push(writeFileIdempotent(path.join(pluginDir, "plugin.json"), pluginJson, { dryRun }));
  files.push(
    mergeJsonMcpServer(
      path.join(pluginDir, "mcp_config.json"),
      { command: mcpCommand.command, args: mcpCommand.args },
      { dryRun }
    )
  );
  files.push(
    writeFileIdempotent(path.join(pluginDir, "assets", "logo.svg"), logoSvg, { dryRun })
  );
  files.push(
    writeFileIdempotent(path.join(pluginDir, "skills", "submux", "SKILL.md"), skillMd, {
      dryRun
    })
  );

  return { target: "antigravity", files };
}

function installCodex(
  homeDir: string,
  templateDir: string,
  mcpCommand: McpCommandSpec,
  dryRun: boolean
): InitTargetResult {
  const codexDir = path.join(homeDir, ".codex");
  const configTomlPath = path.join(codexDir, "config.toml");
  const skillPath = path.join(codexDir, "skills", "submux", "SKILL.md");

  const existingToml = fs.existsSync(configTomlPath)
    ? fs.readFileSync(configTomlPath, "utf8")
    : "";
  const mergedToml = mergeCodexTomlMcpServer(existingToml, mcpCommand);
  const skillMd = readTemplateFile(templateDir, path.join("skills", "submux", "SKILL.md"));

  return {
    target: "codex",
    files: [
      writeFileIdempotent(configTomlPath, mergedToml, { dryRun, mode: 0o600 }),
      writeFileIdempotent(skillPath, skillMd, { dryRun })
    ]
  };
}

function mergeOpenCodeMcpServer(
  filePath: string,
  mcpCommand: McpCommandSpec,
  opts: { dryRun?: boolean; mode?: number } = {}
): InitFileAction {
  let root: Record<string, unknown> = {};
  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Expected JSON object in ${filePath}`);
      }
      root = parsed as Record<string, unknown>;
    }
  }

  const existingMcp =
    root.mcp && typeof root.mcp === "object" && !Array.isArray(root.mcp)
      ? ({ ...(root.mcp as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  const existingServers =
    existingMcp.servers &&
    typeof existingMcp.servers === "object" &&
    !Array.isArray(existingMcp.servers)
      ? ({ ...(existingMcp.servers as Record<string, unknown>) } as Record<string, unknown>)
      : {};

  existingServers.submux = {
    type: "local",
    command: [mcpCommand.command, ...mcpCommand.args]
  };
  existingMcp.servers = existingServers;

  const nextObj: Record<string, unknown> = {
    ...root,
    mcp: existingMcp
  };
  return writeFileIdempotent(filePath, `${JSON.stringify(nextObj, null, 2)}\n`, opts);
}

function installKimi(
  homeDir: string,
  templateDir: string,
  mcpCommand: McpCommandSpec,
  dryRun: boolean
): InitTargetResult {
  const kimiDir = path.join(homeDir, ".kimi-code");
  const mcpJsonPath = path.join(kimiDir, "mcp.json");
  const skillPath = path.join(kimiDir, "skills", "submux", "SKILL.md");
  const skillMd = readTemplateFile(templateDir, path.join("skills", "submux", "SKILL.md"));

  return {
    target: "kimi",
    files: [
      mergeJsonMcpServer(
        mcpJsonPath,
        { transport: "stdio", command: mcpCommand.command, args: mcpCommand.args },
        { dryRun, mode: 0o600 }
      ),
      writeFileIdempotent(skillPath, skillMd, { dryRun })
    ]
  };
}

function installGrok(
  homeDir: string,
  templateDir: string,
  mcpCommand: McpCommandSpec,
  dryRun: boolean
): InitTargetResult {
  const grokDir = path.join(homeDir, ".grok");
  const configTomlPath = path.join(grokDir, "config.toml");
  const skillPath = path.join(grokDir, "skills", "submux", "SKILL.md");

  const existingToml = fs.existsSync(configTomlPath)
    ? fs.readFileSync(configTomlPath, "utf8")
    : "";
  const mergedToml = mergeCodexTomlMcpServer(existingToml, mcpCommand);
  const skillMd = readTemplateFile(templateDir, path.join("skills", "submux", "SKILL.md"));

  return {
    target: "grok",
    files: [
      writeFileIdempotent(configTomlPath, mergedToml, { dryRun, mode: 0o600 }),
      writeFileIdempotent(skillPath, skillMd, { dryRun })
    ]
  };
}

function installOpenCode(
  homeDir: string,
  templateDir: string,
  mcpCommand: McpCommandSpec,
  dryRun: boolean
): InitTargetResult {
  const opencodeDir = path.join(homeDir, ".config", "opencode");
  const configPath = path.join(opencodeDir, "opencode.json");
  const skillPath = path.join(opencodeDir, "skills", "submux", "SKILL.md");
  const skillMd = readTemplateFile(templateDir, path.join("skills", "submux", "SKILL.md"));

  return {
    target: "opencode",
    files: [
      mergeOpenCodeMcpServer(configPath, mcpCommand, { dryRun, mode: 0o600 }),
      writeFileIdempotent(skillPath, skillMd, { dryRun })
    ]
  };
}

export function runInit(options: InitTargetOptions): InitTargetResult[] {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const templateDir = path.resolve(options.pluginTemplateDir ?? resolvePluginTemplateDir());
  const mcpCommand =
    options.mcpCommand ?? (options.local ? createLocalMcpCommand() : DEFAULT_MCP_COMMAND);
  const dryRun = options.dryRun ?? false;

  const targets: InitTarget[] =
    options.target === "all" ? [...INIT_TARGETS] : [options.target];

  const results: InitTargetResult[] = [];
  for (const target of targets) {
    switch (target) {
      case "antigravity":
        results.push(installAntigravity(homeDir, templateDir, mcpCommand, dryRun));
        break;
      case "codex":
        results.push(installCodex(homeDir, templateDir, mcpCommand, dryRun));
        break;
      case "kimi":
        results.push(installKimi(homeDir, templateDir, mcpCommand, dryRun));
        break;
      case "grok":
        results.push(installGrok(homeDir, templateDir, mcpCommand, dryRun));
        break;
      case "opencode":
        results.push(installOpenCode(homeDir, templateDir, mcpCommand, dryRun));
        break;
    }
  }
  return results;
}

export function inspectHostInstallations(homeDir = os.homedir()): HostInstallStatus[] {
  const resolvedHome = path.resolve(homeDir);

  const agyPluginDir = path.join(resolvedHome, ".gemini", "config", "plugins", "submux");
  const agyConfig = path.join(agyPluginDir, "mcp_config.json");
  const agySkill = path.join(agyPluginDir, "skills", "submux", "SKILL.md");

  const codexConfig = path.join(resolvedHome, ".codex", "config.toml");
  const codexSkill = path.join(resolvedHome, ".codex", "skills", "submux", "SKILL.md");
  const codexInstalled =
    fs.existsSync(codexConfig) &&
    /^\s*\[mcp_servers\.submux\]/m.test(fs.readFileSync(codexConfig, "utf8"));

  const kimiConfig = path.join(resolvedHome, ".kimi-code", "mcp.json");
  const kimiSkill = path.join(resolvedHome, ".kimi-code", "skills", "submux", "SKILL.md");
  let kimiInstalled = false;
  if (fs.existsSync(kimiConfig)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(kimiConfig, "utf8")) as {
        mcpServers?: Record<string, unknown>;
      };
      kimiInstalled = Boolean(parsed.mcpServers?.submux);
    } catch {
      kimiInstalled = false;
    }
  }

  const grokConfig = path.join(resolvedHome, ".grok", "config.toml");
  const grokSkill = path.join(resolvedHome, ".grok", "skills", "submux", "SKILL.md");
  const grokInstalled =
    fs.existsSync(grokConfig) &&
    /^\s*\[mcp_servers\.submux\]/m.test(fs.readFileSync(grokConfig, "utf8"));

  const opencodeConfig = path.join(resolvedHome, ".config", "opencode", "opencode.json");
  const opencodeSkill = path.join(resolvedHome, ".config", "opencode", "skills", "submux", "SKILL.md");
  let opencodeInstalled = false;
  if (fs.existsSync(opencodeConfig)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(opencodeConfig, "utf8")) as {
        mcp?: { servers?: Record<string, unknown>; submux?: unknown };
      };
      opencodeInstalled = Boolean(parsed.mcp?.servers?.submux || parsed.mcp?.submux);
    } catch {
      opencodeInstalled = false;
    }
  }

  return [
    {
      target: "antigravity",
      installed: fs.existsSync(path.join(agyPluginDir, "plugin.json")) && fs.existsSync(agyConfig),
      configPath: agyConfig,
      skillPath: agySkill
    },
    {
      target: "codex",
      installed: codexInstalled,
      configPath: codexConfig,
      skillPath: codexSkill
    },
    {
      target: "kimi",
      installed: kimiInstalled,
      configPath: kimiConfig,
      skillPath: kimiSkill
    },
    {
      target: "grok",
      installed: grokInstalled,
      configPath: grokConfig,
      skillPath: grokSkill
    },
    {
      target: "opencode",
      installed: opencodeInstalled,
      configPath: opencodeConfig,
      skillPath: opencodeSkill
    }
  ];
}
