import {
  SubmuxError,
  type BackendProbeResult,
  type PermissionLevel,
  type RunExecutor,
  type RunStreamEventType,
  type RunUsage
} from "../shared/types.js";

export interface AdapterStreamEvent {
  type: RunStreamEventType;
  message?: string;
  data?: Record<string, unknown>;
}

export interface AdapterRunRequest {
  runId: string;
  sessionId: string;
  turnIndex: number;
  prompt: string;
  cwd: string;
  model: string;
  reasoningEffort: string;
  permission: PermissionLevel;
  backendThreadId?: string;
  registerChildPid?: (pid: number) => void;
}

export interface AdapterRunResult {
  resultText?: string;
  backendThreadId?: string;
  diffSummary?: string;
  usage?: RunUsage;
}

export interface BackendAdapter {
  readonly id: string;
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
  private readonly inFlightProbes = new Map<string, Promise<BackendProbeResult>>();
  private readonly inFlightForcedProbes = new Map<string, Promise<BackendProbeResult>>();

  public register(adapter: BackendAdapter): void {
    this.adapters.set(adapter.id, adapter);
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

    const run = adapter
      .probe(opts)
      .then((result) => {
        this.cachedProbes.set(backendId, result);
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
  }): Promise<Record<string, BackendProbeResult>> {
    const entries = await Promise.all(
      Array.from(this.adapters.keys()).map(async (id) => {
        const result = await this.probe(id, opts);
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

      return adapter.run(
        {
          runId: ctx.runId,
          sessionId: ctx.sessionId,
          turnIndex: ctx.turnIndex,
          prompt: ctx.prompt,
          cwd: ctx.cwd,
          model: ctx.model,
          reasoningEffort: ctx.reasoningEffort,
          permission: ctx.permission,
          ...(ctx.backendThreadId !== undefined
            ? { backendThreadId: ctx.backendThreadId }
            : {}),
          registerChildPid: (pid) => ctx.registerChildPid(pid)
        },
        (ev) => ctx.emitEvent(ev),
        ctx.signal
      );
    };
  }
}
