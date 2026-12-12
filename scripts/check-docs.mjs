#!/usr/bin/env node
/**
 * Repository documentation, version parity, changelog, and local link checker.
 * Run via: npm run check:docs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];

function readText(relPath) {
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) {
    errors.push(`Missing required file: ${relPath}`);
    return "";
  }
  return fs.readFileSync(abs, "utf8");
}

// 1. Version parity across package.json, all host plugin manifests, src/shared/schema.ts, ui/src/transport/mcp-app.ts
const pkg = JSON.parse(readText("package.json") || "{}");
const agyPluginJson = JSON.parse(readText("plugins/antigravity/plugin.json") || "{}");
const codexPluginJson = JSON.parse(readText("plugins/codex/.codex-plugin/plugin.json") || "{}");
const kimiPluginJson = JSON.parse(readText("plugins/kimi/kimi.plugin.json") || "{}");
const grokPluginJson = JSON.parse(readText("plugins/grok/.claude-plugin/plugin.json") || "{}");
const schemaTs = readText("src/shared/schema.ts");
const mcpAppTs = readText("ui/src/transport/mcp-app.ts");

const expectedVersion = pkg.version;
const schemaVerMatch = /export const SUBMUX_VERSION\s*=\s*"([^"]+)"/.exec(schemaTs);
const uiVerMatch = /version:\s*"([^"]+)"/.exec(mcpAppTs);

const versionChecks = [
  ["plugins/antigravity/plugin.json", agyPluginJson.version],
  ["plugins/codex/.codex-plugin/plugin.json", codexPluginJson.version],
  ["plugins/kimi/kimi.plugin.json", kimiPluginJson.version],
  ["plugins/grok/.claude-plugin/plugin.json", grokPluginJson.version],
  ["src/shared/schema.ts", schemaVerMatch?.[1]],
  ["ui/src/transport/mcp-app.ts", uiVerMatch?.[1]]
];

for (const [file, found] of versionChecks) {
  if (found !== expectedVersion) {
    errors.push(`Version mismatch in ${file}: expected ${expectedVersion}, found ${found ?? "missing"}`);
  }
}

// 2. Bilingual changelog entries for current version
const escapedVer = String(expectedVersion || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const verHeadingRe = new RegExp(`^##\\s+${escapedVer}\\s*$`, "m");
for (const clFile of ["CHANGELOG.md", "CHANGELOG.zh-CN.md"]) {
  const txt = readText(clFile);
  if (txt && !verHeadingRe.test(txt)) {
    errors.push(`${clFile} is missing a '## ${expectedVersion}' heading.`);
  }
}

// 3. 6-language README parity and mutual language switcher links
const README_FILES = [
  "README.md",
  "README.zh-CN.md",
  "README.zh-Hant.md",
  "README.ja.md",
  "README.ko.md",
  "README.ru.md"
];

for (const readme of README_FILES) {
  const txt = readText(readme);
  if (!txt) continue;
  for (const peer of README_FILES) {
    if (peer === readme) continue;
    if (!txt.includes(`href="${peer}"`) && !txt.includes(`(${peer})`)) {
      errors.push(`${readme} is missing language switcher link to ${peer}`);
    }
  }
}

// 4. Verify all relative markdown and HTML src/href links resolve to existing files
function collectMarkdownFiles(dirRel) {
  const absDir = path.join(ROOT, dirRel);
  if (!fs.existsSync(absDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = path.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMarkdownFiles(rel));
    } else if (entry.name.endsWith(".md")) {
      results.push(rel);
    }
  }
  return results;
}

const markdownFiles = [
  ...README_FILES,
  "CHANGELOG.md",
  "CHANGELOG.zh-CN.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  "AGENTS.md",
  "CLAUDE.md",
  "plugins/README.md",
  "benchmarks/README.md",
  ...collectMarkdownFiles("docs")
];

const linkRegexes = [
  /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
  /(?:href|src)="([^"]+)"/g
];

function stripCodeBlocks(md) {
  return md.replace(/```[\s\S]*?```/g, "");
}

for (const relFile of markdownFiles) {
  const raw = readText(relFile);
  if (!raw) continue;
  const cleaned = stripCodeBlocks(raw);
  const fileDir = path.dirname(path.join(ROOT, relFile));

  for (const re of linkRegexes) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(cleaned)) !== null) {
      const target = m[1];
      if (
        !target ||
        target.startsWith("http://") ||
        target.startsWith("https://") ||
        target.startsWith("mailto:") ||
        target.startsWith("#") ||
        target.startsWith("ui://") ||
        target.startsWith("file://")
      ) {
        continue;
      }
      const cleanPath = decodeURIComponent(target.split("#")[0].split("?")[0]);
      if (!cleanPath) continue;
      const resolved = path.resolve(fileDir, cleanPath);
      if (!fs.existsSync(resolved)) {
        errors.push(`Broken relative link in ${relFile}: '${target}' -> ${path.relative(ROOT, resolved)}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`check-docs failed with ${errors.length} error(s):`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `check-docs passed: version=${expectedVersion}, ${README_FILES.length} READMEs, ${markdownFiles.length} markdown files verified.`
);
