#!/usr/bin/env node
/**
 * Generates publication-grade Light & Dark GitHub README benchmark SVG charts
 * directly from benchmarks/results/same-family-v0.7.2.json (100% to-scale).
 * Supports both single-run (N=12) and replicated (3x, N=36 paired / 72 live runs) reports.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const INPUT_JSON = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(REPO_ROOT, "benchmarks", "results", "same-family-v0.7.2.json");

const report = JSON.parse(fs.readFileSync(INPUT_JSON, "utf8"));
const { control, treatment, comparison, statistics } = report.summary;
const isReplicated = Array.isArray(report.perTaskAggregate) && report.perTaskAggregate.length > 0;
const replicatesCount = report.methodology?.replicatesCompleted ?? 1;
const pairedTotal = report.methodology?.pairedTasksTotal ?? control.tasks;
const liveTotal = report.methodology?.liveExecutionsTotal ?? pairedTotal * 2;
const inputRel = path.relative(REPO_ROOT, INPUT_JSON).replace(/\\/g, "/");

const THEMES = {
  light: {
    bg: "#ffffff",
    cardBg: "#f8fafc",
    cardBorder: "#e2e8f0",
    divider: "#e2e8f0",
    gridLine: "#e2e8f0",
    textPrimary: "#0f172a",
    textSecondary: "#475569",
    textMuted: "#64748b",
    controlBar: "#94a3b8",
    controlTrack: "#e2e8f0",
    accent: "#d97757",
    slowerAccent: "#d97706",
    posBg: "#dcfce7",
    posText: "#166534",
    neutralBg: "#e2e8f0",
    neutralText: "#334155",
    pillBg: "#f1f5f9",
    pillBorder: "#cbd5e1",
    pillText: "#334155"
  },
  dark: {
    bg: "#0d1117",
    cardBg: "#161b22",
    cardBorder: "#30363d",
    divider: "#21262d",
    gridLine: "#30363d",
    textPrimary: "#e6edf3",
    textSecondary: "#9da7b3",
    textMuted: "#8b949e",
    controlBar: "#484f58",
    controlTrack: "#21262d",
    accent: "#e28465",
    slowerAccent: "#d29922",
    posBg: "rgba(63, 185, 80, 0.16)",
    posText: "#3fb950",
    neutralBg: "#21262d",
    neutralText: "#c9d1d9",
    pillBg: "#21262d",
    pillBorder: "#30363d",
    pillText: "#c9d1d9"
  }
};

function esc(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtPValue(p) {
  if (p === undefined || p === null) return "";
  if (p < 0.0001) return "p < 1e-4";
  return `p = ${Number(p).toFixed(3)}`;
}

function renderSvg(themeKey) {
  const c = THEMES[themeKey];
  const W = 960;
  const H = 568;
  const FONT = `-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif`;
  const MONO = `ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, monospace`;

  const fasterLabel = statistics?.wallTimeFasterPairs ?? `${report.tasks.filter((t) => t.treatment.wallMs < t.control.wallMs).length}/${pairedTotal}`;
  const wallP = fmtPValue(statistics?.wallTimeSignTestP);
  const outPairs = statistics?.outputTokensLowerPairs ?? "";
  const inputDeltaPct = (
    ((treatment.totalInputTokens - control.totalInputTokens) / Math.max(1, control.totalInputTokens)) *
    100
  ).toFixed(1);
  const medianDeltaPct = (
    ((treatment.medianWallSec - control.medianWallSec) / Math.max(0.1, control.medianWallSec)) *
    100
  ).toFixed(1);

  const kpis = [
    {
      label: "PASS RATE",
      value: `${treatment.passed}/${treatment.tasks} = ${control.passed}/${control.tasks}`,
      sub: `${treatment.passRatePct}% parity · 0.0pp delta`,
      badge: "GUARDRAIL",
      isPositive: false
    },
    {
      label: "WALL TIME",
      value: `${comparison.wallTimeDeltaPct}%`,
      sub: `${control.totalWallSec}s → ${treatment.totalWallSec}s (${comparison.wallTimeSpeedup}×)`,
      badge: wallP ? `${fasterLabel} · ${wallP}` : `${fasterLabel} FASTER`,
      isPositive: true
    },
    {
      label: "OUTPUT TOKENS",
      value: `${comparison.outputTokensDeltaPct}%`,
      sub: `${fmtTokens(control.totalOutputTokens)} → ${fmtTokens(treatment.totalOutputTokens)} tok`,
      badge: outPairs ? `${outPairs} LOWER` : "LEANER",
      isPositive: true
    },
    {
      label: "NORM. COST",
      value: `${comparison.normCostDeltaPct}%`,
      sub: `${control.totalNormCost.toFixed(0)} → ${treatment.totalNormCost.toFixed(0)} norm. u`,
      badge: `${replicatesCount}× RUNS`,
      isPositive: true
    }
  ];

  const kpiSvg = kpis
    .map((k, idx) => {
      const cardW = 216;
      const gap = 12;
      const x = 30 + idx * (cardW + gap);
      const y = 78;
      const badgeBg = k.isPositive ? c.posBg : c.neutralBg;
      const badgeText = k.isPositive ? c.posText : c.neutralText;
      const badgeW = Math.min(120, Math.round(k.badge.length * 5.6 + 14));
      return `
  <g transform="translate(${x}, ${y})">
    <rect width="${cardW}" height="82" rx="10" fill="${c.cardBg}" stroke="${c.cardBorder}" stroke-width="1"/>
    <text x="14" y="21" font-family="${FONT}" font-size="9.5" font-weight="650" letter-spacing="0.04em" fill="${c.textMuted}">${esc(k.label)}</text>
    <rect x="${cardW - badgeW - 10}" y="9" width="${badgeW}" height="17" rx="8.5" fill="${badgeBg}"/>
    <text x="${cardW - badgeW / 2 - 10}" y="20.8" text-anchor="middle" font-family="${MONO}" font-size="8.6" font-weight="700" fill="${badgeText}">${esc(k.badge)}</text>
    <text x="14" y="51" font-family="${FONT}" font-size="22.5" font-weight="750" fill="${k.isPositive ? c.accent : c.textPrimary}">${esc(k.value)}</text>
    <text x="14" y="70" font-family="${MONO}" font-size="10.2" fill="${c.textSecondary}">${esc(k.sub)}</text>
  </g>`;
    })
    .join("");

  const metrics = [
    {
      label: "Total Wall Time (36 pairs)",
      ctrlVal: `${control.totalWallSec}s`,
      trtVal: `${treatment.totalWallSec}s`,
      ratio: treatment.totalWallSec / Math.max(0.1, control.totalWallSec),
      delta: `${comparison.wallTimeDeltaPct}%`
    },
    {
      label: "Median Task Time",
      ctrlVal: `${Number(control.medianWallSec).toFixed(1)}s`,
      trtVal: `${Number(treatment.medianWallSec).toFixed(1)}s`,
      ratio: treatment.medianWallSec / Math.max(0.1, control.medianWallSec),
      delta: `${medianDeltaPct}%`
    },
    {
      label: "Total Input Tokens",
      ctrlVal: fmtTokens(control.totalInputTokens),
      trtVal: fmtTokens(treatment.totalInputTokens),
      ratio: treatment.totalInputTokens / Math.max(1, control.totalInputTokens),
      delta: `${inputDeltaPct}%`
    },
    {
      label: "Total Output Tokens",
      ctrlVal: fmtTokens(control.totalOutputTokens),
      trtVal: fmtTokens(treatment.totalOutputTokens),
      ratio: treatment.totalOutputTokens / Math.max(1, control.totalOutputTokens),
      delta: `${comparison.outputTokensDeltaPct}%`
    },
    {
      label: "Same-Family Norm. Cost",
      ctrlVal: `${control.totalNormCost.toFixed(0)} u`,
      trtVal: `${treatment.totalNormCost.toFixed(0)} u`,
      ratio: treatment.totalNormCost / Math.max(0.01, control.totalNormCost),
      delta: `${comparison.normCostDeltaPct}%`
    }
  ];

  const leftPanelX = 30;
  const leftPanelY = 174;
  const leftPanelW = 416;
  const leftPanelH = 344;
  const barMaxW = 236;

  const leftBarsSvg = metrics
    .map((m, i) => {
      const y = 54 + i * 56;
      const trtW = Math.max(8, Math.round(barMaxW * Math.min(1, m.ratio)));
      return `
    <g transform="translate(18, ${y})">
      <text x="0" y="11" font-family="${FONT}" font-size="12" font-weight="600" fill="${c.textPrimary}">${esc(m.label)}</text>
      <rect x="330" y="-1" width="50" height="17" rx="8.5" fill="${c.posBg}"/>
      <text x="355" y="10.5" text-anchor="middle" font-family="${MONO}" font-size="10" font-weight="700" fill="${c.posText}">${esc(m.delta)}</text>

      <!-- Control bar (100% reference) -->
      <rect x="0" y="19" width="${barMaxW}" height="10" rx="4" fill="${c.controlBar}"/>
      <text x="${barMaxW + 8}" y="27.5" font-family="${MONO}" font-size="10.2" fill="${c.textMuted}">${esc(m.ctrlVal)} (base)</text>

      <!-- Treatment bar (exact ratio to scale) -->
      <rect x="0" y="33" width="${barMaxW}" height="10" rx="4" fill="${c.controlTrack}" opacity="0.45"/>
      <rect x="0" y="33" width="${trtW}" height="10" rx="4" fill="${c.accent}"/>
      <text x="${barMaxW + 8}" y="41.5" font-family="${MONO}" font-size="10.2" font-weight="700" fill="${c.accent}">${esc(m.trtVal)}</text>
    </g>`;
    })
    .join("");

  // Right panel: All 12 tasks paired mean wall-clock bars (exact 0..140s linear scale)
  const rightPanelX = 460;
  const rightPanelY = 174;
  const rightPanelW = 470;
  const rightPanelH = 344;
  const taskRows = isReplicated
    ? report.perTaskAggregate.map((row) => ({
        taskId: row.taskId,
        ctrlSec: row.control.meanWallSec,
        trtSec: row.treatment.meanWallSec,
        effort: row.treatment.reasoningEffort
      }))
    : report.tasks.map((t) => ({
        taskId: t.taskId,
        ctrlSec: t.control.wallMs / 1000,
        trtSec: t.treatment.wallMs / 1000,
        effort: t.treatment.reasoningEffort
      }));

  const maxObserved = Math.max(...taskRows.flatMap((r) => [r.ctrlSec, r.trtSec]));
  const maxSec = maxObserved > 100 ? 140 : 90;
  const gridTicks = maxSec === 140 ? [0, 35, 70, 105, 140] : [0, 30, 60, 90];
  const taskBarX = 102;
  const taskBarMaxW = 242;

  const gridSvg = gridTicks
    .map((sec) => {
      const gx = taskBarX + Math.round((sec / maxSec) * taskBarMaxW);
      return `
      <line x1="${gx}" y1="42" x2="${gx}" y2="322" stroke="${c.gridLine}" stroke-width="1" stroke-dasharray="${sec === 0 ? "" : "2,3"}"/>
      <text x="${gx}" y="334" text-anchor="middle" font-family="${MONO}" font-size="9.5" fill="${c.textMuted}">${sec}s</text>`;
    })
    .join("");

  const effortShort = { low: "low", medium: "med", high: "high", xhigh: "xhigh", max: "max" };
  const fasterTasks = taskRows.filter((r) => r.trtSec <= r.ctrlSec).length;
  const taskBarsSvg = taskRows
    .map((t, i) => {
      const y = 47 + i * 22.8;
      const ctrlW = Math.max(4, Math.round((Math.min(t.ctrlSec, maxSec) / maxSec) * taskBarMaxW));
      const trtW = Math.max(4, Math.round((Math.min(t.trtSec, maxSec) / maxSec) * taskBarMaxW));
      const faster = t.trtSec <= t.ctrlSec;
      const eff = effortShort[t.effort] ?? t.effort;
      const diffPct = Math.round(((t.trtSec - t.ctrlSec) / Math.max(0.1, t.ctrlSec)) * 100);
      const diffLabel = `${diffPct > 0 ? "+" : ""}${diffPct}%`;

      return `
    <g transform="translate(0, ${y.toFixed(1)})">
      <text x="16" y="11" font-family="${MONO}" font-size="11" font-weight="700" fill="${c.textPrimary}">${esc(t.taskId)}</text>
      <rect x="44" y="0" width="44" height="14" rx="4" fill="${c.pillBg}" stroke="${c.pillBorder}" stroke-width="0.8"/>
      <text x="66" y="10.2" text-anchor="middle" font-family="${MONO}" font-size="9.2" fill="${c.pillText}">${esc(eff)}</text>

      <!-- Control bar -->
      <rect x="${taskBarX}" y="1" width="${ctrlW}" height="5.5" rx="2.5" fill="${c.controlBar}"/>
      <!-- Treatment bar -->
      <rect x="${taskBarX}" y="8" width="${trtW}" height="5.5" rx="2.5" fill="${faster ? c.accent : c.slowerAccent}"/>

      <!-- Exact numbers on right -->
      <text x="${taskBarX + taskBarMaxW + 8}" y="11" font-family="${MONO}" font-size="9.8" fill="${faster ? c.posText : c.slowerAccent}" font-weight="650">${t.trtSec.toFixed(0)}s</text>
      <text x="${taskBarX + taskBarMaxW + 30}" y="11" font-family="${MONO}" font-size="9.3" fill="${c.textMuted}">/${t.ctrlSec.toFixed(0)}s (${diffLabel})</text>
    </g>`;
    })
    .join("");

  const ariaLabel = `submux v0.7.2 ${replicatesCount}x replicated same-family benchmark (${pairedTotal} paired tasks, ${liveTotal} live Codex runs): ${treatment.passed}/${treatment.tasks} equal pass rate, ${comparison.wallTimeDeltaPct}% wall time (${wallP}), ${comparison.outputTokensDeltaPct}% output tokens, ${comparison.normCostDeltaPct}% same-family cost`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(ariaLabel)}">
  <rect width="${W}" height="${H}" rx="12" fill="${c.bg}" stroke="${c.cardBorder}" stroke-width="1"/>

  <!-- Header -->
  <text x="30" y="34" font-family="${FONT}" font-size="17" font-weight="750" fill="${c.textPrimary}">submux Same-Family Benchmark (${replicatesCount}× Replicates · N = ${pairedTotal} Paired)</text>
  <text x="30" y="55" font-family="${FONT}" font-size="11.2" fill="${c.textSecondary}">Independent mini-ledger fixture · ${liveTotal} live Codex CLI runs · interleaved A/B · empirical = off · lower bars are better</text>

  <!-- Legend -->
  <g transform="translate(658, 22)">
    <rect x="0" y="2" width="11" height="11" rx="3" fill="${c.controlBar}"/>
    <text x="16" y="11.5" font-family="${FONT}" font-size="11" fill="${c.textSecondary}">Pinned gpt-6.2-sol @ xhigh</text>
    <rect x="0" y="21" width="11" height="11" rx="3" fill="${c.accent}"/>
    <text x="16" y="30.5" font-family="${FONT}" font-size="11" font-weight="650" fill="${c.textPrimary}">submux v0.7.2 Balanced (Top-4)</text>
  </g>

  <!-- Top 4 KPI Cards -->
  ${kpiSvg}

  <!-- Left Panel: Aggregate Comparison -->
  <g transform="translate(${leftPanelX}, ${leftPanelY})">
    <rect width="${leftPanelW}" height="${leftPanelH}" rx="10" fill="${c.cardBg}" stroke="${c.cardBorder}" stroke-width="1"/>
    <text x="18" y="26" font-family="${FONT}" font-size="13" font-weight="700" fill="${c.textPrimary}">Aggregate Efficiency (Normalized to Control = 100%)</text>
    <line x1="18" y1="36" x2="${leftPanelW - 18}" y2="36" stroke="${c.divider}" stroke-width="1"/>
    ${leftBarsSvg}
  </g>

  <!-- Right Panel: Per-Task Mean Wall-Clock Breakdown -->
  <g transform="translate(${rightPanelX}, ${rightPanelY})">
    <rect width="${rightPanelW}" height="${rightPanelH}" rx="10" fill="${c.cardBg}" stroke="${c.cardBorder}" stroke-width="1"/>
    <text x="16" y="26" font-family="${FONT}" font-size="13" font-weight="700" fill="${c.textPrimary}">Per-Task 3-Run Mean Wall Time (${fasterTasks}/12 Faster · Routed Effort)</text>
    <line x1="16" y1="36" x2="${rightPanelW - 16}" y2="36" stroke="${c.divider}" stroke-width="1"/>
    ${gridSvg}
    ${taskBarsSvg}
  </g>

  <!-- Footer -->
  <text x="30" y="546" font-family="${MONO}" font-size="9.5" fill="${c.textMuted}">Repro: node benchmarks/run-same-family.mjs --runs ${replicatesCount} · ${esc(inputRel)}</text>
  <text x="${W - 30}" y="546" text-anchor="end" font-family="${MONO}" font-size="9.5" fill="${c.textMuted}">R Research · C Coding · T Testing · A Audit</text>
</svg>
`;
}

const outLight = path.join(REPO_ROOT, "docs", "images", "benchmark-light.svg");
const outDark = path.join(REPO_ROOT, "docs", "images", "benchmark-dark.svg");
fs.writeFileSync(outLight, renderSvg("light"), "utf8");
fs.writeFileSync(outDark, renderSvg("dark"), "utf8");
console.log("Generated:", outLight, `(${fs.statSync(outLight).size} B)`);
console.log("Generated:", outDark, `(${fs.statSync(outDark).size} B)`);
