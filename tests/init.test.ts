import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  inspectHostInstallations,
  listHostIntegrations,
  mergeCodexTomlMcpServer,
  runInit
} from "../src/cli/init.js";

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-init-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("mergeCodexTomlMcpServer", () => {
  it("preserves unrelated TOML settings, comments, and MCP servers while updating submux idempotently", () => {
    const initial = [
      "# Personal Codex config",
      'model = "gpt-6.2-sol"',
      "",
      "[mcp_servers.github]",
      'command = "npx"',
      'args = ["-y", "@modelcontextprotocol/server-github"]',
      "",
      "[features]",
      "web_search = true",
      ""
    ].join("\n");

    const first = mergeCodexTomlMcpServer(initial, {
      command: "npx",
      args: ["-y", "submux", "mcp"]
    });
    expect(first).toContain("# Personal Codex config");
    expect(first).toContain("[mcp_servers.github]");
    expect(first).toContain("[features]");
    expect(first).toContain("[mcp_servers.submux]");
    expect(first).toContain('args = ["-y", "submux", "mcp"]');

    // Running a second time MUST be byte-for-byte identical.
    const second = mergeCodexTomlMcpServer(first, {
      command: "npx",
      args: ["-y", "submux", "mcp"]
    });
    expect(second).toBe(first);

    // Updating an existing [mcp_servers.submux] block replaces only that section.
    const updated = mergeCodexTomlMcpServer(first, {
      command: "node",
      args: ["/custom/submux/dist/cli/index.js", "mcp"]
    });
    expect(updated.match(/\[mcp_servers\.submux\]/g)).toHaveLength(1);
    expect(updated).toContain('command = "node"');
    expect(updated).toContain("[mcp_servers.github]");
    expect(updated).toContain("web_search = true");
  });
});

describe("runInit (Invariant 10: idempotent and non-destructive across all hosts)", () => {
  it("installs Antigravity plugin cleanly without touching sibling plugins or global mcp_config.json", () => {
    const homeDir = makeTempHome();
    const otherPlugin = path.join(homeDir, ".gemini", "config", "plugins", "other-tool");
    fs.mkdirSync(otherPlugin, { recursive: true });
    fs.writeFileSync(path.join(otherPlugin, "plugin.json"), '{"name":"other-tool"}\n', "utf8");

    const first = runInit({ target: "antigravity", homeDir });
    expect(first).toHaveLength(1);
    expect(first[0]?.files.every((f) => f.action === "created")).toBe(true);

    const pluginDir = path.join(homeDir, ".gemini", "config", "plugins", "submux");
    expect(fs.existsSync(path.join(pluginDir, "plugin.json"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "mcp_config.json"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "assets", "logo.svg"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "rules", "AGENTS.md"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "skills", "submux", "SKILL.md"))).toBe(true);
    expect(fs.readFileSync(path.join(otherPlugin, "plugin.json"), "utf8")).toBe(
      '{"name":"other-tool"}\n'
    );

    // Idempotent second run reports every file unchanged.
    const second = runInit({ target: "antigravity", homeDir });
    expect(second[0]?.files.every((f) => f.action === "unchanged")).toBe(true);
  });

  it("preserves custom Antigravity plugin rules on init and update", () => {
    const homeDir = makeTempHome();
    const rules = path.join(homeDir, ".gemini/config/plugins/submux/rules/AGENTS.md");
    fs.mkdirSync(path.dirname(rules), { recursive: true });
    fs.writeFileSync(rules, "custom rule");
    runInit({ target: "antigravity", homeDir });
    runInit({ target: "antigravity", homeDir, update: true });
    expect(fs.readFileSync(rules, "utf8")).toBe("custom rule");
  });

  it("supports --local mode pointing mcp_config.json to local built dist/cli/index.js", () => {
    const homeDir = makeTempHome();
    const first = runInit({ target: "antigravity", homeDir, local: true });
    expect(first[0]?.files.every((f) => f.action === "created")).toBe(true);

    const mcpConfigPath = path.join(homeDir, ".gemini", "config", "plugins", "submux", "mcp_config.json");
    const parsed = JSON.parse(fs.readFileSync(mcpConfigPath, "utf8")) as {
      mcpServers: { submux: { command: string; args: string[] } };
    };
    expect(parsed.mcpServers.submux.command).toBe("node");
    expect(parsed.mcpServers.submux.args[0]).toMatch(/dist[\\/]cli[\\/]index\.js$/);
    expect(parsed.mcpServers.submux.args[1]).toBe("mcp");

    const second = runInit({ target: "antigravity", homeDir, local: true });
    expect(second[0]?.files.every((f) => f.action === "unchanged")).toBe(true);
  });

  it("merges non-destructively into Codex, Kimi Code, Grok Build, and OpenCode configs and is idempotent on rerun", () => {
    const homeDir = makeTempHome();

    // Pre-populate existing user configs across hosts.
    fs.mkdirSync(path.join(homeDir, ".codex"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".codex", "config.toml"),
      '# keep me\n[mcp_servers.existing]\ncommand = "foo"\n',
      "utf8"
    );

    fs.mkdirSync(path.join(homeDir, ".kimi-code"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".kimi-code", "mcp.json"),
      JSON.stringify(
        {
          mcpServers: {
            postgres: { transport: "stdio", command: "uvx", args: ["mcp-server-postgres"] }
          }
        },
        null,
        2
      ),
      "utf8"
    );

    fs.mkdirSync(path.join(homeDir, ".grok"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".grok", "config.toml"),
      '# keep grok\n[mcp_servers.devtools]\ncommand = "npx"\nargs = ["-y", "devtools-mcp"]\n',
      "utf8"
    );

    fs.mkdirSync(path.join(homeDir, ".config", "opencode"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".config", "opencode", "opencode.json"),
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          mcp: {
            servers: {
              linear: { type: "local", command: ["npx", "-y", "linear-mcp"] }
            }
          }
        },
        null,
        2
      ),
      "utf8"
    );

    // Dry run must not mutate any files.
    const dryResults = runInit({ target: "all", homeDir, dryRun: true });
    expect(dryResults).toHaveLength(5);
    expect(
      fs.existsSync(path.join(homeDir, ".gemini", "config", "plugins", "submux", "plugin.json"))
    ).toBe(false);

    // Real install across all 5 Phase 1 targets.
    const first = runInit({ target: "all", homeDir });
    expect(first).toHaveLength(5);

    // Verify Codex preserved existing entries.
    const codexToml = fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8");
    expect(codexToml).toContain("# keep me");
    expect(codexToml).toContain("[mcp_servers.existing]");
    expect(codexToml).toContain("[mcp_servers.submux]");
    expect(fs.existsSync(path.join(homeDir, ".codex", "skills", "submux", "SKILL.md"))).toBe(true);

    // Verify Kimi Code preserved postgres MCP server.
    const kimiJson = JSON.parse(
      fs.readFileSync(path.join(homeDir, ".kimi-code", "mcp.json"), "utf8")
    ) as { mcpServers: Record<string, unknown> };
    expect(kimiJson.mcpServers.postgres).toEqual({
      transport: "stdio",
      command: "uvx",
      args: ["mcp-server-postgres"]
    });
    expect(kimiJson.mcpServers.submux).toEqual({
      transport: "stdio",
      command: "npx",
      args: ["-y", "submux", "mcp"]
    });
    expect(fs.existsSync(path.join(homeDir, ".kimi-code", "skills", "submux", "SKILL.md"))).toBe(true);

    // Verify Grok Build preserved existing TOML config & added [mcp_servers.submux] + /submux-ui command.
    const grokToml = fs.readFileSync(path.join(homeDir, ".grok", "config.toml"), "utf8");
    expect(grokToml).toContain("# keep grok");
    expect(grokToml).toContain("[mcp_servers.devtools]");
    expect(grokToml).toContain("[mcp_servers.submux]");
    expect(fs.existsSync(path.join(homeDir, ".grok", "skills", "submux", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(homeDir, ".grok", "commands", "submux-ui.md"))).toBe(true);

    // Verify OpenCode preserved $schema & linear MCP server.
    const opencodeJson = JSON.parse(
      fs.readFileSync(path.join(homeDir, ".config", "opencode", "opencode.json"), "utf8")
    ) as { $schema: string; mcp: { servers: Record<string, unknown> } };
    expect(opencodeJson.$schema).toBe("https://opencode.ai/config.json");
    expect(opencodeJson.mcp.servers.linear).toEqual({
      type: "local",
      command: ["npx", "-y", "linear-mcp"]
    });
    expect(opencodeJson.mcp.servers.submux).toEqual({
      type: "local",
      command: ["npx", "-y", "submux", "mcp"]
    });
    expect(
      fs.existsSync(path.join(homeDir, ".config", "opencode", "skills", "submux", "SKILL.md"))
    ).toBe(true);

    // Inspect status reports all 5 installed with explicit UI capability & pluginDir metadata.
    const statuses = inspectHostInstallations(homeDir);
    expect(statuses).toHaveLength(5);
    expect(statuses.every((s) => s.installed)).toBe(true);
    expect(statuses.find((s) => s.target === "antigravity")?.uiCapability).toBe("mcp-app-native");
    expect(statuses.find((s) => s.target === "codex")?.uiCapability).toBe("mcp-app-desktop-and-web");
    expect(statuses.find((s) => s.target === "opencode")?.uiCapability).toBe("mcp-app-desktop-and-web");
    expect(listHostIntegrations().every((h) => h.pluginDir.startsWith("plugins/"))).toBe(true);

    // Second run MUST be completely unchanged across every file of every host.
    const second = runInit({ target: "all", homeDir });
    for (const targetRes of second) {
      expect(targetRes.files.every((f) => f.action === "unchanged")).toBe(true);
    }
  });
});
