// Compare the previous force-all action with the console's incremental action.
// Use an isolated daemon. Only --live calls installed CLIs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDefaultAdapterRegistry } from "../../dist/adapters/registry.js";
import { AdapterRegistry } from "../../dist/adapters/types.js";
import { createDaemonServer } from "../../dist/daemon/server.js";
import { DaemonClient } from "../../dist/mcp/daemon-client.js";
import { createSubmuxMcpServer } from "../../dist/mcp/server.js";
import { createDefaultConfig, SUBMUX_VERSION } from "../../dist/shared/schema.js";

function scripted() {
  const registry = new AdapterRegistry();
  for (const [id, delay] of [["codex",5],["pi",20],["agy",300]]) {
    let first = true, cached;
    registry.register({ id, supportedPermissions:["workspace-write"],
      async probe({ force } = {}) {
        if (cached && !force) return cached;
        await sleep(delay);
        const error = id === "pi" && first;
        first = false;
        return cached = { backend:id, available:!error, probedAt:new Date().toISOString(),
          status:error ? "error" : "ready", supportedPermissions:["workspace-write"],
          models:error ? [] : [{ slug:"sample", supportedReasoningEfforts:["default"] }] };
      },
      async run() { throw Error("Unexpected run"); }
    });
  }
  return registry;
}

async function exercise(live, incremental) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),"submux-refresh-"));
  const adapters = live ? createDefaultAdapterRegistry() : scripted();
  const touched = [];
  for (const id of adapters.listIds()) {
    const adapter = adapters.get(id);
    const probe = adapter.probe.bind(adapter);
    adapter.probe = opts => { touched.push(id); return probe(opts); };
  }
  const cfg = createDefaultConfig();
  cfg.enabled = false;
  fs.writeFileSync(path.join(dataDir,"config.json"),JSON.stringify(cfg));
  const daemon = createDaemonServer({ dataDir, adapters });
  const client = new Client({name:"refresh-trial",version:"1"});
  let http, server;
  try {
    const mark = () => performance.now();
    const elapsed = start => Math.round((mark()-start)*100)/100;
    const start = mark();
    http = new DaemonClient({dataDir,lock:await daemon.start()});
    server = createSubmuxMcpServer({daemonClient:http});
    const [a,b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    async function call(name, args) {
      const res = await client.callTool({ name, arguments:args },undefined,{timeout:120000});
      if (res.isError) throw Error(name+" failed");
      return JSON.parse(res.content[0].text);
    }
    const states = results => Object.fromEntries(Object.entries(results).map(([id,r]) =>
      [id,{available:r.available,models:r.models.length,status:r.status}]));
    const cold = await call("app_probe_backends",{force:false});
    const coldMs = elapsed(start);
    touched.length = 0;
    const refresh = mark();
    const response = await call("app_probe_backends",incremental ? {incremental:true} : {force:true});
    const returnedMs = elapsed(refresh);
    const first = states(response.backends);
    let after = first;
    if (incremental) {
      do {
        const snapshot = await call("app_get_snapshot",{cached:true});
        after = states(snapshot.backends);
        if (!snapshot.catalogPending?.length) break;
        if (elapsed(refresh)>120000) throw Error("Discovery did not settle");
        await sleep(20);
      } while (true);
    }
    return { coldMs, returnedMs, settledMs:elapsed(refresh), probes:[...touched], cold:states(cold.backends), first, after };
  } finally {
    await client.close();
    await server?.close();
    http?.close();
    await daemon.stop();
    fs.rmSync(dataDir,{recursive:true,force:true});
  }
}

export async function refreshTrial(live = false, actions = [false,true], rounds = 5) {
  const arms = [];
  for (const incremental of actions) {
    const samples = [];
    for (let i=0; i<rounds; i++) samples.push(await exercise(live, incremental));
    const median = key => samples.map(s => s[key]).sort((a,b)=>a-b)[Math.ceil(samples.length/2)-1];
    arms.push({ incremental, rounds, coldMs:median("coldMs"), returnedMs:median("returnedMs"),
      settledMs:median("settledMs"), probes:samples.reduce((n,s)=>n+s.probes.length,0), samples });
  }
  return {version:SUBMUX_VERSION, simulated:!live, arms};
}
