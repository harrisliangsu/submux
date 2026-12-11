import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  LockIsolationMode,
  RunScopeAudit,
  ScopeEnforcementLevel
} from "../shared/types.js";
import { pathsConflict } from "./workspace-lock.js";

const MAX_HASHED_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SNAPSHOT_FILES = 250;
const GIT_STATUS_TIMEOUT_MS = process.platform === "win32" ? 600 : 200;

interface ActiveLeaseRecord {
  runId: string;
  workspaceKey: string;
  lockMode: LockIsolationMode;
  scopeEnforcement: ScopeEnforcementLevel;
  declaredWritePaths: string[];
  declaredAbsTargets: string[];
  baselineFingerprints: Map<string, string>;
  gitAvailable: boolean;
  overlappingConcurrency: boolean;
}

interface WorkspaceWaveState {
  activeRunIds: Set<string>;
  claimedAbsUnion: Set<string>;
}

function fingerprintFileSync(absPath: string): string {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      return `dir:${stat.mtimeMs}`;
    }
    if (stat.size <= MAX_HASHED_FILE_BYTES) {
      const buf = fs.readFileSync(absPath);
      return `sha256:${crypto.createHash("sha256").update(buf).digest("hex")}`;
    }
    return `stat:${stat.size}:${Math.round(stat.mtimeMs)}`;
  } catch {
    return "__missing__";
  }
}

function captureGitDirtyFingerprints(
  workspaceKey: string
): { gitAvailable: boolean; fingerprints: Map<string, string> } {
  const fingerprints = new Map<string, string>();
  const gitMarker = path.join(workspaceKey, ".git");
  if (!fs.existsSync(gitMarker)) {
    return { gitAvailable: false, fingerprints };
  }

  try {
    const stdout = execFileSync(
      "git",
      ["-C", workspaceKey, "--no-optional-locks", "status", "--porcelain=v1", "-z", "-uall"],
      {
        encoding: "utf8",
        timeout: GIT_STATUS_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"]
      }
    );

    const entries = stdout.split("\0");
    let count = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      let relPath = entry.slice(3);
      // In porcelain v1 -z, renames/copies put destination first and origin in next NUL token.
      if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
        i += 1;
      }
      relPath = relPath.replace(/\\/g, "/").replace(/\/+$/, "");
      if (!relPath) continue;
      const absPath = path.resolve(workspaceKey, relPath);
      fingerprints.set(relPath, fingerprintFileSync(absPath));
      count += 1;
      if (count >= MAX_SNAPSHOT_FILES) break;
    }
    return { gitAvailable: true, fingerprints };
  } catch {
    return { gitAvailable: false, fingerprints };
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

    const declaredWritePaths = [...(params.declaredWritePaths ?? [])];
    const declaredAbsTargets =
      params.declaredAbsTargets && params.declaredAbsTargets.length > 0
        ? [...params.declaredAbsTargets]
        : declaredWritePaths.map((rel) => path.resolve(params.workspaceKey, rel));

    const snap =
      params.lockMode === "shared-cooperative"
        ? captureGitDirtyFingerprints(params.workspaceKey)
        : { gitAvailable: false, fingerprints: new Map<string, string>() };

    // Also record baseline fingerprints for explicitly declared target files so edits to
    // previously clean files inside declaredWritePaths are accurately tracked.
    if (params.lockMode === "shared-cooperative") {
      for (let idx = 0; idx < declaredWritePaths.length; idx++) {
        const rel = declaredWritePaths[idx]!;
        const abs = declaredAbsTargets[idx] ?? path.resolve(params.workspaceKey, rel);
        if (!snap.fingerprints.has(rel)) {
          try {
            if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
              snap.fingerprints.set(rel, fingerprintFileSync(abs));
            }
          } catch {
            // Ignore unreadable target.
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
      lockMode: params.lockMode,
      scopeEnforcement: params.scopeEnforcement,
      declaredWritePaths,
      declaredAbsTargets,
      baselineFingerprints: snap.fingerprints,
      gitAvailable: snap.gitAvailable,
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

    if (lease.lockMode === "shared-cooperative" && lease.gitAvailable) {
      const after = captureGitDirtyFingerprints(lease.workspaceKey);
      if (after.gitAvailable) {
        const allPaths = new Set<string>([
          ...lease.baselineFingerprints.keys(),
          ...after.fingerprints.keys()
        ]);

        for (const relPath of allPaths) {
          const absPath = path.resolve(lease.workspaceKey, relPath);
          const beforeFp = lease.baselineFingerprints.get(relPath) ?? "__clean__";
          const afterFp =
            after.fingerprints.get(relPath) ??
            (lease.baselineFingerprints.has(relPath) ? fingerprintFileSync(absPath) : "__clean__");

          if (beforeFp === afterFp) {
            continue;
          }

          const inOwnWriteSet = lease.declaredAbsTargets.some((target) =>
            pathsConflict(target, absPath, this.platform)
          );
          if (inOwnWriteSet) {
            modifiedPaths.push(relPath);
            continue;
          }

          const inWaveUnion = waveClaimedTargets.some((target) =>
            pathsConflict(target, absPath, this.platform)
          );
          if (!inWaveUnion) {
            unclaimedDirtyPaths.push(relPath);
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
      declaredWritePaths: lease.declaredWritePaths,
      lockMode: lease.lockMode,
      enforcement: lease.scopeEnforcement,
      modifiedPaths: modifiedPaths.slice(0, 32),
      unclaimedDirtyPaths: unclaimedDirtyPaths.slice(0, 32),
      overlappingConcurrency: lease.overlappingConcurrency,
      clean: unclaimedDirtyPaths.length === 0,
      auditedAt
    };
  }
}
