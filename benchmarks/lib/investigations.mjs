import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const sample = JSON.parse(fs.readFileSync(new URL("../results/discovery-v0.27.0.json", import.meta.url), "utf8"));

export const investigations = [
  { id: "sphinx", issue: "sphinx-doc__sphinx-9461", tree: "af326005cd9d635dc43ed53385e4e28b10265233",
    prompt: "I need a prompt read-only diagnosis of two independent Sphinx reports. First, the Python property directive cannot represent a class property. Second, autodoc misses a classmethod wrapping a property. Each needs its own source trace. Identify the missing behavior, the relevant branch and one regression check per report. Cite relative file paths and line numbers. Do not edit anything." },
  { id: "django", issue: "django__django-16938", tree: "f1244bf28f7f4c246847b7bbc4226cbbb8978772",
    prompt: "Please investigate two independent serialization reports in this checkout. JSON fails for a many-to-many related manager with customized default loading. The XML owner reports the same symptom. I need a prompt read-only diagnosis for each format. Trace the exact failing operation, contrast the natural-key case and propose a regression check per report. Cite relative file paths and line numbers. Do not edit anything." }
];

const invoke = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", timeout: 120000, stdio: "pipe" }).trim();
// The Sphinx image includes a CRLF template. Match the LF checkout used by both hosts.
export const git = (cwd, ...args) => invoke("git", ["-c", "core.autocrlf=input", ...args], cwd);
export const unchanged = (cwd, tree) => git(cwd, "rev-parse", "HEAD^{tree}") === tree &&
  !git(cwd, "status", "--porcelain", "--untracked-files=all", "--ignored");

// Use only the package directory from the same local image as the main experiment.
export function prepare(task, dir) {
  const image = sample.pairs.find(p => p.id === task.issue).imageId;
  const cid = invoke("docker", ["create", image, "true"]);
  try {
    invoke("docker", ["cp", cid + ":/testbed/" + task.id, dir]);
  } finally {
    invoke("docker", ["rm", cid]);
  }
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=submux-bench", "-c", "user.email=bench@submux.local", "commit", "-qm", "Source snapshot");
  if (!unchanged(dir, task.tree)) throw new Error("Unexpected source tree for " + task.id);
}
