export const HOST_IDS = ["antigravity", "codex", "kimi", "grok", "opencode"] as const;
export type HostId = (typeof HOST_IDS)[number];

/**
 * Describes how a Host Agent can display the Submux control plane UI:
 * - `mcp-app-native`: Native embedded MCP Apps panel + sidebar/global entrypoints + Web Console fallback.
 * - `mcp-app-desktop-and-web`: Standard SEP-1865 MCP Apps in Desktop/Web GUI + Web Console in CLI/TUI.
 * - `web-console`: Terminal/CLI host without embedded third-party iframe UI; launches universal Web Console.
 */
export type HostUiCapability =
  | "mcp-app-native"
  | "mcp-app-desktop-and-web"
  | "web-console";

export interface McpCommandSpec {
  command: string;
  args: string[];
}

export type HostBinding = "global" | "local" | "npx" | "custom" | "missing" | "invalid";

export interface InitFileAction {
  path: string;
  action: "created" | "updated" | "unchanged" | "skipped";
  reason?: string;
}

export interface InitTargetResult {
  target: HostId;
  files: InitFileAction[];
}

export interface HostInstallStatus {
  target: HostId;
  displayName: string;
  uiCapability: HostUiCapability;
  uiSummary: string;
  pluginDir: string;
  installed: boolean;
  binding: HostBinding;
  pinnedVersion?: string;
  managed: boolean;
  skill: "current" | "missing" | "omitted" | "linked" | "modified" | "outdated" | "unreadable";
  drift: string[];
  configPath: string;
  skillPath: string;
}

export interface HostInstallContext {
  homeDir: string;
  pluginsRootDir: string;
  mcpCommand: McpCommandSpec;
  dryRun: boolean;
  skill: boolean;
  writeTemplate(file: string, content: string, options?: { dryRun?: boolean; mode?: number }): InitFileAction;
}

export interface HostIntegration {
  readonly id: HostId;
  readonly displayName: string;
  readonly uiCapability: HostUiCapability;
  readonly uiSummary: string;
  /** Relative directory under top-level `plugins/` holding this host's plugin manifest/templates. */
  readonly pluginDir: string;
  install(ctx: HostInstallContext): InitTargetResult;
  inspect(homeDir: string): HostInstallStatus;
}

export interface InitTargetOptions {
  target: HostId | "all";
  homeDir?: string;
  pluginTemplateDir?: string;
  mcpCommand?: McpCommandSpec;
  local?: boolean;
  migratePinned?: boolean;
  skill?: boolean;
  update?: boolean;
  dryRun?: boolean;
}
