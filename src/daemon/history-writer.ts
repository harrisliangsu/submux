import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { HistoryHealth } from "../shared/types.js";

// One queue per daemon lock. Appends are ordered independently of the slower derived index.
export class HistoryWriter {
  private queue: string[] = [];
  private writing?: Promise<void>;
  private clock = Promise.resolve();
  private worker?: Worker;
  private indexing?: Promise<void>;
  private dirty = false;
  private review?: HistoryHealth["review"];
  private retry?: ReturnType<typeof setTimeout>;
  private index: HistoryHealth["index"] = "empty";
  private errors = 0;
  private indexed = 0;
  private separate = false;
  private stopped = false;

  constructor(private file: string) {
    if (fs.existsSync(file)) {
      try {
        const fd = fs.openSync(file, "r");
        try {
          const size = fs.fstatSync(fd).size;
          const end = Buffer.alloc(1);
          if (size) {
            fs.readSync(fd, end, 0, 1, size - 1);
            this.separate = end[0] !== 10;
            this.scheduleIndex();
          }
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        this.errors++;
      }
    } else {
      // A journal removed outside submux must not leave an old database in use.
      try { this.removeIndex(); } catch { this.index = "unavailable"; }
    }
  }

  health(): HistoryHealth {
    return { index: this.index, indexedEvents: this.indexed, pendingEvents: this.queue.length, writeErrors: this.errors };
  }

  append(line: string) {
    if (this.stopped || this.queue.length >= 4096) {
      this.errors++;
      return;
    }
    this.queue.push(line);
    this.drain();
  }

  recordReview(review: NonNullable<HistoryHealth["review"]>) {
    const dest = this.file + ".review";
    this.clock = this.clock.then(async () => {
      await fs.promises.writeFile(dest + ".tmp", review.at, { mode: 0o600 });
      await fs.promises.rename(dest + ".tmp", dest);
    }).catch(() => { this.errors++; });
    if (!review.samples) return;
    this.review = review;
    if (!this.queue.length) this.scheduleIndex();
  }

  private drain() {
    if (this.writing || !this.queue.length || this.retry) return;
    this.writing = Promise.resolve().then(async () => {
      while (this.queue.length) {
        const lines = this.queue.slice(0, 128);
        try {
          await fs.promises.appendFile(this.file, (this.separate ? "\n" : "") + lines.join(""), {
            encoding: "utf8", mode: 0o600, flush: true
          });
          this.separate = false;
          this.queue.splice(0, lines.length);
          this.scheduleIndex();
        } catch {
          this.errors++;
          this.separate = true;
          if (!this.stopped) this.retry = setTimeout(() => {
            this.retry = undefined;
            this.drain();
          }, 5000).unref();
          break;
        }
      }
    }).finally(() => { this.writing = undefined; });
  }

  private scheduleIndex() {
    this.dirty = true;
    if (this.indexing) return;
    this.index = "pending";
    this.indexing = new Promise<void>(resolve => {
      const done = (count: number | null) => {
        if (count === null) this.index = "unavailable";
        else { this.index = "ready"; this.indexed = count; }
        resolve();
      };
      setImmediate(() => {
        this.dirty = false;
        try {
          if (!this.worker) {
            this.worker = new Worker(new URL("./history-worker.js", import.meta.url), {
              workerData: { historyFile: this.file }, execArgv: []
            });
            this.worker.on("error", () => { /* exit handles failure */ });
          }
          const worker = this.worker;
          worker.ref();
          const exit = () => {
            if (this.worker === worker) this.worker = undefined;
            done(null);
          };
          worker.once("exit", exit);
          worker.once("message", (count: number | null) => {
            worker.off("exit", exit);
            worker.unref();
            done(count);
          });
          const review = this.queue.length ? undefined : this.review;
          if (review) this.review = undefined;
          worker.postMessage({ review });
        } catch { done(null); }
      });
    }).finally(() => {
      this.indexing = undefined;
      if (this.dirty) this.scheduleIndex();
    });
  }

  private removeIndex() {
    const dest = path.join(path.dirname(this.file), "history.sqlite");
    for (const ext of ["", "-journal", "-shm", "-wal"]) fs.rmSync(dest + ext, { force: true });
  }

  async flush() {
    await this.clock;
    while (this.writing || this.indexing) await (this.writing ?? this.indexing);
  }

  async clear(onClear: () => void) {
    // Linearize reset with new writes. No await between the final drain and clearing both stores.
    await this.clock;
    while (this.writing || this.indexing) await (this.writing ?? this.indexing);
    this.removeIndex();
    onClear();
    clearTimeout(this.retry);
    this.retry = undefined;
    this.queue = [];
    this.review = undefined;
    this.index = "empty";
    this.errors = this.indexed = 0;
    this.separate = false;
  }

  async close() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.drain();
    await this.flush();
    await this.worker?.terminate();
  }
}
