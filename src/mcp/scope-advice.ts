import path from "node:path";
import { isSensitiveRepoPath } from "../daemon/repo-facts.js";
import { pathsConflict, resolveWriteLockClaim } from "../daemon/workspace-lock.js";
import type { PlanStepRecord } from "../shared/types.js";

// Directory evidence can disambiguate two matching stems, but never establishes
// independence. Strip only conventional source/test roots and colocated test folders.
function fileRole(file: string) {
  const { name, dir } = path.posix.parse(file);
  const stem = name.replace(/^test_|[._-](test|spec)$/gi, "");
  const module = dir.split("/").filter((part, i, all) =>
    !(i === 0 && /^(src|tests?|__tests__)$/.test(part)) &&
    !(i === all.length - 1 && part === "__tests__")).join("/");
  return { stem, check: stem !== name, module };
}

// Every path starts with one owner. Host constraints and normalized scheduler
// overlaps can only join owners, never split a previously declared unit.
export function scopeGroups(cwd: string, paths: string[], keepTogether: number[][] = []) {
  const targets: string[] = [];
  const roles: ReturnType<typeof fileRole>[] = [];
  for (const file of paths) {
    const claim = resolveWriteLockClaim({ cwd, permission: "workspace-write", writePaths: [file] });
    const normalized = claim.normalizedWritePaths?.[0];
    if (!normalized || isSensitiveRepoPath(normalized)) {
      return { decision: "clarify", reason: "uncertain_scope" } as const;
    }
    targets.push(claim.lockTargets[0]!);
    roles.push(fileRole(normalized));
  }

  const groups = paths.map((_, i) => [i]);
  const owner = (i: number) => groups.find(g => g.includes(i))!;
  function join(a: number, b: number) {
    const left = owner(a), right = owner(b);
    if (left === right) return;
    left.push(...right);
    groups.splice(groups.indexOf(right), 1);
  }
  for (const group of keepTogether) {
    if (group.some(i => !Number.isInteger(i) || i < 0 || i >= paths.length)) {
      return { decision: "clarify", reason: "unknown_path_index" } as const;
    }
    for (const i of group.slice(1)) join(group[0]!, i);
  }
  // Only a host link can name a test's owner up front. A directory lock
  // joining tests by containment is not evidence that they have an owner.
  const assigned = new Set(groups.flatMap(group => group.some(i => !roles[i]!.check)
    ? group.filter(i => roles[i]!.check).map(i => targets[i]!) : []));
  for (const [i, target] of targets.entries()) {
    for (let j = 0; j < i; j++) {
      if (pathsConflict(target, targets[j]!)) join(i, j);
    }
  }

  // Resolve every test against the same partition before merging any inferred links.
  const links: [number, number][] = [];
  for (const [index, role] of roles.entries()) {
    if (!role.check || assigned.has(targets[index]!)) continue;
    const matches = roles.flatMap((r, i) => !r.check && r.stem === role.stem ? [i] : []);
    // A root-level check carries no module identity. Do not prefer a root
    // implementation over another same-stem file in a subdirectory.
    const mirrored = role.module ? matches.filter(i => roles[i]!.module === role.module) : [];
    const owners = new Set((mirrored.length ? mirrored : matches).map(owner));
    if (owners.size !== 1) return { decision: "clarify", reason: "ambiguous_test_owner" } as const;
    links.push([index, [...owners][0]![0]!]);
  }
  for (const [a, b] of links) join(a, b);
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
