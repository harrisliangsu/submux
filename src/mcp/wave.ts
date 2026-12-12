import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { EnqueueRunRequestSchema } from "../shared/schema.js";
import { SubmuxError, type EnqueueRunRequest } from "../shared/types.js";
import type { DaemonClient } from "./daemon-client.js";

// A recommendation must fit one submission even when the daemon has more slots.
export const MAX_WAVE_RUNS = 12;

export const WaveItemSchema = EnqueueRunRequestSchema.omit({
  op: true, requestId: true, batchId: true, planId: true, plan: true, planPatch: true,
  async: true, waitMs: true
}).partial({ cwd: true });

type Wave = Omit<Partial<EnqueueRunRequest>, "op"> & {
  runs: z.infer<typeof WaveItemSchema>[];
};

type Receipt = Awaited<ReturnType<DaemonClient["enqueueRun"]>>;

// Keep the daemon's dispatch, policy and locking semantics. One stable submission
// per position lets the client recover even when the HTTP receipt itself was lost.
export async function dispatchWave(client: DaemonClient, args: Wave, signal: AbortSignal) {
  const { runs, plan, planPatch, planId, requestId, batchId, waitMs, async, ...defaults } = args;
  if (defaults.prompt || defaults.sessionId || defaults.stepId) {
    throw new SubmuxError("INVALID_REQUEST", "Put prompt, sessionId and stepId on each wave item.");
  }
  if (runs.some(item => !(item.cwd ?? defaults.cwd))) {
    throw new SubmuxError("INVALID_REQUEST", "Each wave item needs its own or a shared cwd.");
  }

  const group = batchId ?? "wave_" + (requestId
    ? createHash("sha256").update(requestId).digest("hex").slice(0, 24)
    : randomUUID());
  const key = requestId ?? group;
  let currentPlanId = planId ?? plan?.planId ?? planPatch?.planId;
  const accepted: Receipt[] = [];
  const common = () => ({
    batchId: group,
    ...(requestId ? { requestId } : {}),
    ...(currentPlanId ? { planId: currentPlanId } : {}),
    deduplicatedRunIds: accepted.filter(r => r.deduplicated).map(r => r.run.runId),
    cancelledRunIds: accepted.flatMap(r => r.cancelledRunIds ?? [])
  });
  const partial = (error: unknown, phase: "enqueue" | "wait") => ({
    ...common(),
    runs: accepted.map(r => r.run),
    ...(phase === "enqueue" ? { failedIndex: accepted.length } : {}),
    phase,
    error: error instanceof SubmuxError ? error.toJSON().error :
      { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) }
  });

  for (const [index, item] of runs.entries()) {
    const id = createHash("sha256").update(JSON.stringify(["wave", key, index])).digest("hex");
    try {
      const receipt = await client.enqueueRun({
        ...defaults, ...item, cwd: item.cwd ?? defaults.cwd!, async: true,
        batchId: group, requestId: "wave:" + id,
        ...(currentPlanId ? { planId: currentPlanId } : {}),
        ...(index === 0 ? { plan, planPatch } : {})
      });
      accepted.push(receipt);
      currentPlanId = receipt.plan?.planId ?? receipt.run.planId ?? currentPlanId;
    } catch (error) {
      // The failing item may also have been committed. Never replay here.
      return partial(error, "enqueue");
    }
  }

  const originals = accepted.map(r => r.run);
  const receipt = {
    ...common(), runs: originals, sessions: accepted.map(r => r.session),
    plan: accepted.at(-1)?.plan ?? accepted[0]?.plan
  };
  const duration = async ? 0 : waitMs ?? 120_000;
  if (duration === 0) return receipt;

  try {
    const result = await client.waitRuns({
      runIds: originals.map(r => r.runId), until: "all", waitMs: duration
    }, { signal });
    const byId = new Map(result.runs.map(r => [r.runId, r]));
    return {
      ...receipt, runs: originals.map(r => byId.get(r.runId) ?? r),
      plan: result.plans?.find(p => p.planId === currentPlanId) ?? receipt.plan,
      waited: { done: result.done, timedOut: result.timedOut, aborted: result.aborted }
    };
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
      return { ...receipt, waited: { done: false, timedOut: false, aborted: true } };
    }
    return partial(error, "wait");
  }
}
