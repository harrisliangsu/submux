import { constants, realpath as resolveSegments, type Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { RunRecord } from "../shared/types.js";

// Worker output is untrusted. Only compare text the worker already supplied.
// Never send source, filesystem errors, resolved paths or inferred conclusions.
const MAX_BYTES = 256 * 1024;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|php|c|cpp|h|hpp|cs|scala|vue|svelte)$/;
const SEGMENT = /^[\w][\w.-]*$/;
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

// Single-backtick Markdown can surround the whole citation or each side.
// Only unwrap balanced spans. Preserve internal whitespace and punctuation.
function unquote(value: string) {
  return value.replace(/^`([^`]+)`$/, "$1").trim();
}

function excerpts(text: string) {
  const entries = new Map<string, { file: string; index: number; quote: string } | null>();
  for (const line of text.split("\n")) {
    if (line.length > 512) continue;
    const body = unquote(line.trim().replace(/^[-*] +/, ""));
    const match = /^(`?)([\w./-]{1,160}):([1-9]\d{0,5})\1\s+\|\s+(.+)$/.exec(body);
    if (!match) continue;
    const [, , file, number, raw] = match;
    if (!file || !raw || !SOURCE_FILE.test(file)) continue;
    const parts = file.split("/");
    if (parts.length > 12 || parts.some(s => !SEGMENT.test(s) || s.endsWith(".") || DEVICE.test(s))) continue;
    const quote = unquote(raw);
    const ref = file + ":" + number;
    // A reference with two different quotes would make a match ambiguous.
    if (entries.has(ref) && entries.get(ref)?.quote !== quote) entries.set(ref, null);
    else if (quote.length >= 5 && quote.length <= 240) entries.set(ref, { file, index: Number(number) - 1, quote });
  }
  return [...entries].flatMap(([ref, entry]) => entry ? [{ ref, ...entry }] : []).slice(0, 4);
}

function sameFile(a: Stats, b: Stats): boolean {
  return b.isFile() && b.nlink === 1 && a.dev === b.dev && a.ino === b.ino &&
    a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

// Check the path and open handle both before and after reading. Only a
// stable, small, regular UTF-8 source file below the original cwd qualifies.
async function readSource(root: string, file: string, signal: AbortSignal) {
  let parent = root;
  for (const part of file.split("/").slice(0, -1)) {
    parent = path.join(parent, part);
    if (signal.aborted || !(await lstat(parent)).isDirectory()) return;
  }
  const name = path.join(root, file);
  const prior = await lstat(name);
  if (!prior.isFile() || prior.nlink !== 1 || prior.size > MAX_BYTES ||
      signal.aborted || await realpath(name) !== name) return;
  const handle = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(prior, await handle.stat()) || await realpath(name) !== name || signal.aborted) return;
    const bytes = Buffer.alloc(prior.size);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== prior.size || bytes.includes(0) || !sameFile(prior, await handle.stat()) ||
        !sameFile(prior, await lstat(name)) || await realpath(name) !== name || signal.aborted) return;
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\n");
  } finally {
    await handle.close();
  }
}

type Evidence = Pick<RunRecord, "cwd" | "workspaceKey" | "resultText">;
export type SourceCheck = { matched: string[]; mismatched: string[]; note: string };

// The scheduler uses realpathSync. On Windows that can preserve an 8.3
// directory name which fs.promises.realpath expands. Keep the recorded
// workspace boundary even when a previously ordinary path becomes a link.
const resolveWorkspace = promisify(resolveSegments);

async function compare(run: Evidence, entries: ReturnType<typeof excerpts>, signal: AbortSignal) {
  if (!path.isAbsolute(run.cwd) || !path.isAbsolute(run.workspaceKey) ||
      run.workspaceKey === path.parse(run.workspaceKey).root) return;
  const root = await realpath(run.cwd);
  let workspace = run.workspaceKey;
  if (process.platform === "win32") {
    if (await resolveWorkspace(workspace) !== workspace || signal.aborted) return;
    workspace = await realpath(workspace);
  }
  const relative = path.relative(workspace, root);
  if (relative.startsWith("..") || path.isAbsolute(relative) || signal.aborted) return;
  const files = new Map([...new Set(entries.map(e => e.file))].map(file =>
    [file, readSource(root, file, signal).catch(() => undefined)]));
  const matched: string[] = [], mismatched: string[] = [];
  for (const { file, ref, index, quote } of entries) {
    const lines = await files.get(file);
    if (lines) (lines[index]?.trim() === quote ? matched : mismatched).push(ref);
  }
  if (signal.aborted || !(matched.length || mismatched.length)) return;
  return { matched, mismatched,
    note: "Text only, trimmed at pickup. Verify key inferences, gaps and conflicts." };
}

// Optional enrichment cannot delay a receipt indefinitely. Do not cache
// across waits: the host may have edited the workspace in the meantime.
export async function checkSource(run: Evidence, signal: AbortSignal): Promise<SourceCheck | undefined> {
  const entries = excerpts(run.resultText ?? "");
  if (!entries.length || signal.aborted) return;
  const budget = AbortSignal.any([signal, AbortSignal.timeout(150)]);
  return Promise.race([
    compare(run, entries, budget).catch(() => undefined),
    new Promise<undefined>(resolve => budget.addEventListener("abort", () => resolve(undefined), { once: true }))
  ]);
}
