import path from "node:path";
import { isSensitiveRepoPath } from "../daemon/repo-facts.js";
import { pathsConflict, resolveWriteLockClaim } from "../daemon/workspace-lock.js";
import type { PlanStepRecord } from "../shared/types.js";

// The host supplies independence. A filename can join related work, never establish
// independence. Keep ambiguous tests with the host instead of guessing their owner.
function fileRole(file: string) {
  const { name } = path.parse(file);
  const test = name.replace(/^test_|[._-](test|spec)$/gi, "");
  return { stem: test, check: test !== name };
}

// Use the same canonical targets as the scheduler, including directory overlap and aliases.
// Expose only zero-based references into the caller's original list.
export function scopeGroups(cwd: string, paths: string[]) {
  const targets: string[] = [];
  for (const file of paths) {
    const claim = resolveWriteLockClaim({ cwd, permission: "workspace-write", writePaths: [file] });
    if (!claim.normalizedWritePaths || isSensitiveRepoPath(claim.normalizedWritePaths[0]!)) {
      return { decision: "clarify", reason: "uncertain_scope" } as const;
    }
    targets.push(claim.lockTargets[0]!);
  }
  const roles = targets.map(fileRole);
  const groups: number[][] = [];
  for (let i = 0; i < targets.length; i++) {
    const group = [i];
    for (let j = groups.length - 1; j >= 0; j--) {
      if (groups[j]!.some(k => pathsConflict(targets[i]!, targets[k]!))) {
        group.push(...groups.splice(j, 1)[0]!);
      }
    }
    groups.push(group);
  }

  for (const [index, role] of roles.entries()) {
    if (!role.check) continue;
    const owners = groups.filter(g => g.some(i => !roles[i]!.check && roles[i]!.stem === role.stem));
    if (owners.length !== 1) return { decision: "clarify", reason: "ambiguous_test_owner" } as const;
    const checks = groups.find(g => g.includes(index))!;
    if (checks !== owners[0]) {
      owners[0]!.push(...checks);
      groups.splice(groups.indexOf(checks), 1);
    }
  }
  if (groups.length <= 1) return { decision: "keep", reason: "coupled_scope" } as const;
  for (const group of groups) group.sort((a, b) => a - b);
  groups.sort((a, b) => a[0]! - b[0]!);
  return { decision: "consider", reason: "independent_scopes", groups } as const;
}

// Compare only the next batch, within the size of one task's path list. A missing
// declaration is unknown. The daemon still arbitrates locks on the actual launch.
export function batchOverlap(steps: PlanStepRecord[], cwd?: string, workspaceKey?: string) {
  if (!cwd || steps.length < 2 || !steps.some(s => s.writePaths.length)) return;
  if (steps.reduce((n, s) => n + s.writePaths.length + s.targetPaths.length, 0) > 64) {
    return { checked: false, reason: "large_scope" };
  }
  const scopes = steps.map(s => {
    const targets = (paths: string[], base?: string) => paths.length ? resolveWriteLockClaim({
      cwd, workspaceKey, writePathsBaseDir: base, permission: "workspace-write", writePaths: paths
    }).lockTargets : [];
    return { stepId: s.stepId, writes: targets(s.writePaths, s.writePathsNormalized ? workspaceKey : undefined),
      reads: targets(s.targetPaths) };
  });
  const overlap = (a: string[], b: string[]) => a.some(x => b.some(y => pathsConflict(x, y)));
  const conflicts = [];
  for (const [i, left] of scopes.entries()) {
    for (const right of scopes.slice(i + 1)) {
      const reason = overlap(left.writes, right.writes) ? "shared_write" :
        overlap(left.writes, right.reads) || overlap(right.writes, left.reads) ? "shared_input" : undefined;
      if (reason) conflicts.push({ steps: [left.stepId, right.stepId], reason });
    }
  }
  return conflicts.length ? { checked: true, conflicts } : undefined;
}
