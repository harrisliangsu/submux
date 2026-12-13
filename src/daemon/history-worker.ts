import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import type { DatabaseSync } from "node:sqlite";
import { TelemetryRecordSchema } from "../shared/schema.js";
import type { HistoryHealth } from "../shared/types.js";

// Single writer, running outside the daemon event loop. The journal is authoritative.
// A committed byte cursor acknowledges the entire prefix in the same transaction as its rows.
export async function indexHistory(file: string, review?: HistoryHealth["review"]): Promise<number> {
  const { DatabaseSync } = await import("node:sqlite");
  const dest = path.join(path.dirname(file), "history.sqlite");
  fs.closeSync(fs.openSync(dest, "a", 0o600));
  const db = new DatabaseSync(dest);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS events(
        id TEXT PRIMARY KEY, position INTEGER UNIQUE, run_id TEXT, kind TEXT, recorded_at TEXT,
        backend TEXT, model TEXT, effort TEXT, status TEXT, batch_key TEXT, rating TEXT,
        admission_ms INTEGER, decision_ms INTEGER, queued_ms INTEGER, process_start_ms INTEGER,
        first_event_ms INTEGER, running_ms INTEGER, total_ms INTEGER, total_tokens INTEGER, data TEXT
      );
      CREATE INDEX IF NOT EXISTS history_run ON events(run_id,kind,position);
      CREATE INDEX IF NOT EXISTS history_time ON events(recorded_at);
      CREATE TABLE IF NOT EXISTS cursor(id INTEGER PRIMARY KEY, source TEXT, bytes INTEGER, tail TEXT);
      CREATE TABLE IF NOT EXISTS reviews(at TEXT PRIMARY KEY, summary TEXT);
      CREATE VIEW IF NOT EXISTS plan_verdicts AS SELECT v.run_id,
        json_extract(v.data, '$.planVerdict.status') AS verdict, v.recorded_at
        FROM events v WHERE v.kind='plan_verdict' AND v.position=(
          SELECT MAX(p.position) FROM events p WHERE p.kind='plan_verdict' AND p.run_id=v.run_id
        );
      CREATE VIEW IF NOT EXISTS outcomes AS SELECT e.*,
        (SELECT f.rating FROM events f WHERE f.run_id=e.run_id AND f.rating IS NOT NULL
         ORDER BY position DESC LIMIT 1) AS latest_rating
        FROM events e WHERE e.kind='run_outcome' AND e.position=(
          SELECT MAX(o.position) FROM events o WHERE o.kind='run_outcome' AND o.run_id=e.run_id
        );
    `);
    const fd = fs.openSync(file, "r");
    try {
      const count = importJournal(db, fd);
      if (review) db.prepare("INSERT OR IGNORE INTO reviews VALUES (?,?)").run(review.at, JSON.stringify(review));
      return count;
    } finally {
      fs.closeSync(fd);
    }
  } finally {
    db.close();
  }
}

function digest(data: Buffer | string) {
  return createHash("sha256").update(data).digest("hex");
}

function importJournal(db: DatabaseSync, fd: number) {
  const stat = fs.fstatSync(fd);
  const source = [stat.dev, stat.ino, stat.birthtimeMs].join("/");
  function tail(pos: number) {
    const buf = Buffer.alloc(Math.min(256, pos));
    fs.readSync(fd, buf, 0, buf.length, pos - buf.length);
    return digest(buf);
  }
  const cursor = db.prepare("SELECT * FROM cursor WHERE id=1").get();
  let offset = Number(cursor?.bytes ?? 0);
  const insert = db.prepare("INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const save = db.prepare("INSERT OR REPLACE INTO cursor VALUES(1,?,?,?)");
  db.exec("BEGIN IMMEDIATE");
  if (cursor?.source !== source || offset > stat.size || cursor.tail !== tail(offset)) {
    db.exec("DELETE FROM events; DELETE FROM reviews");
    offset = 0;
  }
  const chunk = Buffer.allocUnsafe(256 * 1024);
  let pos = offset, prefix = Buffer.alloc(0), overflow = false, written = 0;
  while (pos < stat.size) {
    const n = fs.readSync(fd, chunk, 0, Math.min(stat.size - pos, chunk.length), pos);
    if (!n) throw Error("Journal changed during import");
    const data = Buffer.concat([prefix, chunk.subarray(0, n)]);
    pos += n;
    let start = 0;
    for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
      const line = data.toString("utf8", start, end);
      start = end + 1;
      offset = pos - data.length + start;
      if (overflow) { overflow = false; continue; }
      if (!line) continue;
      let row;
      try {
        row = TelemetryRecordSchema.parse(JSON.parse(line));
      } catch {
        continue; // Invalid complete line. Incomplete bytes remain outside the committed prefix.
      }
      const t = row.timing;
      // Keep local routing text, feedback notes and free-form error messages out of the database.
      const { routingDecision, feedback, ...fields } = row;
      const payload = JSON.stringify({ ...fields,
        scenario: routingDecision?.scenario, complexity: routingDecision?.complexity,
        source: routingDecision?.source, tags: feedback?.tags, rating: feedback?.rating });
      insert.run(digest(payload), offset, row.runId, row.kind, row.recordedAt,
        row.backend, row.model, row.reasoningEffort, row.status, row.batchKey ?? null, feedback?.rating ?? null,
        t?.admissionMs ?? null, t?.decisionMs ?? null, t?.queuedMs ?? null, t?.processStartMs ?? null,
        t?.firstEventMs ?? null, t?.runningMs ?? null, t?.totalMs ?? null, row.usage?.totalTokens ?? null, payload);
      if (++written % 500 === 0) {
        save.run(source, offset, tail(offset));
        db.exec("COMMIT; BEGIN IMMEDIATE");
      }
    }
    prefix = Buffer.from(data.subarray(start));
    if (prefix.length > 4 * 1024 * 1024) { overflow = true; prefix = Buffer.alloc(0); }
  }
  save.run(source, offset, tail(offset));
  db.exec("COMMIT");
  return Number(db.prepare("SELECT count(*) AS n FROM events").get()!.n);
}

if (parentPort && workerData?.historyFile) {
  parentPort.on("message", async ({ review }) => {
    try {
      parentPort!.postMessage(await indexHistory(workerData.historyFile, review));
    } catch {
      // Older Node builds can lack node:sqlite. Never block the ledger or the scheduler.
      parentPort!.postMessage(null);
    }
  });
}
