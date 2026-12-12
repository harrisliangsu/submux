import { createHash } from "node:crypto";
import path from "node:path";
import { SubmuxError, type RunExecutionContext, type SteeringMethod, type SteerHandler } from "../shared/types.js";
import { isPathInsideOrEqual, resolveRealPathFallback, type WriteLockClaim } from "./workspace-lock.js";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
type Delivery = Awaited<ReturnType<SteerHandler>>;

// Owned by exactly one running run. No process handle or live message survives a turn.
export class RunControl {
  private handler?: SteerHandler;
  private readonly deliveries = new Map<string, { digest: string; result: Promise<Delivery> }>();
  private lastProgress?: number;
  private update = "";
  private outsideScope = false;

  constructor(private readonly method?: SteeringMethod) {}

  register(handler?: SteerHandler) {
    this.handler = handler;
  }

  async steer(requestId: string, prompt: string) {
    const key = hash(requestId);
    const digest = hash(prompt);
    const prior = this.deliveries.get(key);
    if (prior) {
      if (prior.digest !== digest) throw new SubmuxError("INVALID_REQUEST", "Conflicting steer requestId.", 409);
      return { delivery: await prior.result, deduplicated: true };
    }
    if (!this.handler) {
      throw new SubmuxError("INVALID_REQUEST", this.method
        ? "No live turn. Check progress before steering." : "This run does not support live steering.", 409);
    }
    // A timeout can follow a successful write. Cache even uncertain deliveries.
    const handler = this.handler;
    const result = (async () => {
      try { return await handler(prompt); }
      catch { return "uncertain" as const; }
    })();
    this.deliveries.set(key, { digest, result });
    return { delivery: await result, deduplicated: false };
  }

  observe(event: Parameters<RunExecutionContext["emitEvent"]>[0], cwd: string, claim: WriteLockClaim) {
    if (["delta", "tool_start", "tool_end", "diff_summary"].includes(event.type)) this.lastProgress = Date.now();
    if (event.type === "delta" && event.message) {
      this.update = ((event.data?.completed ? "" : this.update) + event.message).slice(-480);
    }
    if (event.type === "diff_summary" && claim.lockMode === "shared-cooperative" && Array.isArray(event.data?.changes)) {
      for (const change of event.data.changes) {
        if (typeof change?.path !== "string") continue;
        const changed = resolveRealPathFallback(path.resolve(cwd, change.path));
        if (!claim.lockTargets.some(target => isPathInsideOrEqual(target, changed))) this.outsideScope = true;
      }
    }
  }

  snapshot(start: number, allowed: boolean, includeText: boolean) {
    const now = Date.now();
    return {
      steering: !this.method || !allowed ? "unsupported" : this.handler ? "ready" : "not_ready",
      ...(this.method ? { steeringMethod: this.method } : {}),
      elapsedMs: Math.max(0, now - start),
      sinceProgressMs: Math.max(0, now - (this.lastProgress ?? start)),
      observedProgress: this.lastProgress !== undefined,
      ...(this.outsideScope ? { outsideScope: true } : {}),
      ...(includeText && this.update ? { untrustedWorkerText: this.update } : {})
    };
  }
}
