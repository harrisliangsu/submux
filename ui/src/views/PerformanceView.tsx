import { useEffect, useState, useRef } from "react";
import type { DaemonSnapshot, PerformanceHistory, PerformanceSample, RunRecord } from "../../../src/shared/types.js";
import { batchSpan, distribution, elapsed, measurements, stages } from "../../../src/shared/performance.js";
import type { UiMessages } from "../i18n.js";
import type { TransportAdapter } from "../transport/index.js";
import "./performance.css";

type Props = { transport: TransportAdapter; snapshot: DaemonSnapshot; messages: UiMessages; onSettings: () => void };
function time(ms?: number | null) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return ms + " ms";
  return ms < 60000 ? (ms / 1000).toFixed(2) + " s" : Math.floor(ms / 60000) + "m " + Math.floor(ms % 60000 / 1000) + "s";
}

function LiveRuns({ runs, messages }: { runs: RunRecord[]; messages: UiMessages }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <div className="perf-live">
    {runs.map(r => <div key={r.runId}>
      <i /> <strong>{messages.performance.live}</strong> {r.backend} · {r.model}
      <span>{messages.queue.statusLabel(r.status, r.queuePosition)}</span>
      <b>{time(Math.max(0, now - Date.parse(r.enqueuedAt)))}</b>
    </div>)}
  </div>;
}

function Detail({ active, rows, messages, choose }: {
  active: PerformanceSample; rows: PerformanceSample[]; messages: UiMessages; choose: (v: string) => void
}) {
  const t = messages.performance;
  const i = rows.indexOf(active);
  const timing = active.timing;
  const duration = elapsed(timing, "duration");
  const span = batchSpan(rows, active);
  const value = duration ?? timing?.totalMs;
  const usage = active.usage;
  return <section className="smx-panel perf-detail">
    <div className="smx-section-head">
      <h2 className="smx-section-title">{t.selected}</h2>
      <div className="perf-steps">
        <button className="smx-btn" aria-label={t.older} disabled={i + 1 >= rows.length} onClick={() => choose(rows[i+1]!.runId)}>‹</button>
        <span>{rows.length - i} / {rows.length}</span>
        <button className="smx-btn" aria-label={t.newer} disabled={!i} onClick={() => choose(rows[i-1]!.runId)}>›</button>
      </div>
    </div>
    <div className="perf-id">
      <strong>{active.backend} · {active.model} · {active.reasoningEffort}</strong>
      <span data-status={active.status}>{messages.queue.statusLabel(active.status)}</span>
    </div>
    <small>{t.date(active.recordedAt)} · {active.runId}</small>
    <div className="perf-track" key={active.runId}>
      {stages.map(k => <i key={k} className={k} style={{width: (timing?.[k] ?? 0) * 100 / (value || 1) + "%"}} />)}
    </div>
    <div className="perf-parts">
      {stages.map(k => <span key={k}><i className={k} />{t[k]} <b>{time(timing?.[k])}</b></span>)}
    </div>
    {duration === undefined && timing?.totalMs !== undefined && <small>{t.legacy}</small>}
    <dl>
      <dt>{duration === undefined ? t.totalMs : t.duration}</dt><dd>{time(value)}</dd>
      <dt>{t.probeMs}</dt><dd>{time(timing?.probeMs)}</dd>
      <dt>{timing?.routingMs === undefined ? t.decisionMs : t.routingMs}</dt>
      <dd>{time(timing?.routingMs ?? timing?.decisionMs)}</dd>
      <dt>{t.processStartMs}</dt><dd>{time(timing?.processStartMs)}</dd>
      <dt>{t.firstEventMs}</dt><dd>{time(timing?.firstEventMs)}</dd>
      {span !== undefined && <><dt>{t.batch} · {t.totalMs}</dt><dd>{time(span)}</dd></>}
      {active.planVerdict && <><dt>{t.verdictTitle}</dt><dd>
        {{ accepted:t.accepted, failed:t.failedReview, withdrawn:t.revoked }[active.planVerdict.status]}
      </dd></>}
      <dt>{t.tools}</dt><dd>{active.activity?.toolCalls ?? "—"}</dd>
    </dl>
    <div className="perf-tokens">{([["inputs", usage?.inputTokens], ["cached", usage?.cachedInputTokens], ["outputs", usage?.outputTokens]] as const)
      .map(([k,n]) => <div key={k}><small>{t[k]} · Token</small><b>{n?.toLocaleString() ?? "—"}</b></div>)}</div>
  </section>;
}

export function PerformanceView({ transport, snapshot, messages, onSettings }: Props) {
  const t = messages.performance;
  const [history, setHistory] = useState<PerformanceHistory>();
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const [limit, setLimit] = useState(20);
  const [selected, choose] = useState<string>();
  const learning = snapshot.config.evolution?.enabled;
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const next = await transport.getPerformance();
        if (stopped) return;
        setHistory(next);
        setError(false);
        if (next.health?.pendingEvents || next.health?.index === "pending" || learning) {
          timer = setTimeout(load, next.health?.pendingEvents || next.health?.index === "pending" ? 2000 : 15000);
        }
      } catch {
        if (!stopped) setError(true);
      }
    };
    void load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [transport, learning, reload, snapshot.telemetry?.totalRuns, snapshot.telemetry?.positiveFeedback, snapshot.telemetry?.negativeFeedback]);
  const live = snapshot.runs.filter(r => r.status === "running" || r.status === "queued");
  const rows = history?.recent.slice(0, limit) ?? [];
  const active = rows.find(r => r.runId === selected) ?? rows[0];
  const bars = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = bars.current;
    if (!box) return;
    const reveal = () => {
      const current = box.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!current) return;
      const bounds = box.getBoundingClientRect(), point = current.getBoundingClientRect();
      if (point.right > bounds.right) box.scrollLeft += point.right - bounds.right;
      if (point.left < bounds.left) box.scrollLeft -= bounds.left - point.left;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(box);
    return () => observer.disconnect();
  }, [limit, active?.runId, rows.length]);
  const complete = rows.filter(r => r.status === "completed").length;
  const decisions = [
    ["accepted", t.accepted], ["failed", t.failedReview], ["withdrawn", t.revoked], ["unknown", t.unverified]
  ].map(([key, label]) => ({ key, label, count:rows.filter(r => r.status === "completed" &&
    (r.planVerdict?.status ?? "unknown") === key).length }));
  const stats = measurements.map(key => ({ key, ...distribution(rows, key) }));
  const overall = stats[0]!.samples ? stats[0]! : stats.at(-1)!;
  const max = Math.max(1, ...rows.map(r => elapsed(r.timing, "duration") ?? r.timing?.totalMs ?? 0));
  const health = history?.health;
  const review = health?.review;

  return <div className="perf">
    {live.length > 0 && <LiveRuns runs={live} messages={messages} />}
    {error && <div className="smx-banner smx-banner-error" role="alert">{t.failure}
      <button className="smx-btn" onClick={() => setReload(n => n+1)}>{messages.app.retry}</button></div>}
    {!history && !error && <div className="smx-muted">{messages.app.connecting}</div>}
    {history && !active && <section className="smx-panel smx-muted">{t.empty}</section>}
    {active && <>
      <section className="smx-panel">
        <div className="smx-section-head">
          <h2 className="smx-section-title">{t.overview}</h2>
          <div className="perf-steps">{t.latest} {[20,50,100].map(n =>
            <button key={n} className="smx-btn" aria-pressed={limit === n} onClick={() => setLimit(n)}>{n}</button>)} {t.runs}</div>
        </div>
        <div className="perf-kpis">
          <div><small>{t[overall.key]} · P50</small><strong>{time(overall.p50)}</strong></div>
          <div><small>{t[overall.key]} · P95</small><strong>{time(overall.p95)}</strong></div>
          <div><small>{t.firstEventMs} · P50</small><strong>{time(stats.find(s => s.key === "firstEventMs")?.p50)}</strong></div>
          <div><small>{t.completed} · {complete}/{rows.length}</small><strong>{Math.round(complete / rows.length * 100)}%</strong></div>
        </div>
        <div className="perf-graph" role="group" aria-label={t.history}>
          <div className="perf-scale"><span>{time(max)}</span><span>{time(Math.round(max / 2))}</span><span>0</span></div>
          <div className="perf-bars" ref={bars}>{rows.slice().reverse().map(row => {
            const label = [t.date(row.recordedAt), row.model, messages.queue.statusLabel(row.status),
              time(elapsed(row.timing, "duration") ?? row.timing?.totalMs)].join(" · ");
            return <button key={row.runId} type="button" title={label} aria-label={label}
              aria-pressed={row.runId === active.runId} onClick={() => choose(row.runId)} data-status={row.status}>
              {stages.map(k => <i key={k} className={k} style={{ height: ((row.timing?.[k] ?? 0) / max * 100) + "%" }} />)}
            </button>;
          })}</div>
        </div>
        <div className="perf-caption">
          <span>{t.details}</span>
          <div className="perf-parts">{stages.map(k => <span key={k}><i className={k} />{t[k]}</span>)}
            {complete < rows.length && <span><i className="perf-missed" />{t.incomplete}</span>}
          </div>
        </div>
      </section>
      {complete > 0 && (rows.some(r => r.planVerdict) || (learning && snapshot.config.evolution.planFeedback !== false)) &&
        <section className="smx-panel perf-verdicts">
          <h2 className="smx-section-title">{t.verdictTitle}</h2>
          <div className="perf-verdict-bar" aria-hidden="true">{decisions.map(d =>
            <i key={d.key} data-verdict={d.key} style={{width:(100 * d.count / complete) + "%"}} />)}</div>
          <div className="perf-parts">{decisions.map(d =>
            <span key={d.key}><i data-verdict={d.key} />{d.label} <b>{d.count}</b></span>)}</div>
          <small>{t.verdictHelp}</small>
        </section>}
      <div className="perf-grid">
        <section className="smx-panel">
          <h2 className="smx-section-title">{t.phases}</h2>
          <table><thead><tr><th>{t.stage}</th><th>{t.samples}</th><th>P50</th><th>P95</th></tr></thead>
            <tbody>{stats.map(s => <tr key={s.key} className={["probeMs", "routingMs", "processStartMs", "firstEventMs"].includes(s.key) ? "nested-clock" : undefined}><td>{t[s.key]}</td><td>{s.samples}</td>
              <td>{time(s.p50)}</td><td>{time(s.p95)}</td></tr>)}</tbody>
          </table>
          <small>{t.milestones}</small>
        </section>
        <Detail active={active} rows={rows} messages={messages} choose={choose} />
      </div>
    </>}
    {learning && !!review?.objectives?.length && <section className="smx-panel perf-objectives">
      <h2 className="smx-section-title">{t.comparisonTitle}</h2>
      {review.objectives.map((item, index) => (
        <div className="perf-comparison" key={index}>
          <div><strong>{messages.profiles.autoStrategies[item.strategy].label}</strong>
            <small>{[item.rated ? t.positive + " " + item.rated + "/" + item.workers : "",
              item.accepted ? t.verdictTitle + " " + item.accepted + "/" + item.workers : ""]
              .filter(Boolean).join(" · ") || t.unknown}</small>
          </div>
          {([["time", item.timeSavedPct], ["tokens", item.tokensSavedPct]] as const).map(([key, saving]) =>
            <div key={key}>
              <div className="perf-delta"><small>{key === "time" ? t.totalMs : "Token"}</small>
                <b>{saving < 0 ? "+" : ""}{-saving}%</b></div>
              <div className="perf-delta-track" aria-hidden="true">
                <i style={{ width: Math.min(100, Math.abs(saving)) / 2 + "%" }} data-increase={saving < 0} />
              </div>
            </div>)}
        </div>))}
      <small>{t.comparisonNote}</small>
    </section>}
    <section className="smx-panel perf-health">
      {health && <div>
        <strong>{t.local} · {health.pendingEvents ? t.syncing :
          ({ empty: t.fresh, ready: t.ready, pending: t.syncing, unavailable: t.unavailable })[health.index]}</strong>
        <small>{t.indexed} {health.indexedEvents} · {t.pending} {health.pendingEvents} · {t.errors} {health.writeErrors}</small>
      </div>}
      <div><strong>{t.evolution} · {learning ? messages.app.enabled : messages.settings.steeringModes.off}</strong>
        {learning && <small>{review ? [t.last + " " + t.date(review.at), t.samples + " " + review.samples, t.batches + " " + review.batches,
          t.changes + " " + review.adjustments].join(" · ") : t.wait}</small>}
        {learning && review && review.followups !== undefined && <small>{[t.inputHeavy + " " + review.inputHeavy, t.queueHeavy + " " + review.queueHeavy,
          t.followups + " " + review.followups, t.reverted + " " + review.reverted].join(" · ")}</small>}
        {learning && review?.transfers !== undefined && <small>{[
          t.comparisons + " " + review.comparisons, t.transfers + " " + review.transfers,
          t.withdrawn + " " + review.withdrawn].join(" · ")}</small>}
        {learning && review && (!!review.tradeoffs || !!review.qualityHolds) &&
          <small>{t.tradeoffs} {review.tradeoffs ?? 0} · {t.qualityHolds} {review.qualityHolds ?? 0}</small>}
        {learning && review?.nextAt && <small>{t.next} {t.date(review.nextAt)}</small>}
      </div>
      <button className="smx-btn" onClick={onSettings}>{messages.app.tabSettings} →</button>
    </section>
  </div>;
}
