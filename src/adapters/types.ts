import path from "node:path";
import { resolveRealPathFallback } from "../daemon/workspace-lock.js";
import {
  SubmuxError,
  type BackendProbeResult,
  type LockIsolationMode,
  type PermissionLevel,
  type RunExecutor,
  type RunExecutionContext,
  type RunStreamEventType,
  type RunUsage,
  type SteeringMethod,
  type ScopeEnforcementLevel
} from "../shared/types.js";

export interface AdapterStreamEvent {
  type: RunStreamEventType;
  message?: string;
  data?: Record<string, unknown>;
}

export interface AdapterRunRequest {
  steeringMethod?: SteeringMethod;
  observeSession?: (id: string, resumable?: boolean) => void;
  checkSteering?: () => void;
  releaseChildPid?: (pid: number) => void;
  cancelGraceMs?: number;
  registerSteer?: RunExecutionContext["registerSteer"];
  backendInstance?: string;
  runId: string;
  sessionId: string;
  turnIndex: number;
  prompt: string;
  cwd: string;
  model: string;
  reasoningEffort: string;
  permission: PermissionLevel;
  writePaths?: string[];
  lockMode?: LockIsolationMode;
  scopeEnforcement?: ScopeEnforcementLevel;
  backendThreadId?: string;
  registerChildPid?: (pid: number) => void;
}

export function buildWriteSetScopedPrompt(
  prompt: string,
  writePaths: readonly string[] | undefined,
  lockMode: LockIsolationMode | undefined,
  pathContext?: { cwd: string; workspaceKey?: string }
): string {
  if (lockMode !== "shared-cooperative" || !writePaths || writePaths.length === 0) {
    return prompt;
  }
  const realCwd = pathContext?.cwd ? resolveRealPathFallback(pathContext.cwd) : undefined;
  const realWorkspaceKey = pathContext?.workspaceKey
    ? resolveRealPathFallback(pathContext.workspaceKey)
    : undefined;
  const isSubdirCwd = Boolean(realCwd && realWorkspaceKey && realCwd !== realWorkspaceKey);

  const allowedList = writePaths
    .map((wp) => {
      if (!isSubdirCwd || !realCwd || !realWorkspaceKey) {
        return `- ${wp}`;
      }
      const absTarget = path.resolve(realWorkspaceKey, wp);
      const relRaw = path.relative(realCwd, absTarget) || ".";
      const relToCwd = process.platform === "win32" ? relRaw.replace(/\\/g, "/") : relRaw;
      return relToCwd === wp ? `- ${wp}` : `- ${relToCwd} (repo-root path: ${wp})`;
    })
    .join("\n");
  return `[SUBMUX SHARED WORKTREE WRITE-SET BOUNDARY]
You are running concurrently with sibling tasks in a shared repository checkout.
1. Modify ONLY files within your declared writePaths${isSubdirCwd ? " (relative to your current working directory)" : ""}:
${allowedList}
2. You may read any file for context, but NEVER edit, format, or delete files outside your declared writePaths.
3. Do NOT run repo-wide mutating commands (such as \`git checkout\`, \`git commit\`, \`npm install\`, or full-repo \`build\`/\`clean\`) that touch shared build outputs or \`.git/index.lock\`.

---
${prompt}`;
}

export interface AdapterRunResult {
  resultText?: string;
  backendThreadId?: string;
  diffSummary?: string;
  usage?: RunUsage;
}

export interface BackendAdapter {
  readonly id: string;
  /** Transport is selected before admission. Never switch it after sending input. */
  steeringMethod?(probe: BackendProbeResult): SteeringMethod;
  readonly supportedPermissions: readonly PermissionLevel[];
  probe(opts?: { force?: boolean }): Promise<BackendProbeResult>;
  run(
    req: AdapterRunRequest,
    onEvent: (ev: AdapterStreamEvent) => void,
    signal: AbortSignal
  ): Promise<AdapterRunResult>;
}

export class AdapterRegistry {
  private readonly adapters = new Map<string, BackendAdapter>();
  private readonly cachedProbes = new Map<string, BackendProbeResult>();
  private readonly checkedAt = new Map<string, number>();
  private readonly inFlightProbes = new Map<string, Promise<BackendProbeResult>>();
  private readonly inFlightForcedProbes = new Map<string, Promise<BackendProbeResult>>();

  public register(adapter: BackendAdapter): void {
    this.adapters.set(adapter.id, adapter);
    this.cachedProbes.delete(adapter.id);
    this.checkedAt.delete(adapter.id);
    this.inFlightProbes.delete(adapter.id);
    this.inFlightForcedProbes.delete(adapter.id);
  }

  public get(backendId: string): BackendAdapter | undefined {
    return this.adapters.get(backendId);
  }

  public listIds(): string[] {
    return Array.from(this.adapters.keys());
  }

  public getCachedProbe(backendId: string): BackendProbeResult | undefined {
    return this.cachedProbes.get(backendId);
  }

  public getAllCachedProbes(): Record<string, BackendProbeResult> {
    return Object.fromEntries(this.cachedProbes.entries());
  }

  /** Console freshness only. Execution and model discovery always use probe(). */
  public isCurrent(id: string, maxAgeMs: number): boolean {
    const checked = this.checkedAt.get(id);
    const age = checked === undefined ? Infinity : Date.now() - checked;
    return age >= 0 && age < maxAgeMs;
  }

  public pendingIds(): string[] {
    return [...this.inFlightProbes.keys()];
  }

  public hasCachedAll(): boolean {
    for (const id of this.adapters.keys()) {
      if (!this.cachedProbes.has(id)) return false;
    }
    return this.adapters.size > 0;
  }

  public async probe(
    backendId: string,
    opts?: { force?: boolean }
  ): Promise<BackendProbeResult> {
    const adapter = this.adapters.get(backendId);
    if (!adapter) {
      return {
        backend: backendId,
        available: false,
        status: "error",
        supportedPermissions: [],
        models: [],
        error: `Backend '${backendId}' is not registered.`,
        probedAt: new Date().toISOString()
      };
    }

    if (opts?.force) {
      const existingForced = this.inFlightForcedProbes.get(backendId);
      if (existingForced) {
        return existingForced;
      }
    } else {
      const existing = this.inFlightProbes.get(backendId);
      if (existing) {
        return existing;
      }
    }

    const started = performance.now();
    const run = adapter
      .probe(opts)
      .then((result) => {
        if (adapter.steeringMethod) result = { ...result, steeringMethod: adapter.steeringMethod(result) };
        const previous = this.cachedProbes.get(backendId);
        // A cache hit is not a fresh zero-millisecond discovery. A slower
        // background read also must not replace a newer forced result.
        const probeMs = previous?.probedAt === result.probedAt && !opts?.force
          ? previous.probeMs : Math.round(performance.now() - started);
        result = { ...result, probeMs };
        if (this.inFlightProbes.get(backendId) === run && this.adapters.get(backendId) === adapter) {
          this.cachedProbes.set(backendId, result);
          // A TTL hit must not extend the lifetime of an old catalog.
          if (opts?.force || previous?.probedAt !== result.probedAt) this.checkedAt.set(backendId, Date.now());
        }
        return result;
      })
      .finally(() => {
        if (this.inFlightProbes.get(backendId) === run) {
          this.inFlightProbes.delete(backendId);
        }
        if (this.inFlightForcedProbes.get(backendId) === run) {
          this.inFlightForcedProbes.delete(backendId);
        }
      });

    this.inFlightProbes.set(backendId, run);
    if (opts?.force) {
      this.inFlightForcedProbes.set(backendId, run);
    }
    return run;
  }

  public async probeAll(opts?: {
    force?: boolean;
    exclude?: readonly string[];
    onProgress?: (id: string) => void;
  }): Promise<Record<string, BackendProbeResult>> {
    const excluded = new Set(opts?.exclude?.map(id => id.toLowerCase()));
    const ids = this.listIds().filter(id => !excluded.has(id.toLowerCase()));
    const entries = await Promise.all(
      ids.map(async (id) => {
        const result = await this.probe(id, { force: opts?.force });
        opts?.onProgress?.(id);
        return [id, result] as const;
      })
    );
    return Object.fromEntries(entries);
  }

  public createRunExecutor(): RunExecutor {
    return async (ctx) => {
      const adapter = this.adapters.get(ctx.backend);
      if (!adapter) {
        throw new SubmuxError(
          "BACKEND_UNAVAILABLE",
          `No execution adapter registered for backend '${ctx.backend}'.`,
          503,
          { backend: ctx.backend }
        );
      }

      const scopedPrompt = buildWriteSetScopedPrompt(
        ctx.prompt,
        ctx.writePaths,
        ctx.lockMode,
        { cwd: ctx.cwd, workspaceKey: ctx.workspaceKey }
      );

      return adapter.run(
        {
          ...(ctx.backendInstance ? { backendInstance: ctx.backendInstance } : {}),
          runId: ctx.runId,
          sessionId: ctx.sessionId,
          turnIndex: ctx.turnIndex,
          prompt: scopedPrompt,
          cwd: ctx.cwd,
          model: ctx.model,
          reasoningEffort: ctx.reasoningEffort,
          permission: ctx.permission,
          ...(ctx.writePaths ? { writePaths: ctx.writePaths } : {}),
          ...(ctx.lockMode ? { lockMode: ctx.lockMode } : {}),
          ...(ctx.scopeEnforcement ? { scopeEnforcement: ctx.scopeEnforcement } : {}),
          ...(ctx.backendThreadId !== undefined
            ? { backendThreadId: ctx.backendThreadId }
            : {}),
          ...(ctx.registerSteer ? {
            steeringMethod: ctx.steeringMethod, checkSteering: ctx.checkSteering,
            releaseChildPid: ctx.releaseChildPid, cancelGraceMs: ctx.cancelGraceMs,
            registerSteer: handler => ctx.registerSteer!(handler && (message => handler(
              buildWriteSetScopedPrompt(message, ctx.writePaths, ctx.lockMode, ctx)
            )))
          } : {}),
          registerChildPid: (pid) => ctx.registerChildPid(pid)
        },
        (ev) => ctx.emitEvent(ev),
        ctx.signal
      );
    };
  }
}
