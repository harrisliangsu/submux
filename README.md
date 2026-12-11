<p align="center">
  <img src="plugin/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>Stop burning flagship quota &amp; max reasoning tokens on routine coding subtasks.</b><br>
  Route coding, review, research, and testing across <b>Claude Code, Codex, OpenCode &amp; 6 more local AI CLIs</b> by task difficulty — from one local MCP control plane with an embedded MCP App &amp; Web UI.
</p>

<p align="center">
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/badge/Latest_Release-000000?style=for-the-badge&logo=github&logoColor=white" alt="Download Latest Release"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/submux"><img src="https://img.shields.io/npm/v/submux?color=CB3837&logo=npm&logoColor=white" alt="npm"></a>
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/github/v/release/harrisliangsu/submux?color=black" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22+">
  <a href="https://github.com/harrisliangsu/submux/actions/workflows/ci.yml"><img src="https://github.com/harrisliangsu/submux/actions/workflows/ci.yml/badge.svg" alt="CI Build"></a>
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue" alt="MIT License"></a>
  <a href="https://github.com/harrisliangsu/submux/stargazers"><img src="https://img.shields.io/github/stars/harrisliangsu/submux?color=black" alt="GitHub Stars"></a>
  <a href="https://github.com/harrisliangsu/submux/releases"><img src="https://img.shields.io/github/downloads/harrisliangsu/submux/total?color=black" alt="Downloads"></a>
  <a href="https://github.com/harrisliangsu/submux/issues"><img src="https://img.shields.io/github/issues/harrisliangsu/submux?color=black" alt="Open Issues"></a>
  <a href="https://github.com/harrisliangsu/submux/commits/main"><img src="https://img.shields.io/github/last-commit/harrisliangsu/submux?color=black" alt="Last Commit"></a>
</p>

<p align="center">
  <sub><b>macOS · Linux · Windows</b> · Node.js 22+ · <b>English</b> · <a href="README.zh-CN.md"><b>简体中文</b></a> · <a href="README.zh-Hant.md"><b>繁體中文</b></a> · <a href="README.ja.md"><b>日本語</b></a> · <a href="README.ko.md"><b>한국어</b></a> · <a href="README.ru.md"><b>Русский</b></a></sub>
</p>

<p align="center">
  <img src="docs/images/demo.gif" width="800" alt="submux 24-second live demo: 5-tier Cost-Performance Smart Routing, Route Simulator, 3-layer Candidate Pool governance across 9 local AI CLIs, Queue observability with token cache rates, and multi-host MCP setup">
</p>

- **One local daemon, every host** — Connect **Antigravity**, **Codex CLI**, **Claude Code**, **Cursor**, **OpenCode**, **Pi / OMP**, or any standard stdio MCP client to one shared `submuxd` control plane with unified concurrency limits, FIFO queuing, and workspace write serialization.
- **9 Agent CLI backends with real auth checks** — Probes both binary health and provider sign-in (`Ready` / `Not Signed In` / `Not Installed` / `Error`) for Codex CLI, Claude Code, Pi, OMP, OpenCode, Gemini CLI, Kimi Code, Qwen Code, and Qoder CLI.
- **3-layer Candidate Pool & 5-tier quantitative routing** — Filter by Agent, Top-N models per vendor, and Pareto-pruned reasoning efforts. Tune between **Cost Saver**, **Fast**, **Balanced**, **Quality**, and **Flagship** using synced public benchmarks and local empirical self-calibration.
- **Local-only, zero plaintext secrets** — Binds strictly to `127.0.0.1` with a `0600` Bearer lockfile, spawns all CLIs with `shell: false`, never stores API keys in config, and runs on the subscriptions and logins you already have.

<p align="center">
  <sub>If submux helps you orchestrate subagents cleanly without burning rate limits, a ⭐ helps other people find it.</sub>
</p>

---

## Quick Start (One Command)

Requires **Node.js 22 or newer**.

```bash
# 1. Connect your host agent (antigravity | codex | claude | cursor | all; add --dry-run to preview)
npx -y submux init --target all

# 2. Verify environment and launch the Localhost Web Console
npx -y submux doctor && npx -y submux ui
```

Prefer a global install? Run `npm i -g submux` and invoke `submux init --target all` / `submux ui` directly.

In **Antigravity**, open **Submux** directly from the left sidebar (`Plugins → Submux`) or right auxiliary pane (`aux_pane`) without leaving your editor, or click **Web UI ↗** in the header to open the same console in a browser tab.

Full multi-host setup (including OpenCode, Pi/OMP, Gemini/Qwen/Qoder/Kimi, and generic stdio MCP): [docs/host-setup.md](docs/host-setup.md).

---

## Why Pruned Tiered Routing Matters (Honest Benchmark)

In our controlled 4-task benchmark (exact code lookup, 3-way parallel read-only audit, hidden fail-to-pass bugfix, and 18-test polyglot spec coding), **enabling every probed local model without filtering actually hurt reliability** — completion fell to 50% because small/legacy models hallucinated with `0` tool calls or timed out. Enabling **Provider Top-2 + Pareto Effort Pruning + 5-Tier Balanced Routing** recovered 100% completion while cutting wall time and token spend sharply versus running a single flagship `xhigh` model for everything:

| Setup | Candidate Pool | Task Completion (4 Tasks) | Total Wall Clock | Output Tokens | Normalized Ref Cost |
|---|---:|---:|---:|---:|---:|
| Single flagship (`xhigh`) baseline | 1 model | `100% (4/4)` | `1,062s` (`17m 42s`) | `213.4k` | `1.00x` (`$6.87`) |
| Unfiltered multi-agent pool (`v0.5`) | `397` combos (6 CLIs) | `50% (2/4)` *(hallucination + timeouts)* | `724s` *(2 failed)* | — | — |
| **submux `v0.6` (`Balanced`, Codex pool)** | **`8` pruned combos** *(or `87` across 6 CLIs)* | **`100% (4/4)`** *(12/12 audit defects + 18/18 tests)* | **`226s` (`3m 46s`, `4.7x` faster)** | **`11.2k` (`-94.7%`)** | **`0.19x` (`$1.30`, `-81.1%`)** |

> **Honest caveat:** A router does not magically make a single model cheaper or faster. The real gains come from **(1)** stopping `xhigh` flagship reasoning on routine lookups and unit coding, **(2)** offloading focused subtasks to specialized local CLIs with `75%–93%` prompt-cache hit rates, and **(3)** pruning legacy models and Pareto-dominated effort levels out of the candidate pool.

---

## Key Features

### Orthogonal Trigger & Routing Policy
- **Decoupled controls** — Choose **when** the host may delegate (`Explicit Only` vs `Auto Trigger`) independently from **how** submux assigns targets (`Smart Routing` vs `Routing Table`).
- **Explicit unmatched handling** — In Routing Table mode, unmatched tasks follow your explicit policy: fall back to Smart Routing, fall back to a configurable Default Target, or reject strictly so the host handles them directly.
- **Host / Subagent collaboration modes** — Pick **Host Plans · Sub Executes** (`host-plan-sub-exec`), **Host Dispatches · Sub Full** (`sub-full`), or **Collaborative** (`collaborative`) so subagent reasoning depth matches your workflow.

### 3-Layer Candidate Pool & 5-Tier Quantitative Routing
- **Selectively enable Agents, models, and reasoning efforts** — Toggle any Agent (`disabledBackends`), pin or exclude individual models, and click individual reasoning effort pills (`low`..`max`) directly in the **Agents** tab.
- **Benchmark-grounded defaults** — Groups models by vendor and keeps **Top-2 per provider** by default (automatically filtering superseded generations and unranked alpha models), while **Pareto Effort Pruning** trims dominated or diminishing-ROI effort levels using benchmark cost, wall time, and score curves.
- **5 Cost-Performance tiers** — Switch between **Cost Saver** (`economy`), **Fast** (`fast`), **Balanced** (`balanced`), **Quality** (`quality`), and **Flagship** (`flagship`) with transparent weight formulas, reference dollar budgets, per-complexity capability floors, and live **Route Simulator** + **Replay Eval** (showing Before → After match rate, overthinking waste, latency, and relative cost multipliers).
- **Multi-source leaderboards & pluggable classifiers** — Sync **Artificial Analysis Coding Agents**, **LMArena Coding**, **SWE-bench Verified**, **LiveCodeBench**, or any custom JSON/CSV endpoint. Classify prompts via built-in bilingual rules (`0ms`), any installed local Agent skill, an external HTTP endpoint, or a local stdio command hook.

<p align="center">
  <img src="docs/images/routing-console.png" width="760" alt="submux Smart Routing console with 5-tier Cost-Performance selector, Candidate Pool governance, and live benchmark rankings">
</p>

<p align="center">
  <img src="docs/images/agents-console.png" width="760" alt="submux Agents tab showing 3-tier readiness, per-Agent Smart Routing switches, Top-N model status, and clickable Pareto effort pills">
</p>

### Concurrency Isolation, Observability & Dual-Mode UI
- **Head-of-line-free workspace write locks** — Normalizes `cwd` to its canonical `realpath` and `.git` root, detects parent/child directory overlaps, serializes writes strictly per workspace (and per session turn FIFO), and lets `read-only` tasks run in parallel up to `maxConcurrent`.
- **Least-privilege permission clamping** — Every launch is clamped by requested permission, rule/scenario permission, global ceiling, and adapter capability; omitting `permission` defaults safely to `workspace-write`.
- **End-to-end observability** — Every run records routing provenance, candidate scores, timing & activity counters, token & cache hit rates (including partial usage preserved on timeouts), and 1-click quality feedback in `~/.submux/telemetry.ndjson` to drive Bayesian self-calibration.
- **One self-contained UI, two surfaces (English / 简体中文)** — Built as a single HTML file (`dist/ui/app.html`) with zero external runtime assets, running natively inside SEP-1865 MCP App hosts (`default-src 'none'` CSP safe) and on `127.0.0.1` via `submux ui`.

<p align="center">
  <img src="docs/images/queue-console.png" width="760" alt="submux Queue tab showing concurrency pool, routing decision provenance, token and cache metrics, and read-only subagent transcript">
</p>

**Everything in detail:** [docs/features.md](docs/features.md).

---

## Supported Hosts & Agent Backends

| Category | Supported |
|---|---|
| **Host MCP Clients** | Antigravity (native MCP App + Skill), Codex CLI, Claude Code, Cursor, OpenCode, Pi / OMP, Gemini / Qwen / Qoder / Kimi, any standard stdio MCP client ([Host Setup Guide](docs/host-setup.md)) |
| **Agent CLI Backends (9)** | Codex CLI, Claude Code, Pi, OMP, OpenCode, Gemini CLI, Kimi Code, Qwen Code, Qoder CLI ([Full Backend & Auth Matrix](docs/supported-agents.md)) |

---

## Privacy & Security

- **Local control plane only** — `submuxd` binds strictly to `127.0.0.1` with a random 256-bit Bearer token stored at `~/.submux/daemon.lock` (`0600`) and exits automatically after `idleExitMs`.
- **No plaintext secrets** — API keys and tokens are never stored in `~/.submux/config.json` (rejected by schema validation). External HTTP classifiers reference environment variable names only.
- **Safe execution boundaries** — All child CLI processes spawn with `shell: false`, process-group termination (`SIGTERM` → grace → `SIGKILL`), explicit error propagation (zero silent model downgrade), and SSRF-checked public benchmark fetches.
- **Anonymized local telemetry** — `~/.submux/telemetry.ndjson` records aggregate routing/timing/token metrics without raw prompts, diffs, or credentials, and stays on your machine.

Full security policy and vulnerability reporting: [SECURITY.md](SECURITY.md).

---

## Build from Source

```bash
git clone https://github.com/harrisliangsu/submux.git
cd submux
npm ci
npm run typecheck
npm run build
npm test

# Link your local build into Antigravity, Codex, Claude Code, or Cursor
node dist/cli/index.js init --target antigravity --local
```

CLI commands, MCP tool contracts, and configuration schema: [docs/reference.md](docs/reference.md). Development workflow: [docs/development.md](docs/development.md). Release process: [docs/releasing.md](docs/releasing.md).

---

## Contributing

Contributions are welcome — bug fixes, new Agent CLI adapters, benchmark parsers, documentation, and translations can be submitted directly as pull requests. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the topic doc map at [docs/README.md](docs/README.md).

---

## Changelog

- English: [CHANGELOG.md](CHANGELOG.md)
- 简体中文: [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)

---

## License

Licensed under the [MIT License](LICENSE).

---

## Star History

<a href="https://star-history.com/#harrisliangsu/submux&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
  </picture>
</a>
