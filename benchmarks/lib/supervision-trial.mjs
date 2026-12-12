// Real MCP, loopback daemon, scheduler and CLI adapter. The child below simulates the CLI protocol.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CodexCliAdapter } from "../../dist/adapters/codex-cli.js";
import { AdapterRegistry } from "../../dist/adapters/types.js";
import { createDaemonServer } from "../../dist/daemon/server.js";
import { DaemonClient } from "../../dist/mcp/daemon-client.js";
import { createSubmuxMcpServer } from "../../dist/mcp/server.js";
import { createDefaultConfig, SUBMUX_VERSION } from "../../dist/shared/schema.js";

const peer = `import fs from "node:fs";
import { createInterface } from "node:readline";
const mode = process.argv[2], scenario = process.env.TRIAL;
const send = frame => console.log(JSON.stringify(frame));
const threadId = "thread", turnId = "turn";
const notice = (method, body) => send({ method, params: { threadId, turnId, ...body } });
const message = text => ({ type: "agentMessage", text });
let text = "original";
function start(live) {
  fs.appendFileSync("starts", "x");
  if (live) {
    notice("item/completed", { item: message("checking first file") });
    notice("item/completed", { turnId: "other", item: message("wrong turn") });
    notice("item/started", { item: { type: "commandExecution", command: "private command" } });
  } else {
    send({ type: "item.completed", item: { type: "agent_message", text: "checking first file" } });
  }
  const timer = setInterval(() => {
    if (!fs.existsSync("finish")) return;
    clearInterval(timer);
    if (live) {
      notice("item/completed", { item: message(text) });
      notice("turn/completed", { turn: { id: turnId, status: "completed" } });
    } else send({ type: "item.completed", item: { type: "agent_message", text } });
  }, 10);
}
if (mode === "--version") console.log("codex-cli test");
else if (mode === "exec") { process.stdin.resume(); process.stdin.on("end", () => start(false)); }
else if (mode === "app-server") {
  createInterface({ input: process.stdin }).on("line", line => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") send({ id, result: {} });
    if (method === "thread/start") send({ id, result: {
      thread: { id: threadId }, model: params.model, reasoningEffort: params.config.model_reasoning_effort,
      cwd: params.cwd, approvalPolicy: params.approvalPolicy,
      sandbox: { type: scenario === "mismatch" ? "workspaceWrite" : "readOnly" }
    } });
    if (method === "turn/start") {
      send({ id, result: { turn: { id: turnId } } });
      start(true);
    }
    if (method === "turn/steer") {
      fs.appendFileSync("sends", "x");
      if (params.threadId !== threadId || params.expectedTurnId !== turnId) process.exit(2);
      if (scenario === "rejected") send({ id, error: { code: -32602, message: "stale turn" } });
      else if (scenario === "wrong_ack") send({ id, result: { turnId: "other" } });
      else if (scenario === "lost") process.exit(1);
      else { text = params.input[0].text; send({ id, result: { turnId } }); }
    }
  });
}`;

async function exercise(root, scenario) {
  const cwd = path.join(root, "work"), dataDir = path.join(root, "data");
  fs.mkdirSync(cwd);
  fs.mkdirSync(dataDir);
  const binaryPath = path.join(root, "peer.mjs");
  fs.writeFileSync(binaryPath, peer, { mode: 0o755 });
  fs.writeFileSync(path.join(root, "models_cache.json"), JSON.stringify({ models: [
    { slug: "gpt-6.2-sol", supported_reasoning_levels: ["low", "medium", "high"] }
  ] }));
  const config = createDefaultConfig();
  config.routing.mode = "rules";
  config.concurrency.maxConcurrent = 1;
  fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(config));
  const adapters = new AdapterRegistry();
  adapters.register(new CodexCliAdapter({ binaryPath, codexHome: root, enableLoginShellFallback: false,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, TRIAL: scenario } }));
  const daemon = createDaemonServer({ dataDir, adapters });
  const client = new Client({ name: "supervision-trial", version: "1" });
  let http, server;
  try {
    const lock = await daemon.start();
    http = new DaemonClient({ dataDir, lock, keepAliveSse: false });
    server = createSubmuxMcpServer({ daemonClient: http });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const call = async (name, args, expectError = false) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(!!result.isError, expectError, result.content[0].text.slice(0, 150));
      return JSON.parse(result.content[0].text);
    };
    const tools = (await client.listTools()).tools;
    const supported = !!tools.find(t => t.name === "submux_run").inputSchema.properties.steerable;
    const live = supported && scenario !== "ordinary";
    const { run } = await call("submux_run", {
      cwd, prompt: "Review files", profile: "research", permission: "read-only",
      async: true, timeoutMs: 20000, ...(live && { steerable: true })
    });
    const wait = waitMs => call("submux_wait", { runIds: [run.runId], waitMs, ...(supported && { watch: true }) });
    let current;
    do {
      current = (await wait(50)).runs[0];
    } while (current.status === "running" && (supported ? !current.progress?.untrustedWorkerText : current.eventCount < 1));
    const seen = current.progress?.untrustedWorkerText === "checking first file";
    assert(!JSON.stringify(current).includes("private command"));
    const steer = { op: "steer", runId: run.runId, requestId: "correction", prompt: "second file" };
    let delivery = "unsupported";
    if (live && scenario !== "mismatch") {
      assert.equal(current.progress?.steering, "ready");
      await call("submux_run", { ...steer, permission: "workspace-write" }, true);
      const receipt = await call("submux_run", steer);
      delivery = receipt.delivery;
      if (scenario !== "lost") {
        await call("submux_run", { ...steer, prompt: "different" }, true);
        const duplicate = await call("submux_run", steer);
        assert(duplicate.deduplicated && duplicate.delivery === delivery);
      }
    } else if (supported) {
      await call("submux_run", steer, true);
    }
    fs.writeFileSync(path.join(cwd, "finish"), "");
    const final = (await wait(10000)).runs[0];
    if (supported) await call("submux_run", { ...steer, requestId: "late" }, true);
    const count = name => fs.existsSync(path.join(cwd, name)) ? fs.statSync(path.join(cwd, name)).size : 0;
    return { scenario, starts: count("starts"), sends: count("sends"), seen, delivery,
      followed: final.resultText === steer.prompt, status: final.status };
  } finally {
    await client.close();
    await server?.close();
    http?.close();
    await daemon.stop("manual");
  }
}

export async function supervisionTrial() {
  const cases = [];
  for (const scenario of ["accepted", "rejected", "wrong_ack", "lost", "mismatch", "ordinary"]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "submux-observe-"));
    try {
      cases.push(await exercise(root, scenario));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  return { version: SUBMUX_VERSION, cases };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await supervisionTrial(), null, 2));
}
