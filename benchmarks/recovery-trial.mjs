// Offline integration experiment. Run against a built checkout with Node 22+.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AdapterRegistry } from "../dist/adapters/types.js";
import { createDaemonServer } from "../dist/daemon/server.js";
import { DaemonClient } from "../dist/mcp/daemon-client.js";
import { createSubmuxMcpServer } from "../dist/mcp/server.js";
import { SUBMUX_VERSION, createDefaultConfig } from "../dist/shared/schema.js";

export async function recoveryTrial() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-recovery-"));
  const adapters = new AdapterRegistry();
  const supportedPermissions = ["read-only", "workspace-write"];
  let executions = 0, processes = 0;
  adapters.register({
    id: "codex", supportedPermissions,
    async probe() {
      return {
        backend: "codex", available: true, supportedPermissions, probedAt: new Date().toISOString(),
        models: [{ slug: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high"] }]
      };
    },
    async run(req, onEvent) {
      executions++;
      onEvent({ type: "phase", message: "preparing" });
      if (req.prompt.includes("before-spawn")) throw new Error("Preparation failed");
      const child = spawn(process.execPath, ["-e", "process.exit(0)"], {
        cwd: dataDir, env: {}, stdio: "ignore", shell: false
      });
      req.registerChildPid(child.pid);
      processes++;
      assert.equal((await once(child, "close"))[0], 0);
      return { resultText: "ok" };
    }
  });

  const cfg = createDefaultConfig();
  cfg.routing.mode = "rules";
  fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(cfg));
  const daemon = createDaemonServer({ dataDir, adapters });
  const client = new Client({ name: "recovery-trial", version: "1" });
  let http, server;
  try {
    const lock = await daemon.start();
    http = new DaemonClient({ dataDir, lock, ensureDaemon: async () => { throw new Error("Daemon exited"); } });
    await http.connect();
    server = createSubmuxMcpServer({ daemonClient: http });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const stats = { version: SUBMUX_VERSION, attempts: 0, visibleErrors: 0, recoveredById: 0,
      knownProcessOutcomes: 0, incorrectProcessOutcomes: 0, repeatedStarts: 0 };
    const { tools } = await client.listTools();
    const supportsBrief = tools.find(t => t.name === "submux_status").inputSchema.properties.brief != null;
    const samples = [
      { prompt: "Find a definition" },
      { prompt: "Review the API", independentReview: true },
      { prompt: "Implement independent edits", explicit: true, independentPaths: true, writePaths: ["foo.ts", "bar.ts"] }
    ];
    const advice = async (task, brief) => {
      const response = await client.callTool({ name: "submux_status", arguments: { cwd: dataDir, task, ...(brief && { brief }) } });
      assert(!response.isError);
      return JSON.parse(response.content[0].text);
    };
    stats.adviceBytes = 0;
    for (const task of samples) {
      const full = await advice(task, false);
      const summary = await advice(task, supportsBrief);
      for (const key of ["enabled", "triggerMode", "permissionCeiling", "recommendation"]) {
        assert.deepEqual(summary[key], full[key]);
      }
      assert(summary.recommendation);
      stats.adviceBytes += Buffer.byteLength(JSON.stringify(summary));
    }
    const wait = http.waitRuns.bind(http);
    for (const compact of [false, true]) {
      for (const failEarly of [false, true]) {
        for (const failAfter of [false, true]) {
          const mode = failEarly ? "before-spawn" : "with-spawn";
          const args = {
            requestId: "trial-" + ++stats.attempts, cwd: dataDir, profile: "coding",
            prompt: mode + (compact ? " x".repeat(270000) : ""), waitMs: 10000
          };
          http.waitRuns = async (...a) => {
            if (failAfter) await wait(...a);
            throw new Error("Observation failed");
          };
          const response = await client.callTool({ name: "submux_run", arguments: args });
          http.waitRuns = wait;
          const receipt = JSON.parse(response.content[0].text);
          if (response.isError && receipt.error) stats.visibleErrors++;
          const retry = await client.callTool({ name: "submux_run", arguments: { ...args, async: true } });
          const original = JSON.parse(retry.content[0].text);
          assert.equal(original.deduplicated, true);
          const reply = await client.callTool({ name: "submux_wait", arguments: {
            runIds: [receipt.run?.runId ?? original.run.runId], waitMs: 10000
          } });
          const result = JSON.parse(reply.content[0].text);
          assert.equal(result.runs[0].status, failEarly ? "failed" : "completed");
          if (result.done && receipt.run?.runId === original.run.runId &&
              receipt.run?.sessionId === original.run.sessionId) stats.recoveredById++;
          const record = (await http.getRunDetail(original.run.runId)).run;
          assert(record.startedAt && record.timing.firstEventMs >= 0);
          const spawnMs = record.timing.processStartMs;
          if (spawnMs !== undefined) {
            stats.knownProcessOutcomes++;
            if (failEarly ? spawnMs !== null : !Number.isInteger(spawnMs)) stats.incorrectProcessOutcomes++;
          }
        }
      }
    }
    stats.repeatedStarts = executions - stats.attempts;
    return { ...stats, executions, processes };
  } finally {
    await client.close();
    await server?.close();
    http?.close();
    await daemon.stop("manual");
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await recoveryTrial()));
}
