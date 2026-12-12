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

function record(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a JSON object. Refusing to overwrite the host configuration.");
  }
  return value as Record<string, unknown>;
}

export function mergeJsonMcpServer(
  filePath: string,
  entry: Record<string, unknown>,
  opts: { dryRun?: boolean; mode?: number; openCode?: boolean } = {}
): InitFileAction {
  const raw = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8").trim() : "";
  let root: Record<string, unknown>;
  try {
    root = raw ? record(JSON.parse(raw)) : {};
  } catch {
    throw new Error("Invalid JSON host configuration. Refusing to overwrite it.");
  }
  const before = JSON.stringify(root);
  let servers: Record<string, unknown>;
  if (opts.openCode) {
    const mcp = root.mcp = record(root.mcp);
    servers = Object.hasOwn(mcp, "submux") ? mcp : (mcp.servers = record(mcp.servers));
  } else {
    servers = root.mcpServers = record(root.mcpServers);
  }
  servers.submux = { ...record(servers.submux), ...entry };
  if (before === JSON.stringify(root)) return { path: filePath, action: "unchanged" };
  return writeFileIdempotent(filePath, JSON.stringify(root, null, 2) + "\n", opts);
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

  const eol = existingToml.includes("\r\n") ? "\r\n" : "\n";
  const lines = existingToml.split(eol);
  const start = lines.findIndex((line) => /^\s*\[mcp_servers\.submux\]\s*(?:#.*)?$/.test(line));
  if (start === -1) {
    const prefix = existingToml && !existingToml.endsWith(eol) ? existingToml + eol : existingToml;
    return prefix + (prefix ? eol : "") + sectionLines.join(eol) + eol;
  }
  // Only the two generated launch values are ours. Keep comments, extra
  // server settings, nested tables and the original line endings intact.
  for (let i = start + 1; i < lines.length && !/^\s*\[/.test(lines[i]!); i++) {
    const field = /^(\s*(command|args)\s*=\s*)(.*?["\]])(\s*(?:#.*)?)$/.exec(lines[i]!);
    if (!field) continue;
    const value = field[2] === "command" ? mcpCommand.command : mcpCommand.args;
    if (JSON.stringify(JSON.parse(field[3]!)) === JSON.stringify(value)) continue;
    const formatted = Array.isArray(value)
      ? `[${value.map((arg) => JSON.stringify(arg)).join(", ")}]`
      : JSON.stringify(value);
    lines[i] = field[1] + formatted + field[4];
  }
  return lines.join(eol);
}

export function mergeOpenCodeMcpServer(
  filePath: string,
  mcpCommand: McpCommandSpec,
  opts: { dryRun?: boolean; mode?: number } = {}
): InitFileAction {
  return mergeJsonMcpServer(filePath, {
    type: "local",
    command: [mcpCommand.command, ...mcpCommand.args]
  }, { ...opts, openCode: true });
}
