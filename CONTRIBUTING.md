# Contributing

**submux** is an open-source TypeScript / Node.js (≥ 22) MCP subagent router and concurrency control plane. This file describes how humans contribute; [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md) are the short entries for AI coding agents.

## Workflow

1. **All contributions may be submitted directly as a pull request**, including bug fixes, new Agent CLI adapters, benchmark parsers, documentation, translations, and refactors. No prior issue or approval is required.
2. Read the **authoritative topic doc** for the area you are changing ([docs/README.md](docs/README.md)). If your change touches *why* a boundary exists, read the linked ADR under [docs/decisions/](docs/decisions/README.md).
3. Update code and its **authoritative topic doc in the same patch**. Do not turn `AGENTS.md` or `CLAUDE.md` into a second source of truth.
4. Run the checks required for the area you touched (`npm run typecheck`, `npm run build`, `npm test`, `npm run check:docs`; see [docs/development.md](docs/development.md)).
5. Do not claim a behaviour is verified unless you ran a check that can actually observe it (see [Evidence levels](#evidence-levels)).

## Issues

An issue's title states what it is about after the template prefix (for example, `[Bug] Codex probe misses custom model_reasoning_effort`). `.github/workflows/issue-gate.yml` automatically closes issues whose title contains only the prefix (`[Bug]`, `[Question]`…); maintainers are exempt.

## Pull requests

Focused pull requests are always welcome.

- **Link an existing issue if one exists** (`Closes #123`); opening an issue beforehand is optional.
- **Aim for at most two open PRs per contributor** so review stays fast and focused. `.github/workflows/pr-gate.yml` posts a friendly advisory note if an outside contributor has more than two open PRs — it never auto-closes PRs.
- **Show the problem and evidence for bug fixes.** Include a minimal reproduction or a regression test that fails before the fix and passes after.
- **One PR does one thing.** Avoid bundling unrelated refactors with a bug fix.
- **UI changes need live browser verification.** Attach review screenshots to the PR description rather than committing temporary images (permanent doc screenshots live in `docs/images/`).

## Authoritative docs vs this file

| Kind | Where it lives | When to update |
|---|---|---|
| Non-negotiable invariants for agents | [AGENTS.md](AGENTS.md) / [CLAUDE.md](CLAUDE.md) | Only when an invariant is added or changed |
| How it works *now* | Topic docs under [docs/](docs/README.md) | Same patch as the code |
| Why / failure lessons / historical measurements | [docs/decisions/](docs/decisions/README.md) | When the underlying reason changes or a major lesson is learned |
| Human contribution process | This file | When contributor workflow changes |
| User-facing product landing pages | [README.md](README.md) + [zh-CN](README.zh-CN.md) / [zh-Hant](README.zh-Hant.md) / [ja](README.ja.md) / [ko](README.ko.md) / [ru](README.ru.md) | Keep all six in parity |
| Release notes | [CHANGELOG.md](CHANGELOG.md) + [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md) | Before tagging every release |

## Current facts vs decisions

- **Current facts** (backend count, defaults, CLI flags, MCP tools) live in the topic docs under `docs/`. If code disagrees with a doc, code wins until both are verified and aligned.
- **Decisions** ([docs/decisions/](docs/decisions/README.md)) are historical. Phrase old numbers as "measured then", not "still holds".

## Evidence levels

State the exact level you verified; never promote a lower level to a higher one in prose.

| Level | Means | Not enough for |
|---|---|---|
| **Static / Typecheck** | `npm run typecheck` and code review | Runtime concurrency, CLI streaming, or UI layout |
| **Unit / Integration** | `npm test` (Vitest) | Live host MCP App rendering or real CLI auth quirks |
| **Local Browser / CLI** | Real browser verification (desktop + `390×844` mobile) or real CLI smoke run | Claiming untested OS/host environments |
| **Cross-Platform CI** | Green `.github/workflows/ci.yml` on Ubuntu, macOS, and Windows | Visual layout QA |

## Docs review checklist

Before merging a change:

- [ ] The topic doc under `docs/`, not `AGENTS.md`, holds the behaviour specification.
- [ ] `npm run check:docs` passes (version parity, changelog entries, 6-language README links, zero broken local links).
- [ ] User-facing copy changes keep all 6 READMEs and both `CHANGELOG` files aligned where applicable.
- [ ] No personal paths, credentials, API keys, or internal/non-public references appear in code, tests, screenshots, or docs.

## Answering an issue

Reply in the same language the issue was reported in, and keep replies concise and direct. Save deep root-cause writeups for the commit message, PR description, or topic doc where future maintainers look.
