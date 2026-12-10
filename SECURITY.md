# Security Policy

## Supported Versions

Security fixes are released on the latest minor version on the `main` branch.

| Version | Supported |
|---|---|
| `0.6.x` (latest) | Yes |
| `< 0.6.0` | Upgrade to latest |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Report them privately via [GitHub Private Security Advisories](https://github.com/harrisliangsu/submux/security/advisories/new). Include:

- Affected `submux` version (`submux --version`), OS, and Node.js version
- Clear description of the vulnerability and reproduction steps (or proof of concept)
- Expected impact (for example: loopback auth bypass, command injection, permission escalation, SSRF, or secret disclosure)

We aim to acknowledge private reports promptly and coordinate a fix before public disclosure.

## Security Boundaries & Threat Model

`submux` is designed as a **local-only single-user control plane** with the following enforced invariants:

1. **Strict loopback binding**: `submuxd` binds exclusively to `127.0.0.1` and refuses non-loopback host configuration.
2. **Per-instance Bearer authentication**: Every `/api/*` endpoint requires a random 256-bit Bearer token written to `~/.submux/daemon.lock` with `0600` permissions. The browser Web UI scrubs `#token=` from `window.location` immediately on load.
3. **Zero shell injection**: All child Agent CLI processes and optional local classifier hooks spawn with `shell: false`.
4. **Zero plaintext secrets**: `SubmuxConfigSchema` rejects secret-like keys in `config.json`. External HTTP classifiers accept environment variable names (`tokenEnvVar`) rather than raw tokens.
5. **Least-privilege permission clamping**: Every run is clamped by requested permission, rule/scenario permission, `defaults.permissionCeiling`, and the target adapter's honest `supportedPermissions`.
6. **SSRF protection on public benchmark syncs**: Public leaderboard fetches (`src/shared/http-fetch.ts`) validate schemes, block private/loopback/link-local targets and redirects, and reject redirects on `POST`.
7. **Anonymized local telemetry**: `~/.submux/telemetry.ndjson` never persists raw prompts, diffs, or credentials and never leaves the local machine.
