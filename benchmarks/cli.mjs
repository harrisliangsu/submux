import fs from "node:fs";
import { historical, normalize } from "./lib/evidence.mjs";
import { compare, formatDelegationReport, formatReport, report } from "./lib/report.mjs";
import { writeReport } from "./lib/protocol.mjs";

const usage = [
  "submux bench [report [FILE]] [--json]      Recompute bundled samples or a saved run offline",
  "submux bench compare BEFORE AFTER [--json]  Paired build comparison with control drift",
  "submux bench export FILE --out PUBLIC.json  Strip free text, patches, paths and run identifiers",
  "submux bench delegation [--json]            Recompute real host and worker observations offline",
  "submux bench study [FILE [FILE]] [--json]   Audit three-arm repository trials offline, including non-use",
  "submux bench cues [A B] [--json]            Pair the two discovery and clock panels offline",
  "submux bench modules [RUN [CHECKS]] [--json] Compare cross-module and local tasks within repositories",
  "submux bench discovery [RUN [CHECKS]] [--json] Compare automatic delegation with two installed builds",
  "submux bench discovery --receipts [--baseline DIR] [--json]  Simulate a check in this build or a trusted 0.27.0",
  "submux bench parallel [DIR|FILE [REPAIRS [REPEAT]]] [--json]  Replay host, wait and worker intervals offline",
  "submux bench parallel DIR --out FILE         Export the 12 read-only observations without answers",
  "submux bench run parallel --baseline DIR --out NEW_DIR [--macos-keychain] [--dry-run]  Run 12 investigations",
  "submux bench handoff [DIR|FILE [CONTROLS]] [--json]  Compare line requests and verification offline",
  "submux bench handoff [--pilot|--interim] [--json]  Replay an earlier handoff experiment separately",
  "submux bench handoff --receipts [--baseline DIR]  Measure local simulated checks without models",
  "submux bench handoff DIR [CONTROLS] --out FILE  Export numeric observations without answers",
  "submux bench run handoff [--controls] --baseline DIR --out NEW_DIR [--macos-keychain] [--dry-run]",
  "submux bench run swebench --study finish --baseline DIR  Compare two repairs against a trusted 0.27.0 package",
  "submux bench run swebench --study discovery --baseline DIR  Use a trusted submux 0.26.0 package for the previous arm",
  "submux bench modules --preflight --out FILE  Grade complete and partial reference changes with Docker, no models",
  "submux bench recovery [--json]              Reproduce eight wait failures and measure advice size",
  "submux bench supervision [--json]           Exercise progress checks and live message receipts",
  "submux bench granularity [--json]           Check handoff decisions and scope boundaries offline",
  "submux bench benefit [FILE|--example] [--json]  Replay decisions or evaluate matched observations",
  "submux bench history [--json]               Measure local journal, status and restart on synthetic history",
  "submux bench evolution [--json]             Recompute observed worker counts, timing and external grades",
  "submux bench transfer [--json]              Check cross-task advice and recompute held-out results",
  "submux bench objectives [--json]            Replay balanced advice and score paired worker measurements",
  "submux bench quality [--json]               Regrade host decisions and replay local collection offline",
  "submux bench refresh [--live] [--json]       Compare full and incremental refresh with warm catalogs",
  "submux bench catalog [--live] [--json]       Measure simulated discovery or probe installed CLIs with --live",
  "submux bench startup [--json]               Time a cold console request with simulated backend probes",
  "submux bench planning [--json]              Replay host plans and changing dependencies offline",
  "submux bench delivery [--json]              Exercise local MCP plans, Git writes and receipts",
  "submux bench probes [--json]                Local daemon trial with simulated adapters",
  "submux bench run composite [--tasks C1,C2,C3] [--with-explicit] [--allow-submux-tools] [--dry-run] [--out FILE]",
  "submux bench run swebench [--study [holdout|cues-a|cues-b|modules|discovery|finish] | --instances IDS | --count 12] [--seed N] [--python PATH] [--dry-run] [--out FILE]",
  "submux bench grade --out FILE [--dry-run] [--python PATH]  Validate or regrade saved SWE-bench patches",
  "--study or --study holdout selects six fixed issues, three arms, no retries and a default 300 s per run.",
  "--study cues-a and --study cues-b each run two fixed issues in three arms with no retries, default 900 s.",
  "--study modules runs three cross-module issues and three matched small tasks in three arms, default 900 s, no retries.",
  "--with-explicit adds a third host run per task requesting delegation and disables retries.",
  "--allow-submux-tools grants the plugin arms status, run and wait only, for this session.",
  "Live run options include --host-model, --strategy, --host-role, --max-concurrent, --timeout-ms and --macos-keychain.",
  "Live runs consume model quota and execute generated code locally. Use a disposable account.",
  "On macOS --macos-keychain links the account's Keychains directory into each temporary HOME."
].join("\n");

const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const load = file => normalize(read(file));

export async function runBench(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return console.log(usage);
  if (argv[0] === "run" || argv[0] === "grade") {
    const grade = argv[0] === "grade";
    const suite = grade ? "swebench" : argv[1];
    if (suite === "handoff" && argv.includes("--controls")) {
      const { runControls } = await import("./lib/handoff-controls.mjs");
      return runControls(argv.slice(2).filter(v => v !== "--controls"));
    }
    if (suite === "parallel" || suite === "handoff") {
      const { execFileSync } = await import("node:child_process");
      const { fileURLToPath } = await import("node:url");
      execFileSync(process.execPath, [fileURLToPath(new URL("./run-parallel.mjs", import.meta.url)),
        ...(suite === "handoff" ? ["--handoff"] : []), ...argv.slice(2)],
        { stdio: "inherit", shell: false });
      return;
    }
    if (!["swebench", "composite"].includes(suite)) throw new Error(usage);
    const runner = await import("./run-isolated-" + suite + ".mjs");
    return runner.main(grade ? ["--grade-only", ...argv.slice(1)] : argv.slice(2));
  }
  const json = argv.includes("--json");
  const [cmd = "report", ...args] = argv.filter(a => a !== "--json");
  if (cmd === "discovery" && args[0] === "--receipts" &&
      (args.length === 1 || (args.length === 3 && args[1] === "--baseline" && args[2]))) {
    const { receiptTrial } = await import("./lib/receipt-trial.mjs");
    const result = await receiptTrial(args[2]);
    if (json) return console.log(JSON.stringify(result, null, 2));
    console.log("Median MCP reply bytes, simulated worker, build " + result.version);
    for (const [route, r] of Object.entries(result.routes)) {
      console.log(route, r.medianBytes, "launch,", r.medianWaitBytes, "collection,", r.medianTotalBytes, "total,",
        r.requests, "requests per launch,", r.samples, "samples");
    }
    return;
  }
  if (cmd === "handoff" && args[0] === "--receipts" &&
      (args.length === 1 || args.length === 3 && args[1] === "--baseline" && args[2])) {
    const { sampleReceipts } = await import("./lib/handoff-controls.mjs");
    const data = await sampleReceipts(args[2]);
    if (json) return console.log(JSON.stringify(data, null, 2));
    console.log("Simulated MCP waits per case", data.samplesPerCase, "on build", data.build);
    console.table(data.results);
    return;
  }
  if (cmd === "handoff") {
    const { readHandoff, handoffReport, formatHandoff } = await import("./lib/handoff-report.mjs");
    if (args.length === 1 && ["--pilot", "--interim"].includes(args[0])) {
      const sample = new URL("./results/handoff-" + args[0].slice(2) + "-v0.29.0.json", import.meta.url);
      const result = handoffReport(readHandoff(sample));
      return console.log(json ? JSON.stringify(result, null, 2) : formatHandoff(result));
    }
    const output = args.at(-2) === "--out" && !json ? args.pop() : undefined;
    if (output) args.pop();
    if (args.length > 2 || args.some(a => a.startsWith("--")) || output && !args.length) throw new Error(usage);
    const data = readHandoff(args[0] ?? new URL("./results/handoff-v0.29.0.json", import.meta.url), args[1]);
    if (output) {
      if (fs.existsSync(output)) throw new Error("Choose a new file for export.");
      return writeReport(output, data);
    }
    const result = handoffReport(data);
    return console.log(json ? JSON.stringify(result, null, 2) : formatHandoff(result));
  }
  if (cmd === "parallel") {
    const { readParallel } = await import("./lib/parallel-evidence.mjs");
    if (!json && args.length === 3 && args[1] === "--out") {
      if (fs.existsSync(args[2])) throw new Error("Choose a new file for export.");
      writeReport(args[2], readParallel(args[0]));
      return;
    }
    if (args.length > 3 || args.some(a => a.startsWith("--"))) throw new Error(usage);
    const { parallelReport, formatParallel } = await import("./lib/parallel-report.mjs");
    const data = readParallel(args[0] ?? new URL("./results/parallel-v0.28.0.json", import.meta.url));
    const repairs = args.length ? args[1] : new URL("./results/finish-v0.28.0.json", import.meta.url);
    const repeat = args.length ? args[2] : new URL("./results/finish-repeat-v0.28.0.json", import.meta.url);
    const result = parallelReport(data, repairs && load(repairs), repeat && load(repeat));
    return console.log(json ? JSON.stringify(result, null, 2) : formatParallel(result));
  }
  if (cmd === "modules" || cmd === "discovery") {
    if (cmd === "modules" && args[0] === "--preflight" && args.length === 3 && args[1] === "--out" && !json) {
      const { modulePreflight } = await import("./lib/module-preflight.mjs");
      const { calibrate } = await import("./lib/module-report.mjs");
      const { cases } = modulePreflight(args[2]);
      for (const [id, checks] of Object.entries(cases)) {
        const { kind, groups } = calibrate(id, checks);
        console.log(id, kind, Object.entries(groups).map(([part, keys]) => part + "=" + keys.length).join(" "));
      }
      return;
    }
    if (args.length > 2 || args.some(a => a.startsWith("--"))) throw new Error(usage);
    const checks = read(args[1] ?? new URL("./results/module-checks-v0.26.0.json", import.meta.url));
    if (cmd === "discovery") {
      const { discoveryReport, formatDiscovery } = await import("./lib/discovery-report.mjs");
      const sample = load(args[0] ?? new URL("./results/discovery-v0.27.0.json", import.meta.url));
      const result = discoveryReport(sample, checks);
      return console.log(json ? JSON.stringify(result, null, 2) : formatDiscovery(result));
    }
    const { moduleReport, formatModules } = await import("./lib/module-report.mjs");
    const sample = load(args[0] ?? new URL("./results/modules-v0.26.0.json", import.meta.url));
    const result = moduleReport(sample, checks);
    return console.log(json ? JSON.stringify(result, null, 2) : formatModules(result));
  }
  if (cmd === "cues" && (!args.length || args.length === 2)) {
    const { cueReport, formatCues } = await import("./lib/cue-report.mjs");
    const [a, b] = args.length ? args.map(load) :
      ["a", "b"].map(key => load(new URL("./results/cues-" + key + "-v0.25.0.json", import.meta.url)));
    const result = cueReport(a, b);
    return console.log(json ? JSON.stringify(result, null, 2) : formatCues(result));
  }
  if (cmd === "study" && args.length <= 2) {
    const { studyReport, formatStudy } = await import("./lib/study-report.mjs");
    const samples = args.length ? args.map(load) :
      ["pilot", "holdout"].map(key => load(new URL("./results/study-" + key + "-v0.24.0.json", import.meta.url)));
    const result = studyReport(samples, args.length ? undefined : ["calibration", "holdout"]);
    return console.log(json ? JSON.stringify(result, null, 2) : formatStudy(result));
  }
  if (cmd === "quality" && !args.length) {
    const { qualityTrial } = await import("./lib/quality-trial.mjs");
    const result = await qualityTrial();
    if (json) return console.log(JSON.stringify(result, null, 2));
    console.log("Recorded host checks and capture by version");
    console.table(result.recorded);
    console.log("Scripted replay on this build");
    return console.table([result.replay]);
  }
  if (cmd === "refresh" && (!args.length || (args.length === 1 && args[0] === "--live"))) {
    const { refreshTrial } = await import("./lib/refresh-trial.mjs");
    const result = await refreshTrial(args[0] === "--live");
    if (json) return console.log(JSON.stringify(result, null, 2));
    console.log(result.simulated ? "Scripted probes, milliseconds" : "Installed CLI probes, milliseconds");
    return console.table(result.arms.map(({ samples, ...arm }) => arm));
  }
  if (cmd === "catalog" && (!args.length || (args.length === 1 && args[0] === "--live"))) {
    const { catalogTrial } = await import("./lib/catalog-trial.mjs");
    const result = await catalogTrial(args[0] === "--live");
    if (json) return console.log(JSON.stringify(result, null, 2));
    console.log(result.simulated ? "Simulated agents, milliseconds" : "Installed CLI probes, milliseconds");
    return console.table(result.summary);
  }
  if (cmd === "objectives" && !args.length) {
    const { objectiveTrial } = await import("./lib/objective-trial.mjs");
    const result = await objectiveTrial();
    if (json) return console.log(JSON.stringify(result, null, 2));
    console.log("Balanced policy replay against paired measurements. Both arms used executor", result.executor);
    return console.table(result.selected.map(({label, launches, wallMs, totalTokens, uncachedInput, behaviorPasses, checks}) =>
      ({ policy:label, launches, wallMs, totalTokens, uncachedInput, behaviorPasses, checks })));
  }
  if (cmd === "startup" && !args.length) {
    const { startupTrial } = await import("./lib/startup-trial.mjs");
    const result = await startupTrial();
    if (json) return console.log(JSON.stringify(result, null, 2));
    console.log("Cold daemon and MCP queue, milliseconds. Simulated backend delay", result.delayMs);
    return console.table({queueMs:result.queueMs, queueBytes:result.queueBytes, catalogMs:result.catalogMs});
  }
  if (cmd === "transfer" && !args.length) {
    const { transferTrial } = await import("./lib/transfer-trial.mjs");
    const { summarizeTrials } = await import("./lib/evolution-trial.mjs");
    const recorded = read(new URL("./results/cross-task-v0.20.0.json", import.meta.url));
    const observed = summarizeTrials(recorded);
    const replay = await transferTrial();
    if (json) return console.log(JSON.stringify({replay, observed}, null, 2));
    console.log("Local replay. Matches", replay.hits, "/", replay.expected, "Unexpected suggestions",
      replay.falsePositives, "/", replay.controls);
    console.log("Recorded workers. Four training rounds excluded. The driver follows the advice.");
    return console.table(observed.map(({ build, warmup, advice, ...row }) => row));
  }
  if (cmd === "evolution" && !args.length) {
    const { evolutionTrial } = await import("./lib/evolution-trial.mjs");
    const rows = evolutionTrial();
    if (json) return console.log(JSON.stringify(rows, null, 2));
    console.log("Same four-file fixture. First two trials per build warm up local history. Driver follows the advice.");
    return console.table(rows.map(({ build, warmup, advice, ...summary }) => summary));
  }
  if (cmd === "history" && !args.length) {
    const { historyTrial } = await import("./lib/history-trial.mjs");
    const report = await historyTrial();
    if (json) return console.log(JSON.stringify(report, null, 2));
    console.log("Synthetic local history, milliseconds. Warm reads exclude background database work.");
    return console.table(report.trials.map(r => ({
      runs: r.size, cold: r.coldMs, readP95: r.readMs.p95, statusP95: r.statusMs.p95,
      appendReadP95: r.appendReadMs.p95, restored: r.restored
    })));
  }
  if (cmd === "export" && args.length === 3 && args[1] === "--out" && !json) {
    if (fs.existsSync(args[2])) throw new Error("Choose a new export path.");
    writeReport(args[2], load(args[0]));
    return;
  }
  if (cmd === "delegation" && !args.length) {
    const trials = ["default", "granted", "repeat"].map(trial => ({
      trial, ...report(load(new URL("./results/delegation-" + trial + "-v0.14.0.json", import.meta.url)))
    }));
    return console.log(json ? JSON.stringify(trials, null, 2) : formatDelegationReport(trials));
  }
  if (cmd === "recovery" && !args.length) {
    const { recoveryTrial } = await import("./recovery-trial.mjs");
    const trial = await recoveryTrial();
    if (json) return console.log(JSON.stringify(trial, null, 2));
    console.log("Offline wait recovery trial with scripted workers. Three status responses measured in bytes.");
    return console.table(trial);
  }
  if (cmd === "supervision" && !args.length) {
    const { supervisionTrial } = await import("./lib/supervision-trial.mjs");
    const trial = await supervisionTrial();
    if (json) return console.log(JSON.stringify(trial, null, 2));
    console.log("Offline supervision trial for submux " + trial.version + " with scripted CLI peers.");
    console.table(trial.agents);
    return console.table(trial.cases);
  }
  if (cmd === "granularity" && !args.length) {
    const { granularityTrial } = await import("./lib/granularity-trial.mjs");
    const trial = await granularityTrial();
    if (json) return console.log(JSON.stringify(trial, null, 2));
    console.log("Offline MCP advice on submux " + trial.version + ". Each case includes both path orders at 0, 1 and 4 free slots.");
    console.table(trial.cases);
    return console.log(trial.correct + "/" + trial.total + " correct, " + trial.unstable + " unstable.");
  }
  if (cmd === "benefit" && args.length === 1) {
    const { ComparisonSchema, compareOutcomes } = await import("../dist/mcp/comparison.js");
    const { AUTO_ROUTING_STRATEGIES, createDefaultConfig } = await import("../dist/shared/schema.js");
    const file = args[0] === "--example" ? new URL("./fixtures/granularity-history.json", import.meta.url) : args[0];
    const input = ComparisonSchema.parse(read(file));
    const paths = input.groups.flat().sort((a,b) => a - b);
    if (paths.some((value, i) => value !== i)) throw new Error("Use every path index once, starting at zero.");
    const { routing } = createDefaultConfig();
    const results = AUTO_ROUTING_STRATEGIES.map(strategy =>
      compareOutcomes(input, input.groups, { ...routing, strategy }));
    if (json) return console.log(JSON.stringify(results, null, 2));
    console.log("Matched observations. Positive paired savings favor delegation. Tokens measure volume.");
    return console.table(results.map(({ strategy, samples, prefer, reason, ...rest }) => ({
      strategy, samples, prefer, reason, savedMs: rest.medianSavedMs, savedTokens: rest.medianSavedTokens
    })));
  }
  if (cmd === "benefit" && !args.length) {
    const { benefitTrial } = await import("./lib/benefit-trial.mjs");
    const trial = await benefitTrial();
    if (json) return console.log(JSON.stringify(trial, null, 2));
    console.log("Offline paired observations with simulated data on submux " + trial.version);
    console.table(trial.cases);
    return console.log(trial.correct + "/" + trial.total + " matched.");
  }
  if (cmd === "planning" && !args.length) {
    const { planningTrial } = await import("./lib/planning-trial.mjs");
    const trial = await planningTrial();
    if (json) return console.log(JSON.stringify(trial, null, 2));
    console.log("Offline planning trial for submux " + trial.version + " with simulated daemon snapshots.");
    console.table(trial.previews);
    console.table(trial.scopes);
    return console.table(trial.dependencies);
  }
  if (cmd === "delivery" && !args.length) {
    const { deliveryTrial } = await import("./lib/delivery-trial.mjs");
    const trial = await deliveryTrial();
    if (json) return console.log(JSON.stringify(trial, null, 2));
    console.log("Offline delivery trial for submux " + trial.version + " with a scripted worker.");
    console.table({ intent: trial.intent, golden: trial.golden });
    console.table(trial.waves);
    return console.table(trial.receipts);
  }
  if (cmd === "probes" && !args.length) {
    const { probeTrial } = await import("./lib/probe-trial.mjs");
    const trial = await probeTrial();
    if (Object.values(trial.metrics).some(m => m.valid !== trial.rounds)) process.exitCode = 1;
    if (json) return console.log(JSON.stringify(trial, null, 2));
    console.log("Cold dispatch with simulated adapters. " + trial.rounds + " trials per scenario.");
    return console.table(trial.metrics);
  }
  let results;
  if (cmd === "compare" && args.length === 2) results = [compare(load(args[0]), load(args[1]))];
  else if (cmd === "report" && args.length <= 1) {
    if (!args.length) {
      const old = read(new URL("./results/isolated-2026-12-12.json", import.meta.url));
      const current = load(new URL("./results/composite-api-v2.json", import.meta.url));
      results = [current, ...historical(old)].map(report);
    } else {
      const data = read(args[0]);
      results = (data.swebench && data.composite ? historical(data) : [normalize(data)]).map(report);
    }
  } else throw new Error(usage);
  console.log(json ? JSON.stringify(results, null, 2) :
    results.map(formatReport).join("\n\n") + "\nFixed analysis rates, not invoices. n/a means insufficient evidence.");
}
