# Multi-Host Setup Guide

Every supported host connects to the **same local `submuxd` daemon** (`~/.submux/`), sharing one concurrency pool, workspace write lock table, routing configuration, telemetry ledger, and run history.

> [!NOTE]
> **Visual Console Availability**: Antigravity (and any SEP-1865 MCP App host) renders the Console natively inside the sidebar and auxiliary pane. For terminal hosts (`agy` CLI, Codex CLI, Kimi Code CLI, Grok Build, OpenCode, or any stdio MCP client), run **`npx -y submux ui`** (or `node <abs>/dist/cli/index.js ui` from source) to open the exact same console in your browser.

---

## Configure All 5 Phase 1 Hosts at Once

```bash
# Preview changes without modifying any file
npx -y submux init --target all --dry-run

# Idempotently connect Antigravity/agy, Codex, Kimi Code, Grok Build, and OpenCode
npx -y submux init --target all
```

---

## 1. Antigravity & `agy` CLI (Native MCP App + Skill)

```bash
# Published npm package (--target agy is accepted as an alias)
npx -y submux init --target antigravity

# Local source checkout
node dist/cli/index.js init --target antigravity --local
```

- **Files written**: `~/.gemini/config/plugins/submux/` (`plugin.json`, `mcp_config.json`, `assets/logo.svg`, `skills/submux/SKILL.md`).
- **Usage**: Loaded automatically by both **Antigravity IDE** (left sidebar `Plugins → Submux` and right auxiliary pane `aux_pane`) and **`agy` CLI** (`agy plugin list`). Click **Web UI ↗** in the header at any time to open the browser version.

---

## 2. Codex / Codex CLI

```bash
npx -y submux init --target codex
# Local source:
node dist/cli/index.js init --target codex --local
```

- **Files updated** (idempotent TOML merge preserving existing keys/comments): `~/.codex/config.toml` and `~/.codex/skills/submux/SKILL.md`.
- **Manual config** (`~/.codex/config.toml`):
  ```toml
  [mcp_servers.submux]
  command = "npx"
  args = ["-y", "submux", "mcp"]
  ```

---

## 3. Kimi Code / Kimi Code CLI

```bash
npx -y submux init --target kimi
# Local source:
node dist/cli/index.js init --target kimi --local
```

- **Files updated** (idempotent JSON merge): `~/.kimi-code/mcp.json` and `~/.kimi-code/skills/submux/SKILL.md`.
- **Manual config** (`~/.kimi-code/mcp.json`):
  ```json
  {
    "mcpServers": {
      "submux": {
        "transport": "stdio",
        "command": "npx",
        "args": ["-y", "submux", "mcp"]
      }
    }
  }
  ```

---

## 4. Grok Build

```bash
npx -y submux init --target grok
# Local source:
node dist/cli/index.js init --target grok --local
```

- **Files updated** (idempotent TOML merge preserving existing tables/comments): `~/.grok/config.toml` and `~/.grok/skills/submux/SKILL.md`.
- **Manual config** (`~/.grok/config.toml`):
  ```toml
  [mcp_servers.submux]
  command = "npx"
  args = ["-y", "submux", "mcp"]
  ```

---

## 5. OpenCode

```bash
npx -y submux init --target opencode
# Local source:
node dist/cli/index.js init --target opencode --local
```

- **Files updated** (idempotent JSON merge): `~/.config/opencode/opencode.json` and `~/.config/opencode/skills/submux/SKILL.md`.
- **Manual config** (`~/.config/opencode/opencode.json`):
  ```json
  {
    "mcp": {
      "servers": {
        "submux": {
          "type": "local",
          "command": ["npx", "-y", "submux", "mcp"]
        }
      }
    }
  }
  ```

---

## 6. Any Other Standard stdio MCP Client

Register a standard stdio MCP server with:
- **Command**: `npx`
- **Args**: `["-y", "submux", "mcp"]` (or `node` with `["<abs-path>/dist/cli/index.js", "mcp"]` from source)
- **Optional agent guidance**: Load [plugins/shared/skills/submux/SKILL.md](../plugins/shared/skills/submux/SKILL.md) as a project skill or system rule.
- **Visual Console**: On standard MCP Apps GUI hosts (Antigravity IDE, Codex Desktop App, OpenCode Desktop/Web, VS Code), `submux_open_ui({})` renders the embedded panel directly inside the host. On terminal/CLI hosts (`codex`, `kimi`, `grok`, `opencode`, `agy`), call `submux_open_ui({ openBrowser: true })` or run `npx -y submux ui` to open `http://127.0.0.1:<port>/#token=<token>` (the `#token=` fragment is scrubbed from the browser address bar immediately on load).
