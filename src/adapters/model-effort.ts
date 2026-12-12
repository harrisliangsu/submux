import { SubmuxError, type BackendModelInfo } from "../shared/types.js";
import type { AdapterRunRequest } from "./types.js";

/** Recheck the selected pair in case the CLI catalog changed while a run was queued. */
export function validateModelEffort(
  backend: string,
  { model, reasoningEffort }: AdapterRunRequest,
  info: BackendModelInfo | undefined
): void {
  if (!info) {
    throw new SubmuxError(
      "INVALID_MODEL",
      `Model '${model}' is unavailable on '${backend}'.`,
      400,
      { backend, model }
    );
  }
  const { supportedReasoningEfforts } = info;
  if (!supportedReasoningEfforts.includes(reasoningEffort)) {
    throw new SubmuxError(
      "INVALID_REASONING_EFFORT",
      `Model '${model}' does not support '${reasoningEffort}'. Choose reasoningEffort from ${supportedReasoningEfforts.join(", ")}.`,
      400,
      { backend, model, reasoningEffort, supportedReasoningEfforts }
    );
  }
}
