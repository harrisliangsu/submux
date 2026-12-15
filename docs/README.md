# Docs

Maintained documentation map for **submux**. Update the topic document that owns a behaviour in the same patch as the code. [CLAUDE.md](../CLAUDE.md) and [AGENTS.md](../AGENTS.md) are the short AI entries; [CONTRIBUTING.md](../CONTRIBUTING.md) describes the human contribution process.

`docs/` is the single technical documentation tree. Historical rationale and past benchmark measurements live under [decisions/](decisions/README.md) rather than being duplicated into current topic docs.

## Topic Docs

| Document | Owns |
|---|---|
| [features.md](features.md) | Complete feature specification: orthogonal policies, 3-layer Candidate Pool, 5-tier quantitative engine, concurrency locks, observability, and dual-mode UI |
| [supported-agents.md](supported-agents.md) | All 7 Phase 1 Agent CLI backends (`agy`, `codex`, `kimi`, `grok`, `opencode`, `pi`, `qoder`): binary detection, 3-tier auth readiness, permission honesty, and streaming parsers |
| [host-setup.md](host-setup.md) | Multi-host integration guide for Antigravity/`agy`, Codex, Kimi Code, Grok Build, OpenCode, and generic stdio MCP clients |
| [reference.md](reference.md) | CLI commands, MCP model-visible & app-only tool contracts, `~/.submux/config.json` schema, and loopback HTTP/SSE endpoints |
| [delegation-study.md](delegation-study.md) | Repository trials, how to reproduce them and which conclusions the data supports |
| [delegation-cues.md](delegation-cues.md) | How to isolate guidance from deadline effects and replay the pilot |
| [delegation-discovery.md](delegation-discovery.md) | Automatic delegation with two installed builds, read-only checks and launch receipts |
| [parallel-finish.md](parallel-finish.md) | Worker time, MCP waits, host follow-up and on-time delivery of passing patches |
| [evidence-handoff.md](evidence-handoff.md) | Literal source checks, repeated line requests and misleading claims |
| [module-study.md](module-study.md) | Cross-module and local fixes in the same repositories, partial reference checks and delivery outcomes |
| [architecture-review.md](architecture-review.md) | What the current evidence supports, known failure boundaries, and priorities for the next iteration |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Deep technical design, process topology, scheduler state machine, and security boundary architecture |
| [development.md](development.md) | Local development workflow, test suite layout, single-file UI bundling, localization (`ui/src/i18n.ts`), and verification standards |
| [releasing.md](releasing.md) | Version bumping, bilingual changelogs, automated GitHub Releases, npm packaging, and local plugin synchronization |

## Folders

| Folder | Holds |
|---|---|
| [decisions/](decisions/README.md) | Architecture Decision Records (ADRs): *why* a boundary exists, what failed before, and historical measurements |
| [images/](images/) | Anonymized screenshots embedded in the multi-language product READMEs |

## Outside This Folder

- **Product landing pages (keep all 6 in parity)**: [../README.md](../README.md) · [简体中文](../README.zh-CN.md) · [繁體中文](../README.zh-Hant.md) · [日本語](../README.ja.md) · [한국어](../README.ko.md) · [Русский](../README.ru.md)
- **Release notes (keep bilingual parity)**: [../CHANGELOG.md](../CHANGELOG.md) · [../CHANGELOG.zh-CN.md](../CHANGELOG.zh-CN.md)
- **Governance & security**: [../CONTRIBUTING.md](../CONTRIBUTING.md) · [../SECURITY.md](../SECURITY.md) · [../CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md)
- **AI coding entries**: [../AGENTS.md](../AGENTS.md) · [../CLAUDE.md](../CLAUDE.md)
