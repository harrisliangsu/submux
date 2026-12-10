import fs from "node:fs";
import path from "node:path";

export interface WorkspaceResolution {
  rawCwd: string;
  realCwd: string;
  gitRoot?: string;
  workspaceKey: string;
}

export interface ActiveWorkspaceLock {
  runId: string;
  workspaceKey: string;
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

export function resolveWorkspaceKey(cwd: string): WorkspaceResolution {
  const realCwd = stripTrailingSeparator(resolveRealPathFallback(cwd), path);
  const gitRoot = findNearestGitRoot(realCwd);
  return {
    rawCwd: cwd,
    realCwd,
    ...(gitRoot ? { gitRoot } : {}),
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

export class WorkspaceLockManager {
  private readonly activeLocks = new Map<string, string>();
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

  public getConflictingRunIds(workspaceKey: string): string[] {
    const conflicts: string[] = [];
    for (const [runId, activeKey] of this.activeLocks.entries()) {
      if (pathsConflict(activeKey, workspaceKey, this.platform)) {
        conflicts.push(runId);
      }
    }
    return conflicts;
  }

  public canAcquireWrite(workspaceKey: string): boolean {
    for (const activeKey of this.activeLocks.values()) {
      if (pathsConflict(activeKey, workspaceKey, this.platform)) {
        return false;
      }
    }
    return true;
  }

  public tryAcquireWrite(runId: string, workspaceKey: string): boolean {
    if (this.activeLocks.has(runId)) {
      return false;
    }
    if (!this.canAcquireWrite(workspaceKey)) {
      return false;
    }
    this.activeLocks.set(runId, workspaceKey);
    return true;
  }

  /**
   * Tracks an active write run when workspace serialization is disabled so that
   * re-enabling serialization at runtime immediately respects in-flight writers.
   */
  public recordWriteUnchecked(runId: string, workspaceKey: string): void {
    this.activeLocks.set(runId, workspaceKey);
  }

  public release(runId: string): boolean {
    return this.activeLocks.delete(runId);
  }

  public getActiveLocks(): ActiveWorkspaceLock[] {
    return Array.from(this.activeLocks.entries()).map(([runId, workspaceKey]) => ({
      runId,
      workspaceKey
    }));
  }
}
