#!/usr/bin/env node
// Offline peer for a temporary workspace. No user models, credentials or public network.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createInterface } from "node:readline";

const agent = process.env.TRIAL_AGENT;
const args = process.argv.slice(2);
const session = "ses_trial";
const mark = file => fs.appendFileSync(file, "x");
const send = frame => console.log(JSON.stringify(frame));
const lines = callback => createInterface({ input: process.stdin }).on("line", line => callback(JSON.parse(line)));
const initial = "checking first file";
const target = "second file";
function finish(callback) {
  const timer = setInterval(() => {
    if (!fs.existsSync("finish")) return;
    clearInterval(timer);
    callback();
  }, 10);
}
function record(text) {
  assert.equal(text, target);
  mark("sends");
}

if (agent === "pi") {
  assert.equal(args[args.indexOf("--mode") + 1], "rpc");
  lines(({ type, id, message }) => {
    const ack = data => send({ type: "response", command: type, id, success: true, data });
    if (type === "get_state") ack({ sessionId: session });
    if (type === "prompt") {
      mark("starts");
      ack({ disposition: "started" });
      send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: initial } });
    }
    if (type === "steer") {
      record(message);
      ack({ disposition: "queued" });
      send({ type: "agent_end", messages: [] });
      finish(() => {
        send({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: message }] } });
        send({ type: "agent_settled" });
      });
    }
  });
} else if (agent === "agy" || agent === "kimi") {
  assert.equal(args[0], "acp");
  let first, cancelled = false;
  const update = text => send({ method: "session/update", params: {
    sessionId: session, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } }
  } });
  const done = (id, stopReason) => send({ id, result: { stopReason } });
  lines(({ method, params, id }) => {
    if (method === "initialize") send({ id, result: { protocolVersion: 1 } });
    if (method === "session/new") send({ id, result: { sessionId: session, configOptions: [
      { id: "model", currentValue: "trial" }, { id: "thought_level", currentValue: "low" },
      { id: "mode", currentValue: "plan" }
    ] } });
    if (method === "session/cancel") {
      assert.equal(agent, "kimi");
      assert.equal(params.sessionId, session);
      cancelled = true;
      done(first, "cancelled");
    }
    if (method !== "session/prompt") return;
    assert.equal(params.sessionId, session);
    if (!first) {
      first = id;
      mark("starts");
      update(initial);
    } else {
      assert.equal(cancelled, agent === "kimi");
      const text = params.prompt[0].text.split("\n").at(-1);
      record(text);
      if (!cancelled) done(first, "end_turn");
      update(text);
      finish(() => done(id, "end_turn"));
    }
  });
} else if (agent === "opencode") {
  if (args[0] === "--version") console.log("opencode v2.4.1");
  else if (args[0] === "models") console.log("local/trial");
  else if (args[0] === "auth") console.log("local");
  else if (args.includes("--help")) console.log("--auto --model provider/model#variant --server");
  else if (args[0] === "serve") {
    const server = http.createServer(async (req, res) => {
      if (!req.headers.authorization) return res.writeHead(401).end();
      assert.equal(req.url, "/api/session/" + session + "/prompt");
      assert.equal(req.headers.authorization, "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_SERVER_PASSWORD).toString("base64"));
      let body = "";
      for await (const data of req) body += data;
      const { text, delivery, resume } = JSON.parse(body);
      assert.equal(delivery, "steer");
      assert.equal(resume, false);
      record(text);
      res.end(JSON.stringify({ data: { id: "message", sessionID: session, type: "user", delivery } }));
    });
    server.listen(0, "127.0.0.1", () => send({ url: "http://127.0.0.1:" + server.address().port }));
    process.stdin.resume().on("end", () => server.close());
  } else {
    assert(args.includes("--server"));
    mark("starts");
    const step = text => {
      send({ type: "step_start", sessionID: session });
      send({ type: "text", sessionID: session, part: { text } });
    };
    step(initial);
    finish(() => step(target));
  }
} else {
  assert(["qoder", "grok"].includes(agent));
  const resumed = args.includes("--resume");
  const input = args[args.indexOf(agent === "qoder" ? "-p" : "--single") + 1];
  if (resumed) {
    assert.equal(args[args.indexOf("--resume") + 1], session);
    const pid = Number(fs.readFileSync("first-pid"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    record(input.split("\n").at(-1));
  } else fs.writeFileSync("first-pid", String(process.pid));
  mark("starts");
  send({ type: "system", subtype: "init", session_id: session });
  send({ type: "assistant", session_id: session, message: { content: resumed ? target : initial, usage: { input_tokens: 2, output_tokens: 1 } } });
  finish(() => send({ type: "result", session_id: session, result: resumed ? target : "original" }));
}
