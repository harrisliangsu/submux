# Releasing

How a new version of **submux** is prepared, verified, tagged, and published.

---

## Single Source of Version Truth

Seven files carry the package version and must always match (verified automatically by `npm run check:docs` and `.github/workflows/release.yml`):

1. `package.json` (`"version"`)
2. `plugins/antigravity/plugin.json` (`"version"`)
3. `plugins/codex/.codex-plugin/plugin.json` (`"version"`)
4. `plugins/kimi/kimi.plugin.json` (`"version"`)
5. `plugins/grok/.claude-plugin/plugin.json` (`"version"`)
6. `src/shared/schema.ts` (`SUBMUX_VERSION`)
7. `ui/src/transport/mcp-app.ts` (`clientInfo.version`)

---

## Release Checklist

1. **Bump the version** in all seven files above and the root entries in `package-lock.json`.
2. **Write bilingual release notes before tagging**:
   - Add `## <version>` to [CHANGELOG.zh-CN.md](../CHANGELOG.zh-CN.md) (Simplified Chinese).
   - Add `## <version>` to [CHANGELOG.md](../CHANGELOG.md) (English).
   - Use crisp bold lead-in bullets describing user-visible changes. Preview the assembled GitHub Release body locally with:
     ```bash
     node scripts/release-notes.mjs <version>
     ```
3. **Run full local verification**:
   ```bash
   npm run typecheck
   npm run build
   npm test
   npm run check:docs
   npm pack --dry-run
   ```
4. **Sync local host plugins** (when testing locally):
   ```bash
   node dist/cli/index.js init --target antigravity --local
   ```
5. **Commit and push to `main`**, then wait for `.github/workflows/ci.yml` (`ubuntu-latest`, `macos-latest`, `windows-latest`) to pass.
6. **Tag and push**:
   ```bash
   git tag v<version>
   git push origin v<version>
   ```

---

## Automated GitHub Release Workflow

Pushing a `v*` tag triggers [`.github/workflows/release.yml`](../.github/workflows/release.yml), which automatically:

1. Verifies the tag matches `package.json` and `npm run check:docs` passes (including `CHANGELOG.md` and `CHANGELOG.zh-CN.md` entries).
2. Runs `npm run typecheck`, `npm run build`, and `npm test`.
3. Packs `submux-<version>.tgz` via `npm pack`.
4. Assembles bilingual release notes (Chinese first, English second) via `scripts/release-notes.mjs`.
5. Creates or updates the GitHub Release `v<version>` with `submux-<version>.tgz` attached.
6. If the repository secret `NPM_TOKEN` is configured, automatically runs `npm publish --provenance --access public` to `https://registry.npmjs.org`.

To publish to npm manually after the GitHub Release is live (`package.json` already pins `publishConfig.registry` to `https://registry.npmjs.org/`):

```bash
npm login --registry=https://registry.npmjs.org
npm publish --registry=https://registry.npmjs.org
```
