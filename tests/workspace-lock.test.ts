import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  WorkspaceLockManager,
  pathsConflict,
  resolveWorkspaceKey
} from "../src/daemon/workspace-lock.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "submux-lock-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("pathsConflict", () => {
  it("detects exact match and parent/child overlap in both directions", () => {
    expect(pathsConflict("/repo", "/repo", "linux")).toBe(true);
    expect(pathsConflict("/repo", "/repo/packages/a", "linux")).toBe(true);
    expect(pathsConflict("/repo/packages/a", "/repo", "linux")).toBe(true);
    expect(pathsConflict("/repo/", "/repo/packages/a/", "linux")).toBe(true);
  });

  it("avoids false positives on sibling prefix paths and handles ..foo child directories", () => {
    expect(pathsConflict("/repo", "/repo-2", "linux")).toBe(false);
    expect(pathsConflict("/repo", "/repo_other", "linux")).toBe(false);
    expect(pathsConflict("/repo/packages/a", "/repo/packages/b", "linux")).toBe(false);
    expect(pathsConflict("/repo", "/repo/..hidden-dir", "linux")).toBe(true);
  });

  it("handles Windows drive casing and cross-drive non-conflict", () => {
    expect(pathsConflict("C:\\Work\\Repo", "c:\\work\\repo\\pkg\\a", "win32")).toBe(true);
    expect(pathsConflict("C:\\Work\\Repo", "C:\\Work\\Repo2", "win32")).toBe(false);
    expect(pathsConflict("C:\\Work\\Repo", "D:\\Work\\Repo", "win32")).toBe(false);
  });
});

describe("resolveWorkspaceKey", () => {
  it("normalizes symlinks via realpathSync and collapses subdirectories to nearest .git root", () => {
    const base = makeTempDir();
    const repoDir = path.join(base, "real-repo");
    const subDir = path.join(repoDir, "packages", "app");
    fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
    fs.mkdirSync(subDir, { recursive: true });

    const symlinkPath = path.join(base, "repo-link");
    fs.symlinkSync(subDir, symlinkPath, process.platform === "win32" ? "junction" : "dir");

    const realRepo = fs.realpathSync(repoDir);
    const resFromRepo = resolveWorkspaceKey(repoDir);
    const resFromSub = resolveWorkspaceKey(subDir);
    const resFromSymlink = resolveWorkspaceKey(symlinkPath);

    expect(resFromRepo.workspaceKey).toBe(realRepo);
    expect(resFromSub.workspaceKey).toBe(realRepo);
    expect(resFromSymlink.workspaceKey).toBe(realRepo);
    expect(resFromSymlink.gitRoot).toBe(realRepo);
  });

  it("recognizes .git file (git worktrees / submodules) as a git root", () => {
    const base = makeTempDir();
    const worktreeDir = path.join(base, "wt-feature");
    const nestedDir = path.join(worktreeDir, "src");
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(worktreeDir, ".git"), "gitdir: /somewhere/else\n", "utf8");

    const res = resolveWorkspaceKey(nestedDir);
    expect(res.workspaceKey).toBe(fs.realpathSync(worktreeDir));
  });

  it("resolves parent symlinks even when leaf subdirectory does not exist yet", () => {
    const base = makeTempDir();
    const target = path.join(base, "actual");
    fs.mkdirSync(target, { recursive: true });
    const link = path.join(base, "link");
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");

    const missingChild = path.join(link, "new-dir", "child");
    const res = resolveWorkspaceKey(missingChild);
    expect(res.workspaceKey).toBe(path.join(fs.realpathSync(target), "new-dir", "child"));
  });
});

describe("WorkspaceLockManager", () => {
  it("blocks overlapping parent/child writes while allowing unrelated workspaces", () => {
    const locks = new WorkspaceLockManager("linux");

    expect(locks.tryAcquireWrite("run_1", "/workspace/repo")).toBe(true);
    expect(locks.canAcquireWrite("/workspace/repo/packages/a")).toBe(false);
    expect(locks.tryAcquireWrite("run_2", "/workspace/repo/packages/a")).toBe(false);
    expect(locks.getConflictingRunIds("/workspace/repo/packages/a")).toEqual(["run_1"]);

    // Unrelated workspace can acquire concurrently.
    expect(locks.tryAcquireWrite("run_3", "/workspace/repo-2")).toBe(true);
    expect(locks.size).toBe(2);

    // Releasing parent lock unblocks child.
    expect(locks.release("run_1")).toBe(true);
    expect(locks.tryAcquireWrite("run_2", "/workspace/repo/packages/a")).toBe(true);

    // Holding child lock blocks parent lock.
    expect(locks.canAcquireWrite("/workspace/repo")).toBe(false);
    expect(locks.tryAcquireWrite("run_4", "/workspace/repo")).toBe(false);
  });
});
