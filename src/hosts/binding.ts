import fs from "node:fs";
import path from "node:path";
import { createLocalMcpCommand, DEFAULT_MCP_COMMAND, resolveLocalCliEntryPath } from "./fs-utils.js";
import type { HostBinding, HostId, McpCommandSpec } from "./types.js";

export type LaunchMode = "global" | "local" | "npx";

// npm uses <prefix>/lib/node_modules on POSIX and <prefix>/node_modules
// alongside its command shim on Windows. Never persist an npm exec cache path.
export function isGlobalEntry(entry: string): boolean {
  if (/(^|[\\/])_npx[\\/]/i.test(entry)) return false;
  if (!/[\\/]node_modules[\\/]submux[\\/]dist[\\/]cli[\\/]index\.js$/.test(entry)) return false;
  const prefix = path.resolve(path.dirname(entry), "../../../..");
  return path.basename(prefix) === "lib" ||
    (process.platform === "win32" && fs.existsSync(path.join(prefix, "submux.cmd")));
}

export function resolveLaunchMode(entry = resolveLocalCliEntryPath()): LaunchMode {
  return isGlobalEntry(entry) ? "global" : "npx";
}

export function resolveMcpCommand(
  mode: LaunchMode,
  entry = resolveLocalCliEntryPath()
): McpCommandSpec {
  if (mode === "npx") return DEFAULT_MCP_COMMAND;
  if (mode === "local") return createLocalMcpCommand(entry);
  if (!isGlobalEntry(entry)) {
    throw new Error("Run the globally installed submux CLI to use --global (npm install -g submux).");
  }
  return { command: process.execPath, args: [entry, "mcp"] };
}

export function classifyCommand({ command, args }: McpCommandSpec): HostBinding {
  if (command === "npx" && JSON.stringify(args) === JSON.stringify(DEFAULT_MCP_COMMAND.args)) {
    return "npx";
  }
  const entry = args[0];
  if (entry && path.isAbsolute(entry) && /[\\/]dist[\\/]cli[\\/]index\.js$/.test(entry) &&
      args.length === 2 && args[1] === "mcp") {
    if (command === "node") return "local";
    if (command === process.execPath || (path.isAbsolute(command) && /^node(\.exe)?$/i.test(path.basename(command)))) {
      // A moved Windows install may have already lost its sibling .cmd shim.
      const moved = process.platform === "win32" && /[\\/]node_modules[\\/]submux[\\/]/.test(entry);
      return isGlobalEntry(entry) || moved ? "global" : "local";
    }
  }
  return "custom";
}

interface BindingInfo {
  kind: HostBinding;
  spec?: McpCommandSpec;
  disabled?: boolean;
  pinnedVersion?: string;
}

const custom: BindingInfo = { kind: "custom" };
const absent: BindingInfo = { kind: "missing" };

// Recognize the exact launch fields emitted by init. Unsupported TOML syntax
// is a custom binding. Never execute or echo commands found in a host file.
function readTomlBinding(text: string): BindingInfo {
  const lines = text.split(/\r?\n/);
  const header = /^\s*\[mcp_servers\.submux\]\s*(?:#.*)?$/;
  const start = lines.findIndex((line) => header.test(line));
  if (start === -1) {
    // Inline tables cannot be extended later. Quoted or dotted Submux
    // registrations also belong to the user, even without our exact header.
    if (/^\s*\[?\s*["']?mcp_servers["']?\s*(?:=|\.\s*["']?submux\b)/m.test(text)) return custom;
    const parent = lines.findIndex((line) => /^\s*\[\s*["']?mcp_servers["']?\s*\]/.test(line));
    if (parent !== -1) {
      for (const line of lines.slice(parent + 1)) {
        if (/^\s*\[/.test(line)) break;
        if (/^\s*["']?submux["']?\s*[.=]/.test(line)) return custom;
      }
    }
    return absent;
  }
  if (lines.filter((line) => header.test(line)).length !== 1) return custom;
  const entry: Record<string, unknown> = {};
  for (const line of lines.slice(start + 1)) {
    if (/^\s*\[/.test(line)) break;
    const field = /^\s*(command|args|enabled|url)\s*=\s*(.*)$/.exec(line);
    if (!field) continue;
    const key = field[1]!;
    if (key === "url" || Object.hasOwn(entry, key)) return custom;
    try {
      entry[key] = JSON.parse(field[2]!.replace(/(["\]]|true|false)\s*#.*$/, "$1"));
    } catch {
      return custom;
    }
  }
  return parseEntry(entry);
}

function parseEntry(entry: Record<string, unknown>): BindingInfo {
  const { command, args } = entry;
  if (typeof command !== "string" || !Array.isArray(args) ||
      !args.every((arg) => typeof arg === "string")) return custom;
  const spec = { command, args };
  // A version pin is an explicit user choice. Recognize only the public package
  // with the standard flags, never arbitrary registry URLs or other npx options.
  if (command === "npx" && args[0] === "-y" && args.at(-1) === "mcp" &&
      (args.length === 3 || (args.length === 4 && /^--registry=https:\/\/registry\.npmjs\.org\/?$/.test(args[1]!)))) {
    const version = /^submux@(\d+\.\d+\.\d+)$/.exec(args.at(-2)!)?.[1];
    if (version) return { kind: "npx", pinnedVersion: version, spec, disabled: entry.enabled === false };
  }
  return { kind: classifyCommand(spec), spec, disabled: entry.enabled === false };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function readBinding(target: HostId, file: string): BindingInfo {
  if (!fs.existsSync(file)) return absent;
  try {
    if (!fs.statSync(file).isFile()) return { kind: "invalid" };
    const raw = fs.readFileSync(file, "utf8");
    if (target === "codex" || target === "grok") return readTomlBinding(raw);
    if (!raw.trim()) return absent;
    const root: unknown = JSON.parse(raw);
    if (!isObject(root)) return { kind: "invalid" };
    const mcp = target === "opencode" ? root.mcp : root.mcpServers;
    if (mcp === undefined) return absent;
    if (!isObject(mcp)) return { kind: "invalid" };
    const servers = target === "opencode" && !Object.hasOwn(mcp, "submux") ? mcp.servers : mcp;
    if (servers === undefined) return absent;
    if (!isObject(servers)) return { kind: "invalid" };
    const entry = servers.submux;
    if (entry === undefined) return absent;
    if (!isObject(entry) || "url" in entry) return custom;
    if (target === "opencode") {
      if (entry.type !== "local" || !Array.isArray(entry.command)) return custom;
      const [command, ...args] = entry.command;
      return parseEntry({ command, args, enabled: entry.disabled === true ? false : entry.enabled });
    }
    if (entry.transport !== undefined && entry.transport !== "stdio") return custom;
    return parseEntry(entry);
  } catch {
    return { kind: "invalid" };
  }
}
