// Only numbers, fixed categories and digests leave the private study directory.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { RUN_STATUSES, PermissionLevelSchema } from "../../dist/shared/schema.js";
import { investigations } from "./investigations.mjs";
import { stages } from "./mcp-observer.mjs";
import { finishBaseline } from "./module-cases.mjs";
import { assignments } from "./parallel-cases.mjs";

const handoffBaseline = JSON.parse(fs.readFileSync(new URL("../results/parallel-v0.28.0.json", import.meta.url))).candidate;
const sequence = handoff => handoff ? assignments.filter(([, , arm]) => arm !== "solo") : assignments;

const count = z.int().nonnegative();
const units = z.number().nonnegative();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const files = z.array(count.max(5));

// A reproducible reference check, separate from a review of the reasoning.
function citations(id, answer) {
  const text = answer.replaceAll("\\", "").replaceAll("\x60", "");
  const source = stem => new RegExp(stem + "\\.py(?:[:# ]L?| +lines? +)\\d+", "i").test(text);
  return id === "sphinx"
    ? [source("sphinx/domains/python"), source("sphinx/ext/autodoc/__init__")]
    : [source("django/core/serializers/json") && source("django/core/serializers/python"),
      source("django/core/serializers/xml_serializer")];
}
const call = z.object({
  kind: z.enum(["assist", "run", "wait", "status", "cancel"]), start: count, watch: z.boolean(), limit: count.nullable()
});
const reply = call.extend({
  end: count, bytes: count, failed: z.boolean(), done: z.boolean(), evidence: z.boolean()
});
const record = z.object({
  outcome: z.enum(["timeout", "answered", "empty", "launch_error", "no_activity", "interrupted"]),
  wallMs: count, turns: count, tools: count, denied: count, submuxDenied: count,
  stages: z.object(Object.fromEntries(stages.map(k => [k, count]))).nullable(),
  clean: z.boolean(), units, complete: z.boolean(), hostUnits: units, answerBytes: count,
  citations: z.tuple([z.boolean(), z.boolean()]),
  events: z.array(z.object({ kind: z.enum(["turn", "result", "read", "other"]), at: count, files: files.optional() })),
  calls: z.array(z.union([reply, call.strict()])),
  workers: z.array(z.object({
    status: z.enum(RUN_STATUSES), permission: PermissionLevelSchema, files, units: units.nullable(),
    queued: count.nullable(), start: count.nullable(), end: count.nullable(),
    processMs: count.nullable(), firstEventMs: count.nullable()
  }))
});
const windowEvent = record.shape.events.element.extend({
  ok: z.boolean().optional(), file: count.optional(), start: count.positive().optional(), end: count.positive().optional()
}).refine(e => (e.kind === "read") === (e.ok !== undefined) &&
  (e.start === undefined && e.end === undefined ||
   (e.file !== undefined && e.start <= e.end)), "Inconsistent read window.");
const checked = reply.extend({ matched: count.max(4).optional(), mismatched: count.max(4).optional() })
  .refine(r => r.matched === undefined && r.mismatched === undefined ||
    (r.kind === "wait" && r.evidence && r.matched + r.mismatched > 0 && r.matched + r.mismatched <= 4),
    "Inconsistent source counts.");
const handoffRecord = record.extend({
  events: z.array(windowEvent),
  workers: z.array(record.shape.workers.element.extend({
    effort: z.enum(["minimal", "low", "medium", "high", "xhigh", "other"]).optional(),
    locations: z.array(z.tuple([count.max(5), count.positive().max(999999)])).optional()
  })),
  calls: z.array(z.union([checked, call.strict()]))
});
const format = handoff => handoff ? "submux.handoff.v1" : "submux.parallel.v1";
const schema = handoff => z.object({
  format: z.literal(format(handoff)), candidate: hash,
  settings: z.object({
    before: z.literal(handoff ? handoffBaseline : finishBaseline.buildSha256), host: z.literal("gemini-4-neon-high"),
    platform: z.enum(["darwin", "linux", "win32"]), arch: z.enum(["arm64", "x64", "arm", "ia32", "riscv64"]),
    node: version, agy: version.nullable(), codex: version.nullable(), catalogSha256: hash.nullable(),
    macosKeychain: z.boolean(), budget: z.literal(420000), runner: hash,
    inputs: z.array(z.object({ id: z.enum(["sphinx", "django"]), tree: z.string().regex(/^[a-f0-9]{40}$/), prompt: hash }))
  }),
  rows: z.array(z.object({ round: count, id: z.enum(["sphinx", "django"]), arm: z.enum(["solo", "before", "after"]),
    record: handoff ? handoffRecord : record })).length(sequence(handoff).length)
});

export function parallelEvidence(input, handoff = false) {
  const data = schema(handoff).parse(input);
  const inputs = investigations.map(({ id, tree, prompt }) =>
    ({ id, tree, prompt: createHash("sha256").update(prompt).digest("hex") }));
  if (JSON.stringify(data.settings.inputs) !== JSON.stringify(inputs) || data.settings.before === data.candidate) {
    throw new Error("Unexpected parallel experiment inputs.");
  }
  data.rows.forEach(({ round, id, arm, record: r }, i) => {
    if ([round, id, arm].join("-") !== sequence(handoff)[i].join("-")) throw new Error("Wrong assignment order.");
    if (handoff && (r.events.some((e, j) => e.at < (r.events[j - 1]?.at ?? 0)) ||
        arm === "before" && r.calls.some(c => c.matched !== undefined))) throw new Error("Unexpected handoff data.");
    if (arm === "solo" && (r.stages || r.calls.length || r.workers.length)) throw new Error("Unexpected solo activity.");
    if (r.events.some(e => e.at > r.wallMs) || r.events.filter(e => e.kind === "turn").length !== r.turns ||
        r.events.filter(e => ["read", "other"].includes(e.kind)).length > r.tools) throw new Error("Inconsistent events.");
    if (r.complete && (r.outcome !== "answered" || r.workers.some(w => w.units == null) ||
        Math.abs(r.units - r.hostUnits - r.workers.reduce((n, w) => n + w.units, 0)) > 0.001)) {
      throw new Error("Inconsistent complete usage.");
    }
  });
  return data;
}

export function readParallel(source, handoff = false) {
  const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
  if (!fs.statSync(source).isDirectory()) return parallelEvidence(read(source), handoff);
  const get = name => read(path.join(source, name + ".json"));
  return parallelEvidence({
    format: format(handoff), settings: get("settings"), candidate: get("candidate"),
    rows: sequence(handoff).map(([round, id, arm]) => {
      const { record, answer } = get([round, id, arm].join("-"));
      if (typeof answer !== "string" || Buffer.byteLength(answer) !== record.answerBytes) {
        throw new Error("Expected the original answer for the citation check.");
      }
      return { round, id, arm, record: { ...record, citations: citations(id, answer) } };
    })
  }, handoff);
}
