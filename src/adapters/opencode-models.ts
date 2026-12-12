import type { BackendModelInfo } from "../shared/types.js";

/** "default" is reserved for leaving the CLI model selection unchanged. */
export function isOpenCodeVariant(name: string): boolean {
  return name !== "default" && /^\w[\w.-]{0,31}$/.test(name);
}

/** OpenCode v1 prints one slug followed by its JSON metadata in models --verbose. */
export function addOpenCodeVariants(models: BackendModelInfo[], stdout: string): void {
  const bySlug = new Map(models.map((model) => [model.slug, model]));
  for (const block of stdout.split(/^(?=[^\s"{}]+\/[^\s"{}]+\r?$)/m)) {
    const newline = block.indexOf("\n");
    if (newline === -1) continue;
    const model = bySlug.get(block.slice(0, newline).trim());
    if (!model) continue;
    try {
      const { variants } = JSON.parse(block.slice(newline + 1));
      if (!variants || typeof variants !== "object" || Array.isArray(variants)) continue;
      for (const [name, options] of Object.entries(variants)) {
        if (!options || typeof options !== "object" || Array.isArray(options)) continue;
        if ("disabled" in options && options.disabled) continue;
        if (isOpenCodeVariant(name) && !model.supportedReasoningEfforts.includes(name)) {
          model.supportedReasoningEfforts.push(name);
        }
      }
    } catch {
      // Optional metadata may be truncated. Keep the plain catalog entry.
    }
  }
}

/** Preserve an explicit selector while checking it against the same catalog as smart routing. */
export function findOpenCodeModel(
  models: readonly BackendModelInfo[],
  model: string
): BackendModelInfo | undefined {
  const hash = model.indexOf("#");
  if (hash === -1) return models.find((entry) => entry.slug === model);
  const slug = model.slice(0, hash);
  const variant = model.slice(hash + 1);
  const base = models.find((entry) => entry.slug === slug);
  if (!isOpenCodeVariant(variant) || !base?.supportedReasoningEfforts.includes(variant)) {
    return undefined;
  }
  // "default" leaves the explicit selector alone. A second, different effort would conflict.
  return { ...base, slug: model, supportedReasoningEfforts: ["default", variant] };
}
