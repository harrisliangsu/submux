# Multi-Host Setup Guide

Every supported host connects to the **same local `submuxd` daemon** (`~/.submux/`), sharing one concurrency pool, workspace write lock table, routing configuration, telemetry ledger, and run history.

> [!NOTE]
> **Visual Console Availability**: Antigravity (and any SEP-1865 MCP App host) renders the Console natively inside the sidebar and auxiliary pane. For terminal and non-MCP-App hosts (Codex CLI, Claude Code, Cursor, OpenCode, Pi/OMP, etc.), run **`npx submux ui`** (or `node <abs>/dist/cli/index.js ui` from source) to open the exact same console in your browser.

---

## 1. Antigravity (Native MCP App + Skill)

```bash
# Published npm package
npx submux init --target antigravity

# Local source checkout
node dist/cli/index.js init --target antigravity --local
```

- **Files written**: `~/.gemini/config/plugins/submux/` (`plugin.json`, `mcp_config.json`, `assets/logo.svg`, `skills/submux/SKILL.md`).
- **Usage**: Open **Submux** from the left sidebar (`Plugins → Submux`, full-page `global` view) or right auxiliary pane (`aux_pane`). Click **Web UI ↗** in the header at any time to open the browser version.

---

## 2. Codex CLI

```bash
npx submux init --target codex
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

## 3. Claude Code

```bash
npx submux init --target claude
# Local source:
node dist/cli/index.js init --target claude --local
```

- **Files updated** (idempotent JSON merge): `~/.claude.json` and `~/.claude/skills/submux/SKILL.md`.
- **Manual config** (`~/.claude.json`):
  ```json
  {
    "mcpServers": {
      "submux": {
        "type": "stdio",
        "command": "npx",
        "args": ["-y", "submux", "mcp"]
      }
    }
  }
  ```

---

## 4. Cursor

```bash
npx submux init --target cursor
# Local source:
node dist/cli/index.js init --target cursor --local
```

- **Files updated**: `~/.cursor/mcp.json` and `~/.cursor/skills/submux/SKILL.md`.
- **Manual config** (`~/.cursor/mcp.json`):
  ```json
  {
    "mcpServers": {
      "submux": {
        "command": "npx",
        "args": ["-y", "submux", "mcp"]
      }
    }
  }
  ```

---

## 5. OpenCode

Add to `~/.config/opencode/opencode.json`:

```json
{
  "mcp": {
    "submux": {
      "type": "local",
      "command": ["npx", "-y", "submux", "mcp"]
    }
  }
}
```

---

## 6. Pi / OMP

Add to `~/.omp/agent/mcp.json` (or your Pi MCP config):

```json
{
  "mcpServers": {
    "submux": {
      "command": "npx",
      "args": ["-y", "submux", "mcp"]
    }
  }
}
```

---

## 7. Gemini CLI / Qwen Code / Qoder / Kimi Code

Add under `mcpServers` in the host's `settings.json` (or MCP config file):

```json
{
  "mcpServers": {
    "submux": {
      "command": "npx",
      "args": ["-y", "submux", "mcp"]
    }
  }
}
```

---

## 8. Any Other Standard stdio MCP Client

Register a standard stdio MCP server with:
- **Command**: `npx`
- **Args**: `["-y", "submux", "mcp"]` (or `node` with `["<abs-path>/dist/cli/index.js", "mcp"]` from source)
- **Optional agent guidance**: Load [plugin/skills/submux/SKILL.md](../plugin/skills/submux/SKILL.md) as a project skill or system rule.
- **Visual Console**: Run `npx submux ui` to open `http://127.0.0.1:<port>/#token=<token>` (the `#token=` fragment is scrubbed from the browser address bar immediately on load).
