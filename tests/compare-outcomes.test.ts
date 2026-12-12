import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

function compare(tasks: unknown[]) {
  return spawnSync(process.execPath, ["scripts/compare-outcomes.mjs", "-"], {
    shell: false,
    encoding: "utf8",
    input: JSON.stringify(tasks)
  });
}

describe("offline outcome comparison", () => {
  it("counts original tasks, including no delegation, failures and rework, and pairs timing by task", () => {
    const result = compare([
      {
        taskId: "one",
        direct: { accepted: true, elapsedMs: 100, totalTokens: 50 },
        native: { accepted: true, triggered: true, reworked: true, elapsedMs: 160, totalTokens: 90 },
        submux: { accepted: true, triggered: false, elapsedMs: 110, totalTokens: 70, chargedUsd: 1 }
      },
      {
        taskId: "two",
        direct: { accepted: true, elapsedMs: 200, totalTokens: 140 },
        native: { accepted: false, triggered: true, reworked: true, elapsedMs: 250, totalTokens: 120 },
        submux: { accepted: true, triggered: true, elapsedMs: 140, totalTokens: 110, chargedUsd: 0 }
      }
    ]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      tasks: 2,
      pairedAcceptedTasks: 1,
      groups: {
        direct: { acceptanceRate: 1, meanElapsedMs: 150, pairedAcceptedMeanElapsedMs: 100 },
        native: {
          accepted: { yes: 1, no: 1, unknown: 0 },
          acceptanceRate: 0.5,
          reworked: { yes: 2, no: 0, unknown: 0 },
          meanElapsedMs: 205,
          pairedAcceptedMeanElapsedMs: 160,
          tokensPerAccepted: 210,
          chargedUsdPerAccepted: null
        },
        submux: {
          triggered: { yes: 1, no: 1, unknown: 0 },
          acceptanceRate: 1,
          pairedAcceptedMeanElapsedMs: 110,
          tokensPerAccepted: 90,
          chargedUsdPerAccepted: 0.5
        }
      }
    });
  });

  it("keeps missing arms, incomplete totals and zero denominators explicit", () => {
    const result = compare([
      {
        taskId: "one",
        direct: { accepted: false, elapsedMs: 0, totalTokens: 0 },
        native: { accepted: true, elapsedMs: 10, totalTokens: 0 },
        submux: { accepted: true, elapsedMs: 10, totalTokens: 50, chargedUsd: 1 }
      },
      {
        taskId: "two",
        direct: { accepted: false, elapsedMs: 10, totalTokens: 40 },
        submux: { accepted: false, elapsedMs: null, totalTokens: null }
      }
    ]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      tasks: 2,
      pairedAcceptedTasks: 0,
      groups: {
        direct: { acceptanceRate: 0, tokensPerAccepted: null, meanElapsedMs: 5 },
        native: { accepted: { yes: 1, no: 0, unknown: 1 }, acceptanceRate: null, meanElapsedMs: null },
        submux: {
          acceptanceRate: 0.5,
          tokensPerAccepted: null,
          chargedUsdPerAccepted: null,
          meanElapsedMs: null,
          pairedAcceptedMeanElapsedMs: null
        }
      }
    });
  });

  it("rejects duplicate task IDs and invalid measurements", () => {
    const duplicate = compare([{ taskId: "same" }, { taskId: "same" }]);
    expect(duplicate.status).toBe(1);
    expect(duplicate.stderr).toContain("Duplicate taskId");
    const invalid = compare([{ taskId: "one", direct: { totalTokens: -1 } }]);
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain("direct.totalTokens");
  });
});
