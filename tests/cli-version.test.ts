import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SUBMUX_VERSION } from "../src/shared/schema.js";

const cliEntry = path.resolve("dist/cli/index.js");

describe("CLI --version / -v flags", () => {
  it.each(["--version", "-v"])("prints version header and exits 0 for %s", (flag) => {
    expect(fs.existsSync(cliEntry)).toBe(true);
    const result = spawnSync(process.execPath, [cliEntry, flag], {
      encoding: "utf8",
      timeout: 5_000
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(`submux v${SUBMUX_VERSION}\n`);
  });
});
