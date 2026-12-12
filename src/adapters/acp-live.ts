import { SubmuxError, type RunUsage } from "../shared/types.js";
import { continuation, pendingDelivery } from "./interrupt-resume.js";
import { runJsonPeer } from "./json-peer.js";
import type { AdapterRunRequest, AdapterStreamEvent } from "./types.js";

interface AcpOptions {
  args: string[];
  settings: Record<string, string>;
  // ACP peers differ on whether a second session/prompt steers or returns busy.
  concurrentPrompt: boolean;
}

export async function runAcpLive(
  req: AdapterRunRequest, binary: string, env: NodeJS.ProcessEnv,
  emit: (event: AdapterStreamEvent) => void, signal: AbortSignal, options: AcpOptions
) {
  let pending: ReturnType<typeof pendingDelivery> | undefined;
  try {
    return await runJsonPeer(req, binary, options.args, env, signal, peer => {
      let sessionId = "";
      let sequence = 2;
      let turn: number | undefined;
      let replacement: number | undefined;
      let correction: string | undefined;
      let text = "";
      let setting: string | undefined;
      const send = (method: string, params: object, id?: number) => peer.send({ jsonrpc: "2.0", method, params, id });
      const sendPrompt = (message: string) => {
        req.checkSteering?.();
        send("session/prompt", { sessionId, prompt: [{ type: "text", text: message }] }, ++sequence);
        return sequence;
      };
      const enable = () => {
        req.registerSteer!(input => {
          if (pending || !turn || signal.aborted) return Promise.resolve("rejected");
          req.registerSteer!(undefined);
          pending = pendingDelivery();
          if (options.concurrentPrompt) {
            replacement = sendPrompt(input);
          } else {
            correction = input;
            send("session/cancel", { sessionId });
          }
          return pending.result;
        });
      };
      const acknowledge = () => {
        if (pending && !correction && !replacement) {
          pending.finish("accepted");
          pending = undefined;
          enable();
        }
      };
      send("initialize", { protocolVersion: 1, clientCapabilities: {} }, 1);
      return line => {
        const { method, params, id, result, error } = JSON.parse(line);
        if (method) {
          if (id != null) {
            peer.send(method === "session/request_permission"
              ? { jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } }
              : { jsonrpc: "2.0", id, error: { code: -32601, message: "Unsupported request" } });
          } else if (method === "session/update" && turn && params?.sessionId === sessionId) {
            const update = params.update;
            const kind = update?.sessionUpdate;
            if (kind === "agent_message_chunk" && typeof update.content?.text === "string") {
              text += update.content.text;
              emit({ type: "delta", message: update.content.text });
            } else if (kind === "agent_thought_chunk") emit({ type: "thinking" });
            else if (kind === "tool_call") emit({ type: "tool_start", message: "tool" });
            else if (kind === "tool_call_update" && ["completed", "failed"].includes(update.status)) {
              emit({ type: "tool_end", message: "tool" });
            } else return;
            acknowledge();
          }
          return;
        }
        if (error && replacement && id === replacement) {
          pending?.finish("rejected");
          pending = undefined;
          replacement = undefined;
          enable();
          return;
        }
        if (error) throw new SubmuxError("BACKEND_UNAVAILABLE", "Agent rejected the ACP request.", 502);
        if (id === 1 && result?.protocolVersion === 1 && !sessionId) {
          send(req.backendThreadId ? "session/resume" : "session/new",
            { cwd: req.cwd, mcpServers: [], sessionId: req.backendThreadId }, 2);
        } else if (id === sequence && !turn) {
          if (id === 2) {
            sessionId = result?.sessionId ?? req.backendThreadId;
            if (!sessionId || typeof sessionId !== "string" || (req.backendThreadId && sessionId !== req.backendThreadId)) {
              throw new SubmuxError("BACKEND_UNAVAILABLE", "ACP session mismatch.", 502);
            }
          }
          const current = (key: string) => result?.configOptions?.find((o: { id: string }) => o.id === key)?.currentValue;
          if (setting && current(setting) !== options.settings[setting]) {
            throw new SubmuxError("BACKEND_UNAVAILABLE", "Agent did not apply the requested ACP configuration.", 502);
          }
          setting = Object.keys(options.settings).find(key => current(key) !== options.settings[key]);
          if (setting) {
            send("session/set_config_option", { sessionId, configId: setting, value: options.settings[setting] }, ++sequence);
          } else {
            turn = sendPrompt(req.prompt);
            peer.ready();
            enable();
          }
        } else if (turn && id === turn) {
          if (replacement && result?.stopReason === "end_turn") {
            // This peer transfers the live stream to the new prompt request.
            turn = replacement;
            replacement = undefined;
            text = "";
          } else if (correction && result?.stopReason === "cancelled") {
            const next = correction;
            correction = undefined;
            emit({ type: "phase", message: "session.resuming" });
            text = "";
            turn = sendPrompt(continuation(next));
          } else if (result?.stopReason === "end_turn") {
            pending?.finish(correction ? "rejected" : "accepted");
            const usage: RunUsage = {};
            for (const key of ["inputTokens", "outputTokens", "totalTokens", "cachedInputTokens"] as const) {
              const n = result.usage?.[key];
              if (Number.isSafeInteger(n) && n >= 0) usage[key] = n;
            }
            peer.close({ backendThreadId: sessionId, resultText: text, ...(Object.keys(usage).length && { usage }) });
          } else throw new SubmuxError("INTERNAL_ERROR", "Agent stopped before completion.", 502);
        }
      };
    });
  } finally {
    pending?.finish("uncertain");
  }
}
