# ADR 004: Single-File Self-Contained MCP App & Localhost Web UI

- **Status**: Accepted (`v0.1.0`)
- **Current doc**: [../development.md](../development.md), [../reference.md](../reference.md)

## Context

`submux` must serve two very different UI environments from one codebase:
1. **SEP-1865 MCP App hosts** (such as Antigravity), which render `ui://submux/app.html` inside a sandboxed iframe with a strict `default-src 'none'` Content Security Policy and communicate over JSON-RPC (`@modelcontextprotocol/ext-apps`).
2. **Terminal / non-MCP-App hosts** (Codex CLI, Kimi Code, Grok Build, OpenCode, etc.), where users open the exact same console in a regular browser via `submux ui` over loopback HTTP + SSE (`127.0.0.1`).

Shipping external CDN fonts, split JS chunks, or separate frontend apps would either break under MCP App CSP sandboxing or cause drift between embedded and browser consoles.

## Decision

Compile the entire React/Vite console (`ui/`) into a single self-contained HTML artifact (`dist/ui/app.html`, `~870 KB`) using `vite-plugin-singlefile`, abstracting communication behind a single `TransportAdapter` interface with two implementations:
- `McpAppTransport` (`ui/src/transport/mcp-app.ts`): invokes `visibility: ["app"]` MCP tools via `app.callServerTool()` and inherits host theme variables (`useHostStyles`).
- `HttpDaemonTransport` (`ui/src/transport/http-daemon.ts`): talks directly to `submuxd` over loopback HTTP + SSE using the Bearer token passed via URL fragment (immediately scrubbed via `history.replaceState`).

## Consequences

- Zero external runtime network requests from the UI.
- Both surfaces share 100% of views, i18n, styles, and candidate-pool calculations.
- Any UI build automatically updates both Antigravity's embedded panel and `submux ui`.
