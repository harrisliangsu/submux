import { createDefaultAdapterRegistry } from "../../dist/adapters/registry.js";
import { SUBMUX_VERSION } from "../../dist/shared/schema.js";
import { delayedRegistry } from "./startup-trial.mjs";

// Match the console's full and single-agent refresh paths. A new registry
// excludes in-process TTL hits. Report errors, never provider or account data.
export async function catalogTrial(live = false, rounds = 5) {
  const samples = [];
  for (let i = 0; i < rounds; i++) {
    const registry = live ? createDefaultAdapterRegistry() : delayedRegistry(300);
    const start = performance.now();
    const elapsed = () => Math.round((performance.now() - start) * 100) / 100;
    const agents = await Promise.all(registry.listIds().map(async id => {
      const result = await registry.probe(id, { force:true });
      return { id, ms:elapsed(), models:result.models.length, available:result.available,
        status:result.status ?? (result.available ? "ready" : "error") };
    }));
    const fullMs = elapsed();
    const times = agents.map(r => r.ms).sort((a,b) => a-b);
    const before = performance.now();
    const one = await registry.probe("codex", { force:true });
    const codexMs = Math.round((performance.now()-before) * 100) / 100;
    const warm = performance.now();
    await registry.probeAll({ force:false });
    samples.push({ firstMs:times[0], majorityMs:times[Math.floor(times.length/2)], fullMs,
      codexMs, codexAvailable:one.available, rereadMs:Math.round((performance.now()-warm)*100)/100, agents });
  }
  const summary = Object.fromEntries(["firstMs","majorityMs","fullMs","codexMs","rereadMs"].map(key => {
    const values = samples.map(row => row[key]).sort((a,b) => a-b);
    return [key,{ p50:values[Math.ceil(rounds*.50)-1], p95:values[Math.ceil(rounds*.95)-1] }];
  }));
  return { version:SUBMUX_VERSION, simulated:!live, rounds, summary, samples };
}
