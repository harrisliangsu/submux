// POSIX source benchmark. Real discovery code, local scripted CLIs, no accounts.
// Run this file from both built checkouts to compare identical inputs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const load = name => import(pathToFileURL(path.resolve("dist/adapters", name + ".js")));
const { KimiCliAdapter } = await load("kimi-cli");
const { QoderCliAdapter } = await load("qoder-cli");
const { PiCliAdapter } = await load("pi-family");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-catalog-"));
const fixtures = [
  [KimiCliAdapter, "kimi", JSON.stringify({ providers: { "managed:kimi-code": {} },
    models: { "kimi-code/k3.1-pro": { model: "k3.1-pro" } } })],
  [PiCliAdapter, "pi", "provider model context max-out thinking images\nopenai-codex gpt-6.2-sol 272K 128K yes yes"],
  [QoderCliAdapter, "qoder", "MODEL\nQwen4-Max"]
];
try {
  const adapters = fixtures.map(([Adapter, name, listing]) => {
    const binaryPath = path.join(dir, name);
    fs.writeFileSync(binaryPath, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "auth" && args[1] === "check") {
  console.log(JSON.stringify({status:"ready", provider:args[args.indexOf("--provider")+1]}));
} else {
  setTimeout(() => {
    if (args[0] === "--version") console.log("1.9.0");
    else if (args[0] === "--list-models" || args.join(" ") === "provider list --json") console.log(${JSON.stringify(listing)});
    else process.exitCode = 1;
  }, 280);
}
`, { mode: 0o700 });
    return new Adapter({ binaryPath, enableLoginShellFallback:false });
  });
  const start = performance.now();
  const results = await Promise.all(adapters.map(async adapter => {
    const result = await adapter.probe({ force:true });
    const ms = Math.round(performance.now() - start);
    assert.ok(result.available && result.status === "ready" && result.models.length === 1, adapter.id);
    return { id:adapter.id, ms, models:result.models.map(m => m.slug), permissions:result.supportedPermissions };
  }));
  console.log(JSON.stringify({ fullMs:Math.max(...results.map(r => r.ms)), results }));
} finally {
  fs.rmSync(dir, { recursive:true, force:true });
}
