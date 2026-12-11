import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  LockIsolationMode,
  RunScopeAudit,
  ScopeEnforcementLevel
} from "../shared/types.js";
import {
  isPathInsideOrEqual,
  isSafeLocalGitRepoForDaemon,
  pathsConflict,
  resolveRealPathFallback
} from "./workspace-lock.js";

const MAX_HASHED_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SNAPSHOT_FILES = 250;
const MAX_RECORDED_PATH_CHARS = 4000;
const GIT_STATUS_TIMEOUT_MS = process.platform === "win32" ? 600 : 200;

interface ActiveLeaseRecord {
  runId: string;
  workspaceKey: string;
  realWorkspaceKey: string;
  lockMode: LockIsolationMode;
  scopeEnforcement: ScopeEnforcementLevel;
  declaredWritePaths: string[];
  declaredAbsTargets: string[];
  baselineFingerprints: Map<string, string>;
  gitAvailable: boolean;
  baselineTruncated: boolean;
  overlappingConcurrency: boolean;
}

interface WorkspaceWaveState {
  activeRunIds: Set<string>;
  claimedAbsUnion: Set<string>;
}

function clampRecordedPath(p: string): string {
  return p.length > MAX_RECORDED_PATH_CHARS ? p.slice(0, MAX_RECORDED_PATH_CHARS) : p;
}

function hasSymlinkAncestorInsideWorkspace(
  absParent: string,
  realWorkspaceKey: string,
  platform: NodeJS.Platform
): boolean {
  let current = path.resolve(absParent);
  while (true) {
    if (!isPathInsideOrEqual(realWorkspaceKey, current, platform)) {
      return true;
    }
    try {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink()) {
        return true;
      }
    } catch {
      return true;
    }
    if (pathsConflict(current, realWorkspaceKey, platform) && isPathInsideOrEqual(current, realWorkspaceKey, platform)) {
      break;
    }
    const next = path.dirname(current);
    if (next === current) {
      break;
    }
    current = next;
  }
  const realParent = fs.realpathSync(absParent);
  return !isPathInsideOrEqual(realWorkspaceKey, realParent, platform);
}

function fingerprintFileSync(
  absPath: string,
  realWorkspaceKey: string,
  platform: NodeJS.Platform
): string {
  try {
    const lstat = fs.lstatSync(absPath);
    if (lstat.isSymbolicLink()) {
      const linkTarget = fs.readlinkSync(absPath);
      return `symlink:${crypto.createHash("sha256").update(linkTarget).digest("hex")}`;
    }
    if (hasSymlinkAncestorInsideWorkspace(path.dirname(absPath), realWorkspaceKey, platform)) {
      return "__escaped__";
    }
    if (!lstat.isFile()) {
      return `dir:${Math.round(lstat.mtimeMs)}`;
    }
    // Use O_NOFOLLOW so concurrent symlink swap between lstat and open cannot follow outside workspace.
    const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    const fd = fs.openSync(absPath, openFlags);
    try {
      const fstat = fs.fstatSync(fd);
      if (!fstat.isFile()) {
        return `other:${Math.round(fstat.mtimeMs)}`;
      }
      const modeOctal = (fstat.mode & 0o777).toString(8);
      if (fstat.size <= MAX_HASHED_FILE_BYTES) {
        const buf = Buffer.allocUnsafe(fstat.size);
        let offset = 0;
        while (offset < fstat.size) {
          const read = fs.readSync(fd, buf, offset, fstat.size - offset, offset);
          if (read <= 0) break;
          offset += read;
        }
        return `sha256:${modeOctal}:${crypto
          .createHash("sha256")
          .update(buf.subarray(0, offset))
          .digest("hex")}`;
      }
      return `stat:${modeOctal}:${fstat.size}:${Math.round(fstat.mtimeMs)}`;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "__missing__";
  }
}

function normalizePorcelainPath(raw: string, platform: NodeJS.Platform): string {
  let out = platform === "win32" ? raw.replace(/\\/g, "/") : raw;
  out = out.replace(/\/+$/, "");
  return out;
}

function captureGitDirtyFingerprints(
  workspaceKey: string,
  realWorkspaceKey: string,
  platform: NodeJS.Platform
): { gitAvailable: boolean; truncated: boolean; fingerprints: Map<string, string> } {
  const fingerprints = new Map<string, string>();
  const gitMarker = path.join(workspaceKey, ".git");
  if (!fs.existsSync(gitMarker) || !isSafeLocalGitRepoForDaemon(workspaceKey)) {
    return { gitAvailable: false, truncated: false, fingerprints };
  }

  try {
    const stdout = execFileSync(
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
        workspaceKey,
        "--no-optional-locks",
        "status",
        "--porcelain=v1",
        "-z",
        "-uall",
        "--ignore-submodules=all"
      ],
      {
        encoding: "utf8",
        timeout: GIT_STATUS_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_EXTERNAL_DIFF: ""
        },
        stdio: ["ignore", "pipe", "ignore"]
      }
    );

    const entries = stdout.split("\0");
    let count = 0;
    let truncated = false;
    const recordEntry = (rawPath: string): boolean => {
      const relPath = normalizePorcelainPath(rawPath, platform);
      if (!relPath) return true;
      if (fingerprints.has(relPath)) return true;
      if (count >= MAX_SNAPSHOT_FILES) {
        truncated = true;
        return false;
      }
      const absPath = path.resolve(realWorkspaceKey, relPath);
      fingerprints.set(relPath, fingerprintFileSync(absPath, realWorkspaceKey, platform));
      count += 1;
      return true;
    };

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const destRaw = entry.slice(3);
      const isRename = xy[0] === "R" || xy[1] === "R";
      const isCopy = xy[0] === "C" || xy[1] === "C";
      let origRaw: string | undefined;
      // In porcelain v1 -z, renames/copies put destination first and origin in next NUL token.
      if (isRename || isCopy) {
        origRaw = entries[i + 1];
        i += 1;
      }
      if (!recordEntry(destRaw)) break;
      // Record rename origin path too so moving/deleting an out-of-scope file is always audited!
      if (isRename && origRaw !== undefined) {
        if (!recordEntry(origRaw)) break;
      }
    }
    return { gitAvailable: true, truncated, fingerprints };
  } catch {
    return { gitAvailable: false, truncated: false, fingerprints };
  }
}

export class WriteSetLedger {
  private readonly leases = new Map<string, ActiveLeaseRecord>();
  private readonly wavesByWorkspace = new Map<string, WorkspaceWaveState>();
  private readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform = process.platform) {
    this.platform = platform;
  }

  public beginLease(params: {
    runId: string;
    workspaceKey: string;
    lockMode: LockIsolationMode;
    scopeEnforcement: ScopeEnforcementLevel;
    declaredWritePaths?: readonly string[];
    declaredAbsTargets?: readonly string[];
  }): void {
    if (params.lockMode === "read-only") {
      return;
    }

    const realWorkspaceKey = resolveRealPathFallback(params.workspaceKey);
    const declaredWritePaths = [...(params.declaredWritePaths ?? [])].map(clampRecordedPath);
    const declaredAbsTargets =
      params.declaredAbsTargets && params.declaredAbsTargets.length > 0
        ? params.declaredAbsTargets.map((t) => resolveRealPathFallback(t))
        : declaredWritePaths.map((rel) => path.resolve(realWorkspaceKey, rel));

    const snap =
      params.lockMode === "shared-cooperative"
        ? captureGitDirtyFingerprints(params.workspaceKey, realWorkspaceKey, this.platform)
        : { gitAvailable: false, truncated: false, fingerprints: new Map<string, string>() };

    // Also record baseline fingerprints for explicitly declared target files so edits to
    // previously clean files inside declaredWritePaths are accurately tracked.
    if (params.lockMode === "shared-cooperative") {
      for (let idx = 0; idx < declaredWritePaths.length; idx++) {
        const rel = declaredWritePaths[idx]!;
        const abs = declaredAbsTargets[idx] ?? path.resolve(params.workspaceKey, rel);
        if (!snap.fingerprints.has(rel)) {
          try {
            const st = fs.lstatSync(abs);
            if (st.isFile() || st.isSymbolicLink()) {
              snap.fingerprints.set(
                rel,
                fingerprintFileSync(abs, realWorkspaceKey, this.platform)
              );
            }
          } catch {
            // Ignore missing/unreadable target.
          }
        }
      }
    }

    let wave = this.wavesByWorkspace.get(params.workspaceKey);
    const hasExistingSiblings = Boolean(wave && wave.activeRunIds.size > 0);
    if (!wave) {
      wave = {
        activeRunIds: new Set<string>(),
        claimedAbsUnion: new Set<string>()
      };
      this.wavesByWorkspace.set(params.workspaceKey, wave);
    }

    if (hasExistingSiblings) {
      for (const siblingRunId of wave.activeRunIds) {
        const sibling = this.leases.get(siblingRunId);
        if (sibling) {
          sibling.overlappingConcurrency = true;
        }
      }
    }

    wave.activeRunIds.add(params.runId);
    for (const target of declaredAbsTargets) {
      wave.claimedAbsUnion.add(target);
    }

    this.leases.set(params.runId, {
      runId: params.runId,
      workspaceKey: params.workspaceKey,
      realWorkspaceKey,
      lockMode: params.lockMode,
      scopeEnforcement: params.scopeEnforcement,
      declaredWritePaths,
      declaredAbsTargets,
      baselineFingerprints: snap.fingerprints,
      gitAvailable: snap.gitAvailable,
      baselineTruncated: snap.truncated,
      overlappingConcurrency: hasExistingSiblings
    });
  }

  public finishLease(runId: string): RunScopeAudit | undefined {
    const lease = this.leases.get(runId);
    if (!lease) {
      return undefined;
    }
    this.leases.delete(runId);

    const wave = this.wavesByWorkspace.get(lease.workspaceKey);
    const waveClaimedTargets = wave ? Array.from(wave.claimedAbsUnion) : lease.declaredAbsTargets;

    const auditedAt = new Date().toISOString();
    const modifiedPaths: string[] = [];
    const unclaimedDirtyPaths: string[] = [];
    let auditStatus: "verified" | "unverified" = "unverified";

    if (lease.lockMode === "shared-cooperative" && lease.gitAvailable) {
      const after = captureGitDirtyFingerprints(
        lease.workspaceKey,
        lease.realWorkspaceKey,
        this.platform
      );
      if (after.gitAvailable) {
        auditStatus =
          !lease.baselineTruncated && !after.truncated ? "verified" : "unverified";
        const allPaths = new Set<string>([
          ...lease.baselineFingerprints.keys(),
          ...after.fingerprints.keys()
        ]);

        for (const relPath of allPaths) {
          const absPath = path.resolve(lease.realWorkspaceKey, relPath);
          const beforeFp = lease.baselineFingerprints.get(relPath) ?? "__clean__";
          const afterFp =
            after.fingerprints.get(relPath) ??
            (lease.baselineFingerprints.has(relPath)
              ? fingerprintFileSync(absPath, lease.realWorkspaceKey, this.platform)
              : "__clean__");

          if (beforeFp === afterFp) {
            continue;
          }

          const inOwnWriteSet = lease.declaredAbsTargets.some((target) =>
            pathsConflict(target, absPath, this.platform)
          );
          if (inOwnWriteSet) {
            modifiedPaths.push(clampRecordedPath(relPath));
            continue;
          }

          const inWaveUnion = waveClaimedTargets.some((target) =>
            pathsConflict(target, absPath, this.platform)
          );
          if (!inWaveUnion) {
            unclaimedDirtyPaths.push(clampRecordedPath(relPath));
          }
        }
      }
    }

    if (wave) {
      wave.activeRunIds.delete(runId);
      if (wave.activeRunIds.size === 0) {
        this.wavesByWorkspace.delete(lease.workspaceKey);
      }
    }

    return {
      auditStatus,
      declaredWritePaths: lease.declaredWritePaths,
      lockMode: lease.lockMode,
      enforcement: lease.scopeEnforcement,
      modifiedPaths: modifiedPaths.slice(0, 32),
      unclaimedDirtyPaths: unclaimedDirtyPaths.slice(0, 32),
      overlappingConcurrency: lease.overlappingConcurrency,
      clean: auditStatus === "verified" && unclaimedDirtyPaths.length === 0,
      auditedAt
    };
  }
}
