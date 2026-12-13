import type { PlanStepRecord } from "./types.js";

// Only an unbroken chain of accepted evidence is reusable. Peel from the roots so
// missing parents and cycles stay unresolved, even in a long rolling plan.
export function acceptedClosure(steps: PlanStepRecord[]) {
  const children = new Map<string, string[]>();
  const remaining = new Map<string, number>();
  const accepted = new Set<string>();
  for (const step of steps) {
    if (step.status !== "accepted") continue;
    if (!step.dependsOnSteps.length) accepted.add(step.stepId);
    else remaining.set(step.stepId, step.dependsOnSteps.length);
    for (const parent of step.dependsOnSteps) {
      const list = children.get(parent) ?? [];
      list.push(step.stepId);
      children.set(parent, list);
    }
  }
  // Set iteration visits newly inserted children in order.
  for (const id of accepted) {
    for (const child of children.get(id) ?? []) {
      const count = remaining.get(child)! - 1;
      remaining.set(child, count);
      if (!count) accepted.add(child);
    }
  }
  return accepted;
}
