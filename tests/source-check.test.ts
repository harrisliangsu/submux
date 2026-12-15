import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkSource } from "../src/mcp/source-check.js";

let cwd: string;
const check = (resultText: string, workspaceKey = cwd) =>
  checkSource({ cwd, workspaceKey, resultText }, new AbortController().signal);
const put = (name: string, data: string | Buffer) => fs.writeFileSync(path.join(cwd, name), data);

describe("literal line check on untrusted assistance", () => {
  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "source-check-")));
    fs.mkdirSync(path.join(cwd, "src"));
    put("src/ok.ts", "function fn(n) {\r\n  return n > 1;\r\n}\r\n");
  });
  afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

  it("checks only whole trimmed lines, disambiguates duplicates and observes edits", async () => {
    const text = "Inference: one passes.\n- `src/ok.ts:2` | `return n > 1;`\n" +
      "src/ok.ts:1 | function fn\nsrc/ok.ts:12 | return n";
    expect(await check(text)).toEqual({ matched: ["src/ok.ts:2"], mismatched: ["src/ok.ts:1", "src/ok.ts:12"],
      note: expect.stringContaining("Text only") });
    expect(await check("src/ok.ts:2 | return n > 1;\nsrc/ok.ts:2 | return n < 1;")).toBeUndefined();
    put("src/ok.ts", "unrelated private text\nreturn  n > 1;");
    const updated = await check(text);
    expect(updated?.matched).toEqual([]);
    expect(JSON.stringify(updated)).not.toContain("private");
    expect(await check("src/ok.ts:2 | return n > 1;", path.join(cwd, "other"))).toBeUndefined();
  });

  it("accepts one Markdown span or two without relaxing exact source comparisons", async () => {
    const file = "src/ok.ts:2", code = "return n > 1;";
    for (const row of [`${file} | ${code}`, `\`${file} | ${code}\``, `- \`${file}\` | \`${code}\``,
        `  * \`${file} | ${code}\``, `${file} | \`${code}\``]) {
      expect((await check(row))?.matched).toEqual([file]);
    }
    expect((await check("`src/ok.ts:2 | return n >= 1;`"))?.mismatched).toEqual([file]);
    expect((await check("`src/ok.ts:2 | return n > 1`"))?.mismatched).toEqual([file]);
    expect(await check("`src/ok.ts:2 | return n > 1;")).toBeUndefined();
  });

  it("does not guess, read hidden or non-source files or accept traversal", async () => {
    for (const name of [".hidden.ts", "config.env", "CON.ts", ".git/x.ts", "../ok.ts", "/tmp/ok.ts",
      "src/../src/ok.ts", "src\\ok.ts", "src//ok.ts", "src/ok.ts:other.ts"]) {
      if ([".hidden.ts", "config.env"].includes(name)) put(name, "hidden");
      expect(await check(name + ":1 | hidden")).toBeUndefined();
    }
    expect(await check("See src/ok.ts:2\nsrc/ok.ts:1 | abc\nsrc/ok.ts:0 | invalid")).toBeUndefined();
    const resultText = "src/ok.ts:1 | function fn(n) {";
    expect(await checkSource({ resultText, cwd, workspaceKey: cwd }, AbortSignal.abort())).toBeUndefined();
  });

  it("accepts a nested run under the scheduler's workspace key", async () => {
    const resultText = "ok.ts:2 | return n > 1;";
    const root = fs.realpathSync.native(path.join(cwd, "src"));
    const result = await checkSource({ cwd: root, workspaceKey: cwd, resultText }, new AbortController().signal);
    expect(result?.matched).toEqual(["ok.ts:2"]);
  });

  it.runIf(process.platform !== "win32")("skips symbolic links and ancestor links", async () => {
    fs.symlinkSync("src", path.join(cwd, "sub"));
    fs.symlinkSync("src/ok.ts", path.join(cwd, "link.ts"));
    expect(await check("link.ts:2 | return n > 1;\nsub/ok.ts:2 | return n > 1;")).toBeUndefined();
  });

  it("skips hard links", async () => {
    fs.linkSync(path.join(cwd, "src/ok.ts"), path.join(cwd, "other.ts"));
    expect(await check("other.ts:2 | return n > 1;")).toBeUndefined();
  });

  it("bounds the comparison and omits missing, binary and oversized files", async () => {
    put("large.py", "x".repeat(262145));
    put("bin.py", Buffer.from([0, 1]));
    put("invalid.py", Buffer.from([255]));
    expect(await check(["large", "invalid", "bin", "absent"].map(n => n + ".py:1 | ignored").join("\n")))
      .toBeUndefined();
    expect((await check([1,2,3,4,5].map(n => "src/ok.ts:" + n + " | wrong").join("\n")))?.mismatched)
      .toHaveLength(4);
  });
});
