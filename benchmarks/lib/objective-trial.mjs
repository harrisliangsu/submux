import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fixture, sequence } from "../transfer-fixtures.mjs";
import { TelemetryLedger } from "../../dist/daemon/telemetry.js";
import { reviewHistory } from "../../dist/daemon/evolution.js";
import { recommendDelegation } from "../../dist/mcp/delegation.js";
import { createDefaultConfig, SUBMUX_VERSION } from "../../dist/shared/schema.js";
import { summarizeTrials } from "./evolution-trial.mjs";

const load = name => JSON.parse(fs.readFileSync(new URL("../results/" + name, import.meta.url), "utf8"));

// A fixed replay, independent of the six measured alternatives. Rebuild only
// the clock, identifiers and paths. Pair members share an enqueue timestamp.
export async function previewObjectives(strategy = "balanced") {
  const training = load("cross-task-v0.20.0.json").find(v => v.label === "after").trials.filter(t => t.training);
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "submux-preference-")));
  const config = createDefaultConfig();
  config.enabled = config.evolution.enabled = true;
  config.routing.mode = "rules";
  config.routing.strategy = strategy;
  const ledger = new TelemetryLedger(cwd);
  const now = Date.now();
  ledger.configure(config);
  try {
    for (const trial of training) {
      const { files } = fixture(sequence[trial.round - 1]);
      const start = now - (5 - trial.round) * 240000;
      for (const [i, worker] of trial.workers.entries()) {
        const paths = trial.groups[i].map(index => files[index]);
        if (!worker.scopeClean || worker.modified !== paths.length) throw Error("Unverified scope");
        const id = trial.round + "-" + i;
        ledger.recordRunOutcome({
          runId:id, sessionId:id, turnIndex:1, workspaceKey:cwd, writePaths:paths,
          batchId:trial.workers.length === 2 ? "pair-" + trial.round : undefined,
          backend:"codex", model:worker.model, reasoningEffort:worker.effort, permission:worker.permission,
          startedAt:new Date(start + worker.timing.queuedMs).toISOString(),
          finishedAt:new Date(start + worker.timing.totalMs).toISOString(),
          status:worker.status, usage:worker.usage, timing:worker.timing, lockMode:"shared-cooperative",
          scopeAudit:{ auditStatus:"verified", clean:true, modifiedPaths:paths },
          routingDecision:{ triggerMode:"auto", source:"profile", scenario:"coding", decisionMs:0,
            permissionClampedTo:"workspace-write", candidates:[] }
        });
      }
    }
    const { adjustments } = reviewHistory(ledger.listRecent(200), { evolution:config.evolution, strategy }, now);
    const choices = [];
    for (const rows of sequence.slice(4)) {
      const { files, originals, prompt } = fixture(rows);
      files.forEach((f, i) => fs.writeFileSync(path.join(cwd, f), originals[i]));
      const advice = await recommendDelegation({ config, adjustments }, cwd, {
        prompt:prompt([0,1,2,3]), permission:"workspace-write", independentPaths:true,
        taskScenario:"coding", taskComplexity:"medium", writePaths:files
      });
      if (JSON.stringify(advice.split?.groups) !== "[[0,1],[2,3]]") throw Error("Unexpected candidate groups");
      choices.push({ workers:advice.action === "single" ? 1 : 2, reason:advice.reason, objectives:advice.evolution?.objectives });
    }
    return { version:SUBMUX_VERSION, strategy, choices };
  } finally {
    await ledger.close();
    fs.rmSync(cwd, { recursive:true, force:true });
  }
}

export async function objectiveTrial() {
  const { baseline, measured } = load("objectives-v0.21.0.json");
  const current = await previewObjectives();
  const arms = [baseline, current].map(({ version, choices }) => {
    if (choices.length !== 3 || measured.trials.length !== 6) throw Error("Missing paired trials");
    const trials = choices.map(({ workers }, i) => {
      const pair = measured.trials.slice(2*i, 2*i+2);
      if (!pair.every((t,j) => t.round === 2*i+j+1 && !t.training) ||
          pair.map(t => t.workers.length).sort().join() !== "1,2") throw Error("Incomplete alternatives");
      const trial = pair.find(t => t.workers.length === workers);
      return { ...trial, reason:choices[i].reason };
    });
    return { label:version, version:measured.version, build:measured.build, trials };
  });
  return { baseline, current, executor:measured.version, selected:summarizeTrials(arms) };
}
