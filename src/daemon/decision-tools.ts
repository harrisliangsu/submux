import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DiscoveredDecisionTool } from "../shared/types.js";

interface SkillRootSpec {
  host: string;
  dir: string;
}

function getDefaultSkillRoots(homeDir: string): SkillRootSpec[] {
  return [
    { host: "antigravity", dir: path.join(homeDir, ".gemini", "config", "skills") },
    { host: "codex", dir: path.join(homeDir, ".codex", "skills") },
    { host: "kimi", dir: path.join(homeDir, ".kimi-code", "skills") },
    { host: "grok", dir: path.join(homeDir, ".grok", "skills") },
    { host: "opencode", dir: path.join(homeDir, ".config", "opencode", "skills") }
  ];
}

function parseSkillFrontmatter(content: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match?.[1]) return {};
  const block = match[1];
  const nameMatch = /^name:\s*(.+)$/m.exec(block);
  const name = nameMatch?.[1]?.trim().replace(/^["']|["']$/g, "");

  let description: string | undefined;
  const lines = block.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const descMatch = /^description:\s*(.*)$/.exec(line);
    if (!descMatch) continue;
    const inline = descMatch[1]!.trim();
    if (inline && inline !== ">" && inline !== "|" && inline !== ">-" && inline !== "|-") {
      description = inline.replace(/^["']|["']$/g, "");
      break;
    }
    const collected: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]!;
      if (/^[a-zA-Z0-9_-]+:/.test(next)) break;
      const trimmed = next.trim();
      if (trimmed) collected.push(trimmed);
    }
    description = collected.join(" ");
    break;
  }

  return {
    ...(name ? { name } : {}),
    ...(description ? { description: description.slice(0, 260) } : {})
  };
}

// Generic semantic hint for sorting decision-oriented skills first in the picker;
// never filters out other skills and contains zero vendor/private skill names.
const DECISION_NAME_HINT_REGEX =
  /(decision|system[-_ ]?one|classif|triage|judge|prompt[-_ ]?rout)/i;
const DECISION_DESC_HINT_REGEX =
  /(system\s*one|typed\s+question|prompt\s*rout|task\s*classif|决策判断|决策模型|任务打标)/i;

/**
 * Dynamically scans locally installed Agent skills across Antigravity/agy, Codex CLI,
 * Kimi Code, Grok Build, and OpenCode skill directories.
 *
 * - Zero hardcoded skill names, URLs, or credential env vars.
 * - Never guesses or executes arbitrary files inside skill directories.
 * - Deduplicates by skill name (merging hosts) and skips `submux` itself.
 */
export function discoverLocalDecisionTools(options: {
  homeDir?: string;
} = {}): DiscoveredDecisionTool[] {
  const homeDir = options.homeDir ?? os.homedir();
  const roots = getDefaultSkillRoots(homeDir);

  const bySkillName = new Map<
    string,
    {
      name: string;
      description: string;
      skillDir: string;
      hosts: Set<string>;
      recommended: boolean;
    }
  >();

  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue;
    let dirEntries: fs.Dirent[];
    try {
      dirEntries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of dirEntries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const candidateDir = path.join(root.dir, entry.name);
      const skillMdPath = path.join(candidateDir, "SKILL.md");
      if (!fs.existsSync(skillMdPath)) continue;

      let realDir = candidateDir;
      try {
        realDir = fs.realpathSync(candidateDir);
      } catch {
        // Keep candidateDir when realpath cannot resolve.
      }

      let rawMd = "";
      try {
        rawMd = fs.readFileSync(skillMdPath, "utf8");
      } catch {
        continue;
      }

      const fm = parseSkillFrontmatter(rawMd);
      const name = (fm.name || entry.name).trim();
      const key = name.toLowerCase();
      if (!key || key === "submux") {
        continue;
      }

      const description = fm.description || "";
      const recommended =
        DECISION_NAME_HINT_REGEX.test(name) || DECISION_DESC_HINT_REGEX.test(description);

      const existing = bySkillName.get(key);
      if (existing) {
        existing.hosts.add(root.host);
        if (!existing.description && description) {
          existing.description = description;
        }
        if (recommended) {
          existing.recommended = true;
        }
        continue;
      }

      bySkillName.set(key, {
        name,
        description,
        skillDir: realDir,
        hosts: new Set([root.host]),
        recommended
      });
    }
  }

  const tools: DiscoveredDecisionTool[] = Array.from(bySkillName.values()).map((item) => ({
    id: item.name,
    name: item.name,
    description: item.description,
    hosts: Array.from(item.hosts).sort(),
    skillDir: item.skillDir,
    recommended: item.recommended
  }));

  tools.sort(
    (a, b) =>
      Number(b.recommended) - Number(a.recommended) ||
      a.name.localeCompare(b.name)
  );
  return tools;
}
