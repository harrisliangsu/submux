#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { z } from "zod";

const groups = ["direct", "native", "submux"];
const outcome = z.object({
  accepted: z.boolean().nullish(),
  triggered: z.boolean().nullish(),
  reworked: z.boolean().nullish(),
  elapsedMs: z.number().nonnegative().nullish(),
  totalTokens: z.int().nonnegative().nullish(),
  chargedUsd: z.number().nonnegative().nullish()
}).nullish();
const sample = z.array(z.object({
  taskId: z.string().trim().min(1),
  direct: outcome,
  native: outcome,
  submux: outcome
})).min(1);

function tally(rows, key) {
  const yes = rows.filter((row) => row?.[key] === true).length;
  const no = rows.filter((row) => row?.[key] === false).length;
  return { yes, no, unknown: rows.length - yes - no };
}

// Failures and rework consume resources too. Missing observations are never free.
function per(rows, key, count) {
  if (!count || rows.some((row) => row?.[key] == null)) return null;
  return rows.reduce((sum, row) => sum + row[key], 0) / count;
}

function compare(tasks) {
  const paired = tasks.filter((task) => groups.every(
    (group) => task[group]?.accepted && task[group].elapsedMs != null
  ));
  const report = { tasks: tasks.length, pairedAcceptedTasks: paired.length, groups: {} };
  for (const group of groups) {
    const rows = tasks.map((task) => task[group]);
    const accepted = tally(rows, "accepted");
    const denominator = accepted.unknown ? null : accepted.yes;
    report.groups[group] = {
      accepted,
      acceptanceRate: accepted.unknown ? null : accepted.yes / tasks.length,
      ...(group === "direct" ? {} : { triggered: tally(rows, "triggered") }),
      reworked: tally(rows, "reworked"),
      meanElapsedMs: per(rows, "elapsedMs", tasks.length),
      pairedAcceptedMeanElapsedMs: per(paired.map((task) => task[group]), "elapsedMs", paired.length),
      tokensPerAccepted: per(rows, "totalTokens", denominator),
      chargedUsdPerAccepted: per(rows, "chargedUsd", denominator)
    };
  }
  return report;
}

function readTasks(file) {
  let input;
  try {
    input = JSON.parse(readFileSync(file === "-" ? 0 : file, "utf8"));
  } catch {
    throw new Error("Cannot read JSON. Use node scripts/compare-outcomes.mjs <file.json|->");
  }
  const parsed = sample.safeParse(input);
  if (!parsed.success) {
    const field = parsed.error.issues[0].path.join(".") || "task array";
    throw new Error(`Invalid input at ${field}. See docs/features.md for the task format.`);
  }
  const tasks = parsed.data;
  if (new Set(tasks.map((task) => task.taskId)).size !== tasks.length) {
    throw new Error("Duplicate taskId. Combine all attempts for each original task.");
  }
  return tasks;
}

try {
  console.log(JSON.stringify(compare(readTasks(process.argv[2])), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
