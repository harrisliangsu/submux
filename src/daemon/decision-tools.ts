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
    { host: "claude", dir: path.join(homeDir, ".claude", "skills") },
    { host: "cursor", dir: path.join(homeDir, ".cursor", "skills") }
  ];
}

function parseSkillFrontmatter(content: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match?.[1]) return {};
  const block = match[1];
  const nameMatch = /^name:\s*(.+)$/m.exec(block);
  const name = nameMatch?.[1]?.trim().replace(/^["']|["']$/g, "");

  // Extract single-line or folded/block `description:`.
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

function findPrimaryExecutableScript(skillDir: string): string | undefined {
  const scriptsDir = path.join(skillDir, "scripts");
  if (!fs.existsSync(scriptsDir)) return undefined;
  try {
    const entries = fs.readdirSync(scriptsDir, { withFileTypes: true });
    // Prefer explicit decision/classifier scripts first.
    const candidates = entries
      .filter((e) => e.isFile() && /\.(py|mjs|js|sh)$/i.test(e.name) && !e.name.startsWith("__") && !/credentials/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => {
        const score = (n: string) =>
          /decision|systemone|classify|route/i.test(n) ? 0 : 1;
        return score(a) - score(b) || a.localeCompare(b);
      });
    return candidates[0] ? path.join(scriptsDir, candidates[0]) : undefined;
  } catch {
    return undefined;
  }
}

const DECISION_NAME_REGEX =
  /(decision|system[-_]?one|\bjev\b|typesafe|classif|triage|judge|prompt[-_]?rout)/i;

/**
 * Discovers locally installed decision-capable Agent skills/tools across
 * Antigravity, Codex CLI, Claude Code, and Cursor skill directories.
 * Deduplicates by skill name (merging hosts) and never reads or returns secrets.
 */
export function discoverLocalDecisionTools(options: {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
} = {}): DiscoveredDecisionTool[] {
  const homeDir = options.homeDir ?? os.homedir();
  const env = options.env ?? process.env;
  const roots = getDefaultSkillRoots(homeDir);

  const bySkillName = new Map<
    string,
    {
      name: string;
      description: string;
      skillDir: string;
      hosts: Set<string>;
      scriptPath?: string;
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
      const name = fm.name || entry.name;
      const key = name.toLowerCase();
      const description = fm.description || "";

      const isKnownDecisionSkill =
        key === "local-decision" ||
        key === "typesafe-ai" ||
        DECISION_NAME_REGEX.test(name);
      if (!isKnownDecisionSkill) {
        continue;
      }

      const scriptPath = findPrimaryExecutableScript(realDir);
      const existing = bySkillName.get(key);
      if (existing) {
        existing.hosts.add(root.host);
        // Prefer the copy that includes a runnable script if the first copy did not.
        if (!existing.scriptPath && scriptPath) {
          existing.skillDir = realDir;
          existing.scriptPath = scriptPath;
        }
        continue;
      }

      bySkillName.set(key, {
        name,
        description,
        skillDir: realDir,
        hosts: new Set([root.host]),
        ...(scriptPath ? { scriptPath } : {})
      });
    }
  }

  const tools: DiscoveredDecisionTool[] = [];

  for (const item of bySkillName.values()) {
    const hosts = Array.from(item.hosts).sort();

    if (item.name === "local-decision") {
      const apiScript = path.join(item.skillDir, "scripts", "local_decision_api.py");
      const hasScript = fs.existsSync(apiScript);
      const hasEnvToken = Boolean(env.ROUTER_PROD_TOKEN || env.ROUTER_API_TOKEN || env.ROUTER_OPENAPI_KEY);
      const hasCredFile =
        fs.existsSync(path.join(homeDir, ".router", "local-service", "env", "router_openapi_token.v1.env")) ||
        fs.existsSync(path.join(homeDir, ".local-router", "current"));
      const available = hasScript;
      tools.push({
        id: "local-decision",
        name: "local-decision",
        displayName: "/local-decision (System One)",
        kind: "local-decision-skill",
        description:
          item.description ||
          "调用本机 local-decision 技能脚本（System One choice/score/noul，不传 model，自动读取预置凭证）。",
        hosts,
        skillDir: item.skillDir,
        ...(hasScript ? { scriptPath: apiScript } : {}),
        defaultEndpointUrl: "https://decision.example.com",
        defaultTokenEnvVar: env.ROUTER_PROD_TOKEN ? "ROUTER_PROD_TOKEN" : "ROUTER_API_TOKEN",
        available,
        credentialReady: hasEnvToken || hasCredFile
      });
      continue;
    }

    if (item.name === "typesafe-ai") {
      const hasApiKey = Boolean(env.TYPESAFE_API_KEY);
      tools.push({
        id: "typesafe-ai",
        name: "typesafe-ai",
        displayName: "/typesafe-ai (TypeSafe Jev)",
        kind: "typesafe-ai-skill",
        description:
          item.description ||
          "TypeSafe / Jev System One 官方接口（choice/score/noul，显式选择后使用环境变量 TYPESAFE_API_KEY 调用）。",
        hosts,
        skillDir: item.skillDir,
        defaultEndpointUrl: "https://api.typesafe.ai/v1/ask",
        defaultTokenEnvVar: "TYPESAFE_API_KEY",
        available: true,
        credentialReady: hasApiKey
      });
      continue;
    }

    // Generic local decision skill (only runnable directly if a script was detected)
    tools.push({
      id: item.name,
      name: item.name,
      displayName: `/${item.name}`,
      kind: "custom-skill",
      description: item.description || `Local Agent skill at ${item.skillDir}`,
      hosts,
      skillDir: item.skillDir,
      ...(item.scriptPath ? { scriptPath: item.scriptPath } : {}),
      available: Boolean(item.scriptPath),
      credentialReady: true
    });
  }

  // Sort: local-decision first, typesafe-ai second, then available custom skills alphabetically.
  const rank = (kind: DiscoveredDecisionTool["kind"]): number =>
    kind === "local-decision-skill" ? 0 : kind === "typesafe-ai-skill" ? 1 : 2;

  tools.sort((a, b) => rank(a.kind) - rank(b.kind) || a.name.localeCompare(b.name));
  return tools;
}
