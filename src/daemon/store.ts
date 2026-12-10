import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  PersistedStoreStateSchema,
  RunRecordSchema,
  RunStreamEventSchema,
  SubmuxConfigSchema,
  createDefaultConfig
} from "../shared/schema.js";
import {
  isActiveRunStatus,
  type PersistedStoreState,
  type RunRecord,
  type RunStreamEvent,
  type SessionRecord,
  type SubmuxConfig
} from "../shared/types.js";

export interface RunStoreOptions {
  dataDir: string;
  /**
   * When true (default), any persisted runs still marked `queued` or `running`
   * from a prior daemon process are immediately transitioned to `stale` and
   * never auto-replayed.
   */
  recoverOnLoad?: boolean;
}

export interface GetEventsOptions {
  afterSeq?: number;
  limit?: number;
}

export interface ClearFinishedResult {
  removedRunIds: string[];
  removedSessionIds: string[];
}

export type RunRecordUpdate = Partial<
  Omit<RunRecord, "runId" | "sessionId" | "turnIndex" | "enqueuedAt">
>;

function ensureDirSync(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

export function atomicWriteFileSync(
  targetPath: string,
  content: string,
  mode = 0o600
): void {
  ensureDirSync(path.dirname(targetPath));
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // Best-effort permission hardening on POSIX filesystems.
    }
  }
  fs.renameSync(tmpPath, targetPath);
}

function cloneRecord<T>(value: T): T {
  return structuredClone(value);
}

export class RunStore {
  public readonly dataDir: string;
  public readonly configPath: string;
  public readonly statePath: string;
  public readonly eventsDir: string;

  private readonly runs = new Map<string, RunRecord>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly recoveredStaleRunIds: string[] = [];

  constructor(options: RunStoreOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.configPath = path.join(this.dataDir, "config.json");
    this.statePath = path.join(this.dataDir, "state.json");
    this.eventsDir = path.join(this.dataDir, "events");

    ensureDirSync(this.dataDir);
    ensureDirSync(this.eventsDir);

    this.loadStateFromDisk();

    if (options.recoverOnLoad !== false) {
      const recovered = this.recoverStaleRuns();
      this.recoveredStaleRunIds.push(...recovered.map((r) => r.runId));
    }
  }

  public getRecoveredStaleRunIds(): string[] {
    return [...this.recoveredStaleRunIds];
  }

  public loadOrCreateConfig(): SubmuxConfig {
    if (fs.existsSync(this.configPath)) {
      const raw = fs.readFileSync(this.configPath, "utf8");
      const parsedJson: unknown = JSON.parse(raw);
      // Migrate legacy v0.3.0/v0.3.1 non-generic httpFormat aliases cleanly to standard "systemone".
      if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)) {
        const root = parsedJson as Record<string, unknown>;
        const routing =
          root.routing && typeof root.routing === "object"
            ? (root.routing as Record<string, unknown>)
            : undefined;
        const dp =
          routing?.decisionProvider && typeof routing.decisionProvider === "object"
            ? (routing.decisionProvider as Record<string, unknown>)
            : undefined;
        if (
          dp &&
          typeof dp.httpFormat === "string" &&
          dp.httpFormat !== "generic" &&
          dp.httpFormat !== "systemone"
        ) {
          dp.httpFormat = "systemone";
        }
      }
      return SubmuxConfigSchema.parse(parsedJson);
    }
    const defaults = createDefaultConfig();
    this.saveConfig(defaults);
    return defaults;
  }

  public saveConfig(config: unknown): SubmuxConfig {
    const validated = SubmuxConfigSchema.parse(config);
    atomicWriteFileSync(this.configPath, `${JSON.stringify(validated, null, 2)}\n`, 0o600);
    return cloneRecord(validated);
  }

  private loadStateFromDisk(): void {
    if (!fs.existsSync(this.statePath)) {
      return;
    }
    const raw = fs.readFileSync(this.statePath, "utf8");
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = PersistedStoreStateSchema.parse(parsedJson);

    this.runs.clear();
    this.sessions.clear();

    for (const [runId, run] of Object.entries(parsed.runs)) {
      const eventsCount = this.countEventLinesOnDisk(runId);
      this.runs.set(runId, {
        ...run,
        eventCount: Math.max(run.eventCount, eventsCount)
      });
    }
    for (const [sessionId, session] of Object.entries(parsed.sessions)) {
      this.sessions.set(sessionId, session);
    }
  }

  private persistStateToDisk(): void {
    const state: PersistedStoreState = {
      schemaVersion: 1,
      runs: Object.fromEntries(this.runs.entries()),
      sessions: Object.fromEntries(this.sessions.entries())
    };
    atomicWriteFileSync(this.statePath, `${JSON.stringify(state, null, 2)}\n`, 0o600);
  }

  private getEventFilePath(runId: string): string {
    const safeRunId = runId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.eventsDir, `${safeRunId}.ndjson`);
  }

  private countEventLinesOnDisk(runId: string): number {
    const filePath = this.getEventFilePath(runId);
    if (!fs.existsSync(filePath)) {
      return 0;
    }
    const content = fs.readFileSync(filePath, "utf8");
    let count = 0;
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        JSON.parse(trimmed);
        count++;
      } catch {
        // Ignore partial trailing line from an abrupt crash.
      }
    }
    return count;
  }

  /**
   * Marks any leftover `queued` or `running` records from a previous daemon
   * lifecycle as `stale` so write runs are never auto-replayed after a crash.
   */
  public recoverStaleRuns(nowIso = new Date().toISOString()): RunRecord[] {
    const marked: RunRecord[] = [];

    for (const run of this.runs.values()) {
      if (run.status === "queued" || run.status === "running") {
        const updated: RunRecord = {
          ...run,
          status: "stale",
          finishedAt: nowIso,
          errorCode: "STALE_AFTER_CRASH",
          errorMessage:
            "Daemon restarted before run completed; marked stale and not replayed."
        };
        delete updated.queuePosition;
        this.runs.set(run.runId, updated);
        this.appendEvent(run.runId, {
          type: "error",
          message: updated.errorMessage,
          data: { code: "STALE_AFTER_CRASH", previousStatus: run.status }
        });
        marked.push(cloneRecord(updated));
      }
    }

    if (marked.length > 0) {
      this.persistStateToDisk();
    }

    return marked;
  }

  public createRun(record: RunRecord): { run: RunRecord; session: SessionRecord } {
    const validated = RunRecordSchema.parse(record);
    if (this.runs.has(validated.runId)) {
      throw new Error(`Run already exists: ${validated.runId}`);
    }

    this.runs.set(validated.runId, validated);

    const existingSession = this.sessions.get(validated.sessionId);
    let session: SessionRecord;
    if (existingSession) {
      session = {
        ...existingSession,
        updatedAt: validated.enqueuedAt,
        cwd: validated.cwd,
        workspaceKey: validated.workspaceKey,
        backend: validated.backend,
        ...(validated.profileId ? { profileId: validated.profileId } : {}),
        runIds: [...existingSession.runIds, validated.runId],
        latestRunId: validated.runId
      };
    } else {
      session = {
        sessionId: validated.sessionId,
        createdAt: validated.enqueuedAt,
        updatedAt: validated.enqueuedAt,
        cwd: validated.cwd,
        workspaceKey: validated.workspaceKey,
        backend: validated.backend,
        ...(validated.backendThreadId ? { backendThreadId: validated.backendThreadId } : {}),
        ...(validated.profileId ? { profileId: validated.profileId } : {}),
        runIds: [validated.runId],
        latestRunId: validated.runId
      };
    }

    this.sessions.set(session.sessionId, session);
    this.persistStateToDisk();

    return {
      run: cloneRecord(validated),
      session: cloneRecord(session)
    };
  }

  public updateRun(runId: string, patch: RunRecordUpdate): RunRecord {
    const existing = this.runs.get(runId);
    if (!existing) {
      throw new Error(`Run not found: ${runId}`);
    }

    // Explicitly enforce immutable identity fields (Invariant 1).
    const next: RunRecord = {
      ...existing,
      ...patch,
      runId: existing.runId,
      sessionId: existing.sessionId,
      turnIndex: existing.turnIndex,
      enqueuedAt: existing.enqueuedAt
    };

    // Strip undefined optional keys so JSON stays clean.
    if (patch.queuePosition === undefined && "queuePosition" in patch) {
      delete next.queuePosition;
    }

    this.runs.set(runId, next);

    const session = this.sessions.get(existing.sessionId);
    if (session) {
      const updatedSession: SessionRecord = {
        ...session,
        updatedAt: new Date().toISOString(),
        ...(next.backendThreadId ? { backendThreadId: next.backendThreadId } : {})
      };
      this.sessions.set(session.sessionId, updatedSession);
    }

    this.persistStateToDisk();
    return cloneRecord(next);
  }

  public appendEvent(
    runId: string,
    input: {
      type: RunStreamEvent["type"];
      message?: string;
      data?: Record<string, unknown>;
      timestamp?: string;
    }
  ): RunStreamEvent {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error(`Run not found: ${runId}`);
    }

    const event: RunStreamEvent = RunStreamEventSchema.parse({
      seq: run.eventCount,
      timestamp: input.timestamp ?? new Date().toISOString(),
      // Invariant 1: always stamp immutable (runId, sessionId) from store record.
      runId: run.runId,
      sessionId: run.sessionId,
      type: input.type,
      ...(input.message !== undefined ? { message: input.message } : {}),
      ...(input.data !== undefined ? { data: input.data } : {})
    });

    const filePath = this.getEventFilePath(run.runId);
    fs.appendFileSync(filePath, `${JSON.stringify(event)}\n`, {
      encoding: "utf8",
      mode: 0o600
    });

    run.eventCount += 1;
    return cloneRecord(event);
  }

  public getEvents(runId: string, opts: GetEventsOptions = {}): RunStreamEvent[] {
    const filePath = this.getEventFilePath(runId);
    if (!fs.existsSync(filePath)) {
      return [];
    }

    const content = fs.readFileSync(filePath, "utf8");
    const events: RunStreamEvent[] = [];

    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = RunStreamEventSchema.parse(JSON.parse(trimmed));
        if (opts.afterSeq !== undefined && parsed.seq <= opts.afterSeq) {
          continue;
        }
        events.push(parsed);
        if (opts.limit !== undefined && events.length >= opts.limit) {
          break;
        }
      } catch {
        // Ignore truncated/corrupt trailing line from an unclean shutdown.
      }
    }

    return events;
  }

  public getRun(runId: string): RunRecord | undefined {
    const run = this.runs.get(runId);
    return run ? cloneRecord(run) : undefined;
  }

  public getSession(sessionId: string): SessionRecord | undefined {
    const session = this.sessions.get(sessionId);
    return session ? cloneRecord(session) : undefined;
  }

  public getSessionRuns(sessionId: string): RunRecord[] {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return [];
    }
    const result: RunRecord[] = [];
    for (const runId of session.runIds) {
      const run = this.runs.get(runId);
      if (run) {
        result.push(cloneRecord(run));
      }
    }
    return result;
  }

  public getRunsByBatch(batchId: string): RunRecord[] {
    const result: RunRecord[] = [];
    for (const run of this.runs.values()) {
      if (run.batchId === batchId) {
        result.push(cloneRecord(run));
      }
    }
    result.sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
    return result;
  }

  public listRuns(): RunRecord[] {
    return Array.from(this.runs.values())
      .map((r) => cloneRecord(r))
      .sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
  }

  public listSessions(): SessionRecord[] {
    return Array.from(this.sessions.values())
      .map((s) => cloneRecord(s))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /**
   * Clears terminal sessions and their runs while strictly preserving every
   * session that has an active (`queued` or `running`) run—along with its prior
   * turn history (Invariant 3).
   */
  public clearFinished(): ClearFinishedResult {
    const activeSessionIds = new Set<string>();
    for (const run of this.runs.values()) {
      if (isActiveRunStatus(run.status)) {
        activeSessionIds.add(run.sessionId);
      }
    }

    const removedRunIds: string[] = [];
    const removedSessionIds: string[] = [];

    for (const [sessionId, session] of this.sessions.entries()) {
      if (activeSessionIds.has(sessionId)) {
        continue;
      }
      removedSessionIds.push(sessionId);
      this.sessions.delete(sessionId);

      for (const runId of session.runIds) {
        if (this.runs.delete(runId)) {
          removedRunIds.push(runId);
          this.removeEventFile(runId);
        }
      }
    }

    // Defensive cleanup for any orphan terminal runs not linked to an active session.
    for (const [runId, run] of this.runs.entries()) {
      if (!isActiveRunStatus(run.status) && !activeSessionIds.has(run.sessionId)) {
        this.runs.delete(runId);
        removedRunIds.push(runId);
        this.removeEventFile(runId);
      }
    }

    if (removedRunIds.length > 0 || removedSessionIds.length > 0) {
      this.persistStateToDisk();
    }

    return { removedRunIds, removedSessionIds };
  }

  private removeEventFile(runId: string): void {
    const filePath = this.getEventFilePath(runId);
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }
}
