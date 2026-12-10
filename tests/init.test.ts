import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  inspectHostInstallations,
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
    expect(fs.existsSync(path.join(pluginDir, "skills", "submux", "SKILL.md"))).toBe(true);
    expect(fs.readFileSync(path.join(otherPlugin, "plugin.json"), "utf8")).toBe(
      '{"name":"other-tool"}\n'
    );

    // Idempotent second run reports every file unchanged.
    const second = runInit({ target: "antigravity", homeDir });
    expect(second[0]?.files.every((f) => f.action === "unchanged")).toBe(true);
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

  it("merges non-destructively into Codex, Claude Code, and Cursor configs and is idempotent on rerun", () => {
    const homeDir = makeTempHome();

    // Pre-populate existing user configs across all 3 hosts.
    fs.mkdirSync(path.join(homeDir, ".codex"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".codex", "config.toml"),
      '# keep me\n[mcp_servers.existing]\ncommand = "foo"\n',
      "utf8"
    );

    fs.writeFileSync(
      path.join(homeDir, ".claude.json"),
      JSON.stringify(
        {
          theme: "dark",
          mcpServers: {
            postgres: { command: "uvx", args: ["mcp-server-postgres"] }
          }
        },
        null,
        2
      ),
      "utf8"
    );

    fs.mkdirSync(path.join(homeDir, ".cursor"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".cursor", "mcp.json"),
      JSON.stringify(
        {
          mcpServers: {
            linear: { command: "npx", args: ["-y", "linear-mcp"] }
          }
        },
        null,
        2
      ),
      "utf8"
    );

    // Dry run must not mutate any files.
    const dryResults = runInit({ target: "all", homeDir, dryRun: true });
    expect(dryResults).toHaveLength(4);
    expect(
      fs.existsSync(path.join(homeDir, ".gemini", "config", "plugins", "submux", "plugin.json"))
    ).toBe(false);

    // Real install across all targets.
    const first = runInit({ target: "all", homeDir });
    expect(first).toHaveLength(4);

    // Verify Codex preserved existing entries.
    const codexToml = fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8");
    expect(codexToml).toContain("# keep me");
    expect(codexToml).toContain("[mcp_servers.existing]");
    expect(codexToml).toContain("[mcp_servers.submux]");
    expect(fs.existsSync(path.join(homeDir, ".codex", "skills", "submux", "SKILL.md"))).toBe(true);

    // Verify Claude preserved theme + postgres MCP server.
    const claudeJson = JSON.parse(
      fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8")
    ) as { theme: string; mcpServers: Record<string, unknown> };
    expect(claudeJson.theme).toBe("dark");
    expect(claudeJson.mcpServers.postgres).toEqual({
      command: "uvx",
      args: ["mcp-server-postgres"]
    });
    expect(claudeJson.mcpServers.submux).toEqual({
      type: "stdio",
      command: "npx",
      args: ["-y", "submux", "mcp"]
    });
    expect(fs.existsSync(path.join(homeDir, ".claude", "skills", "submux", "SKILL.md"))).toBe(true);

    // Verify Cursor preserved linear MCP server.
    const cursorJson = JSON.parse(
      fs.readFileSync(path.join(homeDir, ".cursor", "mcp.json"), "utf8")
    ) as { mcpServers: Record<string, unknown> };
    expect(cursorJson.mcpServers.linear).toEqual({
      command: "npx",
      args: ["-y", "linear-mcp"]
    });
    expect(cursorJson.mcpServers.submux).toEqual({
      command: "npx",
      args: ["-y", "submux", "mcp"]
    });
    expect(fs.existsSync(path.join(homeDir, ".cursor", "skills", "submux", "SKILL.md"))).toBe(true);

    // Inspect status reports all 4 installed.
    const statuses = inspectHostInstallations(homeDir);
    expect(statuses.every((s) => s.installed)).toBe(true);

    // Second run MUST be completely unchanged across every file of every host.
    const second = runInit({ target: "all", homeDir });
    for (const targetRes of second) {
      expect(targetRes.files.every((f) => f.action === "unchanged")).toBe(true);
    }
  });
});
