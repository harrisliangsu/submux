# Submux Host Agent Plugins (`plugins/`)

`submux` exposes **one shared MCP Server** (`submux mcp`, implementing standard [SEP-1865 MCP Apps](https://modelcontextprotocol.io/) `ui://submux/app.html` with MIME `text/html;profile=mcp-app`) and **one universal Localhost Web Console** (`submux ui`).

Each integrated **Host Agent** has its own dedicated plugin manifest directory below (mirrored in code under [`src/hosts/`](../src/hosts/)):

| Host Plugin Directory | Host Agent | Embedded Plugin UI | Universal Web UI | Automated Installer |
| :--- | :--- | :--- | :---: | :--- |
| [`antigravity/`](antigravity/) | **Antigravity IDE / `agy`** | ✅ Native MCP Apps (`aux_pane` + `global` entrypoints) | ✅ | `npx submux init --target antigravity` |
| [`codex/`](codex/) | **Codex Desktop App / CLI** | ✅ Codex Desktop App (standard MCP Apps iframe) · CLI uses `openBrowser` | ✅ | `npx submux init --target codex` |
| [`opencode/`](opencode/) | **OpenCode Desktop / Web / TUI** | ✅ OpenCode Desktop/Web (standard MCP Apps) · TUI uses `openBrowser` | ✅ | `npx submux init --target opencode` |
| [`kimi/`](kimi/) | **Kimi Code CLI / App** | ➖ Host has no third-party iframe UI yet (`kimi.plugin.json` + MCP + Skill) | ✅ | `npx submux init --target kimi` |
| [`grok/`](grok/) | **Grok Build TUI** | ➖ Terminal TUI (`.claude-plugin/plugin.json` + `/submux-ui` + MCP + Skill) | ✅ | `npx submux init --target grok` |
| [`shared/`](shared/) | **Shared Assets & Skill** | Single-source `logo.svg` + `skills/submux/SKILL.md` shared by all hosts | — | Reused automatically by `src/hosts/` |

> **Why every host works seamlessly**: When running inside an MCP Apps host (Antigravity IDE, Codex Desktop App, OpenCode Desktop/Web, VS Code), calling `submux_open_ui({})` renders the exact same single-file React console directly inside the host panel via `McpAppTransport`. When running inside a terminal/CLI host (`codex`, `kimi`, `grok`, `opencode`, `agy`), calling `submux_open_ui({ openBrowser: true })` (or `npx submux ui`) opens the identical console in the local browser via `HttpDaemonTransport` without ever exposing the daemon token to the LLM.
