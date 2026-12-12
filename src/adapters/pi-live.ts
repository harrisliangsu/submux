import { SubmuxError, type RunUsage } from "../shared/types.js";
import { pendingDelivery } from "./interrupt-resume.js";
import { runJsonPeer } from "./json-peer.js";
import type { AdapterRunRequest, AdapterStreamEvent } from "./types.js";
import type { parsePiFamilyJsonLine } from "./pi-family.js";

export async function runPiLive(
  req: AdapterRunRequest, binary: string, args: string[], env: NodeJS.ProcessEnv,
  emit: (event: AdapterStreamEvent) => void, signal: AbortSignal, parse: typeof parsePiFamilyJsonLine
) {
  const pending = new Map<string, ReturnType<typeof pendingDelivery>>();
  try {
    return await runJsonPeer(req, binary, args, env, signal, peer => {
      let seq = 0;
      let thread: string | undefined;
      let started = false;
      let text = "";
      let final: string | undefined;
      let usage: RunUsage | undefined;
      let failed = false;
      peer.send({ type: "get_state", id: "state" });
      return line => {
        const { type, id, command, data, success } = JSON.parse(line);
        if (type === "response") {
          if (id === "state" && command === "get_state" && !thread) {
            if (!success || typeof data?.sessionId !== "string" || !data.sessionId ||
                (req.backendThreadId && req.backendThreadId !== data.sessionId)) {
              throw new SubmuxError("BACKEND_UNAVAILABLE", "Pi session mismatch.", 502);
            }
            thread = data.sessionId;
            peer.send({ type: "prompt", id: "work", message: req.prompt });
          } else if (thread && id === "work" && command === "prompt" && !started) {
            if (!success || data?.disposition !== "started") {
              throw new SubmuxError("BACKEND_UNAVAILABLE", "Pi did not start the requested turn.", 502);
            }
            started = true;
            peer.ready();
            req.registerSteer!(message => {
              const key = "steer-" + ++seq;
              const delivery = pendingDelivery();
              pending.set(key, delivery);
              peer.send({ type: "steer", id: key, message });
              return delivery.result.finally(() => pending.delete(key));
            });
          } else if (command === "steer") {
            pending.get(id)?.finish(success === false ? "rejected" :
              success && data?.disposition === "queued" ? "accepted" : "uncertain");
          }
          return;
        }
        if (type === "extension_ui_request") {
          peer.send({ type: "extension_ui_response", id, cancelled: true });
          return;
        }
        const parsed = parse(line);
        if (parsed?.errorMessage) failed = true;
        if (parsed?.agentMessageText) final = parsed.agentMessageText;
        if (type === "message_end" && parsed?.usage) {
          usage = parsed.usage;
          emit({ type: "usage", data: usage });
        }
        for (const event of parsed?.events ?? []) {
          if (event.type === "delta") text += event.message ?? "";
          emit(event);
        }
        // agent_end may still be followed by queued steering, retries or compaction.
        if (type === "agent_settled" && started) {
          if (failed) throw new SubmuxError("INTERNAL_ERROR", "Pi reported an execution error.", 502);
          peer.close({ backendThreadId: thread, resultText: final ?? text, usage });
        }
      };
    });
  } finally {
    for (const item of pending.values()) item.finish("uncertain");
  }
}
