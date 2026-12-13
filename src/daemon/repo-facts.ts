import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { RepoFactDiffSource, RepoFactSummary, TaskScenario } from "../shared/types.js";
import {
  findNearestGitRoot,
  isSafeLocalGitRepoForDaemon,
  resolveWorkspaceKey
} from "./workspace-lock.js";

export const DEFAULT_REPO_FACTS_BUDGET_MS = process.platform === "win32" ? 600 : 200;
const MAX_INSPECTED_FILES = 32;
const MAX_DIR_ENTRIES = 24;
const MAX_FILE_READ_BYTES = 256 * 1024;
const SAFE_GIT_REF_REGEX = /^[a-zA-Z0-9._/~^-]{1,160}$/;

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".turbo",
  "vendor",
  "target"
]);

export const CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".rb",
  ".php",
  ".cs",
  ".vue",
  ".svelte",
  ".css",
  ".scss",
  ".html",
  ".sql",
  ".sh",
  ".yaml",
  ".yml",
  ".toml",
  ".json",
  ".md"
]);

const SENSITIVE_PATH_REGEX =
  /(^|[/\\_-])(auth|security|crypto|secret|token|permission|policy|lock|scheduler|schema|migration|billing|payment)([/\\_.-]|$)/i;

const NOISE_DIFF_PATH_REGEX =
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|go\.sum|composer\.lock|Gemfile\.lock)$|(^|\/)(dist|build|out|coverage|\.next|vendor|node_modules)\/|\.min\.(js|mjs|css)$|\.(map|snap)$/i;

export function isGeneratedOrNoiseDiffPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/").trim();
  if (!normalized) return true;
  return NOISE_DIFF_PATH_REGEX.test(normalized);
}

export function isSensitiveRepoPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/").trim();
  if (!normalized) return false;
  return SENSITIVE_PATH_REGEX.test(normalized);
}

function isContainedWithin(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  if (rel === "") return true;
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function toPosixRelative(rootDir: string, targetPath: string): string {
  const rel = path.relative(rootDir, targetPath);
  if (!rel) return ".";
  return rel.replace(/\\/g, "/");
}

function inferTopLevelModule(relPosix: string): string {
  const parts = relPosix.split("/").filter((p) => Boolean(p) && p !== ".");
  if (parts.length === 0) return ".";
  let out: string;
  if ((parts[0] === "src" || parts[0] === "packages" || parts[0] === "apps") && parts.length >= 2) {
    out = `${parts[0]}/${parts[1]}`;
  } else if (parts[0] === "ui" && parts[1] === "src" && parts.length >= 3) {
    out = `ui/src/${parts[2]}`;
  } else {
    out = parts[0]!;
  }
  return out.length > 120 ? out.slice(0, 120) : out;
}

function extractPromptPathHints(prompt: string): string[] {
  const hints: string[] = [];
  const seen = new Set<string>();
  const regex =
    /(?:^|[\s`"'([{])((?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+(?:\.[a-zA-Z0-9]{1,8})?)(?=$|[\s`"')\]}:,;])/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(prompt)) !== null) {
    const candidate = match[1]?.trim();
    if (!candidate || candidate.startsWith("http://") || candidate.startsWith("https://")) {
      continue;
    }
    if (candidate.includes("..")) continue;
    if (!seen.has(candidate)) {
      seen.add(candidate);
      hints.push(candidate);
      if (hints.length >= 12) break;
    }
  }
  return hints;
}

function detectCompositeUnsplitPrompt(
  prompt: string,
  hasPlan: boolean,
  targetFileCount: number,
  topLevelModuleCount: number
): boolean {
  if (hasPlan) return false;
  const text = prompt.toLowerCase();
  const hasResearchPhase =
    /\b(investigate|explore|trace|locate|find root cause|analyze)\b|排查|调研|梳理|定位根因/.test(
      text
    );
  const hasEditPhase =
    /\b(implement|refactor|modify|fix|rewrite|migrate|update)\b|实现|重构|修改|修复|改造/.test(
      text
    );
  const hasVerifyOrReviewPhase =
    /\b(write tests|unit test|run tests|audit|code review|security review)\b|补单测|跑测试|代码审查|独立审查|全面验收/.test(
      text
    );

  const phaseHits =
    Number(hasResearchPhase) + Number(hasEditPhase) + Number(hasVerifyOrReviewPhase);
  if (phaseHits < 2) return false;
  if (phaseHits >= 3) return true;
  return targetFileCount >= 4 || topLevelModuleCount >= 2 || prompt.trim().length >= 240;
}

function countBufferLinesSync(filePath: string, fileSize: number): number {
  const toRead = Math.min(fileSize, MAX_FILE_READ_BYTES);
  if (toRead <= 0) return 0;
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(toRead);
    const bytesRead = fs.readSync(fd, buf, 0, toRead, 0);
    if (bytesRead <= 0) return 0;
    let lines = 0;
    let pos = 0;
    while (pos < bytesRead) {
      const nl = buf.indexOf(10, pos);
      if (nl === -1 || nl >= bytesRead) {
        lines += 1;
        break;
      }
      lines += 1;
      pos = nl + 1;
    }
    if (fileSize > bytesRead && bytesRead > 0) {
      return Math.round((lines * fileSize) / bytesRead);
    }
    return lines;
  } finally {
    fs.closeSync(fd);
  }
}

interface ParsedNumstat {
  filesChanged: number;
  insertions: number;
  deletions: number;
  filteredNoiseFiles: number;
  sensitiveHits: string[];
  modules: string[];
}

function parseGitNumstat(stdout: string): ParsedNumstat {
  let filesChanged = 0;
  let insertions = 0;
  let deletions = 0;
  let filteredNoiseFiles = 0;
  const sensitiveHits: string[] = [];
  const modules: string[] = [];

  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const rawIns = parts[0]!;
    const rawDel = parts[1]!;
    const rawPath = parts.slice(2).join("\t").trim();
    // Handle rename notation like src/{old => new}.ts
    const cleanPath = rawPath.replace(/\{[^}]*=>\s*([^}]*)\}/g, "$1").replace(/\\/g, "/");
    if (isGeneratedOrNoiseDiffPath(cleanPath)) {
      filteredNoiseFiles += 1;
      continue;
    }
    filesChanged += 1;
    const ins = Number.parseInt(rawIns, 10);
    const del = Number.parseInt(rawDel, 10);
    if (Number.isFinite(ins) && ins > 0) insertions += ins;
    if (Number.isFinite(del) && del > 0) deletions += del;
    if (isSensitiveRepoPath(cleanPath) && sensitiveHits.length < 12) {
      sensitiveHits.push(cleanPath);
    }
    modules.push(inferTopLevelModule(cleanPath));
  }

  return {
    filesChanged,
    insertions,
    deletions,
    filteredNoiseFiles,
    sensitiveHits,
    modules
  };
}

function resolveGitDirPaths(gitRoot: string): { gitDir: string; commonDir: string } | undefined {
  const dotGit = path.join(gitRoot, ".git");
  try {
    const st = fs.statSync(dotGit);
    if (st.isDirectory()) {
      return { gitDir: dotGit, commonDir: dotGit };
    }
    if (st.isFile()) {
      const raw = fs.readFileSync(dotGit, "utf8").trim();
      const m = /^gitdir:\s*(.+)$/i.exec(raw);
      if (!m?.[1]) return undefined;
      const gitDir = path.resolve(gitRoot, m[1].trim());
      let commonDir = gitDir;
      const commondirFile = path.join(gitDir, "commondir");
      if (fs.existsSync(commondirFile)) {
        const relCommon = fs.readFileSync(commondirFile, "utf8").trim();
        if (relCommon) {
          commonDir = path.resolve(gitDir, relCommon);
        }
      }
      return { gitDir, commonDir };
    }
  } catch {
    // Ignore unreadable .git marker.
  }
  return undefined;
}

function hasConfiguredGitUpstream(gitRoot: string): boolean {
  const dirs = resolveGitDirPaths(gitRoot);
  if (!dirs) return false;
  try {
    const headRaw = fs.readFileSync(path.join(dirs.gitDir, "HEAD"), "utf8").trim();
    const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(headRaw);
    if (!refMatch?.[1]) return false;
    const branchName = refMatch[1].trim();
    const configRaw = fs.readFileSync(path.join(dirs.commonDir, "config"), "utf8");
    const sectionHeader = `[branch "${branchName}"]`;
    const idx = configRaw.indexOf(sectionHeader);
    if (idx === -1) return false;
    const after = configRaw.slice(idx + sectionHeader.length);
    const nextSectionIdx = after.indexOf("\n[");
    const body = nextSectionIdx >= 0 ? after.slice(0, nextSectionIdx) : after;
    return /\bmerge\s*=/.test(body) && /\bremote\s*=/.test(body);
  } catch {
    return false;
  }
}

function runGitNumstat(
  gitRoot: string,
  args: string[],
  timeoutMs: number
): Promise<{ ok: boolean; timedOut: boolean; stdout: string }> {
  return new Promise((resolve) => {
    if (timeoutMs < 3) {
      resolve({ ok: false, timedOut: true, stdout: "" });
      return;
    }
    if (!isSafeLocalGitRepoForDaemon(gitRoot)) {
      resolve({ ok: false, timedOut: false, stdout: "" });
      return;
    }
    execFile(
      "git",
      [
        "--no-pager",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.longpaths=true",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "diff.external=",
        "-c",
        "protocol.allow=never",
        "-C",
        gitRoot,
        "--no-optional-locks",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=all",
        "--numstat",
        ...args
      ],
      {
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_EXTERNAL_DIFF: ""
        }
      },
      (err, stdout) => {
        if (err) {
          const killedOrTimedOut = Boolean(
            (err as NodeJS.ErrnoException & { killed?: boolean }).killed ||
              err.message?.toLowerCase().includes("timed out")
          );
          resolve({ ok: false, timedOut: killedOrTimedOut, stdout: "" });
          return;
        }
        resolve({ ok: true, timedOut: false, stdout: stdout ?? "" });
      }
    );
  });
}

export interface CollectRepoFactsOptions {
  cwd: string;
  prompt: string;
  scenario: TaskScenario;
  targetPaths?: readonly string[];
  writePaths?: readonly string[];
  diffBase?: string;
  hasPlan?: boolean;
  budgetMs?: number;
}

export async function collectRepoFacts(
  options: CollectRepoFactsOptions
): Promise<RepoFactSummary> {
  const budgetMs = Math.max(5, options.budgetMs ?? DEFAULT_REPO_FACTS_BUDGET_MS);
  const startMs = performance.now();
  const deadline = startMs + budgetMs;

  const emptySummary = (status: RepoFactSummary["status"]): RepoFactSummary => ({
    status,
    elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
    targetFileCount: 0,
    targetLineCount: 0,
    topLevelModules: [],
    sensitivePaths: [],
    diffSource: "none",
    diffFilesChanged: 0,
    diffInsertions: 0,
    diffDeletions: 0,
    filteredNoiseFiles: 0,
    compositeUnsplit: false
  });

  if (!options.cwd || !options.cwd.trim()) {
    return emptySummary("unavailable");
  }

  let realCwd: string;
  try {
    const stat = fs.statSync(options.cwd);
    if (!stat.isDirectory()) {
      return emptySummary("unavailable");
    }
    realCwd = fs.realpathSync(options.cwd);
  } catch {
    return emptySummary("unavailable");
  }

  const ws = resolveWorkspaceKey(realCwd);
  const rootDir = ws.workspaceKey;
  const gitRoot = ws.gitRoot ?? findNearestGitRoot(realCwd);

  const explicitInputs = [
    ...(options.targetPaths ?? []),
    ...(options.writePaths ?? [])
  ];
  const candidateInputs =
    explicitInputs.length > 0 ? explicitInputs : extractPromptPathHints(options.prompt);

  const inspectedFiles = new Set<string>();
  const topLevelModulesSet = new Set<string>();
  const sensitiveSet = new Set<string>();
  const safeGitRelFilterPaths: string[] = [];
  let targetsIncludeGitRoot = false;
  let targetLineCount = 0;
  let targetByteCount = 0;
  let measuredFiles = 0;
  let includesDirectory = false;
  let status: RepoFactSummary["status"] = "ok";

  const inspectSingleFile = (absPath: string, stat: fs.Stats): void => {
    if (inspectedFiles.size >= MAX_INSPECTED_FILES) return;
    let realFile = absPath;
    try {
      realFile = fs.realpathSync(absPath);
    } catch {
      return;
    }
    if (!isContainedWithin(rootDir, realFile)) return;
    if (inspectedFiles.has(realFile)) return;

    const rel = toPosixRelative(rootDir, realFile);
    if (isGeneratedOrNoiseDiffPath(rel)) return;

    inspectedFiles.add(realFile);
    topLevelModulesSet.add(inferTopLevelModule(rel));
    if (isSensitiveRepoPath(rel) && sensitiveSet.size < 12) {
      sensitiveSet.add(rel.slice(0, 4000));
    }
    if (performance.now() < deadline) {
      try {
        targetLineCount += countBufferLinesSync(realFile, stat.size);
        targetByteCount += stat.size;
        if (stat.size <= MAX_FILE_READ_BYTES) measuredFiles++;
      } catch {
        // Ignore transient read errors on single files.
      }
    } else {
      status = "partial";
    }
  };

  for (const rawInput of candidateInputs) {
    if (performance.now() >= deadline) {
      status = "partial";
      break;
    }
    const trimmed = rawInput.trim();
    if (!trimmed) continue;

    // Record sensitive intent even for newly planned files that do not exist on disk yet.
    const cleanRelHint = trimmed.replace(/\\/g, "/").replace(/^\.\//, "");
    if (!cleanRelHint.startsWith("..") && isSensitiveRepoPath(cleanRelHint) && sensitiveSet.size < 12) {
      sensitiveSet.add(cleanRelHint.slice(0, 4000));
    }

    const absFromCwd = path.resolve(realCwd, trimmed);
    const absFromRoot = path.resolve(rootDir, trimmed);
    const candidateAbs = fs.existsSync(absFromCwd) ? absFromCwd : absFromRoot;
    if (!isContainedWithin(rootDir, candidateAbs)) {
      continue;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(candidateAbs);
    } catch {
      if (!cleanRelHint.startsWith("..") && !path.isAbsolute(cleanRelHint)) {
        topLevelModulesSet.add(inferTopLevelModule(cleanRelHint));
      }
      continue;
    }

    if (gitRoot && isContainedWithin(gitRoot, candidateAbs)) {
      const gitRel = toPosixRelative(gitRoot, candidateAbs);
      if (gitRel === ".") {
        targetsIncludeGitRoot = true;
      } else if (gitRel && !gitRel.startsWith("-") && safeGitRelFilterPaths.length < 16) {
        safeGitRelFilterPaths.push(gitRel);
      }
    }

    if (stat.isFile()) {
      inspectSingleFile(candidateAbs, stat);
    } else if (stat.isDirectory()) {
      includesDirectory = true;
      topLevelModulesSet.add(inferTopLevelModule(toPosixRelative(rootDir, candidateAbs)));
      try {
        const entries = fs.readdirSync(candidateAbs, { withFileTypes: true });
        let count = 0;
        for (const entry of entries) {
          if (performance.now() >= deadline || inspectedFiles.size >= MAX_INSPECTED_FILES) {
            status = "partial";
            break;
          }
          if (entry.name.startsWith(".") || IGNORED_DIRS.has(entry.name)) continue;
          const childAbs = path.join(candidateAbs, entry.name);
          if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase();
            if (CODE_EXTENSIONS.has(ext)) {
              try {
                inspectSingleFile(childAbs, fs.statSync(childAbs));
              } catch {
                // Ignore disappearing temp files.
              }
              count += 1;
            }
          } else if (entry.isDirectory() && count < MAX_DIR_ENTRIES) {
            try {
              const subEntries = fs.readdirSync(childAbs, { withFileTypes: true });
              for (const sub of subEntries) {
                if (
                  performance.now() >= deadline ||
                  inspectedFiles.size >= MAX_INSPECTED_FILES ||
                  count >= MAX_DIR_ENTRIES
                ) {
                  break;
                }
                if (!sub.isFile()) continue;
                const ext = path.extname(sub.name).toLowerCase();
                if (!CODE_EXTENSIONS.has(ext)) continue;
                const subAbs = path.join(childAbs, sub.name);
                try {
                  inspectSingleFile(subAbs, fs.statSync(subAbs));
                  count += 1;
                } catch {
                  // Ignore.
                }
              }
            } catch {
              // Ignore unreadable subdirectory.
            }
          }
          if (count >= MAX_DIR_ENTRIES) break;
        }
      } catch {
        // Ignore unreadable directory.
      }
    }
  }

  let diffSource: RepoFactDiffSource = "none";
  let diffFilesChanged = 0;
  let diffInsertions = 0;
  let diffDeletions = 0;
  let filteredNoiseFiles = 0;

  const shouldInspectGitDiff =
    Boolean(gitRoot) && (options.scenario === "review" || Boolean(options.diffBase));

  if (shouldInspectGitDiff && gitRoot) {
    const pathArgs =
      explicitInputs.length > 0 && !targetsIncludeGitRoot && safeGitRelFilterPaths.length > 0
        ? ["--", ...safeGitRelFilterPaths]
        : ["--"];

    const applyParsedDiff = (parsed: ParsedNumstat, source: RepoFactDiffSource): void => {
      diffSource = source;
      diffFilesChanged = parsed.filesChanged;
      diffInsertions = parsed.insertions;
      diffDeletions = parsed.deletions;
      filteredNoiseFiles = parsed.filteredNoiseFiles;
      for (const hit of parsed.sensitiveHits) {
        if (sensitiveSet.size < 12) sensitiveSet.add(hit);
      }
      for (const mod of parsed.modules) {
        if (topLevelModulesSet.size < 16) topLevelModulesSet.add(mod);
      }
    };

    const safeDiffBase =
      options.diffBase &&
      !options.diffBase.trim().startsWith("-") &&
      SAFE_GIT_REF_REGEX.test(options.diffBase.trim())
        ? options.diffBase.trim()
        : undefined;

    const remaining1 = Math.floor(deadline - performance.now());
    if (safeDiffBase && remaining1 >= 4) {
      const res = await runGitNumstat(gitRoot, [safeDiffBase, ...pathArgs], remaining1);
      if (res.timedOut) {
        status = "timeout";
      } else if (res.ok) {
        applyParsedDiff(parseGitNumstat(res.stdout), "explicit_base");
      }
    } else if (remaining1 >= 4) {
      // 1. Check uncommitted (staged + unstaged) working-tree diff against HEAD first.
      const wt = await runGitNumstat(gitRoot, ["HEAD", ...pathArgs], remaining1);
      if (wt.timedOut) {
        status = "timeout";
      } else if (wt.ok) {
        const parsedWt = parseGitNumstat(wt.stdout);
        if (parsedWt.filesChanged > 0 || parsedWt.filteredNoiseFiles > 0) {
          applyParsedDiff(parsedWt, "working_tree");
        }
      }

      // 2. Clean working tree fallback: inspect committed branch delta vs @{upstream} (only if configured), then HEAD~1..HEAD.
      if (diffSource === "none" && status !== "timeout" && hasConfiguredGitUpstream(gitRoot)) {
        const remaining2 = Math.floor(deadline - performance.now());
        if (remaining2 >= 4) {
          const up = await runGitNumstat(
            gitRoot,
            ["@{upstream}...HEAD", ...pathArgs],
            remaining2
          );
          if (up.timedOut) {
            status = "timeout";
          } else if (up.ok) {
            const parsedUp = parseGitNumstat(up.stdout);
            if (parsedUp.filesChanged > 0 || parsedUp.filteredNoiseFiles > 0) {
              applyParsedDiff(parsedUp, "upstream_branch");
            }
          }
        }
      }

      if (diffSource === "none" && status !== "timeout") {
        const remaining3 = Math.floor(deadline - performance.now());
        if (remaining3 >= 4) {
          const last = await runGitNumstat(
            gitRoot,
            ["HEAD~1..HEAD", ...pathArgs],
            remaining3
          );
          if (last.timedOut) {
            status = "timeout";
          } else if (last.ok) {
            const parsedLast = parseGitNumstat(last.stdout);
            if (parsedLast.filesChanged > 0 || parsedLast.filteredNoiseFiles > 0) {
              applyParsedDiff(parsedLast, "last_commit");
            }
          }
        }
      }
    } else {
      status = "partial";
    }
  }

  const topLevelModules = Array.from(topLevelModulesSet).slice(0, 16);
  const sensitivePaths = Array.from(sensitiveSet).slice(0, 12);
  const targetFileCount = Math.max(inspectedFiles.size, diffFilesChanged);
  const compositeUnsplit = detectCompositeUnsplitPrompt(
    options.prompt,
    Boolean(options.hasPlan),
    targetFileCount,
    topLevelModules.length
  );

  return {
    status,
    elapsedMs: Math.max(0, Math.round(performance.now() - startMs)),
    targetFileCount,
    allTargetsMeasured: !includesDirectory && measuredFiles > 0 && measuredFiles === candidateInputs.length,
    targetLineCount,
    targetByteCount,
    topLevelModules,
    sensitivePaths,
    diffSource,
    diffFilesChanged,
    diffInsertions,
    diffDeletions,
    filteredNoiseFiles,
    compositeUnsplit
  };
}
