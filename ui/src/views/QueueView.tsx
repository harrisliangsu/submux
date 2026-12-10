import { useEffect, useMemo, useState } from "react";
import type {
  DaemonSnapshot,
  RunRecord,
  RunStatus,
  RunStreamEvent
} from "../../../src/shared/types.js";
import type { UiMessages } from "../i18n.js";
import type { RunDetailResponse } from "../transport/index.js";

export interface QueueViewProps {
  snapshot: DaemonSnapshot;
  messages: UiMessages;
  initialSelectedRunId?: string;
  onRefresh: () => Promise<void>;
  onCancelRun: (runId: string) => Promise<void>;
  onClearFinished: () => Promise<void>;
  onFetchRunDetail: (runId: string) => Promise<RunDetailResponse>;
}

type RunFilter = "all" | "active" | "completed" | "issues";

function isActive(status: RunStatus): boolean {
  return status === "queued" || status === "running";
}

function statusBadgeClass(status: RunStatus): string {
  switch (status) {
    case "running":
      return "smx-badge smx-badge-info";
    case "queued":
      return "smx-badge smx-badge-warning";
    case "completed":
      return "smx-badge smx-badge-success";
    case "failed":
    case "timed_out":
    case "stale":
      return "smx-badge smx-badge-danger";
    case "cancelled":
    default:
      return "smx-badge";
  }
}

function basenamePath(fullPath: string): string {
  const cleaned = fullPath.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || fullPath;
}

function formatDuration(run: RunRecord): string {
  const start = run.startedAt ?? run.enqueuedAt;
  const end = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
  const deltaSec = Math.max(0, Math.round((end - Date.parse(start)) / 1000));
  if (deltaSec < 60) return `${deltaSec}s`;
  const m = Math.floor(deltaSec / 60);
  const s = deltaSec % 60;
  return `${m}m ${s}s`;
}

export function QueueView({
  snapshot,
  messages,
  initialSelectedRunId,
  onRefresh,
  onCancelRun,
  onClearFinished,
  onFetchRunDetail
}: QueueViewProps) {
  const q = messages.queue;
  const [filter, setFilter] = useState<RunFilter>("all");
  const [expandedRunId, setExpandedRunId] = useState<string | undefined>(initialSelectedRunId);
  const [detailsByRunId, setDetailsByRunId] = useState<Record<string, RunDetailResponse>>({});
  const [loadingDetailId, setLoadingDetailId] = useState<string | undefined>(undefined);
  const [stoppingRunId, setStoppingRunId] = useState<string | undefined>(undefined);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    if (initialSelectedRunId) {
      setExpandedRunId(initialSelectedRunId);
    }
  }, [initialSelectedRunId]);

  const loadDetail = async (runId: string): Promise<void> => {
    setLoadingDetailId(runId);
    try {
      const detail = await onFetchRunDetail(runId);
      setDetailsByRunId((prev) => ({ ...prev, [runId]: detail }));
    } finally {
      setLoadingDetailId((cur) => (cur === runId ? undefined : cur));
    }
  };

  useEffect(() => {
    if (!expandedRunId) return;
    void loadDetail(expandedRunId);
  }, [expandedRunId, snapshot.runs.find((r) => r.runId === expandedRunId)?.eventCount, snapshot.runs.find((r) => r.runId === expandedRunId)?.status]);

  const sortedRuns = useMemo(() => {
    // Active (running -> queued by queuePosition) first, then newest finished first.
    const runs = [...snapshot.runs];
    runs.sort((a, b) => {
      const rank = (r: RunRecord) =>
        r.status === "running" ? 0 : r.status === "queued" ? 1 : 2;
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      if (a.status === "queued" && b.status === "queued") {
        return (a.queuePosition ?? 9999) - (b.queuePosition ?? 9999);
      }
      return b.enqueuedAt.localeCompare(a.enqueuedAt);
    });
    return runs;
  }, [snapshot.runs]);

  const filteredRuns = useMemo(() => {
    return sortedRuns.filter((run) => {
      if (filter === "active") return isActive(run.status);
      if (filter === "completed") return run.status === "completed";
      if (filter === "issues") {
        return (
          run.status === "failed" ||
          run.status === "cancelled" ||
          run.status === "timed_out" ||
          run.status === "stale"
        );
      }
      return true;
    });
  }, [sortedRuns, filter]);

  const profileNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of snapshot.config.profiles) {
      map.set(p.id, p.name);
    }
    return map;
  }, [snapshot.config.profiles]);

  const finishedCount = snapshot.runs.filter((r) => !isActive(r.status)).length;
  const { running, queued, maxConcurrent, serializeSameWorkspaceWrites, activeLocks } =
    snapshot.concurrency;

  const slotIndicators = Array.from({ length: Math.min(maxConcurrent, 12) }, (_, idx) => idx < running);

  const handleStop = async (runId: string): Promise<void> => {
    setStoppingRunId(runId);
    try {
      await onCancelRun(runId);
    } finally {
      setStoppingRunId((cur) => (cur === runId ? undefined : cur));
    }
  };

  const handleClear = async (): Promise<void> => {
    setClearing(true);
    try {
      await onClearFinished();
    } finally {
      setClearing(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      <section className="smx-panel" aria-label={q.summaryAriaLabel}>
        <div className="smx-meter-row">
          <div>
            <h2 className="smx-section-title">{q.poolTitle}</h2>
            <div className="smx-muted smx-mono" id="smx-concurrency-summary">
              {q.poolStats(
                running,
                maxConcurrent,
                queued,
                serializeSameWorkspaceWrites,
                activeLocks.length
              )}
            </div>
          </div>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <button
              type="button"
              id="btn-refresh-queue"
              className="smx-btn"
              onClick={() => void onRefresh()}
            >
              {q.refresh}
            </button>
            <button
              type="button"
              id="btn-clear-finished"
              className="smx-btn"
              disabled={finishedCount === 0 || clearing}
              onClick={() => void handleClear()}
              title={q.clearFinishedTitle}
            >
              {clearing ? q.clearing : q.clearFinished(finishedCount)}
            </button>
          </div>
        </div>

        <div className="smx-meter-slots" aria-hidden="true">
          {slotIndicators.map((active, idx) => (
            <span key={idx} className={`smx-slot-pip${active ? " is-active" : ""}`} />
          ))}
        </div>
      </section>

      <div className="smx-filters" role="tablist" aria-label={q.filtersAriaLabel}>
        {(
          [
            ["all", q.filterAll(snapshot.runs.length)],
            ["active", q.filterActive(running + queued)],
            [
              "completed",
              q.filterCompleted(snapshot.runs.filter((r) => r.status === "completed").length)
            ],
            [
              "issues",
              q.filterIssues(
                snapshot.runs.filter(
                  (r) =>
                    r.status === "failed" ||
                    r.status === "cancelled" ||
                    r.status === "timed_out" ||
                    r.status === "stale"
                ).length
              )
            ]
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            id={`filter-runs-${id}`}
            className={`smx-chip${filter === id ? " is-selected" : ""}`}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {filteredRuns.length === 0 ? (
        <div className="smx-empty" id="smx-empty-runs">
          {q.emptyBeforeCode}
          <code className="smx-mono">submux_run</code>
          {q.emptyAfterCode}
        </div>
      ) : (
        <div className="smx-run-list">
          {filteredRuns.map((run) => {
            const expanded = expandedRunId === run.runId;
            const detail = detailsByRunId[run.runId];
            const active = isActive(run.status);

            return (
              <article key={run.runId} className="smx-run-card" data-run-id={run.runId}>
                <div className="smx-run-top">
                  <div className="smx-run-meta">
                    <span className={statusBadgeClass(run.status)} data-run-status={run.status}>
                      <span className="smx-dot" />
                      {q.statusLabel(run.status, run.queuePosition)}
                    </span>
                    {run.profileId && (
                      <span className="smx-badge">
                        {profileNameById.get(run.profileId) ?? run.profileId}
                      </span>
                    )}
                    <span className="smx-badge smx-mono">
                      {run.model} · {run.reasoningEffort}
                    </span>
                    <span className="smx-badge">{messages.permissions[run.permission]}</span>
                    <span className="smx-muted smx-mono" title={run.cwd}>
                      {basenamePath(run.cwd)} · {q.turnLabel(run.turnIndex)} · {formatDuration(run)}
                    </span>
                  </div>

                  <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                    {active && (
                      <button
                        type="button"
                        className="smx-btn smx-btn-danger"
                        data-action="stop-run"
                        disabled={stoppingRunId === run.runId}
                        onClick={() => void handleStop(run.runId)}
                      >
                        {stoppingRunId === run.runId ? q.stopping : q.stop}
                      </button>
                    )}
                    <button
                      type="button"
                      className="smx-btn"
                      data-action="toggle-detail"
                      onClick={() => setExpandedRunId(expanded ? undefined : run.runId)}
                    >
                      {expanded ? q.hideDetail : q.inspect}
                    </button>
                  </div>
                </div>

                <p className="smx-run-prompt">{run.prompt}</p>

                {run.errorMessage && !expanded && (
                  <div className="smx-muted" style={{ color: "var(--smx-danger)" }}>
                    {run.errorCode ? `[${run.errorCode}] ` : ""}
                    {run.errorMessage}
                  </div>
                )}

                {expanded && (
                  <div className="smx-run-detail">
                    <div className="smx-muted smx-mono" style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
                      <span>{q.runIdLabel}: {run.runId}</span>
                      <span>{q.sessionIdLabel}: {run.sessionId}</span>
                      {run.backendThreadId && <span>{q.threadLabel}: {run.backendThreadId}</span>}
                      {run.usage?.totalTokens !== undefined && (
                        <span>{q.tokensLabel}: {run.usage.totalTokens}</span>
                      )}
                    </div>

                    {(detail?.run.resultText ?? run.resultText) && (
                      <div>
                        <div className="smx-muted" style={{ marginBottom: "4px" }}>
                          {q.resultHeading}
                        </div>
                        <pre className="smx-code-block">
                          {detail?.run.resultText ?? run.resultText}
                        </pre>
                      </div>
                    )}

                    {(detail?.run.errorMessage ?? run.errorMessage) && (
                      <div>
                        <div className="smx-muted" style={{ marginBottom: "4px", color: "var(--smx-danger)" }}>
                          {q.errorHeading(detail?.run.errorCode ?? run.errorCode)}
                        </div>
                        <pre className="smx-code-block">
                          {detail?.run.errorMessage ?? run.errorMessage}
                        </pre>
                      </div>
                    )}

                    {(detail?.run.diffSummary ?? run.diffSummary) && (
                      <div>
                        <div className="smx-muted" style={{ marginBottom: "4px" }}>
                          {q.diffHeading}
                        </div>
                        <pre className="smx-code-block">
                          {detail?.run.diffSummary ?? run.diffSummary}
                        </pre>
                      </div>
                    )}

                    <div>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          marginBottom: "4px"
                        }}
                      >
                        <span className="smx-muted">
                          {q.eventsHeading(detail?.events.length ?? run.eventCount)}
                        </span>
                        <button
                          type="button"
                          className="smx-btn smx-btn-ghost"
                          disabled={loadingDetailId === run.runId}
                          onClick={() => void loadDetail(run.runId)}
                        >
                          {loadingDetailId === run.runId ? q.loading : q.reloadLogs}
                        </button>
                      </div>

                      <div className="smx-events-list">
                        {detail && detail.events.length > 0 ? (
                          detail.events.map((ev: RunStreamEvent) => (
                            <div key={ev.seq} className="smx-event-row">
                              <span className="smx-muted">#{ev.seq}</span>
                              <span style={{ color: "var(--smx-info)" }}>{ev.type}</span>
                              <span>{ev.message ?? JSON.stringify(ev.data ?? {})}</span>
                            </div>
                          ))
                        ) : (
                          <div className="smx-muted">
                            {loadingDetailId === run.runId ? q.fetchingEvents : q.noEvents}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
