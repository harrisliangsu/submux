#!/usr/bin/env node
/**
 * Generates publication-grade Light & Dark GitHub README benchmark SVG charts
 * directly from benchmarks/results/same-family-v0.7.1.json (100% to-scale).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const INPUT_JSON = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(REPO_ROOT, "benchmarks", "results", "same-family-v0.7.1.json");

const report = JSON.parse(fs.readFileSync(INPUT_JSON, "utf8"));
const { control, treatment, comparison } = report.summary;
const tasks = report.tasks;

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
    accentSoft: "rgba(217, 119, 87, 0.12)",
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
    accentSoft: "rgba(226, 132, 101, 0.16)",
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

function renderSvg(themeKey) {
  const c = THEMES[themeKey];
  const W = 960;
  const H = 568;
  const FONT = `-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif`;
  const MONO = `ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, monospace`;

  const fasterCount = tasks.filter((t) => t.treatment.wallMs < t.control.wallMs).length;
  const inputDeltaPct = (
    ((treatment.totalInputTokens - control.totalInputTokens) / control.totalInputTokens) *
    100
  ).toFixed(1);
  const medianDeltaPct = (
    ((treatment.medianWallSec - control.medianWallSec) / control.medianWallSec) *
    100
  ).toFixed(1);

  const kpis = [
    {
      label: "PASS RATE",
      value: `${treatment.passed}/${treatment.tasks} = ${control.passed}/${control.tasks}`,
      sub: `${treatment.passRatePct}% parity · 0 regression`,
      badge: "GUARDRAIL",
      isPositive: false
    },
    {
      label: "WALL TIME",
      value: `${comparison.wallTimeDeltaPct}%`,
      sub: `${control.totalWallSec}s → ${treatment.totalWallSec}s (${comparison.wallTimeSpeedup}× faster)`,
      badge: `${fasterCount}/${tasks.length} FASTER`,
      isPositive: true
    },
    {
      label: "OUTPUT TOKENS",
      value: `${comparison.outputTokensDeltaPct}%`,
      sub: `${fmtTokens(control.totalOutputTokens)} → ${fmtTokens(treatment.totalOutputTokens)} tokens`,
      badge: "LEANER",
      isPositive: true
    },
    {
      label: "SAME-FAMILY COST",
      value: `${comparison.normCostDeltaPct}%`,
      sub: `${control.totalNormCost.toFixed(1)} → ${treatment.totalNormCost.toFixed(1)} norm. units`,
      badge: "SAME CLI",
      isPositive: true
    }
  ];

  // Top KPI strip cards
  const kpiSvg = kpis
    .map((k, idx) => {
      const cardW = 216;
      const gap = 12;
      const x = 30 + idx * (cardW + gap);
      const y = 78;
      const badgeBg = k.isPositive ? c.posBg : c.neutralBg;
      const badgeText = k.isPositive ? c.posText : c.neutralText;
      const badgeW = k.badge.length * 6.2 + 14;
      return `
  <g transform="translate(${x}, ${y})">
    <rect width="${cardW}" height="82" rx="10" fill="${c.cardBg}" stroke="${c.cardBorder}" stroke-width="1"/>
    <text x="14" y="21" font-family="${FONT}" font-size="10" font-weight="600" letter-spacing="0.05em" fill="${c.textMuted}">${esc(k.label)}</text>
    <rect x="${cardW - badgeW - 12}" y="9" width="${badgeW}" height="17" rx="8.5" fill="${badgeBg}"/>
    <text x="${cardW - badgeW / 2 - 12}" y="21" text-anchor="middle" font-family="${MONO}" font-size="9.2" font-weight="700" fill="${badgeText}">${esc(k.badge)}</text>
    <text x="14" y="51" font-family="${FONT}" font-size="23" font-weight="750" fill="${k.isPositive ? c.accent : c.textPrimary}">${esc(k.value)}</text>
    <text x="14" y="70" font-family="${MONO}" font-size="10.5" fill="${c.textSecondary}">${esc(k.sub)}</text>
  </g>`;
    })
    .join("");

  // Left panel: Aggregate normalized comparison (Control = 100%, drawn strictly to scale)
  const metrics = [
    {
      label: "Total Wall Time",
      ctrlVal: `${control.totalWallSec}s`,
      trtVal: `${treatment.totalWallSec}s`,
      ratio: treatment.totalWallSec / control.totalWallSec,
      delta: `${comparison.wallTimeDeltaPct}%`
    },
    {
      label: "Median Task Time",
      ctrlVal: `${control.medianWallSec}s`,
      trtVal: `${treatment.medianWallSec}s`,
      ratio: treatment.medianWallSec / control.medianWallSec,
      delta: `${medianDeltaPct}%`
    },
    {
      label: "Total Input Tokens",
      ctrlVal: fmtTokens(control.totalInputTokens),
      trtVal: fmtTokens(treatment.totalInputTokens),
      ratio: treatment.totalInputTokens / control.totalInputTokens,
      delta: `${inputDeltaPct}%`
    },
    {
      label: "Total Output Tokens",
      ctrlVal: fmtTokens(control.totalOutputTokens),
      trtVal: fmtTokens(treatment.totalOutputTokens),
      ratio: treatment.totalOutputTokens / control.totalOutputTokens,
      delta: `${comparison.outputTokensDeltaPct}%`
    },
    {
      label: "Normalized Cost",
      ctrlVal: `${control.totalNormCost.toFixed(0)} u`,
      trtVal: `${treatment.totalNormCost.toFixed(0)} u`,
      ratio: treatment.totalNormCost / control.totalNormCost,
      delta: `${comparison.normCostDeltaPct}%`
    }
  ];

  const leftPanelX = 30;
  const leftPanelY = 174;
  const leftPanelW = 416;
  const leftPanelH = 344;
  const barMaxW = 248;

  const leftBarsSvg = metrics
    .map((m, i) => {
      const y = 54 + i * 56;
      const trtW = Math.max(8, Math.round(barMaxW * m.ratio));
      return `
    <g transform="translate(18, ${y})">
      <text x="0" y="11" font-family="${FONT}" font-size="12" font-weight="600" fill="${c.textPrimary}">${esc(m.label)}</text>
      <rect x="334" y="-1" width="46" height="17" rx="8.5" fill="${c.posBg}"/>
      <text x="357" y="10.5" text-anchor="middle" font-family="${MONO}" font-size="10" font-weight="700" fill="${c.posText}">${esc(m.delta)}</text>

      <!-- Control bar (100% reference) -->
      <rect x="0" y="19" width="${barMaxW}" height="10" rx="4" fill="${c.controlBar}"/>
      <text x="${barMaxW + 8}" y="27.5" font-family="${MONO}" font-size="10.5" fill="${c.textMuted}">${esc(m.ctrlVal)} (base)</text>

      <!-- Treatment bar (exact ratio to scale) -->
      <rect x="0" y="33" width="${barMaxW}" height="10" rx="4" fill="${c.controlTrack}" opacity="0.45"/>
      <rect x="0" y="33" width="${trtW}" height="10" rx="4" fill="${c.accent}"/>
      <text x="${barMaxW + 8}" y="41.5" font-family="${MONO}" font-size="10.5" font-weight="700" fill="${c.accent}">${esc(m.trtVal)}</text>
    </g>`;
    })
    .join("");

  // Right panel: All 12 tasks paired wall-clock bars (exact 0..90s linear scale)
  const rightPanelX = 460;
  const rightPanelY = 174;
  const rightPanelW = 470;
  const rightPanelH = 344;
  const maxSec = 90;
  const taskBarX = 102;
  const taskBarMaxW = 248;

  const gridTicks = [0, 30, 60, 90];
  const gridSvg = gridTicks
    .map((sec) => {
      const gx = taskBarX + Math.round((sec / maxSec) * taskBarMaxW);
      return `
      <line x1="${gx}" y1="42" x2="${gx}" y2="322" stroke="${c.gridLine}" stroke-width="1" stroke-dasharray="${sec === 0 ? "" : "2,3"}"/>
      <text x="${gx}" y="334" text-anchor="middle" font-family="${MONO}" font-size="9.5" fill="${c.textMuted}">${sec}s</text>`;
    })
    .join("");

  const effortShort = { low: "low", medium: "med", high: "high", xhigh: "xhigh", max: "max" };
  const taskBarsSvg = tasks
    .map((t, i) => {
      const y = 47 + i * 22.8;
      const ctrlSec = t.control.wallMs / 1000;
      const trtSec = t.treatment.wallMs / 1000;
      const ctrlW = Math.max(4, Math.round((Math.min(ctrlSec, maxSec) / maxSec) * taskBarMaxW));
      const trtW = Math.max(4, Math.round((Math.min(trtSec, maxSec) / maxSec) * taskBarMaxW));
      const faster = trtSec <= ctrlSec;
      const eff = effortShort[t.treatment.reasoningEffort] ?? t.treatment.reasoningEffort;
      const diffPct = Math.round(((trtSec - ctrlSec) / ctrlSec) * 100);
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
      <text x="${taskBarX + taskBarMaxW + 10}" y="11" font-family="${MONO}" font-size="10" fill="${faster ? c.posText : c.slowerAccent}" font-weight="650">${trtSec.toFixed(0)}s</text>
      <text x="${taskBarX + taskBarMaxW + 33}" y="11" font-family="${MONO}" font-size="9.5" fill="${c.textMuted}">/${ctrlSec.toFixed(0)}s (${diffLabel})</text>
    </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="submux v0.7.1 same-family benchmark comparison: 11/12 equal pass rate, -25.4% wall time, -38.3% output tokens, -25.1% same-family cost">
  <rect width="${W}" height="${H}" rx="12" fill="${c.bg}" stroke="${c.cardBorder}" stroke-width="1"/>

  <!-- Header -->
  <text x="30" y="34" font-family="${FONT}" font-size="17.5" font-weight="750" fill="${c.textPrimary}">submux Same-Family Benchmark (N = 12, Interleaved Codex A/B)</text>
  <text x="30" y="55" font-family="${FONT}" font-size="11.5" fill="${c.textSecondary}">Independent mini-ledger fixture · 24 live Codex CLI runs · empiricalCalibration = off · lower bars are better</text>

  <!-- Legend -->
  <g transform="translate(658, 22)">
    <rect x="0" y="2" width="11" height="11" rx="3" fill="${c.controlBar}"/>
    <text x="16" y="11.5" font-family="${FONT}" font-size="11" fill="${c.textSecondary}">Pinned gpt-6.2-sol @ xhigh</text>
    <rect x="0" y="21" width="11" height="11" rx="3" fill="${c.accent}"/>
    <text x="16" y="30.5" font-family="${FONT}" font-size="11" font-weight="650" fill="${c.textPrimary}">submux v0.7.1 Balanced (Top-4)</text>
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

  <!-- Right Panel: Per-Task Wall-Clock Breakdown -->
  <g transform="translate(${rightPanelX}, ${rightPanelY})">
    <rect width="${rightPanelW}" height="${rightPanelH}" rx="10" fill="${c.cardBg}" stroke="${c.cardBorder}" stroke-width="1"/>
    <text x="16" y="26" font-family="${FONT}" font-size="13" font-weight="700" fill="${c.textPrimary}">Per-Task Wall Time (11/12 Faster · Routed Effort Shown)</text>
    <line x1="16" y1="36" x2="${rightPanelW - 16}" y2="36" stroke="${c.divider}" stroke-width="1"/>
    ${gridSvg}
    ${taskBarsSvg}
  </g>

  <!-- Footer -->
  <text x="30" y="546" font-family="${MONO}" font-size="10" fill="${c.textMuted}">Reproduce: node benchmarks/run-same-family.mjs · Raw: benchmarks/results/same-family-v0.7.1.json</text>
  <text x="${W - 30}" y="546" text-anchor="end" font-family="${MONO}" font-size="10" fill="${c.textMuted}">R Research · C Coding · T Testing · A Audit</text>
</svg>
`;
}

const outLight = path.join(REPO_ROOT, "docs", "images", "benchmark-light.svg");
const outDark = path.join(REPO_ROOT, "docs", "images", "benchmark-dark.svg");
fs.writeFileSync(outLight, renderSvg("light"), "utf8");
fs.writeFileSync(outDark, renderSvg("dark"), "utf8");
console.log("Generated:", outLight, `(${fs.statSync(outLight).size} B)`);
console.log("Generated:", outDark, `(${fs.statSync(outDark).size} B)`);
