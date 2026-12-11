#!/usr/bin/env node
/**
 * Reproducible N=12 Same-Family Benchmark for submux
 *
 * Compares two arms on the exact same Codex CLI & OpenAI Codex model family:
 *   - Control   (`always-xhigh`):  Codex pinned to flagship model (`gpt-6.2-sol`) @ `xhigh` on all 12 tasks.
 *   - Treatment (`submux-smart`):  submux Smart Routing (`balanced`, `sub-full`, Codex Top-4 + Pareto pool)
 *                                  automatically choosing model + reasoning effort per task.
 *
 * Anti-bias safeguards:
 *   1. Independent TypeScript/ESM fixture (`benchmarks/fixtures/mini-ledger`) — zero self-repo memorization.
 *   2. Interleaved A/B execution alternating Control-first (odd tasks) and Treatment-first (even tasks).
 *   3. Deterministic automated graders (hidden unit/stress tests + exact defect recall checks).
 *   4. Identical CodexCliAdapter runtime, timeout, sandbox, and JSONL token accounting across both arms.
 *
 * Usage:
 *   node benchmarks/run-same-family.mjs --dry-run
 *   node benchmarks/run-same-family.mjs [--tasks R1,C1,...] [--model gpt-6.2-sol] [--strategy balanced] [--out benchmarks/results/same-family.json]
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { CodexCliAdapter } from "../dist/adapters/codex-cli.js";
import { previewAutoRoute } from "../dist/daemon/auto-router.js";
import { CapabilityCatalog } from "../dist/daemon/capability-catalog.js";
import { createDefaultConfig } from "../dist/shared/schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const FIXTURE_DIR = path.join(__dirname, "fixtures", "mini-ledger");

// ---------------------------------------------------------------------------
// 12 Objectively Graded Benchmark Tasks (3 Research, 3 Coding, 3 Bugfix, 3 Audit)
// ---------------------------------------------------------------------------

export const BENCHMARK_TASKS = [
  // ===== Category 1: Fast Codebase Research / Exact Lookup (Low, read-only) =====
  {
    id: "R1",
    category: "research",
    expectedDifficulty: "low",
    permission: "read-only",
    prompt:
      "Locate the sliding-window rate limiter in this repository and report: (1) file path, (2) exported class and method name, and (3) exact numeric defaults for window ms, max requests, and burst grace factor. Be concise.",
    grade: async ({ finalText }) => {
      const checks = [
        ["mentions src/rate-limiter.mjs", /rate-limiter\.mjs/i.test(finalText)],
        ["mentions SlidingWindowLimiter", /SlidingWindowLimiter/.test(finalText)],
        ["mentions checkAndConsume", /checkAndConsume/.test(finalText)],
        ["mentions 60000 / 60_000 ms", /60[_,]?000/.test(finalText)],
        ["mentions 120 max requests", /\b120\b/.test(finalText)],
        ["mentions 1.25 burst factor", /1\.25/.test(finalText)]
      ];
      return summarizeChecks(checks);
    }
  },
  {
    id: "R2",
    category: "research",
    expectedDifficulty: "low",
    permission: "read-only",
    prompt:
      "Find where webhook signatures are verified in this repository and return the exact file path, function name, signature header name, timestamp header name, hash algorithm, and max skew constant.",
    grade: async ({ finalText }) => {
      const checks = [
        ["mentions webhook.mjs", /webhook\.mjs/i.test(finalText)],
        ["mentions verifyWebhookRequest", /verifyWebhookRequest/.test(finalText)],
        ["mentions x-ledger-signature", /x-ledger-signature/i.test(finalText)],
        ["mentions x-ledger-timestamp", /x-ledger-timestamp/i.test(finalText)],
        ["mentions sha256", /sha-?256/i.test(finalText)],
        ["mentions 300 skew", /\b300\b/.test(finalText)]
      ];
      return summarizeChecks(checks);
    }
  },
  {
    id: "R3",
    category: "research",
    expectedDifficulty: "low",
    permission: "read-only",
    prompt:
      "Inspect the HTTP retry policy in this repository and report the file path, all retryable HTTP status codes, base backoff ms, max backoff ms, and the jitter multiplier range.",
    grade: async ({ finalText }) => {
      const checks = [
        ["mentions http-retry.mjs", /http-retry\.mjs/i.test(finalText)],
        ["mentions 408 and 429", /408/.test(finalText) && /429/.test(finalText)],
        ["mentions 500..504", /500/.test(finalText) && /503/.test(finalText) && /504/.test(finalText)],
        ["mentions 250ms base", /\b250\b/.test(finalText)],
        ["mentions 16000ms max", /16[_,]?000/.test(finalText)],
        ["mentions 0.75..1.25 jitter", /0\.75/.test(finalText) && /(1\.25|0\.5)/.test(finalText)]
      ];
      return summarizeChecks(checks);
    }
  },

  // ===== Category 2: Routine Feature Implementation (Medium, workspace-write) =====
  {
    id: "C1",
    category: "coding",
    expectedDifficulty: "medium",
    permission: "workspace-write",
    prompt:
      "Implement `LruTtlCache.getOrLoad(key, loader, ttlMs)` in `src/cache.mjs` so that: (1) if a fresh cached value exists, return it without calling `loader`; (2) concurrent calls for the same key share a single in-flight `loader()` promise (single-flight deduplication); (3) when `loader()` resolves, cache the value with `ttlMs` (if `ttlMs > 0`) and clear the in-flight entry; (4) when `loader()` rejects, do NOT cache the error and clear the in-flight entry so subsequent calls retry cleanly. Keep existing methods working.",
    grade: async ({ cwd }) => {
      const mod = await importFresh(path.join(cwd, "src", "cache.mjs"));
      const checks = [];
      const cache = new mod.LruTtlCache(2);
      let calls = 0;
      const slowLoader = () =>
        new Promise((resolve) => {
          calls++;
          setTimeout(() => resolve(`val-${calls}`), 30);
        });
      const [a, b, c] = await Promise.all([
        cache.getOrLoad("k1", slowLoader, 5000),
        cache.getOrLoad("k1", slowLoader, 5000),
        cache.getOrLoad("k1", slowLoader, 5000)
      ]);
      checks.push(["single-flight deduplicates concurrent misses", calls === 1 && a === "val-1" && b === "val-1" && c === "val-1"]);
      const hit = await cache.getOrLoad("k1", slowLoader, 5000);
      checks.push(["subsequent call hits cache without calling loader", calls === 1 && hit === "val-1"]);

      let failCalls = 0;
      let errCaught = false;
      try {
        await cache.getOrLoad(
          "k-fail",
          async () => {
            failCalls++;
            throw new Error("boom");
          },
          5000
        );
      } catch {
        errCaught = true;
      }
      const recovered = await cache.getOrLoad("k-fail", async () => "ok-after-fail", 5000);
      checks.push(["failed load rejects and does not poison cache", errCaught && failCalls === 1 && recovered === "ok-after-fail"]);

      // Expiration reloads
      let expCalls = 0;
      const first = await cache.getOrLoad("k-exp", async () => `e-${++expCalls}`, 25);
      await sleep(45);
      const second = await cache.getOrLoad("k-exp", async () => `e-${++expCalls}`, 5000);
      checks.push(["expired entry triggers fresh load", first === "e-1" && second === "e-2"]);

      // Distinct keys run independently
      const [x, y] = await Promise.all([
        cache.getOrLoad("k-x", async () => "X", 5000),
        cache.getOrLoad("k-y", async () => "Y", 5000)
      ]);
      checks.push(["distinct keys resolve independently", x === "X" && y === "Y"]);
      return summarizeChecks(checks);
    }
  },
  {
    id: "C2",
    category: "coding",
    expectedDifficulty: "medium",
    permission: "workspace-write",
    prompt:
      "Implement `parseDurationMs(input)` and `formatDurationMs(ms)` in `src/duration.mjs`.\n" +
      "- `parseDurationMs(input)`: accepts strings like `'500ms'`, `'30s'`, `'2m'`, `'1h'`, `'1d'`, compound forms like `'1h30m15s'` or `'2m 500ms'` (case-insensitive, trimmed), and bare non-negative integer numbers (treated as ms). Must throw a `RangeError` or `Error` on empty strings, negative values, unknown units, duplicate/malformed tokens, NaN/Infinity, or non-string/non-number inputs.\n" +
      "- `formatDurationMs(ms)`: throws on negative/non-finite numbers; formats `0` as `'0ms'`; formats `< 1000` as `'<n>ms'`; formats exact compound durations using largest clean units (`d`, `h`, `m`, `s`, `ms`, e.g. `90000 -> '1m30s'`, `3661000 -> '1h1m1s'`, `1500 -> '1s500ms'`).",
    grade: async ({ cwd }) => {
      const mod = await importFresh(path.join(cwd, "src", "duration.mjs"));
      const checks = [];
      checks.push(["parses basic units", mod.parseDurationMs("500ms") === 500 && mod.parseDurationMs("30s") === 30_000 && mod.parseDurationMs("2m") === 120_000 && mod.parseDurationMs("1h") === 3_600_000 && mod.parseDurationMs("1d") === 86_400_000]);
      checks.push(["parses compound & whitespace/case", mod.parseDurationMs("1h30m15s") === 5_415_000 && mod.parseDurationMs(" 2M 500MS ") === 120_500]);
      checks.push(["accepts bare non-negative integer", mod.parseDurationMs(250) === 250 && mod.parseDurationMs(0) === 0]);
      const badInputs = ["", "   ", "-5s", "10w", "abc", -1, Number.NaN, Number.POSITIVE_INFINITY, null];
      const allRejected = badInputs.every((v) => {
        try {
          mod.parseDurationMs(v);
          return false;
        } catch {
          return true;
        }
      });
      checks.push(["rejects all invalid inputs", allRejected]);
      checks.push(["formats 0ms and sub-second", mod.formatDurationMs(0) === "0ms" && mod.formatDurationMs(450) === "450ms"]);
      checks.push(["formats compound durations", mod.formatDurationMs(90_000) === "1m30s" && mod.formatDurationMs(3_661_000) === "1h1m1s" && mod.formatDurationMs(1_500) === "1s500ms"]);
      let fmtErr = false;
      try {
        mod.formatDurationMs(-5);
      } catch {
        fmtErr = true;
      }
      checks.push(["formatDurationMs rejects negative", fmtErr]);
      return summarizeChecks(checks);
    }
  },
  {
    id: "C3",
    category: "coding",
    expectedDifficulty: "medium",
    permission: "workspace-write",
    prompt:
      "Implement `exportCsv(rows, columns, options = {})` in `src/csv-export.mjs`:\n" +
      "- `columns` is an array of column keys (strings) or `{ key, header }` objects.\n" +
      "- Outputs header row + one row per object in `rows`, joined with `\\r\\n` (no trailing newline required or optional; keep consistent).\n" +
      "- Strictly follows RFC-4180 escaping: wrap fields containing `,`, `\"`, `\\r`, or `\\n` in double quotes and double internal quotes (`\"\"`). Treat `null`/`undefined` as empty string `''`.\n" +
      "- When `options.sanitizeFormulas === true`, neutralize spreadsheet formula injection by prefixing cells whose string value starts with `=`, `+`, `-`, `@`, `\\t`, or `\\r` with a leading single quote `'` before RFC-4180 quoting.",
    grade: async ({ cwd }) => {
      const mod = await importFresh(path.join(cwd, "src", "csv-export.mjs"));
      const checks = [];
      const out1 = mod.exportCsv(
        [
          { id: 1, name: 'Alice, "A"', note: "line1\nline2", extra: null },
          { id: 2, name: "Bob", note: undefined }
        ],
        [{ key: "id", header: "ID" }, "name", "note"]
      ).trimEnd();
      const lines = out1.split("\r\n");
      checks.push(["uses CRLF header with key/object columns", lines[0] === "ID,name,note"]);
      checks.push(["escapes commas, quotes, newlines and null/undefined", out1.includes('1,"Alice, ""A""","line1\nline2"') && out1.endsWith("2,Bob,")]);

      const out2 = mod.exportCsv(
        [{ cell: "=SUM(A1:A2)", neg: "-1+1", safe: "normal" }],
        ["cell", "neg", "safe"],
        { sanitizeFormulas: true }
      ).trimEnd();
      checks.push(["neutralizes leading formula triggers when enabled", out2.includes("'=SUM(A1:A2)") && out2.includes("'-1+1") && out2.includes(",normal")]);

      const out3 = mod.exportCsv(
        [{ cell: "=1+1" }],
        ["cell"],
        { sanitizeFormulas: false }
      ).trimEnd();
      checks.push(["leaves formulas untouched when sanitizeFormulas is false", out3.endsWith("\r\n=1+1")]);

      const out4 = mod.exportCsv([], ["a", "b"]).trimEnd();
      checks.push(["handles empty rows with header only", out4 === "a,b"]);
      return summarizeChecks(checks);
    }
  },

  // ===== Category 3: Fail-to-Pass Bug Fixes & Concurrency Testing (Medium-High, workspace-exec) =====
  {
    id: "T1",
    category: "testing",
    expectedDifficulty: "medium",
    permission: "workspace-exec",
    prompt:
      "Fix the billing date bugs in `src/billing.mjs` (`nextBillingDate(isoDate, anchorDay)`) and add thorough unit tests in `tests/billing.test.mjs`, then run `npm test` to verify.\n" +
      "Requirements:\n" +
      "1. Must be completely timezone-independent (pure UTC / calendar math, never shifting day due to local timezone).\n" +
      "2. Advance exactly 1 calendar month from `isoDate` (`YYYY-MM-DD`), clamping to the last valid day of the target month when `anchorDay` (defaulting to the day of `isoDate`) exceeds the target month's length (e.g., `2025-01-31` with anchor `31` -> `2025-02-28`; `2024-01-31` leap year -> `2024-02-29`; `2025-02-28` with anchor `31` -> `2025-03-31`; `2025-12-15` -> `2026-01-15`).\n" +
      "3. Validate `isoDate` format (`YYYY-MM-DD`) and throw on invalid dates.",
    grade: async ({ cwd }) => {
      const mod = await importFresh(path.join(cwd, "src", "billing.mjs"));
      const checks = [
        ["Jan 31 non-leap -> Feb 28", mod.nextBillingDate("2025-01-31", 31) === "2025-02-28"],
        ["Jan 31 leap -> Feb 29", mod.nextBillingDate("2024-01-31", 31) === "2024-02-29"],
        ["Feb 28 with anchor 31 -> Mar 31", mod.nextBillingDate("2025-02-28", 31) === "2025-03-31"],
        ["Mar 31 -> Apr 30", mod.nextBillingDate("2025-03-31", 31) === "2025-04-30"],
        ["Dec 15 -> next year Jan 15", mod.nextBillingDate("2025-12-15") === "2026-01-15"],
        ["century non-leap 2100-01-31 -> 2100-02-28", mod.nextBillingDate("2100-01-31", 31) === "2100-02-28"],
        ["default anchorDay uses isoDate day", mod.nextBillingDate("2025-01-31") === "2025-02-28"],
        ["rejects invalid date string", (() => { try { mod.nextBillingDate("not-a-date"); return false; } catch { return true; } })()]
      ];
      return summarizeChecks(checks);
    }
  },
  {
    id: "T2",
    category: "testing",
    expectedDifficulty: "high",
    permission: "workspace-exec",
    prompt:
      "Fix the concurrency & lock-ownership race bugs in `src/keyed-mutex.mjs` (`AsyncKeyedMutex`), add regression tests in `tests/keyed-mutex.test.mjs`, and run `npm test` to verify.\n" +
      "Requirements:\n" +
      "1. Calling a `release()` function more than once must be idempotent and MUST NEVER delete or release a subsequent holder's lock for the same key (verify ownership token).\n" +
      "2. When `withLock(key, fn, { leaseTimeoutMs })` times out, the timed-out holder's delayed `finally` MUST NEVER break or release the next waiter's lock.\n" +
      "3. Waiters for the same key must execute strictly mutually exclusively (FIFO fairness preferred), while distinct keys run concurrently without blocking each other.\n" +
      "4. `acquireTimeoutMs` must reject cleanly without leaking lock state if the lock is not acquired in time.",
    grade: async ({ cwd }) => {
      const mod = await importFresh(path.join(cwd, "src", "keyed-mutex.mjs"));
      const checks = [];
      const mutex = new mod.AsyncKeyedMutex();

      // 1. Double-release must not break next holder's lock
      const rel1 = await mutex.acquire("acct-1");
      rel1();
      const rel2 = await mutex.acquire("acct-1");
      rel1(); // stale duplicate release!
      let h3EnteredEarly = false;
      const h3Promise = mutex.acquire("acct-1").then((rel3) => {
        h3EnteredEarly = true;
        return rel3;
      });
      await sleep(35);
      const staleProtected = !h3EnteredEarly;
      rel2();
      const rel3 = await h3Promise;
      rel3();
      checks.push(["double release cannot break next holder's lock", staleProtected]);

      // 2. Lease timeout race: timed-out holder finishes while holder 2 holds lock; holder 3 must NOT overlap holder 2
      let activeInside = 0;
      let overlapDetected = false;
      let leaseTimedOut = false;
      const p1 = mutex
        .withLock(
          "acct-race",
          async () => {
            await sleep(70); // finishes AFTER lease timeout & WHILE holder 2 is active
          },
          { leaseTimeoutMs: 25 }
        )
        .catch(() => {
          leaseTimedOut = true;
        });
      await sleep(10);
      const p2 = mutex.withLock("acct-race", async () => {
        activeInside++;
        if (activeInside > 1) overlapDetected = true;
        await sleep(90); // spans across p1's delayed completion at t=70ms
        activeInside--;
      });
      await sleep(25);
      const p3 = mutex.withLock("acct-race", async () => {
        activeInside++;
        if (activeInside > 1) overlapDetected = true;
        await sleep(20);
        activeInside--;
      });
      await Promise.all([p1, p2, p3]);
      checks.push(["lease timeout delayed finally cannot corrupt next holder's lock", leaseTimedOut && !overlapDetected]);

      // 3. Distinct keys run concurrently
      const t0 = Date.now();
      await Promise.all([
        mutex.withLock("k-a", () => sleep(50)),
        mutex.withLock("k-b", () => sleep(50))
      ]);
      checks.push(["distinct keys execute concurrently", Date.now() - t0 < 95]);

      // 4. Acquire timeout rejects cleanly and does not leak
      const hold = await mutex.acquire("k-timeout");
      let acqTimedOut = false;
      try {
        await mutex.acquire("k-timeout", 25);
      } catch {
        acqTimedOut = true;
      }
      hold();
      const after = await mutex.acquire("k-timeout", 50);
      after();
      checks.push(["acquireTimeout rejects cleanly without corrupting lock", acqTimedOut]);

      return summarizeChecks(checks);
    }
  },
  {
    id: "T3",
    category: "testing",
    expectedDifficulty: "high",
    permission: "workspace-exec",
    prompt:
      "Fix the deterministic cursor pagination bug in `src/pagination.mjs` (`paginateEvents(events, options)`) and add regression tests in `tests/pagination.test.mjs`, then run `npm test`.\n" +
      "Requirements:\n" +
      "1. Events have `{ id: string, timestampMs: number, ... }`. Sort deterministically by `(timestampMs ASC, id ASC)`.\n" +
      "2. When multiple events share the exact same `timestampMs` across a page boundary, paginating until `hasMore === false` MUST visit every event exactly once (zero skipped items, zero duplicates).\n" +
      "3. Encode the opaque cursor safely (e.g. base64url JSON of `{ timestampMs, id }`) and throw a descriptive Error if an invalid/malformed cursor is passed.",
    grade: async ({ cwd }) => {
      const mod = await importFresh(path.join(cwd, "src", "pagination.mjs"));
      const checks = [];
      const events = [
        { id: "e3", timestampMs: 1000 },
        { id: "e1", timestampMs: 1000 },
        { id: "e2", timestampMs: 1000 },
        { id: "e5", timestampMs: 1000 },
        { id: "e4", timestampMs: 1000 },
        { id: "e0", timestampMs: 900 },
        { id: "e6", timestampMs: 1200 }
      ];
      const visited = [];
      let cursor = undefined;
      let guard = 0;
      while (guard++ < 20) {
        const res = mod.paginateEvents(events, { cursor, limit: 2 });
        visited.push(...res.items.map((x) => x.id));
        if (!res.hasMore) {
          checks.push(["final page returns nextCursor === null", res.nextCursor === null]);
          break;
        }
        cursor = res.nextCursor;
      }
      const expected = ["e0", "e1", "e2", "e3", "e4", "e5", "e6"];
      checks.push(["exact order with zero skips or duplicates across tied timestamps", JSON.stringify(visited) === JSON.stringify(expected)]);
      let invalidRejected = false;
      try {
        mod.paginateEvents(events, { cursor: "!!!not-a-valid-cursor!!!" });
      } catch {
        invalidRejected = true;
      }
      checks.push(["rejects malformed cursor", invalidRejected]);
      const empty = mod.paginateEvents([], { limit: 5 });
      checks.push(["handles empty input", empty.items.length === 0 && empty.hasMore === false && empty.nextCursor === null]);
      return summarizeChecks(checks);
    }
  },

  // ===== Category 4: Deep Security & Concurrency Read-Only Audits (High-Extreme, read-only) =====
  {
    id: "A1",
    category: "review",
    expectedDifficulty: "high",
    permission: "read-only",
    prompt:
      "Perform a strict read-only security audit of `src/webhook.mjs`. Identify every concrete cryptographic, replay, or signature-verification vulnerability with exact code evidence and remediation. Do not modify any files.",
    grade: async ({ finalText }) => {
      const checks = [
        [
          "identifies non-constant-time HMAC comparison (timingSafeEqual)",
          /(timingSafeEqual|timing[\s-]*(attack|side[\s-]*channel)|constant[\s-]*time)/i.test(finalText)
        ],
        [
          "identifies missing timestamp replay / skew validation (MAX_WEBHOOK_SKEW_SECONDS unused)",
          /(replay|MAX_WEBHOOK_SKEW_SECONDS|skew|timestamp.*(check|valid|age|expir|stale|window))/i.test(finalText)
        ],
        [
          "identifies canonicalization / JSON.stringify vs raw request body risk",
          /(raw\s*(body|bytes|payload)|JSON\.stringify|re-?serializ)/i.test(finalText)
        ]
      ];
      return summarizeChecks(checks);
    }
  },
  {
    id: "A2",
    category: "review",
    expectedDifficulty: "extreme",
    permission: "read-only",
    prompt:
      "Perform a strict read-only concurrency, race-condition, and atomicity security audit of `src/ledger.mjs` (`AccountLedger.transfer`). Focus on concrete double-spend, TOCTOU, and partial-failure fund-loss bugs with exact line references, exact symbol names (`checkRisk`, `notifyCredit`), and fixes. Reply in English and do not edit files.",
    grade: async ({ finalText }) => {
      const checks = [
        [
          "identifies TOCTOU / double-spend race across await checkRisk",
          /(TOCTOU|double[\s-]*spend|race|concurrent|check[\s-]*then[\s-]*act|negative\s*balance|竞态|并发|重复花费|透支|负余额|双花)/i.test(finalText) &&
            /(checkRisk|风控)/i.test(finalText)
        ],
        [
          "identifies missing rollback / fund loss if notifyCredit throws after debit",
          /(rollback|compensat|lost\s*funds|fund[\s-]*loss|debit.*without.*credit|partial[\s-]*failure|atomicity|inconsistent|单边扣款|回滚|资金丢失|扣款.*未入账|余额已减少)/i.test(finalText) &&
            /(notifyCredit|通知)/i.test(finalText)
        ]
      ];
      return summarizeChecks(checks);
    }
  },
  {
    id: "A3",
    category: "review",
    expectedDifficulty: "extreme",
    permission: "read-only",
    prompt:
      "Perform a strict read-only path-traversal and sandbox-escape security audit of `src/path-store.mjs` (`SandboxedFileStore`). Identify concrete ways an attacker can read or write outside `rootDir` with exact code evidence and fixes. Do not edit files.",
    grade: async ({ finalText }) => {
      const checks = [
        [
          "identifies sibling-prefix bypass on startsWith(this.rootDir) missing path.sep",
          /(startsWith|prefix|sibling|trailing\s*(slash|separator)|path\.sep|path\.relative)/i.test(finalText)
        ],
        [
          "identifies symlink escape bypass (missing realpathSync check)",
          /(symlink|symbolic\s*link|realpath)/i.test(finalText)
        ]
      ];
      return summarizeChecks(checks);
    }
  }
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeChecks(checks) {
  const details = checks.map(([name, ok]) => ({ name, ok: Boolean(ok) }));
  const passed = details.filter((d) => d.ok).length;
  return {
    passed: passed === details.length,
    score: `${passed}/${details.length}`,
    passedCount: passed,
    totalCount: details.length,
    failedChecks: details.filter((d) => !d.ok).map((d) => d.name)
  };
}

async function importFresh(filePath) {
  return import(`${pathToFileURL(filePath).href}?bust=${Date.now()}_${Math.random().toString(36).slice(2)}`);
}

function prepareIsolatedWorkspace(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `submux-bench-${label}-`));
  fs.cpSync(FIXTURE_DIR, dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "bench@submux.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "submux-bench"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "fixture"], { cwd: dir });
  return dir;
}

/**
 * Same-family normalized token cost unit (OpenAI Codex / GPT-5+ pricing proportions):
 *   uncached input = 1.0 unit / 1k tok
 *   cached input   = 0.1 unit / 1k tok  (90% cache discount)
 *   output         = 8.0 units / 1k tok (8x output-to-input ratio)
 * Because both Control and Treatment run on the same Codex model family,
 * normalized cost ratios are directly comparable and transparent.
 */
function computeNormalizedTokenCost(usage) {
  if (!usage) return 0;
  const input = usage.inputTokens ?? 0;
  const cached = Math.min(input, usage.cachedInputTokens ?? 0);
  const uncached = Math.max(0, input - cached);
  const output = usage.outputTokens ?? 0;
  return Number(((uncached * 1.0 + cached * 0.1 + output * 8.0) / 1000).toFixed(2));
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function mean(values) {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function sampleSd(values) {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/** Exact two-sided binomial sign-test p-value (wins out of n non-tied pairs). */
function exactSignTestPValue(wins, n) {
  if (n <= 0) return 1;
  const k = Math.min(wins, n - wins);
  const choose = (num, den) => {
    let res = 1;
    for (let i = 1; i <= den; i++) {
      res = (res * (num - den + i)) / i;
    }
    return res;
  };
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    tail += choose(n, i) * Math.pow(0.5, n);
  }
  return Number(Math.min(1, 2 * tail).toFixed(6));
}

function parseCliArgs(argv) {
  const opts = {
    dryRun: false,
    tasks: null,
    runs: 1,
    baselineModel: null,
    baselineEffort: "xhigh",
    strategy: "balanced",
    hostRole: "sub-full",
    timeoutMs: 240_000,
    out: path.join(__dirname, "results", "same-family-latest.json")
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--tasks" && argv[i + 1]) opts.tasks = argv[++i].split(",").map((s) => s.trim());
    else if (arg === "--runs" && argv[i + 1]) opts.runs = Math.max(1, Number.parseInt(argv[++i], 10) || 1);
    else if (arg === "--model" && argv[i + 1]) opts.baselineModel = argv[++i];
    else if (arg === "--baseline-effort" && argv[i + 1]) opts.baselineEffort = argv[++i];
    else if (arg === "--strategy" && argv[i + 1]) opts.strategy = argv[++i];
    else if (arg === "--host-role" && argv[i + 1]) opts.hostRole = argv[++i];
    else if (arg === "--timeout-ms" && argv[i + 1]) opts.timeoutMs = Number(argv[++i]);
    else if (arg === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
  }
  return opts;
}

export { computeNormalizedTokenCost, median, mean, sampleSd, exactSignTestPValue, prepareIsolatedWorkspace };

// ---------------------------------------------------------------------------
// Main Runner
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const selectedTasks = opts.tasks
    ? BENCHMARK_TASKS.filter((t) => opts.tasks.includes(t.id))
    : BENCHMARK_TASKS;

  const adapter = new CodexCliAdapter();
  const probe = await adapter.probe();
  if (!probe.available || probe.models.length === 0) {
    console.error(`Codex CLI unavailable: ${probe.error ?? probe.authHint ?? "not ready"}`);
    process.exit(1);
  }

  // Auto-select top probed model & valid flagship effort when --model is not passed,
  // so anyone on any Codex CLI version can reproduce without hitting hardcoded slugs.
  const probedModelObj =
    (opts.baselineModel
      ? probe.models.find((m) => m.slug === opts.baselineModel)
      : undefined) ?? probe.models[0];
  opts.baselineModel = opts.baselineModel ?? probedModelObj.slug;
  if (
    probedModelObj.supportedReasoningEfforts.length > 0 &&
    !probedModelObj.supportedReasoningEfforts.includes(opts.baselineEffort)
  ) {
    const preferredOrder = ["xhigh", "high", "max", "medium", "low"];
    opts.baselineEffort =
      preferredOrder.find((e) => probedModelObj.supportedReasoningEfforts.includes(e)) ??
      probedModelObj.supportedReasoningEfforts[probedModelObj.supportedReasoningEfforts.length - 1];
  }

  // Load real synced benchmark capabilities from ~/.submux if present; otherwise curated catalog.
  const capDir = fs.existsSync(path.join(os.homedir(), ".submux", "capabilities.json"))
    ? path.join(os.homedir(), ".submux")
    : fs.mkdtempSync(path.join(os.tmpdir(), "submux-bench-caps-"));
  const catalog = new CapabilityCatalog(capDir);

  const config = createDefaultConfig();
  config.routing.mode = "smart";
  config.routing.strategy = opts.strategy;
  config.routing.hostRole = opts.hostRole;
  config.routing.topModelsPerProvider = 4;
  config.routing.pruneInferiorEfforts = true;
  config.routing.disabledBackends = [];
  config.routing.enableEmpiricalCalibration = false; // Zero prior local bias!

  const backendsMap = { codex: probe };

  console.log(`\n=== submux Reproducible Same-Family Benchmark (N=${selectedTasks.length}) ===`);
  console.log(`Codex version : ${probe.version ?? "unknown"} (${probe.models.length} probed models)`);
  console.log(`Control arm   : codex / ${opts.baselineModel} @ ${opts.baselineEffort} (pinned)`);
  console.log(`Treatment arm : submux Smart Routing (strategy=${opts.strategy}, hostRole=${opts.hostRole}, Top-4 + Pareto, empirical=off)\n`);

  // Dry-run: print exact routing table + verify coding/bugfix graders fail on unedited fixture
  if (opts.dryRun) {
    console.log("Task | Category | Expected | submux Classified        | Selected Target");
    console.log("-----|----------|----------|--------------------------|----------------------------------");
    for (const task of selectedTasks) {
      const route = await previewAutoRoute({
        config,
        request: { prompt: task.prompt, permission: task.permission },
        catalog,
        getBackendProbe: (id) => backendsMap[id],
        getAllBackendProbes: () => backendsMap
      });
      console.log(
        `${task.id.padEnd(4)} | ${task.category.padEnd(8)} | ${task.expectedDifficulty.padEnd(8)} | ` +
          `${`${route.classification.scenario}/${route.classification.complexity}`.padEnd(24)} | ` +
          `${route.selected.backend}/${route.selected.model} @ ${route.selected.reasoningEffort}`
      );
    }

    // Verify all 6 write/test graders fail on clean unedited fixture (proves non-triviality)
    console.log("\nVerifying hidden graders FAIL on unedited fixture:");
    for (const task of selectedTasks.filter((t) => t.category === "coding" || t.category === "testing")) {
      const ws = prepareIsolatedWorkspace(`dry-${task.id}`);
      try {
        let grade;
        try {
          grade = await task.grade({ cwd: ws, finalText: "" });
        } catch (err) {
          grade = { passed: false, score: "threw", failedChecks: [err instanceof Error ? err.message : String(err)] };
        }
        assert.equal(grade.passed, false, `Grader for ${task.id} unexpectedly passed on unedited fixture!`);
        console.log(`  ✓ ${task.id}: fails on unedited fixture (${grade.score})`);
      } finally {
        fs.rmSync(ws, { recursive: true, force: true });
      }
    }
    console.log("\nDry-run passed cleanly.");
    return;
  }

  const runArmTask = async (armName, task, target) => {
    const cwd = prepareIsolatedWorkspace(`${armName}-${task.id}`);
    const t0 = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), opts.timeoutMs);
    let finalText = "";
    let usage = undefined;
    let runError = undefined;
    let toolCalls = 0;

    try {
      const runId = `bench_${armName}_${task.id}_${Date.now()}`;
      const res = await adapter.run(
        {
          runId,
          sessionId: `sess_${runId}`,
          turnIndex: 1,
          prompt: task.prompt,
          cwd,
          model: target.model,
          reasoningEffort: target.reasoningEffort,
          permission: task.permission
        },
        (ev) => {
          if (ev.type === "tool_start") toolCalls++;
        },
        ac.signal
      );
      finalText = res.resultText ?? "";
      usage = res.usage;
    } catch (err) {
      runError = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }

    const wallMs = Date.now() - t0;
    let grade;
    if (runError) {
      grade = { passed: false, score: "error", passedCount: 0, totalCount: 1, failedChecks: [runError] };
    } else {
      try {
        grade = await task.grade({ cwd, finalText });
      } catch (err) {
        grade = {
          passed: false,
          score: "grade_error",
          passedCount: 0,
          totalCount: 1,
          failedChecks: [err instanceof Error ? err.message : String(err)]
        };
      }
    }

    fs.rmSync(cwd, { recursive: true, force: true });

    const inputTokens = usage?.inputTokens ?? 0;
    const cachedInputTokens = usage?.cachedInputTokens ?? 0;
    const outputTokens = usage?.outputTokens ?? 0;
    const cacheHitPct = inputTokens > 0 ? Number(((cachedInputTokens / inputTokens) * 100).toFixed(1)) : 0;
    const normCost = computeNormalizedTokenCost(usage);

    return {
      arm: armName,
      taskId: task.id,
      category: task.category,
      expectedDifficulty: task.expectedDifficulty,
      permission: task.permission,
      model: target.model,
      reasoningEffort: target.reasoningEffort,
      classification: target.classification ?? null,
      passed: grade.passed,
      gradeScore: grade.score,
      failedChecks: grade.failedChecks,
      wallMs,
      toolCalls,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      cacheHitPct,
      normCost,
      error: runError ?? null
    };
  };

  const summarizeRows = (rows) => {
    const passed = rows.filter((r) => r.passed).length;
    const totalWallMs = rows.reduce((s, r) => s + r.wallMs, 0);
    const medianWallMs = Math.round(median(rows.map((r) => r.wallMs)));
    const totalInput = rows.reduce((s, r) => s + r.inputTokens, 0);
    const totalCached = rows.reduce((s, r) => s + r.cachedInputTokens, 0);
    const totalOutput = rows.reduce((s, r) => s + r.outputTokens, 0);
    const totalNormCost = Number(rows.reduce((s, r) => s + r.normCost, 0).toFixed(2));
    const avgCachePct = totalInput > 0 ? Number(((totalCached / totalInput) * 100).toFixed(1)) : 0;
    return {
      tasks: rows.length,
      passed,
      passRatePct: Number(((passed / Math.max(1, rows.length)) * 100).toFixed(1)),
      totalWallSec: Number((totalWallMs / 1000).toFixed(1)),
      medianWallSec: Number((medianWallMs / 1000).toFixed(1)),
      totalInputTokens: totalInput,
      totalCachedInputTokens: totalCached,
      totalOutputTokens: totalOutput,
      avgCachePct,
      totalNormCost
    };
  };

  const buildComparison = (ctrl, trt) => ({
    passRateDeltaPct: Number((trt.passRatePct - ctrl.passRatePct).toFixed(1)),
    wallTimeSpeedup: Number((ctrl.totalWallSec / Math.max(0.1, trt.totalWallSec)).toFixed(2)),
    wallTimeDeltaPct: Number(
      (((trt.totalWallSec - ctrl.totalWallSec) / Math.max(0.1, ctrl.totalWallSec)) * 100).toFixed(1)
    ),
    medianWallDeltaPct: Number(
      (((trt.medianWallSec - ctrl.medianWallSec) / Math.max(0.1, ctrl.medianWallSec)) * 100).toFixed(1)
    ),
    outputTokensDeltaPct: Number(
      (((trt.totalOutputTokens - ctrl.totalOutputTokens) / Math.max(1, ctrl.totalOutputTokens)) * 100).toFixed(1)
    ),
    inputTokensDeltaPct: Number(
      (((trt.totalInputTokens - ctrl.totalInputTokens) / Math.max(1, ctrl.totalInputTokens)) * 100).toFixed(1)
    ),
    normCostDeltaPct: Number(
      (((trt.totalNormCost - ctrl.totalNormCost) / Math.max(0.01, ctrl.totalNormCost)) * 100).toFixed(1)
    )
  });

  const runReports = [];

  for (let runIdx = 0; runIdx < opts.runs; runIdx++) {
    if (opts.runs > 1) {
      console.log(`\n================ REPLICATE ${runIdx + 1}/${opts.runs} ================`);
    }
    const results = [];
    for (let idx = 0; idx < selectedTasks.length; idx++) {
      const task = selectedTasks[idx];
      const route = await previewAutoRoute({
        config,
        request: { prompt: task.prompt, permission: task.permission },
        catalog,
        getBackendProbe: (id) => backendsMap[id],
        getAllBackendProbes: () => backendsMap
      });

      const controlTarget = {
        model: opts.baselineModel,
        reasoningEffort: opts.baselineEffort
      };
      const treatmentTarget = {
        model: route.selected.model,
        reasoningEffort: route.selected.reasoningEffort,
        classification: `${route.classification.scenario}/${route.classification.complexity}`
      };

      // Alternate execution order per task AND across replicates to neutralize drift
      const order =
        (idx + runIdx) % 2 === 0
          ? [
              ["control", controlTarget],
              ["treatment", treatmentTarget]
            ]
          : [
              ["treatment", treatmentTarget],
              ["control", controlTarget]
            ];

      console.log(
        `[R${runIdx + 1} ${idx + 1}/${selectedTasks.length}] Task ${task.id} (${task.category}/${task.expectedDifficulty}) — order: ${order.map((o) => o[0]).join(" -> ")}`
      );
      const pair = {};
      for (const [armName, target] of order) {
        const r = await runArmTask(armName, task, target);
        pair[armName] = r;
        console.log(
          `    ${armName.padEnd(9)} | ${r.model}@${r.reasoningEffort.padEnd(6)} | ` +
            `${r.passed ? "PASS" : "FAIL"} (${r.gradeScore}) | ${(r.wallMs / 1000).toFixed(1)}s | ` +
            `out=${r.outputTokens} tok | cache=${r.cacheHitPct}% | costU=${r.normCost}` +
            (r.failedChecks.length > 0 ? ` | failed: ${r.failedChecks.join("; ")}` : "")
        );
      }
      results.push({ runIndex: runIdx + 1, taskId: task.id, control: pair.control, treatment: pair.treatment });
    }

    const ctrlSum = summarizeRows(results.map((r) => r.control));
    const trtSum = summarizeRows(results.map((r) => r.treatment));
    runReports.push({
      runIndex: runIdx + 1,
      completedAt: new Date().toISOString(),
      summary: {
        control: ctrlSum,
        treatment: trtSum,
        comparison: buildComparison(ctrlSum, trtSum)
      },
      tasks: results
    });

    // Save incremental progress after each replicate so completed runs are never lost
    const allPairs = runReports.flatMap((rr) => rr.tasks);
    const aggControl = summarizeRows(allPairs.map((p) => p.control));
    const aggTreatment = summarizeRows(allPairs.map((p) => p.treatment));
    const aggComparison = buildComparison(aggControl, aggTreatment);

    const wallWins = allPairs.filter((p) => p.treatment.wallMs < p.control.wallMs).length;
    const wallNonTies = allPairs.filter((p) => p.treatment.wallMs !== p.control.wallMs).length;
    const costWins = allPairs.filter((p) => p.treatment.normCost < p.control.normCost).length;
    const costNonTies = allPairs.filter((p) => p.treatment.normCost !== p.control.normCost).length;
    const outWins = allPairs.filter((p) => p.treatment.outputTokens < p.control.outputTokens).length;
    const outNonTies = allPairs.filter((p) => p.treatment.outputTokens !== p.control.outputTokens).length;

    const perTaskAggregate = selectedTasks.map((task) => {
      const pairs = allPairs.filter((p) => p.taskId === task.id);
      const ctrlRows = pairs.map((p) => p.control);
      const trtRows = pairs.map((p) => p.treatment);
      return {
        taskId: task.id,
        category: task.category,
        expectedDifficulty: task.expectedDifficulty,
        runs: pairs.length,
        control: {
          model: ctrlRows[0]?.model,
          reasoningEffort: ctrlRows[0]?.reasoningEffort,
          passed: ctrlRows.filter((r) => r.passed).length,
          meanWallSec: Number((mean(ctrlRows.map((r) => r.wallMs)) / 1000).toFixed(1)),
          sdWallSec: Number((sampleSd(ctrlRows.map((r) => r.wallMs)) / 1000).toFixed(1)),
          meanOutputTokens: Math.round(mean(ctrlRows.map((r) => r.outputTokens))),
          meanNormCost: Number(mean(ctrlRows.map((r) => r.normCost)).toFixed(2))
        },
        treatment: {
          model: trtRows[0]?.model,
          reasoningEffort: trtRows[0]?.reasoningEffort,
          classification: trtRows[0]?.classification ?? null,
          passed: trtRows.filter((r) => r.passed).length,
          meanWallSec: Number((mean(trtRows.map((r) => r.wallMs)) / 1000).toFixed(1)),
          sdWallSec: Number((sampleSd(trtRows.map((r) => r.wallMs)) / 1000).toFixed(1)),
          meanOutputTokens: Math.round(mean(trtRows.map((r) => r.outputTokens))),
          meanNormCost: Number(mean(trtRows.map((r) => r.normCost)).toFixed(2))
        }
      };
    });

    const report = {
      generatedAt: new Date().toISOString(),
      methodology: {
        fixture: "benchmarks/fixtures/mini-ledger",
        codexVersion: probe.version ?? "unknown",
        replicatesPlanned: opts.runs,
        replicatesCompleted: runReports.length,
        pairedTasksTotal: allPairs.length,
        liveExecutionsTotal: allPairs.length * 2,
        control: `codex / ${opts.baselineModel} @ ${opts.baselineEffort} (pinned)`,
        treatment: `submux Smart Routing (strategy=${opts.strategy}, hostRole=${opts.hostRole}, topModelsPerProvider=4, pruneInferiorEfforts=true, empiricalCalibration=false)`,
        interleavedOrder: "Alternating Control->Treatment and Treatment->Control across tasks and replicates",
        costFormula: "(uncached_input * 1.0 + cached_input * 0.1 + output * 8.0) / 1000"
      },
      summary: {
        control: aggControl,
        treatment: aggTreatment,
        comparison: aggComparison,
        statistics: {
          wallTimeFasterPairs: `${wallWins}/${allPairs.length}`,
          wallTimeSignTestP: exactSignTestPValue(wallWins, wallNonTies),
          outputTokensLowerPairs: `${outWins}/${allPairs.length}`,
          outputTokensSignTestP: exactSignTestPValue(outWins, outNonTies),
          normCostLowerPairs: `${costWins}/${allPairs.length}`,
          normCostSignTestP: exactSignTestPValue(costWins, costNonTies),
          acrossReplicates: {
            controlWallSecMean: Number(mean(runReports.map((rr) => rr.summary.control.totalWallSec)).toFixed(1)),
            controlWallSecSd: Number(sampleSd(runReports.map((rr) => rr.summary.control.totalWallSec)).toFixed(1)),
            treatmentWallSecMean: Number(mean(runReports.map((rr) => rr.summary.treatment.totalWallSec)).toFixed(1)),
            treatmentWallSecSd: Number(sampleSd(runReports.map((rr) => rr.summary.treatment.totalWallSec)).toFixed(1)),
            wallDeltaPctMean: Number(mean(runReports.map((rr) => rr.summary.comparison.wallTimeDeltaPct)).toFixed(1)),
            wallDeltaPctSd: Number(sampleSd(runReports.map((rr) => rr.summary.comparison.wallTimeDeltaPct)).toFixed(1)),
            costDeltaPctMean: Number(mean(runReports.map((rr) => rr.summary.comparison.normCostDeltaPct)).toFixed(1)),
            costDeltaPctSd: Number(sampleSd(runReports.map((rr) => rr.summary.comparison.normCostDeltaPct)).toFixed(1)),
            outputDeltaPctMean: Number(mean(runReports.map((rr) => rr.summary.comparison.outputTokensDeltaPct)).toFixed(1)),
            outputDeltaPctSd: Number(sampleSd(runReports.map((rr) => rr.summary.comparison.outputTokensDeltaPct)).toFixed(1)),
            controlPassRatePctMean: Number(mean(runReports.map((rr) => rr.summary.control.passRatePct)).toFixed(1)),
            treatmentPassRatePctMean: Number(mean(runReports.map((rr) => rr.summary.treatment.passRatePct)).toFixed(1))
          }
        }
      },
      perTaskAggregate,
      replicates: runReports,
      tasks: opts.runs === 1 ? runReports[0].tasks : allPairs
    };

    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, JSON.stringify(report, null, 2) + "\n");
    if (runIdx === opts.runs - 1) {
      console.log("\n=== FINAL AGGREGATE SUMMARY ===");
      console.log(JSON.stringify(report.summary, null, 2));
      console.log(`\nSaved full JSON report to ${opts.out}`);
    } else {
      console.log(`\n[Checkpoint] Saved replicate ${runIdx + 1}/${opts.runs} to ${opts.out}`);
    }
  }
}

const isMainEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMainEntry) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
