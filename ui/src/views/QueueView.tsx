import { useEffect, useMemo, useState } from "react";
import type {
  DaemonSnapshot,
  FeedbackTag,
  RunRecord,
  RunStatus,
  RunStreamEvent,
  SubmitFeedbackRequest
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
  onSubmitFeedback: (runId: string, req: SubmitFeedbackRequest) => Promise<void>;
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

function formatMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  if (safe < 1000) return `${safe}ms`;
  if (safe < 10_000) return `${(safe / 1000).toFixed(1)}s`;
  const sec = Math.round(safe / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

function formatDuration(run: RunRecord): string {
  if (run.timing?.runningMs !== undefined) {
    return formatMs(run.timing.runningMs);
  }
  const start = run.startedAt ?? run.enqueuedAt;
  const end = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
  return formatMs(Math.max(0, end - Date.parse(start)));
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

function getCacheHitPct(usage?: RunRecord["usage"]): number | undefined {
  if (!usage || !usage.inputTokens || usage.inputTokens <= 0) return undefined;
  if (usage.cachedInputTokens === undefined || usage.cachedInputTokens < 0) return undefined;
  return Math.round(Math.min(1, usage.cachedInputTokens / usage.inputTokens) * 100);
}

function feedbackMatchesOption(
  feedback: RunRecord["feedback"],
  opt: { rating: "positive" | "negative"; tags: FeedbackTag[] }
): boolean {
  if (!feedback || feedback.rating !== opt.rating) return false;
  if (opt.tags.length === 0) return feedback.tags.length === 0;
  return opt.tags.every((tag) => feedback.tags.includes(tag));
}

export function QueueView({
  snapshot,
  messages,
  initialSelectedRunId,
  onRefresh,
  onCancelRun,
  onClearFinished,
  onFetchRunDetail,
  onSubmitFeedback
}: QueueViewProps) {
  const q = messages.queue;
  const [filter, setFilter] = useState<RunFilter>("all");
  const [expandedRunId, setExpandedRunId] = useState<string | undefined>(initialSelectedRunId);
  const [detailsByRunId, setDetailsByRunId] = useState<Record<string, RunDetailResponse>>({});
  const [loadingDetailId, setLoadingDetailId] = useState<string | undefined>(undefined);
  const [stoppingRunId, setStoppingRunId] = useState<string | undefined>(undefined);
  const [submittingFeedbackId, setSubmittingFeedbackId] = useState<string | undefined>(undefined);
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

  const handleFeedback = async (
    runId: string,
    rating: "positive" | "negative",
    tags: FeedbackTag[]
  ): Promise<void> => {
    setSubmittingFeedbackId(runId);
    try {
      await onSubmitFeedback(runId, { rating, tags });
    } finally {
      setSubmittingFeedbackId((cur) => (cur === runId ? undefined : cur));
    }
  };

  const telemetry = snapshot.telemetry;
  const kpiSegments: string[] = [];
  if (telemetry && telemetry.totalRuns > 0) {
    kpiSegments.push(q.kpiRuns(telemetry.totalRuns));
    kpiSegments.push(q.kpiSuccessRate(Math.round(telemetry.successRate * 100)));
    if (telemetry.medianRunningMs !== undefined) {
      kpiSegments.push(q.kpiMedianDuration(formatMs(telemetry.medianRunningMs)));
    }
    if (telemetry.avgCacheHitRate !== undefined) {
      kpiSegments.push(q.kpiCacheHit(Math.round(telemetry.avgCacheHitRate * 100)));
    }
    if (telemetry.positiveFeedback > 0 || telemetry.negativeFeedback > 0) {
      kpiSegments.push(q.kpiFeedback(telemetry.positiveFeedback, telemetry.negativeFeedback));
    }
  }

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

        {kpiSegments.length > 0 && (
          <div className="smx-telemetry-kpi smx-mono" id="smx-telemetry-kpi">
            {kpiSegments.join(" · ")}
          </div>
        )}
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
            const cachePct = getCacheHitPct(run.usage);
            const decision = run.routingDecision ?? detail?.run.routingDecision;
            const timing = run.timing ?? detail?.run.timing;
            const activity = run.activity ?? detail?.run.activity;
            const usage = run.usage ?? detail?.run.usage;
            const feedback = run.feedback ?? detail?.run.feedback;
            const feedbackBadgeLabel = feedback
              ? feedback.tags[0]
                ? q.feedbackTagLabels[feedback.tags[0]]
                : feedback.rating === "positive"
                  ? q.feedbackTagLabels.accurate
                  : q.feedbackTagLabels.low_quality
              : undefined;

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
                    {feedback && feedbackBadgeLabel && (
                      <span
                        className={`smx-badge ${
                          feedback.rating === "positive" ? "smx-badge-success" : "smx-badge-warning"
                        }`}
                        data-feedback-rating={feedback.rating}
                      >
                        {feedbackBadgeLabel}
                      </span>
                    )}
                    <span className="smx-muted smx-mono" title={run.cwd}>
                      {basenamePath(run.cwd)} · {q.turnLabel(run.turnIndex)} · {formatDuration(run)}
                      {run.usage?.totalTokens !== undefined
                        ? ` · ${formatCompactTokens(run.usage.totalTokens)} tok${
                            cachePct !== undefined ? ` (${cachePct}%)` : ""
                          }`
                        : ""}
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
                    {decision && (
                      <div className="smx-obs-box" data-section="routing-decision">
                        <div className="smx-obs-head">
                          <strong style={{ fontSize: "12px" }}>{q.decisionHeading}</strong>
                          <span className="smx-badge smx-badge-info">
                            {q.decisionSources[decision.source]}
                          </span>
                          {decision.complexity && (
                            <span className="smx-badge">
                              {q.complexityLabels[decision.complexity]}
                            </span>
                          )}
                          {decision.confidence !== undefined && (
                            <span className="smx-badge smx-mono">
                              {q.decisionConfidence(Math.round(decision.confidence * 100))}
                            </span>
                          )}
                          {(decision.callerOverrodeModel || decision.callerOverrodeEffort) && (
                            <span className="smx-badge smx-badge-warning">
                              {q.decisionOverrideBadge}
                            </span>
                          )}
                          {decision.permissionClampedFrom && (
                            <span className="smx-badge smx-badge-warning">
                              {q.decisionPermissionClamped(
                                messages.permissions[decision.permissionClampedFrom],
                                messages.permissions[decision.permissionClampedTo]
                              )}
                            </span>
                          )}
                          <span className="smx-muted smx-mono">
                            {q.decisionLatency(decision.decisionMs)}
                          </span>
                        </div>
                        <div className="smx-muted">{decision.reason}</div>
                        {decision.fallbackReason && (
                          <div className="smx-muted" style={{ color: "var(--smx-warning)" }}>
                            {q.decisionFallbackLabel}: {decision.fallbackReason}
                          </div>
                        )}
                        {decision.candidates.length > 1 && (
                          <div className="smx-candidate-list">
                            <span className="smx-muted">{q.decisionCandidatesLabel}:</span>
                            {decision.candidates.map((cand, idx) => (
                              <span
                                key={`${cand.backend}-${cand.model}-${cand.reasoningEffort}-${idx}`}
                                className={`smx-badge smx-mono${
                                  cand.selected ? " smx-badge-info" : ""
                                }`}
                                title={cand.reason}
                              >
                                {cand.selected ? "✓ " : ""}
                                {cand.model} · {cand.reasoningEffort}
                                {cand.score !== undefined ? ` (${cand.score.toFixed(2)})` : ""}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {(timing || activity || usage) && (
                      <div className="smx-metrics-strip smx-mono" data-section="timing-activity">
                        <span className="smx-muted" style={{ fontFamily: "var(--smx-font-sans)" }}>
                          {q.metricsHeading}:
                        </span>
                        {timing?.queuedMs !== undefined && (
                          <span className="smx-metric-pill">
                            {q.metricQueueWait(formatMs(timing.queuedMs))}
                          </span>
                        )}
                        {timing?.firstEventMs !== undefined && (
                          <span className="smx-metric-pill">
                            {q.metricFirstEvent(formatMs(timing.firstEventMs))}
                          </span>
                        )}
                        {timing?.runningMs !== undefined && (
                          <span className="smx-metric-pill">
                            {q.metricRunDuration(formatMs(timing.runningMs))}
                          </span>
                        )}
                        {activity && (
                          <>
                            <span className="smx-metric-pill">
                              {q.metricTools(activity.toolCalls)}
                            </span>
                            {activity.thinkingEvents > 0 && (
                              <span className="smx-metric-pill">
                                {q.metricThinking(activity.thinkingEvents)}
                              </span>
                            )}
                            {activity.fileChanges > 0 && (
                              <span className="smx-metric-pill">
                                {q.metricFiles(activity.fileChanges)}
                              </span>
                            )}
                          </>
                        )}
                        {usage?.totalTokens !== undefined && (
                          <span className="smx-metric-pill">
                            {q.tokensLabel} {formatCompactTokens(usage.totalTokens)}
                            {getCacheHitPct(usage) !== undefined
                              ? ` · ${q.metricCacheHit(getCacheHitPct(usage)!)}`
                              : ""}
                          </span>
                        )}
                      </div>
                    )}

                    {!active && (
                      <div className="smx-feedback-bar" data-section="run-feedback">
                        <span className="smx-muted">{q.feedbackHeading}:</span>
                        <div className="smx-feedback-chips">
                          {q.feedbackOptions.map((opt) => {
                            const selected = feedbackMatchesOption(feedback, opt);
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                className={`smx-chip smx-feedback-chip${
                                  selected
                                    ? opt.rating === "positive"
                                      ? " is-positive"
                                      : " is-negative"
                                    : ""
                                }`}
                                data-feedback-option={opt.id}
                                disabled={submittingFeedbackId === run.runId}
                                onClick={() => void handleFeedback(run.runId, opt.rating, opt.tags)}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                        {feedback && (
                          <span className="smx-muted" style={{ fontSize: "11px" }}>
                            {q.feedbackRecorded}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="smx-muted smx-mono" style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
                      <span>{q.runIdLabel}: {run.runId}</span>
                      <span>{q.sessionIdLabel}: {run.sessionId}</span>
                      {run.backendThreadId && <span>{q.threadLabel}: {run.backendThreadId}</span>}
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
