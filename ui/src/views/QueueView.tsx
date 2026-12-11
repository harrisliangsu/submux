import { useEffect, useMemo, useState } from "react";
import { KNOWN_BACKENDS } from "../../../src/shared/schema.js";
import type {
  DaemonSnapshot,
  FeedbackTag,
  LockIsolationMode,
  PlanRecord,
  PlanStepRecord,
  PlanStepStatus,
  RoutingDecision,
  RunRecord,
  RunStatus,
  ScopeEnforcementLevel,
  SubmitFeedbackRequest,
  TaskScenario
} from "../../../src/shared/types.js";
import { SubagentChatView } from "../components/SubagentChatView.js";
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

type QueueUnit =
  | {
      kind: "plan";
      id: string;
      plan: PlanRecord;
      runs: RunRecord[];
      sortRank: number;
      minQueuePos: number;
      latestTimestamp: string;
      isActive: boolean;
      isCompleted: boolean;
      hasIssues: boolean;
    }
  | {
      kind: "batch";
      id: string;
      batchId: string;
      runs: RunRecord[];
      sortRank: number;
      minQueuePos: number;
      latestTimestamp: string;
      isActive: boolean;
      isCompleted: boolean;
      hasIssues: boolean;
    }
  | {
      kind: "run";
      id: string;
      run: RunRecord;
      sortRank: number;
      minQueuePos: number;
      latestTimestamp: string;
      isActive: boolean;
      isCompleted: boolean;
      hasIssues: boolean;
    };

interface SelectedPlanStepState {
  planId: string;
  stepId: string;
  runId?: string;
}

const ITEMS_PER_PAGE = 5;

function buildPageNumbers(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: Array<number | "ellipsis"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("ellipsis");
  for (let p = start; p <= end; p++) pages.push(p);
  if (end < total - 1) pages.push("ellipsis");
  pages.push(total);
  return pages;
}

function isActive(status: RunStatus): boolean {
  return status === "queued" || status === "running";
}

function isIssueRunStatus(status: RunStatus): boolean {
  return (
    status === "failed" ||
    status === "cancelled" ||
    status === "timed_out" ||
    status === "stale"
  );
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

function planStepBadgeClass(status: PlanStepStatus): string {
  switch (status) {
    case "running":
      return "smx-badge smx-badge-info";
    case "queued":
      return "smx-badge smx-badge-warning";
    case "completed":
    case "accepted":
      return "smx-badge smx-badge-success";
    case "failed":
      return "smx-badge smx-badge-danger";
    case "planned":
    case "cancelled":
    case "skipped":
    case "superseded":
    default:
      return "smx-badge";
  }
}

function formatBackendName(backendId: string): string {
  return KNOWN_BACKENDS.find((b) => b.id === backendId)?.name ?? backendId;
}

function isTaskScenario(value?: string): value is TaskScenario {
  return value === "coding" || value === "review" || value === "research" || value === "testing";
}

function basenamePath(fullPath: string): string {
  const cleaned = fullPath.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || fullPath;
}

function shortRunId(runId: string): string {
  return runId.length > 12 ? runId.slice(0, 12) : runId;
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

function cleanDecisionReasonForUi(decision: RoutingDecision): string {
  if (!decision.repoFacts && !decision.crossVendorApplied) {
    return decision.reason;
  }
  return decision.reason
    .replace(/\s*·\s*facts\[[^\]]*\]/g, "")
    .replace(/\s*·\s*cross-vendor\([^)]*\)/g, "");
}

function sortRunsForDisplay(runs: readonly RunRecord[]): RunRecord[] {
  const copy = [...runs];
  copy.sort((a, b) => {
    const rank = (r: RunRecord) =>
      r.status === "running" ? 0 : r.status === "queued" ? 1 : 2;
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    if (a.status === "queued" && b.status === "queued") {
      return (a.queuePosition ?? 9999) - (b.queuePosition ?? 9999);
    }
    return b.enqueuedAt.localeCompare(a.enqueuedAt);
  });
  return copy;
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
  const pm = messages.profiles;
  const [filter, setFilter] = useState<RunFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const [expandedRunId, setExpandedRunId] = useState<string | undefined>(initialSelectedRunId);
  const [selectedPlanStep, setSelectedPlanStep] = useState<SelectedPlanStepState | undefined>(
    undefined
  );
  const [highlightedRunId, setHighlightedRunId] = useState<string | undefined>(undefined);
  const [detailsByRunId, setDetailsByRunId] = useState<Record<string, RunDetailResponse>>({});
  const [loadingDetailId, setLoadingDetailId] = useState<string | undefined>(undefined);
  const [stoppingRunId, setStoppingRunId] = useState<string | undefined>(undefined);
  const [submittingFeedbackId, setSubmittingFeedbackId] = useState<string | undefined>(undefined);
  const [clearing, setClearing] = useState(false);

  const runsById = useMemo(() => {
    const map = new Map<string, RunRecord>();
    for (const run of snapshot.runs) {
      map.set(run.runId, run);
    }
    return map;
  }, [snapshot.runs]);

  const loadDetail = async (runId: string): Promise<void> => {
    setLoadingDetailId(runId);
    try {
      const detail = await onFetchRunDetail(runId);
      setDetailsByRunId((prev) => ({ ...prev, [runId]: detail }));
    } finally {
      setLoadingDetailId((cur) => (cur === runId ? undefined : cur));
    }
  };

  const selectedStepResolvedRunId = useMemo(() => {
    if (!selectedPlanStep) return undefined;
    if (selectedPlanStep.runId) return selectedPlanStep.runId;
    const plan = (snapshot.plans ?? []).find((p) => p.planId === selectedPlanStep.planId);
    const step = plan?.steps.find((s) => s.stepId === selectedPlanStep.stepId);
    return step?.latestRunId;
  }, [selectedPlanStep, snapshot.plans]);

  useEffect(() => {
    if (!selectedStepResolvedRunId) return;
    if (!runsById.has(selectedStepResolvedRunId)) return;
    void loadDetail(selectedStepResolvedRunId);
  }, [
    selectedStepResolvedRunId,
    runsById.get(selectedStepResolvedRunId ?? "")?.eventCount,
    runsById.get(selectedStepResolvedRunId ?? "")?.status
  ]);

  useEffect(() => {
    if (!expandedRunId || expandedRunId === selectedStepResolvedRunId) return;
    if (!runsById.has(expandedRunId)) return;
    void loadDetail(expandedRunId);
  }, [
    expandedRunId,
    selectedStepResolvedRunId,
    runsById.get(expandedRunId ?? "")?.eventCount,
    runsById.get(expandedRunId ?? "")?.status
  ]);

  // Build unified top-level display units (Plan cards, multi-run Batch cards, standalone Run cards)
  // BEFORE filtering and pagination so related waves/batches are never sliced across pages.
  const { allUnits, runOwnerMap } = useMemo(() => {
    const plans = snapshot.plans ?? [];
    const planById = new Map<string, PlanRecord>(plans.map((p) => [p.planId, p]));
    const claimedRunIds = new Set<string>();
    const runsByPlan = new Map<string, RunRecord[]>();
    const ownerMap = new Map<
      string,
      { unitId: string; planId?: string; stepId?: string; label: string }
    >();

    for (const plan of plans) {
      const unitId = `plan:${plan.planId}`;
      const list: RunRecord[] = [];
      const seen = new Set<string>();
      for (const step of plan.steps) {
        for (const rId of step.runIds) {
          const r = runsById.get(rId);
          if (r && !seen.has(r.runId)) {
            seen.add(r.runId);
            claimedRunIds.add(r.runId);
            list.push(r);
          }
          ownerMap.set(rId, {
            unitId,
            planId: plan.planId,
            stepId: step.stepId,
            label: `#${step.stepId}`
          });
        }
      }
      for (const run of snapshot.runs) {
        if (run.planId === plan.planId && !seen.has(run.runId)) {
          seen.add(run.runId);
          claimedRunIds.add(run.runId);
          list.push(run);
          ownerMap.set(run.runId, {
            unitId,
            planId: plan.planId,
            ...(run.stepId ? { stepId: run.stepId } : {}),
            label: run.stepId ? `#${run.stepId}` : shortRunId(run.runId)
          });
        }
      }
      runsByPlan.set(plan.planId, sortRunsForDisplay(list));
    }

    const units: QueueUnit[] = [];

    for (const plan of plans) {
      const linkedRuns = runsByPlan.get(plan.planId) ?? [];
      const hasRunning =
        linkedRuns.some((r) => r.status === "running") ||
        plan.steps.some((s) => s.status === "running");
      const hasQueued =
        linkedRuns.some((r) => r.status === "queued") ||
        plan.steps.some((s) => s.status === "queued");
      const unitActive =
        hasRunning || hasQueued || plan.status === "active" || plan.horizon === "rolling";
      const unitIssues =
        !unitActive &&
        (plan.status === "failed" ||
          plan.status === "cancelled" ||
          plan.steps.some((s) => s.status === "failed") ||
          linkedRuns.some((r) => isIssueRunStatus(r.status)));
      const unitCompleted = !unitActive && !unitIssues && plan.status === "completed";

      const queuedPositions = linkedRuns
        .filter((r) => r.status === "queued" && r.queuePosition !== undefined)
        .map((r) => r.queuePosition!);
      const minQueuePos =
        queuedPositions.length > 0 ? Math.min(...queuedPositions) : 9999;
      const latestRunTs = linkedRuns.reduce(
        (maxTs, r) => (r.enqueuedAt > maxTs ? r.enqueuedAt : maxTs),
        plan.updatedAt
      );

      units.push({
        kind: "plan",
        id: `plan:${plan.planId}`,
        plan,
        runs: linkedRuns,
        sortRank: hasRunning ? 0 : unitActive ? 1 : 2,
        minQueuePos,
        latestTimestamp: latestRunTs > plan.updatedAt ? latestRunTs : plan.updatedAt,
        isActive: unitActive,
        isCompleted: unitCompleted,
        hasIssues: unitIssues
      });
    }

    // Group remaining non-Plan runs by batchId (when >= 2 runs share a batchId).
    const unclaimedRuns = snapshot.runs.filter(
      (r) => !claimedRunIds.has(r.runId) && (!r.planId || !planById.has(r.planId))
    );
    const byBatch = new Map<string, RunRecord[]>();
    const singles: RunRecord[] = [];

    for (const run of unclaimedRuns) {
      if (run.batchId) {
        const list = byBatch.get(run.batchId) ?? [];
        list.push(run);
        byBatch.set(run.batchId, list);
      } else {
        singles.push(run);
      }
    }

    for (const [batchId, list] of byBatch.entries()) {
      if (list.length < 2) {
        singles.push(...list);
        continue;
      }
      const sorted = sortRunsForDisplay(list);
      const unitId = `batch:${batchId}`;
      for (const r of sorted) {
        ownerMap.set(r.runId, { unitId, label: shortRunId(r.runId) });
      }
      const hasRunning = sorted.some((r) => r.status === "running");
      const hasQueued = sorted.some((r) => r.status === "queued");
      const unitActive = hasRunning || hasQueued;
      const unitIssues = !unitActive && sorted.some((r) => isIssueRunStatus(r.status));
      const unitCompleted = !unitActive && !unitIssues;
      const queuedPositions = sorted
        .filter((r) => r.status === "queued" && r.queuePosition !== undefined)
        .map((r) => r.queuePosition!);
      const latestTs = sorted.reduce(
        (maxTs, r) => (r.enqueuedAt > maxTs ? r.enqueuedAt : maxTs),
        ""
      );

      units.push({
        kind: "batch",
        id: unitId,
        batchId,
        runs: sorted,
        sortRank: hasRunning ? 0 : hasQueued ? 1 : 2,
        minQueuePos: queuedPositions.length > 0 ? Math.min(...queuedPositions) : 9999,
        latestTimestamp: latestTs,
        isActive: unitActive,
        isCompleted: unitCompleted,
        hasIssues: unitIssues
      });
    }

    for (const run of singles) {
      const unitId = `run:${run.runId}`;
      ownerMap.set(run.runId, { unitId, label: shortRunId(run.runId) });
      const unitActive = isActive(run.status);
      units.push({
        kind: "run",
        id: unitId,
        run,
        sortRank: run.status === "running" ? 0 : run.status === "queued" ? 1 : 2,
        minQueuePos: run.queuePosition ?? 9999,
        latestTimestamp: run.enqueuedAt,
        isActive: unitActive,
        isCompleted: run.status === "completed",
        hasIssues: isIssueRunStatus(run.status)
      });
    }

    units.sort((a, b) => {
      if (a.sortRank !== b.sortRank) return a.sortRank - b.sortRank;
      if (a.sortRank === 1 && a.minQueuePos !== b.minQueuePos) {
        return a.minQueuePos - b.minQueuePos;
      }
      return b.latestTimestamp.localeCompare(a.latestTimestamp);
    });

    return { allUnits: units, runOwnerMap: ownerMap };
  }, [snapshot.plans, snapshot.runs, runsById]);

  const filteredUnits = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return allUnits.filter((unit) => {
      if (filter === "active" && !unit.isActive) return false;
      if (filter === "completed" && !unit.isCompleted) return false;
      if (filter === "issues" && !unit.hasIssues) return false;
      if (!query) return true;

      if (unit.kind === "plan") {
        const planText = `${unit.plan.title} ${unit.plan.source} ${unit.plan.rationale} ${unit.plan.steps
          .map((s) => `${s.stepId} ${s.title} ${s.writePaths.join(" ")} ${s.targetPaths.join(" ")}`)
          .join(" ")} ${unit.runs
          .map((r) => `${r.prompt} ${r.model} ${r.backend} ${basenamePath(r.cwd)}`)
          .join(" ")}`.toLowerCase();
        return planText.includes(query);
      }
      if (unit.kind === "batch") {
        const batchText = `${unit.batchId} ${unit.runs
          .map((r) => `${r.prompt} ${r.model} ${r.backend} ${basenamePath(r.cwd)}`)
          .join(" ")}`.toLowerCase();
        return batchText.includes(query);
      }
      const run = unit.run;
      const haystack = `${run.prompt} ${run.model} ${run.backend} ${basenamePath(run.cwd)} ${
        run.profileId ?? ""
      }`.toLowerCase();
      return haystack.includes(query);
    });
  }, [allUnits, filter, searchQuery]);

  const focusRunInView = (targetRunId: string): void => {
    const owner = runOwnerMap.get(targetRunId);
    if (!owner) return;

    let idx = filteredUnits.findIndex((u) => u.id === owner.unitId);
    if (idx === -1) {
      setFilter("all");
      setSearchQuery("");
      idx = allUnits.findIndex((u) => u.id === owner.unitId);
    }
    if (idx >= 0) {
      setPage(Math.floor(idx / ITEMS_PER_PAGE) + 1);
    }
    if (owner.planId && owner.stepId) {
      setSelectedPlanStep({
        planId: owner.planId,
        stepId: owner.stepId,
        runId: targetRunId
      });
    } else {
      setExpandedRunId(targetRunId);
    }
    setHighlightedRunId(targetRunId);
    setTimeout(() => {
      setHighlightedRunId((cur) => (cur === targetRunId ? undefined : cur));
    }, 2_200);
  };

  useEffect(() => {
    if (initialSelectedRunId) {
      focusRunInView(initialSelectedRunId);
    }
  }, [initialSelectedRunId]);

  const totalPages = Math.max(1, Math.ceil(filteredUnits.length / ITEMS_PER_PAGE));
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    if (page !== safePage) {
      setPage(safePage);
    }
  }, [page, safePage]);

  const pageStartIdx = (safePage - 1) * ITEMS_PER_PAGE;
  const visibleUnits = useMemo(
    () => filteredUnits.slice(pageStartIdx, pageStartIdx + ITEMS_PER_PAGE),
    [filteredUnits, pageStartIdx]
  );

  const profileNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of snapshot.config.profiles) {
      map.set(p.id, p.name);
    }
    return map;
  }, [snapshot.config.profiles]);

  const finishedRunCount = snapshot.runs.filter((r) => !isActive(r.status)).length;
  const closedPlanCount = (snapshot.plans ?? []).filter(
    (p) => p.horizon === "complete" && p.status !== "active"
  ).length;
  const clearableCount = finishedRunCount + closedPlanCount;
  const activePlanCount = (snapshot.plans ?? []).filter(
    (p) => p.status === "active" || p.horizon === "rolling"
  ).length;

  const { running, queued, maxConcurrent, serializeSameWorkspaceWrites, activeLocks } =
    snapshot.concurrency;

  const slotIndicators = Array.from(
    { length: Math.min(maxConcurrent, 12) },
    (_, idx) => idx < running
  );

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

  const renderWaitReasonBox = (run: RunRecord) => {
    const wr = run.waitReason;
    if (run.status !== "queued" || !wr) return null;
    const limit = wr.backendLimit ?? wr.maxConcurrent;
    const detailText = q.waitDetailText({
      code: wr.code,
      ...(wr.backend ? { backendName: formatBackendName(wr.backend) } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(wr.conflictScope ? { conflictScope: wr.conflictScope } : {})
    });

    return (
      <div className="smx-obs-box" data-section="wait-attribution" data-wait-reason={wr.code}>
        <div className="smx-obs-head">
          <strong style={{ fontSize: "12px" }}>{q.waitHeading}</strong>
          <span className="smx-badge smx-badge-warning">{q.waitShortLabels[wr.code]}</span>
          {wr.conflictScope && (
            <code className="smx-inline-code">{wr.conflictScope}</code>
          )}
        </div>
        <div className="smx-muted">{detailText}</div>
        {wr.blockerRunIds.length > 0 && (
          <div className="smx-candidate-list">
            <span className="smx-muted">{q.waitBlockersLabel}:</span>
            {wr.blockerRunIds.map((bId) => {
              const owner = runOwnerMap.get(bId);
              const blockerRun = runsById.get(bId);
              const label = owner?.stepId
                ? `#${owner.stepId} (${shortRunId(bId)})`
                : shortRunId(bId);
              return (
                <button
                  key={bId}
                  type="button"
                  className="smx-blocker-btn"
                  data-action="jump-blocker"
                  data-blocker-run-id={bId}
                  title={blockerRun?.prompt ?? bId}
                  onClick={() => focusRunInView(bId)}
                >
                  ↗ {label}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderRepoFactsChips = (decision?: RoutingDecision) => {
    const rf = decision?.repoFacts;
    if (!rf && !decision?.crossVendorApplied) return null;
    const chips: Array<{ key: string; label: string; tone?: "warning" | "info" | "success" }> = [];

    if (rf && (rf.targetFileCount > 0 || rf.targetLineCount > 0)) {
      chips.push({
        key: "files",
        label: q.repoFactsFilesLines(rf.targetFileCount, rf.targetLineCount)
      });
    }
    if (rf && rf.diffSource !== "none" && (rf.diffFilesChanged > 0 || rf.diffInsertions + rf.diffDeletions > 0)) {
      chips.push({
        key: "diff",
        label: q.repoFactsDiff(
          rf.diffSource,
          rf.diffInsertions,
          rf.diffDeletions,
          rf.filteredNoiseFiles
        ),
        tone: "info"
      });
    }
    if (rf && rf.sensitivePaths.length > 0) {
      chips.push({
        key: "sensitive",
        label: q.repoFactsSensitive(rf.sensitivePaths[0]!),
        tone: "warning"
      });
    }
    if (decision?.crossVendorApplied && decision.preferDifferentVendorFrom) {
      chips.push({
        key: "xvendor",
        label: q.repoFactsCrossVendor(decision.preferDifferentVendorFrom),
        tone: "success"
      });
    }
    if (rf?.compositeUnsplit) {
      chips.push({
        key: "composite",
        label: q.repoFactsCompositeUnsplit,
        tone: "warning"
      });
    }
    if (chips.length === 0) return null;

    return (
      <div className="smx-candidate-list" data-section="repo-facts">
        {chips.map((chip) => (
          <span
            key={chip.key}
            className={`smx-badge smx-mono${
              chip.tone === "warning"
                ? " smx-badge-warning"
                : chip.tone === "info"
                  ? " smx-badge-info"
                  : chip.tone === "success"
                    ? " smx-badge-success"
                    : ""
            }`}
          >
            {chip.label}
          </span>
        ))}
      </div>
    );
  };

  const renderScopeIsolationBox = (opts: { step?: PlanStepRecord; run?: RunRecord }) => {
    const { step, run } = opts;
    const audit = run?.scopeAudit;
    const lockMode: LockIsolationMode | undefined =
      audit?.lockMode ??
      run?.lockMode ??
      (run ? (run.permission === "read-only" ? "read-only" : "repo-exclusive") : undefined);
    const enforcement: ScopeEnforcementLevel | undefined =
      audit?.enforcement ?? run?.scopeEnforcement;
    const writePaths =
      audit?.declaredWritePaths && audit.declaredWritePaths.length > 0
        ? audit.declaredWritePaths
        : run?.writePaths && run.writePaths.length > 0
          ? run.writePaths
          : step?.writePaths ?? [];
    const targetPaths =
      run?.targetPaths && run.targetPaths.length > 0
        ? run.targetPaths
        : step?.targetPaths ?? [];

    if (
      !step &&
      writePaths.length === 0 &&
      targetPaths.length === 0 &&
      (!lockMode || lockMode === "read-only" || lockMode === "repo-exclusive") &&
      !audit
    ) {
      return null;
    }

    return (
      <div
        className="smx-obs-box"
        data-section="scope-isolation"
        {...(lockMode ? { "data-lock-mode": lockMode } : {})}
      >
        <div className="smx-obs-head">
          <strong style={{ fontSize: "12px" }}>{q.scopeHeading}</strong>
          {step && (
            <span className={`smx-badge${step.executor === "host" ? "" : " smx-badge-info"}`}>
              {step.executor === "host" ? q.planHostDirectBadge : q.planSubmuxDelegatedBadge}
            </span>
          )}
          {lockMode && <span className="smx-badge">{q.lockModeLabels[lockMode]}</span>}
          {enforcement && enforcement !== "none" && enforcement !== "repo-exclusive" && (
            <span
              className={`smx-badge ${
                enforcement === "tool-restricted" || enforcement === "os-worktree"
                  ? "smx-badge-success"
                  : "smx-badge-info"
              }`}
            >
              {q.enforcementLabels[enforcement]}
            </span>
          )}
          {audit?.overlappingConcurrency && (
            <span className="smx-badge smx-mono">{q.scopeAuditConcurrentHint}</span>
          )}
        </div>

        {step?.delegateReason && <div className="smx-muted">{step.delegateReason}</div>}

        {writePaths.length > 0 && (
          <div className="smx-candidate-list">
            <span className="smx-muted">{q.writePathsLabel}:</span>
            {writePaths.map((wp) => (
              <code key={wp} className="smx-inline-code">
                {wp}
              </code>
            ))}
          </div>
        )}

        {targetPaths.length > 0 && writePaths.length === 0 && (
          <div className="smx-candidate-list">
            <span className="smx-muted">{q.targetPathsLabel}:</span>
            {targetPaths.map((tp) => (
              <code key={tp} className="smx-inline-code">
                {tp}
              </code>
            ))}
          </div>
        )}

        {audit && lockMode === "shared-cooperative" && (() => {
          const hasViolation =
            audit.unclaimedDirtyPaths.length > 0 ||
            (audit.auditStatus === "verified" && !audit.clean);
          const isUnverified = !hasViolation && audit.auditStatus !== "verified";
          return (
            <div
              className="smx-muted"
              style={{
                color: hasViolation
                  ? "var(--smx-danger)"
                  : isUnverified
                    ? undefined
                    : "var(--smx-success)"
              }}
              data-scope-clean={
                hasViolation ? "false" : isUnverified ? "unverified" : "true"
              }
            >
              {hasViolation
                ? q.scopeAuditViolation(audit.unclaimedDirtyPaths.join(", "))
                : isUnverified
                  ? q.scopeAuditUnverified
                  : q.scopeAuditClean(audit.modifiedPaths.length)}
            </div>
          );
        })()}
      </div>
    );
  };

  const renderRunExpandedBody = (run: RunRecord, step?: PlanStepRecord) => {
    const detail = detailsByRunId[run.runId];
    const detailRun = detail?.run;
    const effectiveRun: RunRecord = detailRun
      ? {
          ...detailRun,
          ...run,
          prompt: detailRun.prompt.length >= run.prompt.length ? detailRun.prompt : run.prompt,
          ...(detailRun.writePaths &&
          (!run.writePaths ||
            detailRun.writePaths.length > run.writePaths.length ||
            detailRun.writePaths.join("\0").length >= run.writePaths.join("\0").length)
            ? { writePaths: detailRun.writePaths }
            : {}),
          ...(detailRun.targetPaths &&
          (!run.targetPaths ||
            detailRun.targetPaths.length > run.targetPaths.length ||
            detailRun.targetPaths.join("\0").length >= run.targetPaths.join("\0").length)
            ? { targetPaths: detailRun.targetPaths }
            : {}),
          ...(detailRun.routingDecision &&
          (!run.routingDecision ||
            detailRun.routingDecision.candidates.length >=
              run.routingDecision.candidates.length)
            ? { routingDecision: detailRun.routingDecision }
            : {}),
          ...(detailRun.resultText !== undefined ? { resultText: detailRun.resultText } : {}),
          ...(detailRun.diffSummary !== undefined ? { diffSummary: detailRun.diffSummary } : {})
        }
      : run;
    const active = isActive(effectiveRun.status);
    const decision = effectiveRun.routingDecision;
    const timing = effectiveRun.timing;
    const activity = effectiveRun.activity;
    const usage = effectiveRun.usage;
    const feedback = effectiveRun.feedback;

    return (
      <div className="smx-run-detail">
        {renderWaitReasonBox(effectiveRun)}
        {renderScopeIsolationBox({ ...(step ? { step } : {}), run: effectiveRun })}

        {decision && (
          <div className="smx-obs-box" data-section="routing-decision">
            <div className="smx-obs-head">
              <strong style={{ fontSize: "12px" }}>{q.decisionHeading}</strong>
              <span className="smx-badge smx-badge-info">
                {q.decisionSources[decision.source]}
              </span>
              {decision.complexity && (
                <span className="smx-badge">{q.complexityLabels[decision.complexity]}</span>
              )}
              {decision.confidence !== undefined && (
                <span className="smx-badge smx-mono">
                  {q.decisionConfidence(Math.round(decision.confidence * 100))}
                </span>
              )}
              {(decision.callerOverrodeModel || decision.callerOverrodeEffort) && (
                <span className="smx-badge smx-badge-warning">{q.decisionOverrideBadge}</span>
              )}
              {decision.permissionClampedFrom && (
                <span className="smx-badge smx-badge-warning">
                  {q.decisionPermissionClamped(
                    messages.permissions[decision.permissionClampedFrom],
                    messages.permissions[decision.permissionClampedTo]
                  )}
                </span>
              )}
              <span className="smx-muted smx-mono">{q.decisionLatency(decision.decisionMs)}</span>
            </div>
            <div className="smx-muted">{cleanDecisionReasonForUi(decision)}</div>
            {renderRepoFactsChips(decision)}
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
                    className={`smx-badge smx-mono${cand.selected ? " smx-badge-info" : ""}`}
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
              <span className="smx-metric-pill">{q.metricQueueWait(formatMs(timing.queuedMs))}</span>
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
                <span className="smx-metric-pill">{q.metricTools(activity.toolCalls)}</span>
                {activity.thinkingEvents > 0 && (
                  <span className="smx-metric-pill">
                    {q.metricThinking(activity.thinkingEvents)}
                  </span>
                )}
                {activity.fileChanges > 0 && (
                  <span className="smx-metric-pill">{q.metricFiles(activity.fileChanges)}</span>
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

        <SubagentChatView
          run={run}
          events={detail?.events ?? []}
          resultText={detail?.run.resultText ?? run.resultText}
          diffSummary={detail?.run.diffSummary ?? run.diffSummary}
          errorMessage={detail?.run.errorMessage ?? run.errorMessage}
          errorCode={detail?.run.errorCode ?? run.errorCode}
          loadingEvents={loadingDetailId === run.runId}
          messages={messages}
          onReloadEvents={() => loadDetail(run.runId)}
        />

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
      </div>
    );
  };

  const renderStandaloneRunCard = (run: RunRecord) => {
    const expanded = expandedRunId === run.runId;
    const detail = detailsByRunId[run.runId];
    const active = isActive(run.status);
    const cachePct = getCacheHitPct(run.usage);
    const decision = run.routingDecision ?? detail?.run.routingDecision;
    const feedback = run.feedback ?? detail?.run.feedback;
    const feedbackBadgeLabel = feedback
      ? feedback.tags[0]
        ? q.feedbackTagLabels[feedback.tags[0]]
        : feedback.rating === "positive"
          ? q.feedbackTagLabels.accurate
          : q.feedbackTagLabels.low_quality
      : undefined;

    return (
      <article
        key={run.runId}
        className={`smx-run-card${highlightedRunId === run.runId ? " is-highlighted" : ""}`}
        data-run-id={run.runId}
      >
        <div className="smx-run-top">
          <div className="smx-run-meta">
            <span className={statusBadgeClass(run.status)} data-run-status={run.status}>
              <span className="smx-dot" />
              {q.statusLabel(run.status, run.queuePosition)}
            </span>
            {run.status === "queued" && run.waitReason && (
              <span
                className="smx-badge smx-badge-warning"
                data-wait-badge={run.waitReason.code}
                title={
                  run.waitReason.conflictScope
                    ? `${q.waitShortLabels[run.waitReason.code]}: ${run.waitReason.conflictScope}`
                    : q.waitShortLabels[run.waitReason.code]
                }
              >
                {q.waitShortLabels[run.waitReason.code]}
                {run.waitReason.conflictScope ? ` · ${basenamePath(run.waitReason.conflictScope)}` : ""}
              </span>
            )}
            {run.profileId ? (
              <span className="smx-badge">
                {profileNameById.get(run.profileId) ?? run.profileId}
              </span>
            ) : decision?.scenario && isTaskScenario(decision.scenario) ? (
              <span className="smx-badge smx-badge-info">
                {q.smartScenarioBadge(messages.agents.scenarioLabels[decision.scenario])}
              </span>
            ) : null}
            <span className="smx-badge smx-mono">
              {formatBackendName(run.backend)} · {run.model} · {run.reasoningEffort}
            </span>
            <span className="smx-badge">{messages.permissions[run.permission]}</span>
            {run.lockMode === "shared-cooperative" && run.writePaths && run.writePaths.length > 0 && (
              <span className="smx-badge smx-mono" title={run.writePaths.join(", ")}>
                {run.scopeEnforcement === "tool-restricted"
                  ? q.enforcementLabels["tool-restricted"]
                  : q.lockModeLabels["shared-cooperative"]}
              </span>
            )}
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

          <div className="smx-run-actions">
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

        {!expanded && (
          <p
            className="smx-run-prompt"
            title={run.prompt}
            onClick={() => setExpandedRunId(run.runId)}
          >
            {run.prompt}
          </p>
        )}

        {run.errorMessage && !expanded && (
          <div className="smx-muted smx-run-error-preview" title={run.errorMessage}>
            {run.errorCode ? `[${run.errorCode}] ` : ""}
            {run.errorMessage}
          </div>
        )}

        {expanded && renderRunExpandedBody(run)}
      </article>
    );
  };

  const renderPlanCard = (plan: PlanRecord, linkedRuns: RunRecord[]) => {
    const stepReferencedRunIds = new Set<string>();
    for (const s of plan.steps) {
      if (s.latestRunId) stepReferencedRunIds.add(s.latestRunId);
      for (const rId of s.runIds) {
        stepReferencedRunIds.add(rId);
      }
    }
    const unassignedPlanRuns = linkedRuns.filter((r) => !stepReferencedRunIds.has(r.runId));

    const mainlineSteps = plan.steps.filter(
      (s) => s.status !== "skipped" && s.status !== "superseded"
    );
    const obsoleteSteps = plan.steps.filter(
      (s) => s.status === "skipped" || s.status === "superseded"
    );
    const completedCount = mainlineSteps.filter(
      (s) => s.status === "completed" || s.status === "accepted"
    ).length;
    const acceptedCount = mainlineSteps.filter((s) => s.status === "accepted").length;

    const wavesMap = new Map<number, PlanStepRecord[]>();
    let maxWave = 0;
    for (const step of mainlineSteps) {
      if (step.wave > maxWave) maxWave = step.wave;
      const list = wavesMap.get(step.wave) ?? [];
      list.push(step);
      wavesMap.set(step.wave, list);
    }
    const orderedWaves = Array.from(wavesMap.entries()).sort((a, b) => a[0] - b[0]);

    const latestRev = plan.revisions[plan.revisions.length - 1];
    const latestTriggerLabel = latestRev
      ? q.planRevisionTriggers[latestRev.trigger]
      : q.planRevisionTriggers.initial;

    const activeSelectedStep =
      selectedPlanStep?.planId === plan.planId
        ? plan.steps.find((s) => s.stepId === selectedPlanStep.stepId)
        : undefined;
    const selectedStepRunId =
      activeSelectedStep &&
      (selectedPlanStep?.runId && activeSelectedStep.runIds.includes(selectedPlanStep.runId)
        ? selectedPlanStep.runId
        : activeSelectedStep.latestRunId);
    const selectedStepRun = selectedStepRunId ? runsById.get(selectedStepRunId) : undefined;

    const planBadgeTone =
      plan.status === "completed"
        ? "smx-badge smx-badge-success"
        : plan.status === "failed"
          ? "smx-badge smx-badge-danger"
          : plan.status === "cancelled"
            ? "smx-badge"
            : "smx-badge smx-badge-info";

    const renderStepButton = (step: PlanStepRecord, isObsolete = false) => {
      const stepRun = step.latestRunId ? runsById.get(step.latestRunId) : undefined;
      const isSelected =
        selectedPlanStep?.planId === plan.planId && selectedPlanStep.stepId === step.stepId;
      const isHighlighted =
        Boolean(highlightedRunId) &&
        (step.latestRunId === highlightedRunId ||
          step.runIds.includes(highlightedRunId ?? ""));

      const effectiveStepStatus: PlanStepStatus =
        !isObsolete && stepRun
          ? stepRun.status === "running"
            ? "running"
            : stepRun.status === "queued"
              ? "queued"
              : step.status
          : step.status;

      return (
        <button
          key={step.stepId}
          type="button"
          className={`smx-step-node${isSelected ? " is-selected" : ""}${
            step.executor === "host" ? " is-host" : ""
          }${isObsolete ? " is-obsolete" : ""}${isHighlighted ? " is-highlighted" : ""}`}
          data-plan-step={step.stepId}
          data-step-status={effectiveStepStatus}
          data-step-executor={step.executor}
          onClick={() => {
            if (isSelected) {
              setSelectedPlanStep(undefined);
            } else {
              setSelectedPlanStep({
                planId: plan.planId,
                stepId: step.stepId,
                ...(step.latestRunId ? { runId: step.latestRunId } : {})
              });
            }
          }}
        >
          <div className="smx-step-top">
            <span className="smx-step-id-group">
              <code className="smx-mono" style={{ fontSize: "11px", fontWeight: 700 }}>
                #{step.stepId}
              </code>
              <span className="smx-badge" style={{ padding: "1px 6px", fontSize: "10.5px" }}>
                {step.executor === "host"
                  ? q.planHostDirectBadge
                  : stepRun
                    ? formatBackendName(stepRun.backend)
                    : q.planSubmuxDelegatedBadge}
              </span>
              {step.addedInRevision > 1 && (
                <span
                  className="smx-badge smx-badge-info smx-mono"
                  style={{ padding: "1px 5px", fontSize: "10px" }}
                >
                  +Rev{step.addedInRevision}
                </span>
              )}
              {step.runIds.length > 1 && (
                <span
                  className="smx-badge smx-mono"
                  style={{ padding: "1px 5px", fontSize: "10px" }}
                >
                  ×{step.runIds.length}
                </span>
              )}
            </span>

            <span className={planStepBadgeClass(effectiveStepStatus)}>
              <span className="smx-dot" />
              {effectiveStepStatus === "queued" && stepRun?.queuePosition
                ? q.statusLabel("queued", stepRun.queuePosition)
                : effectiveStepStatus === "accepted"
                  ? `✓ ${q.planStepStatusLabels.accepted}`
                  : q.planStepStatusLabels[effectiveStepStatus]}
            </span>
          </div>

          <div className="smx-step-title">{step.title}</div>

          <div className="smx-step-submeta">
            {stepRun ? (
              <>
                <span className="smx-mono">
                  {stepRun.model} · {stepRun.reasoningEffort} · {formatDuration(stepRun)}
                </span>
                {stepRun.status === "queued" && stepRun.waitReason && (
                  <span
                    className="smx-badge smx-badge-warning"
                    style={{ padding: "1px 6px", fontSize: "10.5px" }}
                  >
                    {q.waitShortLabels[stepRun.waitReason.code]}
                    {stepRun.waitReason.conflictScope
                      ? ` · ${basenamePath(stepRun.waitReason.conflictScope)}`
                      : ""}
                  </span>
                )}
                {stepRun.lockMode === "shared-cooperative" &&
                  stepRun.writePaths &&
                  stepRun.writePaths.length > 0 && (() => {
                    const stepScopeViolated = Boolean(
                      stepRun.scopeAudit &&
                        (stepRun.scopeAudit.unclaimedDirtyPaths.length > 0 ||
                          (stepRun.scopeAudit.auditStatus === "verified" &&
                            !stepRun.scopeAudit.clean))
                    );
                    return (
                      <span
                        className={`smx-badge smx-mono${
                          stepScopeViolated ? " smx-badge-danger" : ""
                        }`}
                        style={{ padding: "1px 6px", fontSize: "10px" }}
                      >
                        {stepScopeViolated
                          ? q.scopeAuditBadgeShort
                          : basenamePath(stepRun.writePaths[0]!)}
                        {stepRun.writePaths.length > 1
                          ? ` +${stepRun.writePaths.length - 1}`
                          : ""}
                      </span>
                    );
                  })()}
              </>
            ) : step.outcomeSummary ? (
              <span>{step.outcomeSummary}</span>
            ) : step.changeNote ? (
              <span>{step.changeNote}</span>
            ) : step.dependsOnSteps.length > 0 ? (
              <span className="smx-mono">{q.planDependsOn(step.dependsOnSteps.join(", "))}</span>
            ) : step.writePaths.length > 0 ? (
              <span className="smx-mono">{step.writePaths.slice(0, 2).join(", ")}</span>
            ) : step.delegateReason ? (
              <span>{step.delegateReason}</span>
            ) : null}
          </div>
        </button>
      );
    };

    return (
      <article
        key={plan.planId}
        className="smx-plan-card"
        data-plan-id={plan.planId}
        data-plan-horizon={plan.horizon}
        data-plan-revision={plan.revision}
      >
        <header className="smx-plan-head">
          <div className="smx-plan-title-group">
            <span className={planBadgeTone}>
              <span className="smx-dot" />
              {plan.status === "completed"
                ? q.planStepStatusLabels.completed
                : plan.status === "failed"
                  ? q.planStepStatusLabels.failed
                  : plan.status === "cancelled"
                    ? q.planStepStatusLabels.cancelled
                    : q.planStepStatusLabels.running}
            </span>
            <h3 className="smx-plan-title">{plan.title}</h3>
            <span className="smx-badge">
              {plan.source}
              {plan.externalRef ? ` · ${plan.externalRef}` : ""} ·{" "}
              {q.planArchetypeLabels[plan.archetype]}
            </span>
            {plan.revision > 1 && (
              <span className="smx-badge smx-badge-info smx-mono" data-plan-rev-badge={plan.revision}>
                {q.planRevBadge(plan.revision, latestTriggerLabel)}
              </span>
            )}
          </div>

          <span className="smx-badge smx-mono">
            {q.planProgressLabel(completedCount, acceptedCount, mainlineSteps.length)}
          </span>
        </header>

        {plan.rationale && <p className="smx-plan-rationale">{plan.rationale}</p>}

        {plan.revision > 1 && plan.revisions.length > 0 && (
          <details className="smx-plan-disclosure" data-section="plan-revisions">
            <summary>
              <span>{q.planRevBadge(plan.revision, latestTriggerLabel)}</span>
              {latestRev?.summary && (
                <span className="smx-disclosure-inline-preview">
                  {" "}
                  — {latestRev.summary}
                </span>
              )}
            </summary>
            <div className="smx-plan-disclosure-body">
              {plan.revisions.map((rev) => (
                <div key={rev.revision} className="smx-rev-row">
                  <span className="smx-badge smx-mono">Rev {rev.revision}</span>
                  <span className="smx-badge">{q.planRevisionTriggers[rev.trigger]}</span>
                  <span>{rev.summary}</span>
                  {rev.addedStepIds.length > 0 && (
                    <code className="smx-inline-code">+{rev.addedStepIds.join(", ")}</code>
                  )}
                  {(rev.skippedStepIds.length > 0 || rev.supersededStepIds.length > 0) && (
                    <code className="smx-inline-code">
                      −{[...rev.skippedStepIds, ...rev.supersededStepIds].join(", ")}
                    </code>
                  )}
                  {rev.cancelledRunIds.length > 0 && (
                    <span className="smx-badge smx-badge-warning">
                      {q.planCancelledObsoleteRuns(rev.cancelledRunIds.length)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </details>
        )}

        <div className="smx-plan-waves">
          {orderedWaves.map(([waveNum, waveSteps]) => {
            const stageLabel = waveSteps.find((s) => s.stage)?.stage;
            return (
              <div key={waveNum} className="smx-wave-lane" data-wave={waveNum}>
                <div className="smx-wave-label">
                  <span>{q.planWaveLabel(waveNum, stageLabel)}</span>
                  {waveSteps.length > 1 && (
                    <span className="smx-mono">×{waveSteps.length}</span>
                  )}
                </div>
                <div className={`smx-wave-steps${waveSteps.length > 1 ? " is-multi" : ""}`}>
                  {waveSteps.map((step) => renderStepButton(step, false))}
                </div>
              </div>
            );
          })}

          {plan.horizon === "rolling" && (
            <div className="smx-wave-lane is-rolling-tail" data-section="rolling-horizon">
              {q.planRollingTail(maxWave + 1)}
            </div>
          )}
        </div>

        {obsoleteSteps.length > 0 && (
          <details className="smx-plan-disclosure" data-section="obsolete-steps">
            <summary>{q.planObsoleteToggle(obsoleteSteps.length)}</summary>
            <div className="smx-plan-disclosure-body">
              <div className={`smx-wave-steps${obsoleteSteps.length > 1 ? " is-multi" : ""}`}>
                {obsoleteSteps.map((step) => renderStepButton(step, true))}
              </div>
            </div>
          </details>
        )}

        {unassignedPlanRuns.length > 0 && (
          <div className="smx-batch-runs" data-section="unassigned-plan-runs">
            <div className="smx-muted" style={{ fontSize: "11.5px", fontWeight: 600 }}>
              {q.planUnassignedRunsHeading(unassignedPlanRuns.length)}
            </div>
            {unassignedPlanRuns.map((r) => renderStandaloneRunCard(r))}
          </div>
        )}

        {activeSelectedStep && (
          <div className="smx-run-detail" data-section="plan-step-inspector">
            <div className="smx-run-top">
              <div className="smx-run-meta">
                <code className="smx-inline-code" style={{ fontWeight: 700 }}>
                  #{activeSelectedStep.stepId}
                </code>
                <strong style={{ fontSize: "12.5px" }}>{activeSelectedStep.title}</strong>
                {activeSelectedStep.runIds.length > 1 && (
                  <div className="smx-segmented">
                    {activeSelectedStep.runIds.map((rId, idx) => (
                      <button
                        key={rId}
                        type="button"
                        className={`smx-seg-btn${selectedStepRunId === rId ? " is-selected" : ""}`}
                        onClick={() =>
                          setSelectedPlanStep({
                            planId: plan.planId,
                            stepId: activeSelectedStep.stepId,
                            runId: rId
                          })
                        }
                      >
                        {q.planAttemptLabel(idx + 1)}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="smx-run-actions">
                {selectedStepRun && isActive(selectedStepRun.status) && (
                  <button
                    type="button"
                    className="smx-btn smx-btn-danger"
                    data-action="stop-run"
                    disabled={stoppingRunId === selectedStepRun.runId}
                    onClick={() => void handleStop(selectedStepRun.runId)}
                  >
                    {stoppingRunId === selectedStepRun.runId ? q.stopping : q.stop}
                  </button>
                )}
                <button
                  type="button"
                  className="smx-btn"
                  data-action="close-step-inspector"
                  onClick={() => setSelectedPlanStep(undefined)}
                >
                  {q.hideDetail}
                </button>
              </div>
            </div>

            {selectedStepRun ? (
              renderRunExpandedBody(selectedStepRun, activeSelectedStep)
            ) : (
              <>
                {renderScopeIsolationBox({ step: activeSelectedStep })}
                {(activeSelectedStep.outcomeSummary || activeSelectedStep.changeNote) && (
                  <div className="smx-obs-box">
                    <div className="smx-muted">
                      {activeSelectedStep.outcomeSummary ?? activeSelectedStep.changeNote}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </article>
    );
  };

  const activeUnitCount = allUnits.filter((u) => u.isActive).length;
  const completedUnitCount = allUnits.filter((u) => u.isCompleted).length;
  const issueUnitCount = allUnits.filter((u) => u.hasIssues).length;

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
                activeLocks.length,
                activePlanCount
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
              disabled={clearableCount === 0 || clearing}
              onClick={() => void handleClear()}
              title={q.clearFinishedTitle}
            >
              {clearing ? q.clearing : q.clearFinished(finishedRunCount)}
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

      <div className="smx-queue-toolbar">
        <div className="smx-filters" role="tablist" aria-label={q.filtersAriaLabel}>
          {(
            [
              ["all", q.filterAll(allUnits.length)],
              ["active", q.filterActive(activeUnitCount)],
              ["completed", q.filterCompleted(completedUnitCount)],
              ["issues", q.filterIssues(issueUnitCount)]
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              id={`filter-runs-${id}`}
              className={`smx-chip${filter === id ? " is-selected" : ""}`}
              onClick={() => {
                setFilter(id);
                setPage(1);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {(allUnits.length > ITEMS_PER_PAGE ||
          snapshot.runs.length > ITEMS_PER_PAGE ||
          Boolean(searchQuery.trim())) && (
          <input
            type="search"
            id="input-search-runs"
            className="smx-input smx-queue-search"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setPage(1);
            }}
            placeholder={q.searchPlaceholder}
            aria-label={q.searchPlaceholder}
          />
        )}
      </div>

      {filteredUnits.length === 0 ? (
        <div className="smx-empty" id="smx-empty-runs">
          {searchQuery.trim() ? (
            q.emptySearch
          ) : (
            <>
              {q.emptyBeforeCode}
              <code className="smx-mono">submux_run</code>
              {q.emptyAfterCode}
            </>
          )}
        </div>
      ) : (
        <>
          <div className="smx-run-list">
            {visibleUnits.map((unit) => {
              if (unit.kind === "plan") {
                return renderPlanCard(unit.plan, unit.runs);
              }
              if (unit.kind === "batch") {
                const doneCount = unit.runs.filter((r) => !isActive(r.status)).length;
                return (
                  <article
                    key={unit.id}
                    className="smx-batch-card"
                    data-batch-id={unit.batchId}
                  >
                    <header className="smx-plan-head">
                      <span className="smx-badge smx-badge-info smx-mono">
                        {q.batchCardTitle(unit.batchId, doneCount, unit.runs.length)}
                      </span>
                    </header>
                    <div className="smx-batch-runs">
                      {unit.runs.map((r) => renderStandaloneRunCard(r))}
                    </div>
                  </article>
                );
              }
              return renderStandaloneRunCard(unit.run);
            })}
          </div>

          {totalPages > 1 && (
            <div className="smx-pagination" id="pagination-queue-runs">
              <span className="smx-muted smx-mono" style={{ fontSize: "11px" }}>
                {pm.paginationRange(
                  pageStartIdx + 1,
                  Math.min(pageStartIdx + ITEMS_PER_PAGE, filteredUnits.length),
                  filteredUnits.length
                )}
              </span>
              <div className="smx-pagination-controls">
                <button
                  type="button"
                  id="btn-queue-page-prev"
                  className="smx-page-btn"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  {pm.paginationPrev}
                </button>
                {buildPageNumbers(safePage, totalPages).map((item, idx) =>
                  item === "ellipsis" ? (
                    <span
                      key={`ellipsis-${idx}`}
                      className="smx-muted"
                      style={{ padding: "0 4px", fontSize: "11px" }}
                    >
                      …
                    </span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      className={`smx-page-btn${item === safePage ? " is-active" : ""}`}
                      onClick={() => setPage(item)}
                    >
                      {item}
                    </button>
                  )
                )}
                <button
                  type="button"
                  id="btn-queue-page-next"
                  className="smx-page-btn"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  {pm.paginationNext}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
