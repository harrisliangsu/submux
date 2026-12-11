import { AgyCliAdapter } from "./agy-cli.js";
import { CodexCliAdapter } from "./codex-cli.js";
import { GrokCliAdapter } from "./grok-cli.js";
import { KimiCliAdapter } from "./kimi-cli.js";
import { OpenCodeCliAdapter } from "./opencode-cli.js";
import { PiCliAdapter } from "./pi-family.js";
import { QoderCliAdapter } from "./qoder-cli.js";
import { AdapterRegistry } from "./types.js";

/**
 * Registers all supported Phase 1 Agent CLI execution adapters in canonical display order.
 * Every adapter probes binary health AND provider authentication before reporting `available: true`.
 */
export function createDefaultAdapterRegistry(): AdapterRegistry {
  const registry = new AdapterRegistry();
  registry.register(new AgyCliAdapter());
  registry.register(new CodexCliAdapter());
  registry.register(new KimiCliAdapter());
  registry.register(new GrokCliAdapter());
  registry.register(new OpenCodeCliAdapter());
  registry.register(new PiCliAdapter());
  registry.register(new QoderCliAdapter());
  return registry;
}
