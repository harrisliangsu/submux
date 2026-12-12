import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { z } from "zod";
import { terminateProcessGroup } from "../daemon/process-kill.js";
import { resolveRealPathFallback } from "../daemon/workspace-lock.js";
import { SUBMUX_VERSION } from "../shared/schema.js";
import { SubmuxError, type RunUsage, type SteerHandler } from "../shared/types.js";
import type { AdapterRunRequest, AdapterRunResult, AdapterStreamEvent } from "./types.js";

const usageSchema = z.object({
  inputTokens: z.number().int().nonnegative(), cachedInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(), totalTokens: z.number().int().nonnegative()
});
const input = (text: string) => [{ type: "text", text, text_elements: [] }];
const sandbox = { "read-only": "readOnly", "workspace-write": "workspaceWrite", "danger-full-access": "dangerFullAccess" };

// One private stdio peer per opted-in run. No port, pooled thread or default approval handler.
export function runCodexLive(
  req: AdapterRunRequest, invocation: { command: string; args: string[] }, env: NodeJS.ProcessEnv,
  sandboxMode: keyof typeof sandbox, emit: (event: AdapterStreamEvent) => void, signal: AbortSignal
): Promise<AdapterRunResult> {
  if (signal.aborted) throw new SubmuxError("CANCELLED", "Run aborted before starting Codex.", 499);
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: req.cwd, env, shell: false, detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "ignore"], windowsHide: true
    });
    if (child.pid) req.registerChildPid?.(child.pid);
    const lines = createInterface({ input: child.stdout });
    let threadId: string | undefined;
    let turnId: string | undefined;
    let completed = false;
    let fault: Error | undefined;
    let resultText: string | undefined;
    const diffLines: string[] = [];
    let usage: RunUsage | undefined;
    let sequence = 3;
    const pending = new Map<number, (status: Awaited<ReturnType<SteerHandler>>) => void>();
    const write = (frame: object) => child.stdin.write(JSON.stringify(frame) + "\n");
    const request = (id: number, method: string, params: object) => write({ id, method, params });
    const handshake = setTimeout(() => stop("Codex app-server startup timed out."), 30_000);
    const onAbort = () => stop("Codex run cancelled.");
    let exiting = false;

    function stop(error?: string) {
      if (exiting) return;
      exiting = true;
      clearTimeout(handshake);
      req.registerSteer?.(undefined);
      for (const finish of pending.values()) finish("uncertain");
      if (error) fault = new SubmuxError("INTERNAL_ERROR", error, 502);
      child.stdin.end();
      // The scheduler owns escalation for cancellation. Also bound a stuck peer after EOF.
      if (child.pid && child.exitCode === null && !signal.aborted) {
        const pid = child.pid;
        const cleanup = setTimeout(() => { void terminateProcessGroup(pid, 500); }, error ? 0 : 2000);
        child.once("close", () => clearTimeout(cleanup));
      } else if (signal.aborted) child.kill("SIGTERM");
    }

    function ready() {
      const expectedTurnId = turnId;
      if (!expectedTurnId || exiting) return;
      clearTimeout(handshake);
      req.registerSteer?.(text => new Promise(resolveDelivery => {
        if (exiting || !child.stdin.writable || signal.aborted) return resolveDelivery("rejected");
        const id = ++sequence;
        const timer = setTimeout(() => pending.get(id)?.("uncertain"), 10_000);
        pending.set(id, status => {
          clearTimeout(timer);
          pending.delete(id);
          resolveDelivery(status);
        });
        request(id, "turn/steer", { threadId, expectedTurnId, input: input(text) });
      }));
      emit({ type: "phase", message: "turn.started" });
    }

    signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", () => stop("Could not start Codex app-server."));
    child.stdin.on("error", () => stop("Codex app-server input closed."));
    child.stdout.on("error", () => stop("Codex app-server output closed."));
    child.once("close", () => {
      stop();
      signal.removeEventListener("abort", onAbort);
      lines.close();
      if (signal.aborted) return reject(new SubmuxError("CANCELLED", "Codex run cancelled.", 499));
      if (fault || !completed) return reject(fault ?? new SubmuxError("INTERNAL_ERROR", "Codex closed before completion.", 502));
      resolve({ backendThreadId: threadId, resultText, usage,
        ...(diffLines.length ? { diffSummary: diffLines.join("\n") } : {}) });
    });

    lines.on("line", line => {
      if (exiting) return;
      try {
        const { id, method, params, result, error } = JSON.parse(line);
        // Server requests have a separate ID namespace. Never grant permissions or user input.
        if (id != null && method) {
          write({ id, error: { code: -32601, message: "Unsupported request" } });
          return;
        }
        if (id != null) {
          if (pending.has(id)) {
            pending.get(id)!(error ? "rejected" : result?.turnId === turnId ? "accepted" : "uncertain");
            return;
          }
          if (id > 3) return; // Late response after a delivery timeout.
          if (error) return stop("Codex rejected initialization or turn start.");
          if (id === 1) {
            write({ method: "initialized" });
            request(2, req.backendThreadId ? "thread/resume" : "thread/start", {
              ...(req.backendThreadId ? { threadId: req.backendThreadId } : {}),
              model: req.model, cwd: req.cwd, approvalPolicy: "never", sandbox: sandboxMode,
              config: { model_reasoning_effort: req.reasoningEffort }
            });
          } else if (id === 2 && !threadId) {
            if (!result?.thread?.id || (req.backendThreadId && req.backendThreadId !== result.thread.id) ||
                result.approvalPolicy !== "never" || result.sandbox?.type !== sandbox[sandboxMode] ||
                !result.cwd || resolveRealPathFallback(result.cwd) !== resolveRealPathFallback(req.cwd) ||
                result.model !== req.model || result.reasoningEffort !== req.reasoningEffort) {
              return stop("Codex did not confirm the requested thread, workspace, sandbox, model and effort.");
            }
            threadId = result.thread.id;
            request(3, "turn/start", { threadId, input: input(req.prompt), effort: req.reasoningEffort });
          } else if (id === 3 && threadId && !turnId) {
            if (!result?.turn?.id) return stop("Missing Codex turn identity.");
            turnId = result.turn.id;
            ready();
          }
          return;
        }

        if (!threadId || !turnId || params?.threadId !== threadId) return;
        if (method === "turn/completed" && params.turn?.id === turnId) {
          if (params.turn.status !== "completed") return stop("Codex turn did not complete.");
          completed = true;
          stop();
          return;
        }
        if (params.turnId !== turnId) return;
        if (method === "thread/tokenUsage/updated") {
          // Total is cumulative across turns. Do not attribute earlier turns to this run.
          const tokens = usageSchema.safeParse(params.tokenUsage?.total);
          if (tokens.success && !req.backendThreadId) {
            usage = tokens.data;
            emit({ type: "usage", data: tokens.data });
          }
        } else if (method === "item/started" || method === "item/completed") {
          const item = params.item;
          const done = method === "item/completed";
          if (item?.type === "agentMessage" && done && typeof item.text === "string") {
            resultText = item.text;
            emit({ type: "delta", message: item.text, data: { completed: true } });
          } else if (item?.type === "fileChange" && done && Array.isArray(item.changes)) {
            const changes = item.changes.map((c: { path: string }) => ({ path: c.path }));
            for (const change of changes) diffLines.push(change.path);
            emit({ type: "diff_summary", data: { changes } });
          } else if (["commandExecution", "mcpToolCall", "webSearch"].includes(item?.type)) {
            emit({ type: done ? "tool_end" : "tool_start", data: { tool: item.type } });
          }
        }
      } catch {
        stop("Invalid Codex app-server response.");
      }
    });
    request(1, "initialize", { clientInfo: { name: "submux", version: SUBMUX_VERSION }, capabilities: {} });
  });
}
