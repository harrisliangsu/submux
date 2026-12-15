<p align="center">
  <img src="plugins/shared/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>Stop burning flagship quota &amp; max reasoning tokens on routine coding subtasks.</b><br>
  Route coding, review, research, and testing across <b>Antigravity (`agy`), Codex, Kimi Code, Grok Build, OpenCode, Pi &amp; Qoder</b> by task difficulty — from one local MCP control plane with an embedded MCP App &amp; Web UI.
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
  <img src="docs/images/demo.gif" width="800" alt="submux live demo: 5-tier Cost-Performance Smart Routing, Route Simulator, 3-layer Candidate Pool governance across 7 local AI CLIs with Top-4 & Reset defaults, Queue observability with token cache rates, and 5-host MCP setup">
</p>

- **One local daemon, 5 first-class hosts** — Connect **Antigravity / `agy` CLI**, **Codex / Codex CLI**, **Kimi Code / Kimi Code CLI**, **Grok Build**, **OpenCode**, or any standard stdio MCP client to one shared `submuxd` control plane with unified concurrency limits, FIFO queuing, and workspace write serialization.
- **7 Agent CLI backends with real auth checks** — Probes both binary health and provider sign-in (`Ready` / `Not Signed In` / `Not Installed` / `Error`) for **Antigravity CLI (`agy`)**, **Codex CLI**, **Kimi Code CLI**, **Grok Build**, **OpenCode**, **Pi**, and **Qoder CLI**.
- **3-layer Candidate Pool & 5-tier quantitative routing** — Adjust default **Top-N per vendor** (default Top-4, covering both flagship and previous-gen models like `gpt-6.2` & `gpt-6.1`), toggle **Pareto Effort Pruning**, manually pin/disable any Agent, model, or effort pill, and **Reset to Defaults** in 1 click. Tune between **Cost Saver**, **Fast**, **Balanced**, **Quality**, and **Flagship** using synced public benchmarks and local empirical self-calibration.
- **Local-only, zero plaintext secrets** — Binds strictly to `127.0.0.1` with a `0600` Bearer lockfile, spawns all CLIs with `shell: false`, never stores API keys in config, and runs on the subscriptions and logins you already have.

<p align="center">
  <sub>If submux helps you orchestrate subagents cleanly without burning rate limits, a ⭐ helps other people find it.</sub>
</p>

---

## Quick start

Requires **Node.js 22 or newer**.

Install once, then connect each host you use.

```bash
npm install -g submux
# antigravity | codex | kimi | grok | opencode | all
submux init --target codex
submux doctor --hosts-only
submux ui
```

Add `--no-skill` for MCP alone or `--dry-run` to preview. To upgrade, run `npm install -g submux@latest` followed by `submux update`. For portable setup use `npx -y submux init --target codex`.

In **Antigravity** (IDE & `agy` CLI), open **Submux** directly from the left sidebar (`Plugins → Submux`) or right auxiliary pane (`aux_pane`) without leaving your editor, or click **Web UI ↗** in the header to open the same console in a browser tab.

Full multi-host setup (including generic stdio MCP clients): [docs/host-setup.md](docs/host-setup.md).

Run `submux bench study` to compare [on-time delivery across 12 repositories](docs/delegation-study.md) offline. The automatic arm includes tasks the host kept for itself.
Run `submux bench cues` to check [delegation guidance and time reminders](docs/delegation-cues.md) separately on two issues.

Use `submux bench modules` to compare [cross-module fixes with small tasks](docs/module-study.md) in Django, Sphinx and SymPy.

Use `submux bench discovery` to [compare two versions on the same issues](docs/delegation-discovery.md) with both hosts free to work alone. Add `--receipts` to measure reply sizes without a model.

Use `submux bench parallel` to [see when the host waits](docs/parallel-finish.md), how long it takes to finish after a check, and whether passing patches arrived with a timely answer.

Use `submux bench handoff` to [inspect the evidence a host rechecks](docs/evidence-handoff.md). A matching line can still lead to the wrong conclusion.

Run `submux bench` to recompute [paired measurements](benchmarks/README.md) offline. Check delivery, timeouts, worker activity and token coverage together. `submux bench probes` measures local dispatch using simulated adapters. `submux bench delivery` exercises plans, file changes and compact receipts offline across seven adapters with scripted workers. Add `--with-explicit` to a live composite trial to see when an explicit request actually starts a worker. Use `submux bench delegation` to inspect the recorded trials offline.

`submux bench granularity` checks delegation decisions and which files should stay together.

Run `submux bench benefit` to replay when matched results favor local work or delegation. Add a JSON file of your observations to compare all five strategies.

Open **Performance** to inspect per-run timing, percentiles and token usage. [Self-evolution](docs/features.md#local-delegation-review) is off by default. Enable it in Settings to review repeated assignments locally. Run `submux bench history` for local timings or `submux bench evolution` to recompute the worker trials.

The review interval defaults to one day. Disable cross-task suggestions independently. The queue opens while agents load. Try `submux bench startup` and `submux bench transfer` for [measurements](benchmarks/README.md#cross-task-advice-and-console-startup).

Use `submux bench objectives` to compare elapsed time, token volume and test results. In Agents, refresh one entry or [measure discovery](benchmarks/README.md#multiple-objectives-and-agent-discovery) with `submux bench catalog`.

Use `submux bench quality` to verify how host decisions are recorded and `submux bench refresh` to compare full and incremental checks offline.

`submux bench planning` checks technical grouping and dependencies. `submux bench supervision` tests live steering with a scripted worker.

### Historical routing study · v0.7.2 · 12 × 3

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/benchmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/benchmark-light.svg" />
    <img src="docs/images/benchmark-light.svg" width="820" alt="submux v0.7.2 3x replicated same-family benchmark (N=36 paired, 72 live runs): equal 34/36 pass rate, -18.1% wall time, -29.2% output tokens, -8.3% normalized cost" />
  </picture>
</p>

Independent fixture (`benchmarks/fixtures/mini-ledger`), 12 deterministically graded tasks run across **3 interleaved replicates (`36` paired tasks / `72` live Codex executions)** alternating Control/Treatment order across both tasks and replicates on the **same Codex CLI & OpenAI Codex model family** with zero prior local telemetry bias:

| Configuration | Pass Rate (Guardrail) | Total Wall Time | Median Task Time | Output Tokens | Same-Family Norm. Cost |
|---|---:|---:|---:|---:|---:|
| Control (`gpt-6.2-sol @ xhigh` pinned) | `34/36 (94.4%)` | `2265.7s` | `54.0s` | `116,992` | `2,371.85` (`1.00x`) |
| **Treatment (`submux v0.7.2` Balanced · Top-4)** | **`34/36 (94.4%)`** | **`1854.9s` (`-18.1%` / `1.22x`)** | **`49.6s` (`-8.1%`)** | **`82,776` (`-29.2%`)** | **`2,174.33` (`-8.3%`)** |

> The same 12 tasks ran three times. Grouped by task, 10/12 took less time. Pass counts rose on one task, tied on ten and fell on one. One task lacked complete usage. These observations do not establish quality equivalence or predict the benefit of delegation. [Recalculate the results](benchmarks/README.md#task-level-reanalysis) · [Architecture review and priorities](docs/architecture-review.md)

---

## Key Features

### Orthogonal Trigger & Routing Policy
- **Decoupled controls** — Choose **when** the host may delegate (`Explicit Only` vs `Auto Trigger`) independently from **how** submux assigns targets (`Smart Routing` vs `Routing Table`).
- **Explicit unmatched handling** — In Routing Table mode, unmatched tasks follow your explicit policy: fall back to Smart Routing, fall back to a configurable Default Target, or reject strictly so the host handles them directly.
- **Host / Subagent collaboration modes** — Pick **Host Plans · Sub Executes** (`host-plan-sub-exec`), **Host Dispatches · Sub Full** (`sub-full`), or **Collaborative** (`collaborative`) so subagent reasoning depth matches your workflow.

### 3-Layer Candidate Pool & 5-Tier Quantitative Routing
- **Selectively enable Agents, models, and reasoning efforts** — Toggle any Agent (`disabledBackends`), pin or exclude individual models, and click individual reasoning effort pills (`low`..`max`) directly in the **Agents** tab.
- **Benchmark-grounded, user-tunable defaults with 1-click Reset** — Groups models by vendor and keeps **Top-4 per provider** by default (covering current and previous-gen models such as `gpt-6.2` & `gpt-6.1` while filtering superseded generations), configurable to `Top 1..6` or `All` in **Settings** and **Routing**. **Pareto Effort Pruning** trims dominated or diminishing-ROI efforts automatically, individual models and effort pills remain clickable overrides in **Agents**, and any customization can be reverted with **Reset to Defaults**.
- **5 Cost-Performance tiers** — Switch between **Cost Saver** (`economy`), **Fast** (`fast`), **Balanced** (`balanced`), **Quality** (`quality`), and **Flagship** (`flagship`) with transparent weight formulas, reference dollar budgets, per-complexity capability floors, and live **Route Simulator** + **Replay Eval** (showing Before → After effort fit, estimated latency, and relative cost). Replay separates scenario and difficulty accuracy from effort and permission fit.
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
| **Host MCP Clients (5)** | **Antigravity / `agy` CLI** (native MCP App + Skill), **Codex / Codex CLI**, **Kimi Code / Kimi Code CLI**, **Grok Build**, **OpenCode**, plus any standard stdio MCP client ([Host Setup Guide](docs/host-setup.md)) |
| **Sub-Agent CLI Backends (7)** | **Antigravity CLI (`agy`)**, **Codex CLI**, **Kimi Code CLI**, **Grok Build**, **OpenCode**, **Pi**, **Qoder CLI** ([Full Backend & Auth Matrix](docs/supported-agents.md)) |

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

# Link your local build into Antigravity/agy, Codex, Kimi Code, Grok Build, or OpenCode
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
