import { isProcessGroupAlive, terminateProcessGroup } from "../daemon/process-kill.js";
import { SubmuxError, type RunUsage, type SteerHandler } from "../shared/types.js";
import { sleepMs } from "./process-utils.js";
import type { AdapterRunRequest, AdapterStreamEvent, BackendAdapter } from "./types.js";

type Delivery = Awaited<ReturnType<SteerHandler>>;

export function pendingDelivery() {
  let finish!: (status: Delivery) => void;
  const result = new Promise<Delivery>(resolve => {
    const timer = setTimeout(() => resolve("uncertain"), 10000);
    timer.unref();
    finish = status => { clearTimeout(timer); resolve(status); };
  });
  return { result, finish };
}

export function continuation(message: string) {
  return "The previous turn was interrupted. Check partial effects before continuing. Do not repeat completed actions.\n" + message;
}

function addUsage(previous?: RunUsage, current?: RunUsage): RunUsage | undefined {
  if (!previous || !current) return previous ?? current;
  const sum = { ...previous };
  for (const key of ["inputTokens", "outputTokens", "cachedInputTokens", "totalTokens"] as const) {
    if (current[key] !== undefined) sum[key] = (sum[key] ?? 0) + current[key];
  }
  return sum;
}

// Single-shot CLIs own one process group at a time. The outer scheduler retains
// the logical run, its deadlines and its workspace lock throughout the handoff.
export async function runInterruptible(
  req: AdapterRunRequest, emit: (event: AdapterStreamEvent) => void, signal: AbortSignal,
  runOnce: BackendAdapter["run"]
) {
  const register = req.registerSteer!;
  let thread = req.backendThreadId;
  let prompt = req.prompt;
  let previous: RunUsage | undefined;
  let pending: ReturnType<typeof pendingDelivery> | undefined;
  try {
    for (;;) {
      let pid: number | undefined;
      let confirmed = false;
      let ready = false;
      let mismatch = false;
      let stopping: Promise<void> | undefined;
      let observed: RunUsage | undefined;
      const observeSession = (id: string, resumable = true) => {
        if (signal.aborted || stopping || mismatch || !pid || !id.trim()) return;
        if ((thread && id !== thread) || id.startsWith("-")) {
          mismatch = true;
          register(undefined);
          stopping = terminateProcessGroup(pid, req.cancelGraceMs ?? 3000);
          return;
        }
        if (ready) return;
        confirmed = true;
        thread = id;
        pending?.finish("accepted");
        pending = undefined;
        if (!resumable) return;
        ready = true;
        register(message => {
          if (!pid || stopping || signal.aborted || !isProcessGroupAlive(pid)) return Promise.resolve("rejected");
          register(undefined);
          pending = pendingDelivery();
          prompt = continuation(message);
          stopping = terminateProcessGroup(pid, req.cancelGraceMs ?? 3000);
          return pending.result;
        });
      };
      const result = await runOnce({
        ...req, prompt, backendThreadId: thread, registerSteer: undefined,
        registerChildPid(child) { pid = child; req.registerChildPid?.(child); },
        observeSession
      }, event => {
        if (event.type === "usage" && event.data) {
          observed = { ...observed, ...event.data };
          emit({ ...event, data: addUsage(previous, observed) });
        } else if (!mismatch && !stopping) emit(event);
      }, signal).then(value => ({ value }), error => ({ error }));
      register(undefined);
      if (stopping) await stopping;
      if (pid) req.releaseChildPid?.(pid);
      if (signal.aborted) throw new SubmuxError("CANCELLED", "Run cancelled.", 499);
      if (mismatch) throw new SubmuxError("BACKEND_UNAVAILABLE", "Native session changed during execution.", 502);
      if ("value" in result) {
        if (pending && !confirmed) throw new SubmuxError("BACKEND_UNAVAILABLE", "Resume session was never confirmed.", 502);
        pending?.finish("rejected"); // Natural completion won the race.
        const usage = addUsage(previous, result.value.usage ?? observed);
        return { ...result.value, ...(usage && { usage }) };
      }
      if (!stopping || !pending || !confirmed || !pid) throw result.error;
      const deadline = Date.now() + 1000;
      while (isProcessGroupAlive(pid) && Date.now() < deadline) await sleepMs(25);
      if (isProcessGroupAlive(pid)) throw new SubmuxError("BACKEND_UNAVAILABLE", "Previous process group is still active.", 502);
      req.checkSteering?.();
      previous = addUsage(previous, observed);
      emit({ type: "phase", message: "session.resuming" });
    }
  } finally {
    register(undefined);
    pending?.finish("uncertain");
  }
}
