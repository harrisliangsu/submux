import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWriteFileSync } from "../daemon/store.js";
import type { InitFileAction, McpCommandSpec } from "./types.js";

export const DEFAULT_MCP_COMMAND: McpCommandSpec = {
  command: "npx",
  args: ["-y", "submux", "mcp"]
};

export function resolveLocalCliEntryPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, "../cli/index.js"),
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

export function resolvePluginsRootDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, "../../plugins"),
    path.resolve(currentDir, "../../../plugins")
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "shared", "skills", "submux", "SKILL.md"))) {
      return dir;
    }
  }
  return candidates[0]!;
}

export function readPluginTemplateFile(pluginsRootDir: string, ...segments: string[]): string {
  const fullPath = path.join(pluginsRootDir, ...segments);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing plugin template file: ${fullPath}`);
  }
  return fs.readFileSync(fullPath, "utf8");
}

export function readSharedSkillMd(pluginsRootDir: string): string {
  return readPluginTemplateFile(pluginsRootDir, "shared", "skills", "submux", "SKILL.md");
}

export function readSharedLogoSvg(pluginsRootDir: string): string {
  return readPluginTemplateFile(pluginsRootDir, "shared", "assets", "logo.svg");
}

export function writeFileIdempotent(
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

export function mergeJsonMcpServer(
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

  return writeFileIdempotent(filePath, `${JSON.stringify(merged, null, 2)}\n`, opts);
}

/**
 * Non-destructively merges `[mcp_servers.submux]` into TOML configs (Codex / Grok),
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
    const hadTrailingBlank = endIdx < lines.length && lines[endIdx - 1]?.trim() === "";
    const replacement = hadTrailingBlank ? [...sectionLines, ""] : sectionLines;
    const nextLines = [...lines.slice(0, startIdx), ...replacement, ...lines.slice(endIdx)];
    return `${nextLines.join("\n")}\n`;
  }

  const needsSpacer = lines.length > 0 && lines[lines.length - 1]?.trim() !== "";
  const nextLines = needsSpacer ? [...lines, "", ...sectionLines] : [...lines, ...sectionLines];
  return `${nextLines.join("\n")}\n`;
}

export function mergeOpenCodeMcpServer(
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
