import { describe, expect, it } from "vitest";
import { classifyPromptByRules } from "../src/daemon/decision-engine.js";
import { GOLDEN_ROUTING_EVAL_CASES } from "../src/daemon/replay.js";
import type { TaskComplexity, TaskScenario } from "../src/shared/types.js";

type Example = readonly [TaskScenario, TaskComplexity, string];

// Include negative examples with the same keywords as positive examples.
// The requested activity matters more than the file or subsystem it mentions.
const examples: readonly Example[] = [
  ["research", "low", "Where is the retry counter initialized in queue.ts?"],
  ["research", "low", "定位重试函数的定义位置。"],
  ["research", "medium", "Explain how the worker scheduler handles shutdown."],
  ["research", "medium", "读一下这段解析器，解释单元测试失败的原因，不改代码。"],
  ["research", "medium", "Trace the call chain from import to the parser."],
  ["research", "high", "梳理跨模块数据流与并发重试逻辑。"],
  ["research", "high", "Research the interaction of distributed locking and transaction isolation across services."],
  ["research", "low", "列出 parseConfig 的所有调用位置，只读。"],

  ["testing", "low", "Run the existing tests."],
  ["testing", "low", "执行已有单测。"],
  ["testing", "medium", "Write unit tests for term normalization."],
  ["testing", "medium", "补齐金额舍入的回归测试，验证修复。"],
  ["testing", "medium", "Create browser tests for invalid date input."],
  ["testing", "high", "Build a load test suite for concurrent writes and retry limits."],
  ["testing", "high", "为订单取消编写端到端用例，复现锁冲突并验证回归。"],
  ["testing", "extreme", "设计跨服务压力测试，覆盖并发死锁、鉴权绕过及数据一致性约束。"],

  ["review", "low", "只读检查这条提交的错别字。"],
  ["review", "medium", "Review the changes to the unit tests. Do not modify files."],
  ["review", "medium", "请审查本次新增的测试用例，不要运行测试。"],
  ["review", "medium", "Review this timeout patch for missing error paths."],
  ["review", "high", "Audit permission checks and race conditions in request handling."],
  ["review", "high", "深入评审跨模块资源回收和锁顺序。"],
  ["review", "extreme", "Perform a security audit across service boundaries for concurrency races and privilege escalation."],
  ["review", "low", "Review a one-line typo fix in the scheduler help."],

  ["coding", "low", "只把按钮文案改成“返回”。"],
  ["coding", "low", "Fix a typo in security settings."],
  ["coding", "medium", "实现 CSV 日期列解析，并补充单测。"],
  ["coding", "medium", "Implement search and add integration tests."],
  ["coding", "medium", "修复导入按钮，之后执行测试。"],
  ["coding", "high", "Refactor the parser across multiple files to support async cancellation."],
  ["coding", "high", "重构分布式任务的并发写入与回滚流程。"],
  ["coding", "medium", "Add an option to export column names.\n" +
    Array.from({ length: 20 }, (_, i) => `- Example column ${i + 1} with a sample label.`).join("\n")]
];

// Negated actions, incidental test terminology and formatting instructions
// must not promote execution or mask a substantive safety-sensitive change.
const counterexamples: readonly Example[] = [
  ["research", "medium", "Investigate why the integration tests started failing after the update."],
  ["research", "medium", "请只读分析这组回归测试的失败原因，禁止写文件。"],
  ["research", "medium", "Do not run tests. Explain how payment retries work."],
  ["research", "low", "Find all references to the test runner."],
  ["testing", "medium", "Fix the failing unit test."],
  ["testing", "low", "Run tests"],
  ["testing", "medium", "新增边界用例覆盖空输入"],
  ["testing", "medium", "Create smoke tests covering expired links."],
  ["review", "high", "Review the patch for authentication bypass. Output format: bullet list."],
  ["review", "high", "Quick check: audit mutex ordering for deadlocks."],
  ["review", "medium", "只看不改，检查这份回归测试是否遗漏重试条件。"],
  ["review", "extreme", "Audit multi-service distributed transactions for deadlocks and consistency violations."],
  ["coding", "medium", "Implement a command to run tests."],
  ["coding", "medium", "Create a test user in the signup demo."],
  ["coding", "low", "只修正报错提示的拼写，不要跑测试。"],
  ["coding", "high", "Implement a quick fix for a deadlock in the queue."],
  ["coding", "medium", "Add a flag for CI output format."],
  ["coding", "medium", "Add a progress bar and run unit tests."],
  ["coding", "medium", "Implement read-only mode on the account screen."],
  ["testing", "medium", "Write unit tests, but do not run tests."]
];

const golden: Example[] = GOLDEN_ROUTING_EVAL_CASES.map(
  ({ expectedScenario, expectedComplexity, prompt }) => [expectedScenario, expectedComplexity, prompt]
);

describe("local task intent classification", () => {
  for (const [name, cases] of [
    ["independent", examples],
    ["counterexample", counterexamples],
    ["built-in", golden]
  ] as const) {
    for (const [index, [scenario, complexity, prompt]] of cases.entries()) {
      it(`${name} ${index + 1} — ${scenario}/${complexity}`, () => {
        expect(classifyPromptByRules(prompt)).toMatchObject({ scenario, complexity, source: "auto_rules" });
      });
    }
  }

  it.each([
    ["Read the imports. Do not change any files. List each public method.", "research"],
    ["Read modules. Don't edit files. Report missing exports.", "research"],
    ["Explain how to implement a fix, without editing files.", "research"],
    ["Investigate why tests fail. Do not implement fixes.", "research"],
    ["Investigate how to repair the module and make no fixes.", "research"],
    ["Two totals differ. Investigate rounding, implement fixes and add tests.", "coding"],
    ["发票结果有误。定位原因，修复问题并补充测试。", "coding"],
    ["Review the implementation. Do not change files.", "review"],
    ["Implement a client. Do not change files under tests/.", "coding"],
    ["Run the tests. Do not edit the fixtures.", "testing"]
  ])("distinguishes the requested outcome for %s", (prompt, scenario) => {
    expect(classifyPromptByRules(prompt).scenario).toBe(scenario);
  });

  it("distinguishes an overall read-only request from a file-specific exclusion", () => {
    expect(classifyPromptByRules("请只读分析这组单测为何失败。").scenario).toBe("research");
    expect(classifyPromptByRules("Implement pagination. Do not modify tests.").scenario).toBe("coding");
  });

  it("keeps review and research read-only intents despite an execution hint", () => {
    for (const [scenario, , prompt] of [...examples, ...counterexamples, ...golden]) {
      if (scenario === "research" || scenario === "review") {
        expect(classifyPromptByRules(prompt, "workspace-exec").scenario).toBe(scenario);
      }
    }
  });
});
