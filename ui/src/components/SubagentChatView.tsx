import { useMemo, useState } from "react";
import type { RunRecord, RunStreamEvent } from "../../../src/shared/types.js";
import type { UiMessages } from "../i18n.js";
import { MarkdownView } from "./MarkdownView.js";

export interface SubagentChatViewProps {
  run: RunRecord;
  events: RunStreamEvent[];
  resultText?: string;
  diffSummary?: string;
  errorMessage?: string;
  errorCode?: string;
  loadingEvents: boolean;
  messages: UiMessages;
  onReloadEvents: () => Promise<void>;
}

interface PairedToolStep {
  id: string;
  command: string;
  displayCommand: string;
  status: "running" | "done" | "error";
  exitCode?: number;
}

function cleanShellWrapper(cmd: string): string {
  const trimmed = cmd.trim();
  const match = /^(?:\/bin\/(?:z?sh|bash)\s+-lc\s+)(['"])([\s\S]+)\1$/.exec(trimmed);
  if (match?.[2]) {
    return match[2];
  }
  return trimmed;
}

function basenamePath(fullPath: string): string {
  const cleaned = fullPath.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || fullPath;
}

export function SubagentChatView({
  run,
  events,
  resultText,
  diffSummary,
  errorMessage,
  errorCode,
  loadingEvents,
  messages,
  onReloadEvents
}: SubagentChatViewProps) {
  const q = messages.queue;
  const isActive = run.status === "queued" || run.status === "running";
  const [stepsExpanded, setStepsExpanded] = useState(isActive);
  const [rawEventsExpanded, setRawEventsExpanded] = useState(false);

  const parsedTranscript = useMemo(() => {
    const thoughts: string[] = [];
    const progressDeltas: string[] = [];
    const toolsByKey = new Map<string, PairedToolStep>();
    const toolOrder: string[] = [];

    const normalizedFinal = (resultText ?? "").trim();

    for (const ev of events) {
      if (ev.type === "thinking" && ev.message?.trim()) {
        thoughts.push(ev.message.trim());
      } else if (ev.type === "tool_start") {
        const itemId =
          typeof ev.data?.itemId === "string" ? ev.data.itemId : `seq-${ev.seq}`;
        const rawCmd = ev.message ?? String(ev.data?.command ?? "tool");
        const step: PairedToolStep = {
          id: itemId,
          command: rawCmd,
          displayCommand: cleanShellWrapper(rawCmd),
          status: "running"
        };
        toolsByKey.set(itemId, step);
        toolOrder.push(itemId);
      } else if (ev.type === "tool_end") {
        const itemId = typeof ev.data?.itemId === "string" ? ev.data.itemId : undefined;
        const rawCmd = ev.message ?? String(ev.data?.command ?? "tool");
        const exitCode = typeof ev.data?.exitCode === "number" ? ev.data.exitCode : undefined;
        const failed =
          (exitCode !== undefined && exitCode !== 0) || ev.data?.status === "failed";

        let matched: PairedToolStep | undefined = itemId ? toolsByKey.get(itemId) : undefined;
        if (!matched) {
          for (let idx = toolOrder.length - 1; idx >= 0; idx--) {
            const candidate = toolsByKey.get(toolOrder[idx]!);
            if (candidate && candidate.status === "running" && candidate.command === rawCmd) {
              matched = candidate;
              break;
            }
          }
        }
        if (matched) {
          matched.status = failed ? "error" : "done";
          if (exitCode !== undefined) matched.exitCode = exitCode;
        } else {
          const fallbackKey = itemId ?? `end-${ev.seq}`;
          toolsByKey.set(fallbackKey, {
            id: fallbackKey,
            command: rawCmd,
            displayCommand: cleanShellWrapper(rawCmd),
            status: failed ? "error" : "done",
            ...(exitCode !== undefined ? { exitCode } : {})
          });
          toolOrder.push(fallbackKey);
        }
      } else if (ev.type === "delta" && ev.message?.trim()) {
        const msg = ev.message.trim();
        // Keep intermediate progress updates distinct from the final assistant answer.
        const isCompletedDelta = ev.data?.completed !== false;
        if (isCompletedDelta && msg !== normalizedFinal && !progressDeltas.includes(msg)) {
          progressDeltas.push(msg);
        }
      }
    }

    const tools = toolOrder.map((k) => toolsByKey.get(k)!).filter(Boolean);
    return { thoughts, progressDeltas, tools };
  }, [events, resultText]);

  const diffLines = useMemo(() => {
    if (!diffSummary?.trim()) return [];
    return diffSummary
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  }, [diffSummary]);

  const totalStepsCount = parsedTranscript.thoughts.length + parsedTranscript.tools.length;

  return (
    <div className="smx-chat-thread" data-section="subagent-chat">
      {/* User / Host delegated prompt bubble */}
      <div className="smx-chat-msg is-user">
        <div className="smx-chat-msg-head">
          <span className="smx-chat-role">{q.chatDelegatedByHost}</span>
          <span className="smx-muted smx-mono">
            {basenamePath(run.cwd)} · {q.turnLabel(run.turnIndex)}
          </span>
        </div>
        <div className="smx-chat-prompt-body">
          <MarkdownView text={run.prompt} />
        </div>
      </div>

      {/* Subagent assistant response bubble */}
      <div className="smx-chat-msg is-assistant">
        <div className="smx-chat-msg-head">
          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
            <span className="smx-chat-role">{q.chatSubagentRole}</span>
            <span className="smx-badge smx-mono">
              {run.backend} · {run.model} · {run.reasoningEffort}
            </span>
          </div>
          <span className="smx-muted" style={{ fontSize: "11px" }}>
            {q.chatReadOnlyHint}
          </span>
        </div>

        {/* Intermediate assistant updates before final reply */}
        {parsedTranscript.progressDeltas.length > 0 && (
          <div className="smx-chat-progress-notes">
            {parsedTranscript.progressDeltas.map((note, idx) => (
              <div key={idx} className="smx-chat-note-line">
                {note}
              </div>
            ))}
          </div>
        )}

        {/* Collapsible thinking + paired tool call steps */}
        {totalStepsCount > 0 && (
          <div className="smx-chat-steps">
            <button
              type="button"
              className="smx-chat-steps-toggle"
              aria-expanded={stepsExpanded}
              onClick={() => setStepsExpanded((prev) => !prev)}
            >
              <span className="smx-chat-chevron">{stepsExpanded ? "▾" : "▸"}</span>
              <span>
                {q.chatStepsSummary(
                  parsedTranscript.thoughts.length,
                  parsedTranscript.tools.length,
                  diffLines.length
                )}
              </span>
            </button>

            {stepsExpanded && (
              <div className="smx-chat-steps-body">
                {parsedTranscript.thoughts.map((thought, idx) => (
                  <div key={`th-${idx}`} className="smx-chat-step-row is-thought">
                    <span className="smx-chat-step-icon" aria-hidden="true">
                      ◦
                    </span>
                    <span className="smx-muted">{thought}</span>
                  </div>
                ))}
                {parsedTranscript.tools.map((tool) => (
                  <div key={tool.id} className="smx-chat-step-row">
                    <span
                      className={`smx-chat-step-status ${
                        tool.status === "error"
                          ? "is-err"
                          : tool.status === "done"
                            ? "is-ok"
                            : "is-run"
                      }`}
                      aria-hidden="true"
                    >
                      {tool.status === "error" ? "✕" : tool.status === "done" ? "✓" : "⋯"}
                    </span>
                    <code className="smx-mono smx-chat-tool-cmd" title={tool.command}>
                      {tool.displayCommand}
                    </code>
                    {tool.exitCode !== undefined && tool.exitCode !== 0 && (
                      <span className="smx-badge smx-badge-danger smx-mono">
                        exit {tool.exitCode}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Final rendered Markdown answer */}
        {resultText ? (
          <div className="smx-chat-answer" data-section="chat-markdown-answer">
            <MarkdownView text={resultText} />
          </div>
        ) : isActive ? (
          <div className="smx-muted">
            {run.status === "queued" ? q.chatQueuedWaiting : q.chatStreamingReply}
          </div>
        ) : null}

        {/* File diff summary card */}
        {diffLines.length > 0 && (
          <div className="smx-chat-diff-card">
            <div className="smx-muted" style={{ fontSize: "11.5px", fontWeight: 600 }}>
              {q.diffHeading} ({diffLines.length})
            </div>
            <div className="smx-chat-diff-list smx-mono">
              {diffLines.map((line, idx) => (
                <div key={idx} className="smx-chat-diff-line">
                  {line}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Error callout */}
        {errorMessage && (
          <div className="smx-chat-error-card">
            <strong style={{ fontSize: "12px" }}>{q.errorHeading(errorCode)}</strong>
            <div className="smx-mono" style={{ fontSize: "11.5px", whiteSpace: "pre-wrap" }}>
              {errorMessage}
            </div>
          </div>
        )}
      </div>

      {/* Collapsible raw debug event log + internal IDs (hidden by default) */}
      <div className="smx-chat-debug-bar">
        <button
          type="button"
          className="smx-btn smx-btn-ghost"
          data-action="toggle-raw-events"
          aria-expanded={rawEventsExpanded}
          onClick={() => setRawEventsExpanded((prev) => !prev)}
        >
          {rawEventsExpanded
            ? q.hideRawEvents
            : q.showRawEvents(events.length || run.eventCount)}
        </button>
        <button
          type="button"
          className="smx-btn smx-btn-ghost"
          disabled={loadingEvents}
          onClick={() => void onReloadEvents()}
        >
          {loadingEvents ? q.loading : q.reloadLogs}
        </button>
      </div>

      {rawEventsExpanded && (
        <div className="smx-chat-debug-drawer" data-section="raw-debug-drawer">
          <div className="smx-muted smx-mono" style={{ display: "flex", gap: "10px", flexWrap: "wrap", fontSize: "11px" }}>
            <span>{q.runIdLabel}: {run.runId}</span>
            <span>{q.sessionIdLabel}: {run.sessionId}</span>
            {run.backendThreadId && <span>{q.threadLabel}: {run.backendThreadId}</span>}
          </div>
          <div className="smx-events-list">
            {events.length > 0 ? (
              events.map((ev) => (
                <div key={ev.seq} className="smx-event-row">
                  <span className="smx-muted">#{ev.seq}</span>
                  <span style={{ color: "var(--smx-info)" }}>{ev.type}</span>
                  <span>{ev.message ?? JSON.stringify(ev.data ?? {})}</span>
                </div>
              ))
            ) : (
              <div className="smx-muted">
                {loadingEvents ? q.fetchingEvents : q.noEvents}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
