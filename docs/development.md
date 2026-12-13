# Development Guide

Local workflow, test architecture, UI localization rules, and verification standards for **submux**.

---

## Requirements

- **Node.js ≥ 22.0.0** (ESM + native `fetch` + `fs.realpathSync`)
- **npm** (lockfile managed via `package-lock.json`)

```bash
git clone https://github.com/harrisliangsu/submux.git
cd submux
npm ci
```

---

## Core Commands

```bash
npm run typecheck      # Typecheck core + tests (tsconfig.typecheck.json) and React UI (ui/tsconfig.json)
npm run build          # Compile dist/ (tsc) and bundle single-file dist/ui/app.html (Vite)
npm test               # Run all Vitest unit & integration suites
npm run check:docs     # Verify version parity, 6-language README links, changelog entries, and local doc links
npm pack --dry-run     # Preview exact npm tarball contents before releasing
```

### Local Host Linking & Live Debugging

```bash
# Link your local build into Antigravity/agy, Codex, Kimi Code, Grok Build, or OpenCode (non-destructive merge)
node dist/cli/index.js init --target antigravity --local

# Inspect live daemon & probed backends
node dist/cli/index.js doctor

# Launch the Localhost Web UI against the local daemon
node dist/cli/index.js ui
```

---

## Repository Layout

| Path | Responsibility |
|---|---|
| `src/shared/` | Zod config/RPC schemas (`schema.ts`), types (`types.ts`), shared 3-layer candidate pool (`candidate-pool.ts`), quantitative routing scorer (`routing-score.ts`), SSRF-safe public fetch (`http-fetch.ts`) |
| `src/daemon/` | Single local daemon (`server.ts`), lifecycle & lockfile (`lifecycle.ts`), concurrency scheduler (`scheduler.ts`), workspace locks (`workspace-lock.ts`), atomic store (`store.ts`), dynamic first-run seeding (`config-seed.ts`), smart router (`auto-router.ts`), decision engine (`decision-engine.ts`), capability catalog (`capability-catalog.ts`), telemetry ledger (`telemetry.ts`), replay eval (`replay.ts`) |
| `src/adapters/` | `BackendAdapter` interface, registry, shared `shell: false` process utils, and 7 Sub-Agent CLI adapters (`agy`, `codex`, `kimi`, `grok`, `opencode`, `pi`, `qoder`) |
| `src/hosts/` | `HostIntegration` interface, registry, idempotent JSON/TOML utils, and 5 Host Agent integrations (`antigravity`, `codex`, `kimi`, `grok`, `opencode`) — symmetric with `src/adapters/` |
| `src/mcp/` | Thin stdio MCP proxy (`server.ts`, `daemon-client.ts`) exposing 5 model-visible tools, 14 app-only tools, and standard SEP-1865 MCP App `ui://submux/app.html` |
| `src/cli/` | `submux` CLI entrypoint (`index.ts`) and compatibility facade (`init.ts` → `src/hosts/`) |
| `ui/` | React + Vite single-file console (`App.tsx`, `views/`, `transport/`, `i18n.ts`, `styles.css`) |
| `plugins/` | Modular per-host plugin manifests & templates (`antigravity/`, `codex/`, `opencode/`, `kimi/`, `grok/`) + `shared/` (`assets/logo.svg`, `skills/submux/SKILL.md`) |
| `tests/` | 15 Vitest unit & integration suites |
| `scripts/` | Documentation parity checker (`check-docs.mjs`) and bilingual release-note assembler (`release-notes.mjs`) |

---

Run `submux bench granularity --json` to check optional timing and ownership hints with multiple input orders and capacities. The [benchmark guide](../benchmarks/README.md#check-delegation-and-task-granularity) also documents an opt-in real-model trial.

Run `submux bench supervision --json` for adapter protocol coverage. [Steering tests](../tests/steering.test.ts) exercise live settings, cancellation, permission checks, session mismatch and termination races. Verify a new adapter's delivery method with its own peer before advertising support.

## UI Localization (`ui/src/i18n.ts`)

- The Console UI supports **English (`en`)** and **Simplified Chinese (`zh-CN`)**, plus `auto` (follows host locale).
- Both `ZH_CN` and `EN` implement the strict `UiMessages` TypeScript interface — missing keys fail `npm run typecheck:ui` immediately.
- **Write idiomatic copy, not word-for-word translations.** Keep terminology consistent across tabs (`Routing` / `路由策略`, `Smart Routing` / `智能路由`, `Routing Table` / `路由表`, `Cost-Performance Tier` / `性价比档位`, `Candidate Pool` / `候选池精选`).
- Minimize explanatory prose: prefer clear labels, grouping, default states, and live counters over long instructional paragraphs.

---

## Verification Standards

Match verification depth to change risk:

| Area Changed | Required Checks |
|---|---|
| Docs / translations only | `npm run check:docs` |
| Backend logic / routing / adapters | `npm run typecheck && npm run build && npm test` |
| UI (`ui/src/*`) | `npm run typecheck && npm run build && npm test` + live browser verification across desktop (`1280×860`) and narrow mobile (`390×844`, `0px` horizontal overflow) |
| Release / packaging | All of the above + `npm run check:docs && npm pack --dry-run` + cross-platform CI green |
