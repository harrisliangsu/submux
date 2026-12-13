# Multi-Host Setup Guide

Every supported host connects to the **same local `submuxd` daemon** (`~/.submux/`), sharing one concurrency pool, workspace write lock table, routing configuration, telemetry ledger, and run history.

> [!NOTE]
> **Visual Console Availability**: Antigravity (and any SEP-1865 MCP App host) renders the Console natively inside the sidebar and auxiliary pane. For terminal hosts (`agy` CLI, Codex CLI, Kimi Code CLI, Grok Build, OpenCode, or any stdio MCP client), run **`submux ui`** (or `node <abs>/dist/cli/index.js ui` from source) to open the exact same console in your browser.

---

## Install once and connect the hosts you use

```bash
npm install -g submux
submux init --target codex --dry-run
submux init --target codex
submux init --target kimi --no-skill
submux doctor --hosts-only
```

Use `--target all` to connect Antigravity/agy, Codex, Kimi Code, Grok Build and OpenCode together. The default target for `init` is Antigravity. Restart the affected host or reload its MCP servers after changing the binding.

| Launch mode | How to select it | What the host runs |
|---|---|---|
| Global | Run the npm global CLI, optionally with `--global` | Absolute Node executable and the installed package's absolute `dist/cli/index.js` path followed by `mcp`. The host can start without finding npm on its PATH. |
| npx | `--npx` or the default outside a global installation | `npx -y submux mcp`. No npm exec cache path is stored. |
| Local build | `node dist/cli/index.js init --target codex --local` | `node` and this build's absolute CLI path followed by `mcp`. Rebuild and rerun this command to refresh a checkout. |

`--global` requires the globally installed CLI. The mode flags are mutually exclusive. `--no-skill` leaves existing guidance alone, omits the Skill, Antigravity plugin rule and Grok command, and keeps the manifest and icon needed by the Antigravity plugin. Rerun `init` without it to enable bundled guidance. The bundled Skill points hosts to [live delegation advice](reference.md#delegation-retries-and-follow-ups). After a CLI upgrade, refresh managed copies with `submux update` and reload the host. The manual examples below use the portable npx binding.

## Check and refresh installations

If you pinned `submux@x.y.z` using npx with the standard public registry, inspection reports `pinnedVersion`. A different version of the inspecting CLI adds `different-version` to drift. Normal initialization and updates preserve the pin. To replace it deliberately, preview `submux init --target codex --global --dry-run` and then run the same command without `--dry-run`. Custom registries remain untouched.

```bash
submux doctor --hosts-only
npm install -g submux@latest
submux update --dry-run
submux update
submux doctor --hosts-only
```

- `doctor --hosts-only` reads the five host registrations without contacting the daemon, probing backend CLIs or running host commands. Each host reports its actual `binding` (`global`, `local`, `npx`, `custom`, `missing` or `invalid`), `managed`, `skill` and `drift`. A registered binding can still be disabled or point to a missing executable or entry file. Inspection does not verify that the host loaded it.
- `update` synchronizes from the package you are running. Choose a version through npm first. By default it checks all five hosts. Use `--target codex` to limit the operation. A managed global registration follows a moved global package or Node installation when you run the new global CLI. Explicit npx registrations stay on npx.
- `init` records command and template hashes and the Skill selection in `~/.submux/hosts/<host>.json` (under `SUBMUX_HOME` when set). To migrate an older installation, preview and run `init` for that host once. It can recognize unchanged bundled files from 0.8.1. The installer preserves additional host settings and skips custom commands and locally edited templates.
- `update` skips unregistered hosts, unmanaged or changed bindings, local builds, symlinks, user edits and deleted templates. Inspect the `skipped` reasons in the JSON report. Use `init` to restore missing templates or change modes. Neither operation removes existing guidance.
- `--dry-run` previews file actions without writing. `--home <dir>` on `init`, `doctor` and `update` selects an alternate host home with its own `.submux/hosts` directory.

---

## Opening the console

The queue and Settings work during discovery. Open **Agents** to see progress and retry individual entries. You can leave the tab while checks finish. In the web UI, use `?view=agents` before the authentication fragment for a direct link. Keep the fragment private. For slow startup, `submux bench startup` measures the local queue request and the complete catalog separately.

## Concurrent edits in the console

Two hosts share the same settings. If another window saved first, the console reloads the latest values and shows a warning. Review those values before repeating your edit. If the rule or model you are editing changed, copy any draft text you want to keep and reopen the editor.

| Desktop settings | Narrow settings |
|---|---|
| ![Concurrent change warning in Settings](images/settings-conflict.png) | ![The same warning at 390 pixels](images/settings-conflict-mobile.png) |

During a deferred upgrade, finish active work and close older clients to let their daemon exit. Until then the new MCP proxy can read status and wait for existing runs, but saving settings or submitting a `requestId` requires the upgraded daemon.

## 1. Antigravity & `agy` CLI (Native MCP App + Skill)

```bash
# Global npm package (--target agy is accepted as an alias)
submux init --target antigravity

# Local source checkout
node dist/cli/index.js init --target antigravity --local
```

- **Files written**: `~/.gemini/config/plugins/submux/` (`plugin.json`, `mcp_config.json`, `assets/logo.svg`, `rules/AGENTS.md`, `skills/submux/SKILL.md`).
- The plugin rule suggests optional live advice when a second agent could reproduce a failure, check another explanation or review a change in parallel. The host can skip a lookup for straightforward work. No separate Skill activation is required. If optional advice is unavailable before submission, the host can continue authorized work locally. If submission is uncertain, inspect existing work first. A blocked explicit request should be reported. It does not edit the host’s global rules. For installations predating the rule, rerun `submux init --target antigravity` to add it. Existing custom guidance is preserved.
- **Usage**: Loaded automatically by both **Antigravity IDE** (left sidebar `Plugins → Submux` and right auxiliary pane `aux_pane`) and **`agy` CLI** (`agy plugin list`). Click **Web UI ↗** in the header at any time to open the browser version.

---

For one-shot clients with a known outer time limit, the launcher can share an [optional host deadline](reference.md#optional-host-deadline) using the documented [MCP server environment](https://antigravity.google/docs/mcp/). A normal installation leaves it unset. Avoid saving an absolute deadline in persistent settings.

### Noninteractive Antigravity trials

A successful plugin handshake does not establish permission to call a tool. [Antigravity CLI permissions](https://antigravity.google/docs/permissions/?app=antigravity) normally ask before MCP calls. In a noninteractive run, check `denied_actions` even when the host exits successfully. Look for the server name exposed by the installed plugin. We observed `submux_submux` on CLI 1.5.30.

For a trusted, disposable benchmark account, `submux bench run composite --with-explicit --allow-submux-tools` passes three exact grants via session-only `--settings` to each isolated plugin arm. They cover `mcp(submux_submux/submux_status)`, `mcp(submux_submux/submux_run)` and `mcp(submux_submux/submux_wait)`. The run grant permits real worker launches, local writes and quota consumption within the trial policy. The control gets no grants. The flag defaults off. Neither installation nor the trial changes global permissions. Other CLI versions or bindings can expose different names. Check the observed calls in the [report](../benchmarks/README.md).

## 2. Codex / Codex CLI

```bash
submux init --target codex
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
submux init --target kimi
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
submux init --target grok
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
submux init --target opencode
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

For a global install, register `submux` with args `["mcp"]` if the host can find it on PATH. The npx alternative uses these settings.
- **Command**: `npx`
- **Args**: `["-y", "submux", "mcp"]` (or `node` with `["<abs-path>/dist/cli/index.js", "mcp"]` from source)
- **Optional agent guidance**: Load [plugins/shared/skills/submux/SKILL.md](../plugins/shared/skills/submux/SKILL.md) as a project skill or system rule.
- **Visual Console**: On standard MCP Apps GUI hosts (Antigravity IDE, Codex Desktop App, OpenCode Desktop/Web, VS Code), `submux_open_ui({})` renders the embedded panel directly inside the host. On terminal/CLI hosts (`codex`, `kimi`, `grok`, `opencode`, `agy`), call `submux_open_ui({ openBrowser: true })` or run `submux ui` to open `http://127.0.0.1:<port>/#token=<token>` (the `#token=` fragment is scrubbed from the browser address bar immediately on load).
