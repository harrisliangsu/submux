import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  inspectHostInstallations,
  resolveLaunchMode,
  resolveMcpCommand,
  resolvePluginTemplateDir,
  runInit,
  type InitTarget
} from "../src/cli/init.js";

let homeDir: string;
beforeEach(() => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-hosts-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(homeDir, { recursive: true, force: true });
});

function write(file: string, content: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function fakeGlobal(prefix: string) {
  const entry = write(path.join(homeDir, prefix, "lib/node_modules/submux/dist/cli/index.js"), "");
  return resolveMcpCommand("global", entry);
}

function status(target: InitTarget) {
  return inspectHostInstallations(homeDir).find((host) => host.target === target)!;
}

describe("host launch modes", () => {
  it("pins npm global packages but never npm exec caches or project dependencies", () => {
    const global = fakeGlobal("prefix with spaces");
    const entry = global.args[0]!;
    expect(resolveLaunchMode(entry)).toBe("global");
    expect(global).toEqual({ command: process.execPath, args: [entry, "mcp"] });
    expect(resolveLaunchMode(path.join(homeDir, "_npx", "a", "lib/node_modules/submux/dist/cli/index.js"))).toBe("npx");
    expect(resolveLaunchMode(path.join(homeDir, "project/node_modules/submux/dist/cli/index.js"))).toBe("npx");
    expect(resolveMcpCommand("npx")).toEqual({ command: "npx", args: ["-y", "submux", "mcp"] });
    expect(resolveMcpCommand("local", entry)).toEqual({ command: "node", args: [entry, "mcp"] });
    expect(() => resolveMcpCommand("global", path.join(homeDir, "dist/cli/index.js"))).toThrow("--global");
    if (process.platform === "win32") {
      write(path.join(homeDir, "bin/submux.cmd"), "");
      expect(resolveLaunchMode(path.join(homeDir, "bin/node_modules/submux/dist/cli/index.js"))).toBe("global");
    }
  });

  it("supports MCP-only installs on all five hosts without changing existing guidance", () => {
    const existing = write(path.join(homeDir, ".codex/skills/submux/SKILL.md"), "private guidance");
    const options = { target: "all", homeDir, skill: false, mcpCommand: fakeGlobal("prefix") } as const;
    runInit(options);
    runInit({ ...options, update: true });
    for (const host of inspectHostInstallations(homeDir)) {
      expect(host).toMatchObject({ installed: true, managed: true, binding: "global", drift: [] });
      if (host.target !== "codex") {
        expect(host.skill).toBe("omitted");
        expect(fs.existsSync(host.skillPath)).toBe(false);
      }
    }
    expect(fs.readFileSync(existing, "utf8")).toBe("private guidance");
    expect(fs.existsSync(path.join(homeDir, ".grok/commands/submux-ui.md"))).toBe(false);
    expect(fs.existsSync(path.join(homeDir, ".gemini/config/plugins/submux/rules/AGENTS.md"))).toBe(false);
  });

  it("does not append duplicate registrations to user-defined TOML tables", () => {
    const config = status("codex").configPath;
    for (const custom of [
      'mcp_servers = { submux = { command = "custom" } }',
      '[mcp_servers]\nsubmux = { command = "custom" }',
      '[mcp_servers."submux"]\ncommand = "custom"',
      '[mcp_servers.submux]\ncommand = "custom"\nargs = [\n  "unmanaged"\n]'
    ]) {
      write(config, custom);
      const result = runInit({ target: "codex", homeDir });
      expect(result[0]?.files[0]?.reason).toBe("custom");
      expect(fs.readFileSync(config, "utf8")).toBe(custom);
    }
  });

  it("inspects the actual binding without executing or disclosing user data", () => {
    const marker = "private-configuration-marker";
    const codex = write(status("codex").configPath, '[mcp_servers.submux]\ncommand = "' + marker + '"\nargs = []\n');
    write(status("opencode").configPath, '{"mcp":{"submux":{"type":"local","command":["npx","-y","submux","mcp"]}}}');
    write(status("kimi").configPath, '{ "invalid": ' + marker);
    write(status("antigravity").configPath, '{"mcpServers":{"another":{}}}');
    const before = fs.readFileSync(codex, "utf8");
    const result = inspectHostInstallations(homeDir);
    expect(status("codex").binding).toBe("custom");
    expect(status("kimi").binding).toBe("invalid");
    expect(status("opencode").binding).toBe("npx");
    expect(status("antigravity").installed).toBe(false);
    expect(JSON.stringify(result)).not.toContain(marker);
    const update = runInit({ target: "all", homeDir, update: true });
    expect(update.every((host) => host.files.every((f) => f.action === "skipped"))).toBe(true);
    expect(fs.readFileSync(codex, "utf8")).toBe(before);
    expect(fs.existsSync(path.join(homeDir, ".submux"))).toBe(false);
  });
});

describe("safe synchronization", () => {
  it("preserves pinned npx versions until explicitly migrating to the global package", () => {
    const config = status("codex").configPath;
    const options = { target: "codex", homeDir, mcpCommand: fakeGlobal("prefix") } as const;
    const original = '[mcp_servers.submux]\ncommand = "npx"\nargs = ["-y", "--registry=https://registry.npmjs.org/", "submux@0.8.1", "mcp"]\n';
    write(config, original);
    expect(status("codex")).toMatchObject({ binding: "npx", pinnedVersion: "0.8.1" });
    expect(status("codex").drift).toContain("different-version");
    expect(runInit(options)[0]?.files[0]?.reason).toBe("version-pinned");
    expect(runInit({ ...options, update: true })[0]?.files[0]?.reason).toBe("version-pinned");
    expect(fs.readFileSync(config, "utf8")).toBe(original);
    runInit({ ...options, migratePinned: true });
    expect(status("codex")).toMatchObject({ binding: "global", managed: true, drift: [] });
    write(config, original.replace("registry.npmjs.org", "registry.example.org"));
    expect(runInit({ ...options, migratePinned: true })[0]?.files[0]?.reason).toBe("custom");
  });

  it("keeps a separate data directory independent of host paths", () => {
    const host = path.join(homeDir, "home");
    const state = path.join(homeDir, "state");
    vi.stubEnv("HOME", host);
    vi.stubEnv("USERPROFILE", host);
    vi.stubEnv("SUBMUX_HOME", state);
    runInit({ target: "codex", homeDir: host, dryRun: true });
    expect(fs.readdirSync(homeDir)).toEqual([]);
    runInit({ target: "codex", homeDir: host });
    expect(fs.existsSync(path.join(state, "hosts/codex.json"))).toBe(true);
    expect(fs.existsSync(path.join(host, ".submux"))).toBe(false);
  });

  it("leaves previous registrations alone until explicitly migrated", () => {
    const config = status("codex").configPath;
    const before = '[mcp_servers.submux]\ncommand = "npx" # preserved\nargs = ["-y", "submux", "mcp"]\n';
    write(config, before);
    const mcpCommand = fakeGlobal("global #1");
    expect(runInit({ target: "codex", homeDir, mcpCommand, update: true })[0]?.files[0]?.reason).toBe("unmanaged");
    expect(fs.readFileSync(config, "utf8")).toBe(before);
    runInit({ target: "codex", homeDir, mcpCommand });
    expect(status("codex")).toMatchObject({ binding: "global", managed: true });
    expect(fs.readFileSync(config, "utf8")).toContain("# preserved");
    runInit({ target: "codex", homeDir, mcpCommand: fakeGlobal("global #2"), update: true });
    expect(status("codex")).toMatchObject({ binding: "global", managed: true });
  });

  it("repairs moved global installs without changing other settings or spreading to other hosts", () => {
    const old = fakeGlobal("old");
    const next = fakeGlobal("new");
    runInit({ target: "codex", homeDir, mcpCommand: old });
    runInit({ target: "kimi", homeDir, mcpCommand: old });
    fs.unlinkSync(old.args[0]!);
    const codex = status("codex").configPath;
    const kimi = status("kimi").configPath;
    const before = fs.readFileSync(codex, "utf8").replace('args = ', 'enabled = false\nargs = ').trimEnd() +
      ' # keep\n[mcp_servers.submux.env]\nEXAMPLE = "retained"\n';
    write(codex, before);
    const json = JSON.parse(fs.readFileSync(kimi, "utf8"));
    json.mcpServers.submux.env = { OTHER_SETTING: "retained" };
    write(kimi, JSON.stringify(json));
    expect(status("codex").drift).toEqual(expect.arrayContaining(["missing-entry", "disabled"]));
    const options = { target: "all", homeDir, update: true, mcpCommand: next } as const;
    const preview = runInit({ ...options, dryRun: true });
    expect(fs.readFileSync(codex, "utf8")).toBe(before);
    expect(runInit(options)).toEqual(preview);
    expect(status("codex").drift).toEqual(["disabled"]);
    expect(fs.readFileSync(codex, "utf8")).toBe(before.replace(JSON.stringify(old.args[0]), JSON.stringify(next.args[0])));
    const updated = JSON.parse(fs.readFileSync(kimi, "utf8"));
    expect(updated.mcpServers.submux).toMatchObject({ ...next, env: json.mcpServers.submux.env });
    expect(fs.existsSync(status("grok").configPath)).toBe(false);
  });

  it("reports disabled OpenCode servers and preserves the user's choice", () => {
    const config = status("opencode").configPath;
    write(config, JSON.stringify({ mcp: { servers: {
      submux: { type: "local", command: ["npx", "-y", "submux", "mcp"], disabled: true }
    } } }));
    runInit({ target: "opencode", homeDir });
    expect(status("opencode").drift).toContain("disabled");
    expect(JSON.parse(fs.readFileSync(config, "utf8")).mcp.servers.submux.disabled).toBe(true);
  });

  it("refreshes only previously managed, unchanged files, preserving edits and deletions", () => {
    const pluginTemplateDir = path.join(homeDir, "templates");
    fs.cpSync(resolvePluginTemplateDir(), pluginTemplateDir, { recursive: true });
    const options = { homeDir, pluginTemplateDir, target: "all" } as const;
    const skill = path.join(pluginTemplateDir, "shared/skills/submux/SKILL.md");
    write(skill, "previous revision");
    runInit(options);
    const custom = write(status("codex").skillPath, "user revision");
    const missing = status("grok").skillPath;
    fs.unlinkSync(missing);
    const config = status("opencode").configPath;
    const changed = fs.readFileSync(config, "utf8").replace('"npx"', '"custom"');
    write(config, changed);
    write(skill, "new revision");
    const preview = runInit({ ...options, update: true, dryRun: true });
    expect(fs.readFileSync(status("kimi").skillPath, "utf8")).toBe("previous revision");
    expect(runInit({ ...options, update: true })).toEqual(preview);
    expect(fs.readFileSync(status("kimi").skillPath, "utf8")).toBe("new revision");
    expect(fs.readFileSync(custom, "utf8")).toBe("user revision");
    expect(fs.existsSync(missing)).toBe(false);
    expect(fs.readFileSync(config, "utf8")).toBe(changed);
    expect(fs.readFileSync(status("opencode").skillPath, "utf8")).toBe("previous revision");
    expect(status("opencode").drift).toContain("binding-changed");
    runInit({ ...options, target: "codex" });
    expect(fs.readFileSync(custom, "utf8")).toBe("user revision");
  });

  it("skips local source bindings and directories linked to a source checkout", () => {
    runInit({ target: "grok", homeDir, local: true });
    expect(runInit({ target: "grok", homeDir, update: true })[0]?.files[0]?.reason).toBe("local");
    const source = path.join(homeDir, "source");
    const target = path.join(homeDir, ".codex/skills/submux");
    fs.mkdirSync(source, { recursive: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(source, target, "junction");
    for (const update of [false, true]) {
      runInit({ target: "codex", homeDir, update });
      expect(status("codex").skill).toBe("linked");
      expect(fs.readdirSync(source)).toEqual([]);
    }
  });
});
