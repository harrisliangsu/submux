import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AdapterRegistry } from "../../dist/adapters/types.js";
import { createDaemonServer } from "../../dist/daemon/server.js";
import { DaemonClient } from "../../dist/mcp/daemon-client.js";
import { createSubmuxMcpServer } from "../../dist/mcp/server.js";
import { createDefaultConfig, SUBMUX_VERSION } from "../../dist/shared/schema.js";

export function delayedRegistry(delayMs) {
  const registry = new AdapterRegistry();
  for (const id of ["codex", "agy"]) {
    let result;
    registry.register({
      id, supportedPermissions: ["workspace-write"],
      async probe() {
        if (result) return result;
        if (id === "agy") await sleep(delayMs);
        return result = { backend:id, available:true, supportedPermissions:["workspace-write"],
          models:[{slug:"gpt-6.2-sol", supportedReasoningEfforts:["medium"]}], probedAt:new Date().toISOString() };
      },
      async run() { throw Error("Unexpected execution"); }
    });
  }
  return registry;
}

// The interval begins before daemon startup, includes the SDK handshake and
// loopback request, and ends on a usable queue. Browser painting is separate.
export async function startupTrial(rounds = 10, delayMs = 300, registry) {
  const samples = [];
  for (let i = 0; i < rounds; i++) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),"submux-launch-"));
    const adapters = registry?.() ?? delayedRegistry(delayMs);
    const daemon = createDaemonServer({ dataDir, adapters });
    const client = new Client({ name:"console-bench", version:"1" });
    let daemonClient, mcp;
    try {
      const cfg = createDefaultConfig();
      cfg.enabled = false;
      fs.writeFileSync(path.join(dataDir,"config.json"),JSON.stringify(cfg));
      const start = performance.now(), elapsed = () => +(performance.now()-start).toFixed(2);
      daemonClient = new DaemonClient({ dataDir, lock:await daemon.start() });
      mcp = createSubmuxMcpServer({daemonClient});
      const [left,right] = InMemoryTransport.createLinkedPair();
      await mcp.connect(right);
      await client.connect(left);
      const readyMs = elapsed();
      async function call(name, args) {
        const res = await client.callTool({name, arguments:args});
        if (res.isError) throw Error(name + " failed");
        return JSON.parse(res.content[0].text);
      }
      const snapshot = await call("app_get_snapshot", { cached:true, panel:"queue" });
      const queueMs = elapsed();
      const queueBytes = Buffer.byteLength(JSON.stringify(snapshot));
      const catalog = await call("app_probe_backends", {force:false});
      const catalogMs = elapsed();
      const complete = await call("app_get_snapshot", { cached:true, panel:"agents" });
      const adaptersSeen = Object.keys(catalog.backends).length;
      if (snapshot.config.enabled || !Array.isArray(snapshot.runs) || !Array.isArray(snapshot.sessions) ||
          !snapshot.concurrency || snapshot.configRevision !== complete.configRevision ||
          adaptersSeen !== adapters.listIds().length || Object.keys(complete.backends ?? {}).length !== adaptersSeen ||
          complete.runs.length) throw Error("Invalid queue, settings or backend inventory");
      samples.push({ readyMs, queueMs, queueBytes, catalogMs, adaptersSeen });
    } finally {
      await client.close();
      await mcp?.close();
      daemonClient?.close();
      await daemon.stop();
      fs.rmSync(dataDir, {recursive:true, force:true});
    }
  }
  const summary = field => {
    const a = samples.map(s => s[field]).sort((a,b) => a-b);
    return { p50:a[Math.ceil(a.length/2)-1], p95:a[Math.ceil(a.length*.95)-1] };
  };
  return { version:SUBMUX_VERSION, simulated:!registry, rounds, delayMs:registry ? undefined : delayMs,
    queueMs:summary("queueMs"), queueBytes:summary("queueBytes"), catalogMs:summary("catalogMs"), samples };
}
