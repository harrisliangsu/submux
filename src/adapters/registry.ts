import {
  ClaudeCliAdapter,
  GeminiCliAdapter,
  QoderCliAdapter,
  QwenCliAdapter
} from "./claude-family.js";
import { CodexCliAdapter } from "./codex-cli.js";
import { KimiCliAdapter } from "./kimi-cli.js";
import { OpenCodeCliAdapter } from "./opencode-cli.js";
import { OmpCliAdapter, PiCliAdapter } from "./pi-family.js";
import { AdapterRegistry } from "./types.js";

/**
 * Registers all supported Agent CLI execution adapters in canonical display order.
 * Every adapter probes binary health AND provider authentication before reporting `available: true`.
 */
export function createDefaultAdapterRegistry(): AdapterRegistry {
  const registry = new AdapterRegistry();
  registry.register(new CodexCliAdapter());
  registry.register(new ClaudeCliAdapter());
  registry.register(new PiCliAdapter());
  registry.register(new OmpCliAdapter());
  registry.register(new OpenCodeCliAdapter());
  registry.register(new GeminiCliAdapter());
  registry.register(new KimiCliAdapter());
  registry.register(new QwenCliAdapter());
  registry.register(new QoderCliAdapter());
  return registry;
}
