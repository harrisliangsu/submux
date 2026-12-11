import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  LockIsolationMode,
  PermissionLevel,
  ScopeEnforcementLevel
} from "../shared/types.js";

export interface WorkspaceResolution {
  rawCwd: string;
  realCwd: string;
  gitRoot?: string;
  isLinkedWorktree?: boolean;
  workspaceKey: string;
}

export interface WriteLockClaim {
  workspaceKey: string;
  isLinkedWorktree: boolean;
  lockMode: LockIsolationMode;
  scopeEnforcement: ScopeEnforcementLevel;
  /** Absolute normalized paths locked by this claim ([workspaceKey] for whole-repo locks). */
  lockTargets: string[];
  /** Relative POSIX paths inside workspaceKey when lockMode === "shared-cooperative". */
  normalizedWritePaths?: string[];
}

export interface ActiveWorkspaceLock {
  runId: string;
  workspaceKey: string;
  lockMode?: LockIsolationMode;
  writePaths?: string[];
}

function stripTrailingSeparator(p: string, pathMod: typeof path.posix | typeof path.win32): string {
  const parsed = pathMod.parse(p);
  if (p === parsed.root) {
    return p;
  }
  let trimmed = p;
  while (
    trimmed.length > parsed.root.length &&
    (trimmed.endsWith("/") || trimmed.endsWith("\\"))
  ) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed;
}

export function resolveRealPathFallback(targetPath: string): string {
  let candidate = path.resolve(targetPath);
  // Follow up to 16 hops of existing symlinks even when the ultimate target file does not exist yet.
  for (let hop = 0; hop < 16; hop++) {
    try {
      return fs.realpathSync(candidate);
    } catch {
      const missingSegments: string[] = [];
      let current = candidate;
      let chasedDanglingSymlink = false;

      while (true) {
        try {
          const st = fs.lstatSync(current);
          if (st.isSymbolicLink()) {
            const rawLink = fs.readlinkSync(current);
            const resolvedLink = path.resolve(path.dirname(current), rawLink);
            candidate =
              missingSegments.length > 0
                ? path.join(resolvedLink, ...missingSegments)
                : resolvedLink;
            chasedDanglingSymlink = true;
            break;
          }
          const realAncestor = fs.realpathSync(current);
          return missingSegments.length > 0
            ? path.join(realAncestor, ...missingSegments)
            : realAncestor;
        } catch {
          const parent = path.dirname(current);
          if (parent === current) {
            return candidate;
          }
          missingSegments.unshift(path.basename(current));
          current = parent;
        }
      }

      if (!chasedDanglingSymlink) {
        return candidate;
      }
    }
  }
  return candidate;
}

export function findNearestGitRoot(startPath: string): string | undefined {
  let current = resolveRealPathFallback(startPath);
  try {
    if (fs.existsSync(current) && fs.statSync(current).isFile()) {
      current = path.dirname(current);
    }
  } catch {
    // Ignore stat errors and walk upwards from current path.
  }

  while (true) {
    const gitMarker = path.join(current, ".git");
    if (fs.existsSync(gitMarker)) {
      return stripTrailingSeparator(resolveRealPathFallback(current), path);
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

export function isGitRootLinkedWorktree(gitRoot: string): boolean {
  try {
    const gitMarker = path.join(gitRoot, ".git");
    return fs.existsSync(gitMarker) && fs.statSync(gitMarker).isFile();
  } catch {
    return false;
  }
}

export function resolveWorkspaceKey(cwd: string): WorkspaceResolution {
  const realCwd = stripTrailingSeparator(resolveRealPathFallback(cwd), path);
  const gitRoot = findNearestGitRoot(realCwd);
  const isLinkedWorktree = gitRoot ? isGitRootLinkedWorktree(gitRoot) : false;
  return {
    rawCwd: cwd,
    realCwd,
    ...(gitRoot ? { gitRoot, isLinkedWorktree } : {}),
    workspaceKey: gitRoot ?? realCwd
  };
}

const CASE_SENSITIVITY_CACHE_LIMIT = 512;
const caseInsensitiveDirCache = new Map<string, boolean>();

function toggleAsciiCase(input: string): string {
  let changed = false;
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch >= "a" && ch <= "z") {
      out += ch.toUpperCase();
      changed = true;
    } else if (ch >= "A" && ch <= "Z") {
      out += ch.toLowerCase();
      changed = true;
    } else {
      out += ch;
    }
  }
  return changed ? out : "";
}

function probeSameInodeWhenCaseToggled(candidatePath: string): boolean | undefined {
  const parent = path.dirname(candidatePath);
  if (parent === candidatePath) return undefined;
  const toggledBase = toggleAsciiCase(path.basename(candidatePath));
  if (!toggledBase) return undefined;
  try {
    const statOrig = fs.lstatSync(candidatePath);
    try {
      const statAlt = fs.lstatSync(path.join(parent, toggledBase));
      return statOrig.dev === statAlt.dev && statOrig.ino === statAlt.ino;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return false;
      }
      return undefined;
    }
  } catch {
    return undefined;
  }
}

export function isCaseInsensitivePath(
  targetPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform === "win32") return true;
  if (platform !== process.platform) {
    // Foreign platform simulation in cross-platform tests: macOS APFS defaults to case-insensitive.
    return platform === "darwin";
  }

  let current = path.resolve(targetPath);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  let cacheKey = current;
  try {
    if (fs.lstatSync(current).isFile()) {
      cacheKey = path.dirname(current);
    }
  } catch {
    // Keep current as cacheKey.
  }

  const cached = caseInsensitiveDirCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  let detected = probeSameInodeWhenCaseToggled(current);
  if (detected === undefined) {
    try {
      const entries = fs.readdirSync(cacheKey);
      for (const entry of entries) {
        if (!toggleAsciiCase(entry)) continue;
        detected = probeSameInodeWhenCaseToggled(path.join(cacheKey, entry));
        if (detected !== undefined) break;
      }
    } catch {
      // Ignore unreadable directory and fall back.
    }
  }
  if (detected === undefined && cacheKey !== current) {
    detected = probeSameInodeWhenCaseToggled(cacheKey);
  }

  const result = detected ?? platform === "darwin";
  if (caseInsensitiveDirCache.size >= CASE_SENSITIVITY_CACHE_LIMIT) {
    const firstKey = caseInsensitiveDirCache.keys().next().value;
    if (firstKey !== undefined) caseInsensitiveDirCache.delete(firstKey);
  }
  caseInsensitiveDirCache.set(cacheKey, result);
  return result;
}

function shouldFoldPathCase(
  pathA: string,
  pathB: string,
  platform: NodeJS.Platform
): boolean {
  if (platform === "win32") return true;
  return isCaseInsensitivePath(pathA, platform) || isCaseInsensitivePath(pathB, platform);
}

function normalizePathForComparison(
  rawNormPath: string,
  foldCase: boolean,
  platform: NodeJS.Platform
): string {
  // macOS APFS/HFS+ treats canonically equivalent Unicode sequences (NFC vs NFD) as the same entry.
  const unicodeAligned = platform === "darwin" ? rawNormPath.normalize("NFC") : rawNormPath;
  return foldCase ? unicodeAligned.toLowerCase() : unicodeAligned;
}

function hasUnsafeDirectivesInGitConfigText(cfgRaw: string, allowTopLevelInclude: boolean): boolean {
  if (/^\s*\[filter\b/im.test(cfgRaw)) {
    return true;
  }
  if (!allowTopLevelInclude && /^\s*\[(include|includeif)\b/im.test(cfgRaw)) {
    return true;
  }
  if (!allowTopLevelInclude && /^\s*fsmonitor\s*=/im.test(cfgRaw)) {
    return true;
  }
  if (/^\s*(textconv|external|sshcommand|gitproxy|askpass|worktree)\s*=/im.test(cfgRaw)) {
    return true;
  }
  if (/^\s*\[diff(?:\s|\])/im.test(cfgRaw) && /^\s*command\s*=/im.test(cfgRaw)) {
    return true;
  }
  return false;
}

function extractGitIncludePaths(cfgRaw: string, cfgDir: string): string[] {
  const results: string[] = [];
  let inIncludeSection = false;
  for (const rawLine of cfgRaw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    const secMatch = /^\[([^\]]+)\]/i.exec(trimmed);
    if (secMatch) {
      const header = secMatch[1]!.trim().toLowerCase();
      inIncludeSection =
        header === "include" ||
        header.startsWith("include ") ||
        header.startsWith("include\t") ||
        header.startsWith('include"') ||
        header === "includeif" ||
        header.startsWith("includeif ") ||
        header.startsWith("includeif\t") ||
        header.startsWith('includeif"');
      continue;
    }
    if (!inIncludeSection) continue;
    const pathMatch = /^path\s*=\s*(.+)$/i.exec(trimmed);
    if (!pathMatch?.[1]) continue;
    let val = pathMatch[1].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!val) continue;
    if (val.startsWith("~/") || val.startsWith("~\\")) {
      results.push(path.join(os.homedir(), val.slice(2)));
    } else if (path.isAbsolute(val) || /^[a-zA-Z]:[\\/]/.test(val)) {
      results.push(val);
    } else {
      results.push(path.resolve(cfgDir, val));
    }
  }
  return results;
}

export function isSafeLocalGitRepoForDaemon(gitRoot: string): boolean {
  const dotGit = path.join(gitRoot, ".git");
  try {
    const st = fs.lstatSync(dotGit);
    if (st.isSymbolicLink()) return false;
    let gitDir: string;
    let commonDir: string;
    if (st.isDirectory()) {
      gitDir = dotGit;
      commonDir = dotGit;
    } else if (st.isFile()) {
      const raw = fs.readFileSync(dotGit, "utf8").trim();
      const m = /^gitdir:\s*(.+)$/i.exec(raw);
      if (!m?.[1]) return false;
      gitDir = path.resolve(gitRoot, m[1].trim());
      if (fs.lstatSync(gitDir).isSymbolicLink()) return false;
      commonDir = gitDir;
      const commondirFile = path.join(gitDir, "commondir");
      if (fs.existsSync(commondirFile)) {
        if (fs.lstatSync(commondirFile).isSymbolicLink()) return false;
        const relCommon = fs.readFileSync(commondirFile, "utf8").trim();
        if (relCommon) {
          commonDir = path.resolve(gitDir, relCommon);
          if (fs.lstatSync(commonDir).isSymbolicLink()) return false;
        }
      }
    } else {
      return false;
    }

    const configCandidates = new Set<string>([
      path.join(commonDir, "config"),
      path.join(gitDir, "config"),
      path.join(gitDir, "config.worktree")
    ]);
    for (const cfgPath of configCandidates) {
      if (!fs.existsSync(cfgPath)) continue;
      const cfgStat = fs.lstatSync(cfgPath);
      if (cfgStat.isSymbolicLink() || !cfgStat.isFile() || cfgStat.size > 256 * 1024) {
        return false;
      }
      const cfgRaw = fs.readFileSync(cfgPath, "utf8");
      if (hasUnsafeDirectivesInGitConfigText(cfgRaw, true)) {
        return false;
      }
      const includeTargets = extractGitIncludePaths(cfgRaw, path.dirname(cfgPath));
      if (includeTargets.length > 16) return false;
      for (const incPath of includeTargets) {
        if (!fs.existsSync(incPath)) continue;
        const incStat = fs.lstatSync(incPath);
        if (incStat.isSymbolicLink() || !incStat.isFile() || incStat.size > 256 * 1024) {
          return false;
        }
        const incRaw = fs.readFileSync(incPath, "utf8");
        if (hasUnsafeDirectivesInGitConfigText(incRaw, false)) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

function isSameOrSubpath(
  ancestor: string,
  candidate: string,
  pathMod: typeof path.posix | typeof path.win32
): boolean {
  if (ancestor === candidate) {
    return true;
  }
  const rel = pathMod.relative(ancestor, candidate);
  if (rel === "") {
    return true;
  }
  return rel !== ".." && !rel.startsWith(`..${pathMod.sep}`) && !pathMod.isAbsolute(rel);
}

export function isPathInsideOrEqual(
  ancestor: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const isWin = platform === "win32";
  const pathMod = isWin ? path.win32 : path.posix;
  const normA = stripTrailingSeparator(pathMod.normalize(ancestor), pathMod);
  const normB = stripTrailingSeparator(pathMod.normalize(candidate), pathMod);
  const fold = shouldFoldPathCase(normA, normB, platform);
  const cmpA = normalizePathForComparison(normA, fold, platform);
  const cmpB = normalizePathForComparison(normB, fold, platform);
  return isSameOrSubpath(cmpA, cmpB, pathMod);
}

/**
 * Returns true if two workspace keys refer to the same directory or have a
 * parent/child containment relationship (e.g. `/repo` and `/repo/packages/a`),
 * while avoiding string-prefix false positives (e.g. `/repo` vs `/repo-2`).
 */
export function pathsConflict(
  keyA: string,
  keyB: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const isWin = platform === "win32";
  const pathMod = isWin ? path.win32 : path.posix;

  const normA = stripTrailingSeparator(pathMod.normalize(keyA), pathMod);
  const normB = stripTrailingSeparator(pathMod.normalize(keyB), pathMod);
  const fold = shouldFoldPathCase(normA, normB, platform);

  const cmpA = normalizePathForComparison(normA, fold, platform);
  const cmpB = normalizePathForComparison(normB, fold, platform);

  return isSameOrSubpath(cmpA, cmpB, pathMod) || isSameOrSubpath(cmpB, cmpA, pathMod);
}

const TOOL_RESTRICTED_BACKENDS = new Set(["pi", "qoder"]);

function isStrictSubpath(
  ancestor: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const isWin = platform === "win32";
  const pathMod = isWin ? path.win32 : path.posix;
  const normA = stripTrailingSeparator(pathMod.normalize(ancestor), pathMod);
  const normB = stripTrailingSeparator(pathMod.normalize(candidate), pathMod);
  const fold = shouldFoldPathCase(normA, normB, platform);
  const cmpA = normalizePathForComparison(normA, fold, platform);
  const cmpB = normalizePathForComparison(normB, fold, platform);
  if (cmpA === cmpB) return false;
  return isSameOrSubpath(cmpA, cmpB, pathMod);
}

export function resolveWriteLockClaim(params: {
  cwd: string;
  workspaceKey?: string;
  writePathsBaseDir?: string;
  permission: PermissionLevel;
  writePaths?: readonly string[];
  backend?: string;
  platform?: NodeJS.Platform;
}): WriteLockClaim {
  const platform = params.platform ?? process.platform;
  const ws = resolveWorkspaceKey(params.cwd);
  const workspaceKey = params.workspaceKey
    ? stripTrailingSeparator(params.workspaceKey, platform === "win32" ? path.win32 : path.posix)
    : ws.workspaceKey;
  const isLinkedWorktree = Boolean(ws.isLinkedWorktree) || isGitRootLinkedWorktree(workspaceKey);

  if (params.permission === "read-only") {
    return {
      workspaceKey,
      isLinkedWorktree,
      lockMode: "read-only",
      scopeEnforcement: "none",
      lockTargets: []
    };
  }

  // Whole-repo lock is mandatory for workspace-exec / full-access (builds, tests, git operations)
  // or whenever explicit writePaths are not declared.
  const canTryFineGrained =
    params.permission === "workspace-write" &&
    Array.isArray(params.writePaths) &&
    params.writePaths.length > 0;

  if (canTryFineGrained) {
    const absTargets: string[] = [];
    const relTargets: string[] = [];
    const seenAbs = new Set<string>();
    const foldCase = isCaseInsensitivePath(workspaceKey, platform);
    const explicitBase = params.writePathsBaseDir
      ? stripTrailingSeparator(resolveRealPathFallback(params.writePathsBaseDir), path)
      : undefined;
    let validAll = true;

    for (const rawEntry of params.writePaths!) {
      const trimmed = rawEntry.trim();
      if (!trimmed) continue;

      let chosenRaw: string;
      if (explicitBase) {
        chosenRaw = path.resolve(explicitBase, trimmed);
      } else {
        const fromCwd = path.resolve(ws.realCwd, trimmed);
        const fromRoot = path.resolve(workspaceKey, trimmed);
        const preferRoot =
          ws.realCwd !== workspaceKey &&
          !fs.existsSync(fromCwd) &&
          (fs.existsSync(fromRoot) ||
            (!fs.existsSync(path.dirname(fromCwd)) && fs.existsSync(path.dirname(fromRoot))));
        chosenRaw = preferRoot ? fromRoot : fromCwd;
      }
      const realTarget = stripTrailingSeparator(resolveRealPathFallback(chosenRaw), path);

      // Any path claiming workspace root itself (".") or escaping outside workspaceKey
      // falls back safely to whole-workspace locking.
      if (!isStrictSubpath(workspaceKey, realTarget, platform)) {
        validAll = false;
        break;
      }

      const dedupeKey = normalizePathForComparison(realTarget, foldCase, platform);
      if (!seenAbs.has(dedupeKey)) {
        seenAbs.add(dedupeKey);
        absTargets.push(realTarget);
        const rel = path.relative(workspaceKey, realTarget);
        relTargets.push(platform === "win32" ? rel.replace(/\\/g, "/") : rel);
      }
    }

    if (validAll && absTargets.length > 0) {
      const backendLower = (params.backend ?? "").trim().toLowerCase();
      const scopeEnforcement: ScopeEnforcementLevel = TOOL_RESTRICTED_BACKENDS.has(backendLower)
        ? "tool-restricted"
        : "cooperative-prompt";

      return {
        workspaceKey,
        isLinkedWorktree,
        lockMode: "shared-cooperative",
        scopeEnforcement,
        lockTargets: absTargets,
        normalizedWritePaths: relTargets
      };
    }
  }

  return {
    workspaceKey,
    isLinkedWorktree,
    lockMode: isLinkedWorktree ? "worktree-isolated" : "repo-exclusive",
    scopeEnforcement: isLinkedWorktree ? "os-worktree" : "repo-exclusive",
    lockTargets: [workspaceKey]
  };
}

export function describeClaimConflict(
  claimA: WriteLockClaim,
  claimB: WriteLockClaim,
  platform: NodeJS.Platform = process.platform
): { conflicts: boolean; conflictScope?: string } {
  for (const targetA of claimA.lockTargets) {
    for (const targetB of claimB.lockTargets) {
      if (pathsConflict(targetA, targetB, platform)) {
        // Pick the more specific (longer) path for human-readable conflict attribution.
        const specific = targetA.length >= targetB.length ? targetA : targetB;
        const baseRoot =
          claimA.workspaceKey.length <= claimB.workspaceKey.length
            ? claimA.workspaceKey
            : claimB.workspaceKey;
        if (specific !== baseRoot && isStrictSubpath(baseRoot, specific, platform)) {
          return {
            conflicts: true,
            conflictScope: path.relative(baseRoot, specific).replace(/\\/g, "/")
          };
        }
        return {
          conflicts: true,
          conflictScope: path.basename(baseRoot) || baseRoot
        };
      }
    }
  }
  return { conflicts: false };
}

function toWholeWorkspaceClaim(workspaceKey: string): WriteLockClaim {
  const isLinkedWorktree = isGitRootLinkedWorktree(workspaceKey);
  return {
    workspaceKey,
    isLinkedWorktree,
    lockMode: isLinkedWorktree ? "worktree-isolated" : "repo-exclusive",
    scopeEnforcement: isLinkedWorktree ? "os-worktree" : "repo-exclusive",
    lockTargets: [workspaceKey]
  };
}

export class WorkspaceLockManager {
  private readonly activeLocks = new Map<string, WriteLockClaim>();
  private readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform = process.platform) {
    this.platform = platform;
  }

  public get size(): number {
    return this.activeLocks.size;
  }

  public hasLock(runId: string): boolean {
    return this.activeLocks.has(runId);
  }

  public findLockConflicts(
    workspaceKeyOrClaim: string | WriteLockClaim
  ): { blockerRunIds: string[]; conflictScope?: string } {
    const candidate =
      typeof workspaceKeyOrClaim === "string"
        ? toWholeWorkspaceClaim(workspaceKeyOrClaim)
        : workspaceKeyOrClaim;
    const blockerRunIds: string[] = [];
    let firstScope: string | undefined;

    for (const [runId, activeClaim] of this.activeLocks.entries()) {
      const check = describeClaimConflict(activeClaim, candidate, this.platform);
      if (check.conflicts) {
        blockerRunIds.push(runId);
        if (!firstScope && check.conflictScope) {
          firstScope = check.conflictScope;
        }
      }
    }
    return {
      blockerRunIds,
      ...(firstScope ? { conflictScope: firstScope } : {})
    };
  }

  public getConflictingRunIds(workspaceKeyOrClaim: string | WriteLockClaim): string[] {
    return this.findLockConflicts(workspaceKeyOrClaim).blockerRunIds;
  }

  public canAcquireWrite(workspaceKeyOrClaim: string | WriteLockClaim): boolean {
    const candidate =
      typeof workspaceKeyOrClaim === "string"
        ? toWholeWorkspaceClaim(workspaceKeyOrClaim)
        : workspaceKeyOrClaim;
    if (candidate.lockTargets.length === 0) return true;
    for (const activeClaim of this.activeLocks.values()) {
      if (describeClaimConflict(activeClaim, candidate, this.platform).conflicts) {
        return false;
      }
    }
    return true;
  }

  public tryAcquireWrite(
    runId: string,
    workspaceKey: string,
    claim?: WriteLockClaim
  ): boolean {
    if (this.activeLocks.has(runId)) {
      return false;
    }
    const effectiveClaim = claim ?? toWholeWorkspaceClaim(workspaceKey);
    if (!this.canAcquireWrite(effectiveClaim)) {
      return false;
    }
    this.activeLocks.set(runId, effectiveClaim);
    return true;
  }

  /**
   * Tracks an active write run when workspace serialization is disabled so that
   * re-enabling serialization at runtime immediately respects in-flight writers.
   */
  public recordWriteUnchecked(
    runId: string,
    workspaceKey: string,
    claim?: WriteLockClaim
  ): void {
    this.activeLocks.set(runId, claim ?? toWholeWorkspaceClaim(workspaceKey));
  }

  public release(runId: string): boolean {
    return this.activeLocks.delete(runId);
  }

  public getActiveLocks(): ActiveWorkspaceLock[] {
    return Array.from(this.activeLocks.entries()).map(([runId, claim]) => ({
      runId,
      workspaceKey: claim.workspaceKey,
      lockMode: claim.lockMode,
      ...(claim.normalizedWritePaths ? { writePaths: claim.normalizedWritePaths } : {})
    }));
  }
}
