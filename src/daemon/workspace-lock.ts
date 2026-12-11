import fs from "node:fs";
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

function resolveRealPathFallback(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    // Walk up until we find an existing ancestor so parent symlinks are still resolved.
    const missingSegments: string[] = [];
    let current = resolved;
    while (true) {
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      missingSegments.unshift(path.basename(current));
      current = parent;
      try {
        const realAncestor = fs.realpathSync(current);
        return path.join(realAncestor, ...missingSegments);
      } catch {
        // Keep walking up.
      }
    }
  }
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

  const cmpA = isWin ? normA.toLowerCase() : normA;
  const cmpB = isWin ? normB.toLowerCase() : normB;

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
  const cmpA = isWin ? normA.toLowerCase() : normA;
  const cmpB = isWin ? normB.toLowerCase() : normB;
  if (cmpA === cmpB) return false;
  return isSameOrSubpath(cmpA, cmpB, pathMod);
}

export function resolveWriteLockClaim(params: {
  cwd: string;
  workspaceKey?: string;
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
    let validAll = true;

    for (const rawEntry of params.writePaths!) {
      const trimmed = rawEntry.trim();
      if (!trimmed) continue;

      const fromCwd = path.resolve(ws.realCwd, trimmed);
      const fromRoot = path.resolve(workspaceKey, trimmed);
      const chosenRaw =
        ws.realCwd !== workspaceKey && !fs.existsSync(fromCwd) && fs.existsSync(fromRoot)
          ? fromRoot
          : fromCwd;
      const realTarget = stripTrailingSeparator(resolveRealPathFallback(chosenRaw), path);

      // Any path claiming workspace root itself (".") or escaping outside workspaceKey
      // falls back safely to whole-workspace locking.
      if (!isStrictSubpath(workspaceKey, realTarget, platform)) {
        validAll = false;
        break;
      }

      const dedupeKey = platform === "win32" ? realTarget.toLowerCase() : realTarget;
      if (!seenAbs.has(dedupeKey)) {
        seenAbs.add(dedupeKey);
        absTargets.push(realTarget);
        relTargets.push(path.relative(workspaceKey, realTarget).replace(/\\/g, "/"));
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
