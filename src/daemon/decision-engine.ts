import { spawn } from "node:child_process";
import { fetchTextWithProxy } from "../shared/http-fetch.js";
import { TaskComplexitySchema, TaskScenarioSchema } from "../shared/schema.js";
import type {
  DecisionProviderConfig,
  PermissionLevel,
  RoutingDecisionSource,
  TaskComplexity,
  TaskScenario
} from "../shared/types.js";

export interface TaskClassificationResult {
  scenario: TaskScenario;
  complexity: TaskComplexity;
  confidence: number;
  source: Extract<RoutingDecisionSource, "auto_rules" | "auto_decision" | "fallback">;
  signals: string[];
  reason: string;
  decisionMs: number;
  fallbackReason?: string;
}

interface SignalRule {
  tag: string;
  pattern: RegExp;
  weight: number;
}

const SCENARIO_RULES: Record<TaskScenario, SignalRule[]> = {
  review: [
    {
      tag: "code_review",
      pattern:
        /(代码审查|审查|评审|code\s*review|pr\s*review|diff\s*review|second\s*opinion|第二意见|review\s*(一下|下|这|本次|当前)|\breview\b.*\bdiff\b|\bdiff\b.*\breview\b)/i,
      weight: 4
    },
    {
      tag: "audit",
      pattern:
        /(审计|漏洞|安全检查|隐患|边界缺陷|bug\s*hunt|security\s*audit|audit\b|inspect\s+diff)/i,
      weight: 3.5
    },
    {
      tag: "architecture_review",
      pattern: /(架构评审|风险评估|并发隐患|review\s+(this|the|my|our))/i,
      weight: 3
    },
    {
      tag: "readonly_check",
      pattern: /(只读审查|只读检查|只看不改|read-only\s+review|do\s+not\s+modify)/i,
      weight: 2
    }
  ],
  research: [
    {
      tag: "explore",
      pattern: /(探索|调研|梳理|盘点|分析一下|了解一下|explore|research|survey|investigate)/i,
      weight: 3.5
    },
    {
      tag: "trace",
      pattern:
        /(调用链|在哪定义|哪里调用|入口在哪|追踪|源码逻辑|定义位置|调用位置|call\s*chain|where\s+is|find\s+all|grep|trace\s+how)/i,
      weight: 3.5
    },
    {
      tag: "log_analysis",
      pattern:
        /(日志分析|排查日志|解释一下|解释.{0,24}原因|explain\s+(?:how|why)|summarize\s+the\s+codebase|read\s+and\s+summarize)/i,
      weight: 3
    },
    {
      tag: "lookup",
      pattern: /(查一下|看看.*怎么实现|列出所有|list\s+all\s+endpoints|how\s+does\s+.*work)/i,
      weight: 2.5
    }
  ],
  testing: [
    {
      tag: "unit_test",
      pattern:
        /(单测|单元测试|集成测试|测试覆盖|测试用例|测试套件|回归测试|压力测试|端到端用例|压测|\b(?:unit|integration|stress|smoke|load|browser|regression|end-to-end)\s*tests?\b|\btest\s+(?:suite|cases?)\b|vitest|\bjest\b|pytest|mocha)/i,
      weight: 4
    },
    {
      tag: "run_tests",
      pattern: /((?:跑|运行|执行)(?:已有|现有)?(?:测试|单测)|验证修复|\b(?:run|execute)\s+(?:the\s+)?(?:existing\s+)?tests?\b|npm\s+test|verify\s+(?:the\s+)?fix)/i,
      weight: 3.5
    },
    {
      tag: "repro_debug",
      pattern: /(复现|排错|修.*失败|failing\s+test|\brepro(?:duc(?:e|ing|tion))?\b|flaky\s+test)/i,
      weight: 3
    }
  ],
  coding: [
    {
      tag: "implement",
      pattern:
        /(实现|新增|开发|编写|补齐|接入|改造|\b(?:implement|build|create)\b|add\s+a?\s*(new\s+)?feature|write\s+a?\s*module)/i,
      weight: 3.5
    },
    {
      tag: "refactor",
      pattern: /(重构|拆分|迁移|优化架构|refactor|migrate|rewrite|extract\s+module)/i,
      weight: 3.5
    },
    {
      tag: "fix_bug",
      pattern:
        /(修复|修一下|改一下|调整|更新文案|fix\s+(the|a|this)?\s*(bug|typo|issue|crash|leak)|\bpatch\b|rename\b)/i,
      weight: 3
    }
  ]
};

const COMPLEXITY_BOOST_RULES: SignalRule[] = [
  {
    tag: "concurrency_race",
    pattern: /(并发|竞态|死锁|原子性|锁冲突|锁顺序|race\s*condition|\bconcurren(?:t|cy)\b|deadlock|mutex|atomic|thread-?safe)/i,
    weight: 2.2
  },
  {
    tag: "security_crypto",
    pattern:
      /(安全|鉴权|权限绕过|注入|加密|csrf|xss|ssrf|auth(entication|orization)?\s*bypass|vulnerability|privilege\s+escalation|permission\s+checks?|\bsecurity\b)/i,
    weight: 2.0
  },
  {
    tag: "architecture_cross_file",
    pattern:
      /(跨(?:文件|模块|服务)|全仓|端到端|状态机|重构整个|架构|分布式|cross[- ]?(?:file|module|service)|end-to-end|architecture|state\s*machine|multi[- ]?(?:module|file|service)|multiple\s+files|distributed|across\s+(?:services|service\s+boundaries))/i,
    weight: 1.8
  },
  {
    tag: "consistency",
    pattern: /(线性一致性|强一致性|分布式事务|共识协议|linearizability|distributed transactions?|consensus protocol)/i,
    weight: 2
  },
  {
    tag: "deep_thorough",
    pattern: /(深度|深入|彻底|全面|严格|极端边界|复杂|极难|\b(?:thorough|deep|comprehensive|invariants?)\b|edge\s*cases?)/i,
    weight: 1.4
  }
];

const COMPLEXITY_REDUCE_RULES: SignalRule[] = [
  {
    tag: "trivial_edit",
    pattern:
      /(拼写|错别字|改个文案|文案改成|改个名|顺手|简单|一行|小改|typo|one-?line|quick\s+fix|minor|trivial|rename\s+variable|^(?:re)?format\b)/i,
    weight: 2.0
  },
  {
    tag: "existing_tests",
    pattern: /^(?:(?:执行|跑|运行)(?:已有|现有)?(?:单测|单元测试|测试)|(?:run|execute)\s+(?:the\s+)?(?:existing\s+)?(?:unit\s+)?tests?|npm\s+test)\s*[。.!！]?$/i,
    weight: 1.6
  },
  {
    tag: "quick_lookup",
    pattern:
      /(快速|查一下|看一眼|哪里定义|定义位置|调用位置|quick\s+check|where\s+is|locate\s+(the|where)|find\s+(file|where|all references|(?:the\s+)?entry\s*point)|list\s+files|^(?:inspect|read|look up)\b.{1,100}\b(?:report|return|list)\b.{0,40}\b(?:file path|defaults?|values?|constants?)\b)/i,
    weight: 1.6
  }
];

// A test can be the requested deliverable, the subject of a read-only review,
// or a follow-up check on an implementation. Distinguish these before using
// whole-prompt keyword scores, which treat all three mentions equally.
function primaryActivity(text: string): TaskScenario | undefined {
  const lead = text
    .replace(/^(?:(?:please|(?:can|could) you)\s+|(?:请|帮我|帮忙|麻烦)\s*)+/i, "")
    .split(/[，。；！？,;\n]|[.!?](?=\s|$)|\b(?:and|then)\b|\bto\s+(?=run|execute|write)|(?:并且?|之后|然后|再|后)(?=补|跑|执|运|验|添|编|修|加)/i, 1)[0]!
    .trim();
  if (/^(?:(?:代码)?(?:审查|评审|审计)|只读检查|只看不改|(?:(?:code |pr )?review|audit)\b)/i.test(lead)) return "review";
  if (/^(?:(?:write|produce|give|provide)\s+(?:(?:a|an|the|read[- ]only|code|security|brief|detailed)\s+)*(?:review|audit)\b|(?:写|给|提供)(?:一份|个)?(?:只读)?(?:代码)?(?:审查|审计|评审))/i.test(lead)) return "review";
  if (
    /^(?:只读|read[- ]only)/i.test(lead) ||
    /不改代码|禁止写文件|不要(?:修改|改动|编辑)(?:任何)?(?:代码|文件)|\bdo not modify(?:[.!;,]|$)/i.test(text) ||
    /\b(?:do not|don't|never) (?:edit|change|modify) (?:any )?(?:files?|code|anything)\s*(?:[.!?,;]|$)/i.test(text)
  ) {
    return /审查|审计|评审|\b(?:review|audit)\b/i.test(text) ? "review" : "research";
  }
  // A problem statement can precede the instructions. Match a requested fix
  // at a clause boundary, not a mention such as "explain how to fix ...".
  const repair = /(?:^|[.,;!?\n]|\b(?:and|then)\b)\s*(?:please\s+)?(?:implement|apply|make)\s+(?:(?:the|a|an|clean|minimal|necessary|appropriate)\s+){0,3}(?:fix(?:es)?|patch(?:es)?)\b/i;
  if (repair.test(text) || /(?:^|[，。；\n])\s*(?:请)?修复(?:这些|此|该)?(?:问题|故障|缺陷)/.test(text)) {
    return "coding";
  }
  if (/^(?:解释|梳理|调研|分析|读一下|列出|查一下|查找|定位|(?:find|inspect|look up|explain|trace|research|investigate|analy[sz]e|locate|where is)\b)/i.test(lead)) {
    const edits = /(?:并且?|然后|再|后)(?:修|改|实)|\b(?:and|then)\s+(?:fix|change|modify|implement|update|patch)\b/i.test(text);
    return edits ? "coding" : "research";
  }
  const testObject = /\btests\b|\btest\b(?=\s*(?:$|[.!?]|for\b|to\b|that\b|suite\b|cases?\b))/i;
  if (
    (/^(?:write|add|create|build|design|implement|extend|run|execute|fix)\b/i.test(lead) && testObject.test(lead)) ||
    /(?:编写|写|设计|添加|新增|补齐|补充|运行|执行|跑|修复).{0,24}(?:单测|测试|用例|压测)/.test(lead)
  ) return "testing";
  if (/^(?:实现|修复|新增|重构|(?:add|implement|refactor|fix|build|create|write)\b)/i.test(lead)) return "coding";
}

export function classifyPromptByRules(
  prompt: string,
  requestedPermission?: PermissionLevel
): TaskClassificationResult {
  const startMs = Date.now();
  const text = prompt.trim();
  const signals: string[] = [];
  // A prohibition on running tests is not a request to run them.
  const activity = text.replace(
    /(?:不要|无需|别)(?:运行|执行|跑)(?:测试|单测)|(?:do not|don't|never)\s+(?:run|execute)\s+(?:the\s+)?tests?\b/gi,
    ""
  ).replace(/^[\s，。；,;.!]+/, "");

  const scenarioScores: Record<TaskScenario, number> = {
    coding: 0.5,
    review: 0,
    research: 0,
    testing: 0
  };

  for (const scenario of ["review", "research", "testing", "coding"] as const) {
    for (const rule of SCENARIO_RULES[scenario]) {
      if (rule.pattern.test(activity)) {
        scenarioScores[scenario] += rule.weight;
        signals.push(`${scenario}:${rule.tag}`);
      }
    }
  }

  if (requestedPermission === "read-only") {
    scenarioScores.review += 0.6;
    scenarioScores.research += 0.8;
  } else if (requestedPermission === "workspace-exec") {
    scenarioScores.testing += 0.8;
  }

  const rankedScenarios = (Object.entries(scenarioScores) as Array<[TaskScenario, number]>).sort(
    (a, b) => b[1] - a[1]
  );
  const [scoredScenario, topScore] = rankedScenarios[0]!;
  const topScenario = primaryActivity(activity) ?? scoredScenario;
  const secondScore = rankedScenarios[1]?.[1] ?? 0;
  if (topScenario !== scoredScenario) signals.unshift(`${topScenario}:primary_action`);

  const depth = COMPLEXITY_BOOST_RULES.filter((rule) => rule.pattern.test(text));
  const constraints = depth.filter((rule) => rule.tag !== "deep_thorough").length;
  // Preserve substantive complexity when "quick" expresses a time preference.
  // A narrowly scoped correction or lookup can still name a hard topic.
  const narrowEdit = /^(?:(?:fix|correct)\s+(?:a\s+|the\s+)?typo\b|只?修(?:正|改).{0,12}(?:拼写|错别字))/i.test(text)
    && !/\band\b|并且|然后|[;；]/i.test(text);
  const lookup = topScenario === "research" && /where\s+is|定位|定义位置|调用位置/i.test(text);
  const scoped = (narrowEdit || lookup) && constraints <= 1;
  let complexityNumeric = 1.2;
  if (depth.length && !scoped) {
    for (const rule of depth) {
      complexityNumeric += rule.weight;
      signals.push(`complex:${rule.tag}`);
    }
  } else {
    for (const rule of COMPLEXITY_REDUCE_RULES) {
      if (rule.pattern.test(text)) {
        complexityNumeric -= rule.weight;
        signals.push(`simple:${rule.tag}`);
      }
    }
  }

  if (text.length > 600) {
    complexityNumeric += 0.9;
    signals.push("complex:long_prompt");
  } else if (text.length > 260) {
    complexityNumeric += 0.4;
  } else if (text.length < 48 && !signals.some((s) => s.startsWith("complex:"))) {
    complexityNumeric -= 0.4;
  }

  const bulletCount = (text.match(/(^|\n)\s*([-*]|\d+\.)\s+/g) ?? []).length;
  if (bulletCount >= 3) {
    complexityNumeric += 0.7;
    signals.push("complex:multi_step");
  }

  let complexity: TaskComplexity;
  if (complexityNumeric < 0.7) {
    complexity = "low";
  } else if (complexityNumeric < 2.2) {
    complexity = "medium";
  } else if (complexityNumeric < 3.8) {
    complexity = "high";
  } else {
    complexity = "extreme";
  }

  // Scope and emphasis often describe the same task. Require independent
  // constraints for the top tier. Formatting alone cannot establish depth.
  if (complexity === "extreme" && constraints < 3) complexity = "high";
  if (complexity === "high" && depth.length === 0) complexity = "medium";

  // Conflicting evidence should not make an override look more certain.
  const margin = topScenario === scoredScenario ? Math.max(0, topScore - secondScore) : 0;
  const confidence = Number(
    Math.min(
      0.96,
      Math.max(0.52, 0.55 + margin * 0.09 + Math.min(signals.length, 4) * 0.03)
    ).toFixed(2)
  );

  const signalSummary = signals.length > 0 ? signals.slice(0, 4).join(", ") : "default_coding";

  return {
    scenario: topScenario,
    complexity,
    confidence,
    source: "auto_rules",
    signals,
    reason: `Rules classified as ${topScenario}/${complexity} (${signalSummary})`,
    decisionMs: Math.max(0, Date.now() - startMs)
  };
}

const SCORE_INDEX_TO_COMPLEXITY: readonly TaskComplexity[] = [
  "low",
  "medium",
  "high",
  "extreme"
];

/**
 * Builds a standard System One bundled typed-question payload
 * (`state` + `questions` with `choice`, `score`, and `noul` primitives).
 */
export function buildSystemOneDecisionPayload(
  prompt: string,
  requestedPermission?: PermissionLevel
): Record<string, unknown> {
  return {
    state: {
      task_prompt: prompt.slice(0, 4000),
      requested_permission: requestedPermission ?? "omitted"
    },
    questions: {
      scenario: {
        type: "choice",
        instructions:
          "Which primary software engineering activity is requested in `task_prompt`?",
        criteria: {
          coding:
            "Implementing new code, editing source files, refactoring modules, or fixing bugs.",
          review:
            "Reviewing code or PR diffs, auditing security/concurrency/edge-case risks, or giving a second opinion without modifying files.",
          research:
            "Exploring a codebase, tracing call chains, inspecting logs, or answering architecture questions read-only.",
          testing:
            "Writing or executing unit/integration tests, reproducing failures, or validating fixes."
        }
      },
      complexity: {
        type: "score",
        instructions:
          "Rate the reasoning depth and engineering complexity required by `task_prompt`.",
        criteria: [
          "Trivial one-line edit, typo/copy fix, or quick single-location lookup.",
          "Scoped single-module task with clear requirements and standard logic.",
          "Multi-file change, nuanced debugging, or thorough PR/edge-case review.",
          "Cross-module architecture, concurrency/deadlock/security audit, or complex state-machine design."
        ]
      },
      is_clear_task: {
        type: "noul",
        instructions:
          "Does `task_prompt` clearly describe a concrete software engineering task?",
        criteria: {
          true: "The prompt asks for a concrete coding, review, research, or testing action.",
          false: "The prompt is empty, ambiguous, or unrelated to software engineering."
        }
      }
    }
  };
}

function parseDecisionPayload(raw: unknown): {
  scenario: TaskScenario;
  complexity: TaskComplexity;
  confidence: number;
  reason?: string;
} {
  if (!raw || typeof raw !== "object") {
    throw new Error("Decision response is not a JSON object.");
  }
  const obj = raw as Record<string, unknown>;

  // Format 1: Standard System One response `{ model?, answers: { scenario, complexity, is_clear_task? } }`.
  const answers =
    obj.answers && typeof obj.answers === "object"
      ? (obj.answers as Record<string, unknown>)
      : undefined;
  if (answers && answers.scenario && answers.complexity) {
    const clearObj =
      answers.is_clear_task && typeof answers.is_clear_task === "object"
        ? (answers.is_clear_task as Record<string, unknown>)
        : undefined;
    if (clearObj && typeof clearObj.noul === "number" && clearObj.noul < 0.35) {
      throw new Error(
        `System One clarity noul too low (${clearObj.noul.toFixed(2)}); deferring to rules.`
      );
    }

    const scObj = answers.scenario as Record<string, unknown>;
    const cxObj = answers.complexity as Record<string, unknown>;

    const scenario = TaskScenarioSchema.parse(scObj.choice ?? scObj.value);
    let complexity: TaskComplexity;
    if (typeof cxObj.score === "number" && Number.isFinite(cxObj.score)) {
      const idx = Math.max(0, Math.min(3, Math.round(cxObj.score)));
      complexity = SCORE_INDEX_TO_COMPLEXITY[idx]!;
    } else {
      complexity = TaskComplexitySchema.parse(cxObj.choice ?? cxObj.complexity);
    }

    const scConf = typeof scObj.confidence === "number" ? scObj.confidence : 0.85;
    const cxConf = typeof cxObj.confidence === "number" ? cxObj.confidence : 0.85;
    const confidence = Number(Math.max(0, Math.min(1, (scConf + cxConf) / 2)).toFixed(2));
    const modelTag = typeof obj.model === "string" ? ` (${obj.model})` : "";
    return {
      scenario,
      complexity,
      confidence,
      reason: `System One${modelTag}: scenario=${scenario} (conf=${scConf.toFixed(2)}), complexity=${complexity} (conf=${cxConf.toFixed(2)})`
    };
  }

  // Format 2: Generic JSON `{ scenario, complexity }` or nested `{ result: { choice: "review:high" } }`.
  const nested =
    obj.result && typeof obj.result === "object"
      ? (obj.result as Record<string, unknown>)
      : obj.data && typeof obj.data === "object"
        ? (obj.data as Record<string, unknown>)
        : obj;

  let scenarioRaw = nested.scenario ?? obj.scenario;
  let complexityRaw = nested.complexity ?? obj.complexity;

  const choiceStr =
    typeof nested.choice === "string"
      ? nested.choice
      : typeof nested.selected === "string"
        ? nested.selected
        : typeof obj.choice === "string"
          ? obj.choice
          : undefined;

  if ((!scenarioRaw || !complexityRaw) && choiceStr && choiceStr.includes(":")) {
    const [sPart, cPart] = choiceStr.split(":");
    scenarioRaw = scenarioRaw ?? sPart?.trim();
    complexityRaw = complexityRaw ?? cPart?.trim();
  }

  const scenario = TaskScenarioSchema.parse(scenarioRaw);
  const complexity = TaskComplexitySchema.parse(complexityRaw);
  const confRaw =
    typeof nested.confidence === "number"
      ? nested.confidence
      : typeof nested.probability === "number"
        ? nested.probability
        : typeof obj.confidence === "number"
          ? obj.confidence
          : 0.85;
  const confidence = Number(Math.max(0, Math.min(1, confRaw)).toFixed(2));
  const reason =
    typeof nested.reason === "string"
      ? nested.reason
      : typeof obj.reason === "string"
        ? obj.reason
        : undefined;

  return { scenario, complexity, confidence, ...(reason ? { reason } : {}) };
}

export async function callHttpDecisionProvider(
  provider: DecisionProviderConfig,
  prompt: string,
  opts: {
    requestedPermission?: PermissionLevel;
    env?: NodeJS.ProcessEnv;
    fetchFn?: typeof fetch;
  } = {}
): Promise<TaskClassificationResult> {
  const startMs = Date.now();
  if (!provider.endpointUrl) {
    throw new Error("HTTP decision provider requires endpointUrl.");
  }
  const env = opts.env ?? process.env;
  const token = provider.tokenEnvVar ? env[provider.tokenEnvVar]?.trim() : undefined;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json"
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const body =
    provider.httpFormat === "systemone"
      ? buildSystemOneDecisionPayload(prompt, opts.requestedPermission)
      : {
          prompt: prompt.slice(0, 4000),
          scenarios: ["coding", "review", "research", "testing"],
          complexities: ["low", "medium", "high", "extreme"]
        };

  const res = await fetchTextWithProxy({
    url: provider.endpointUrl,
    method: "POST",
    headers,
    body: JSON.stringify(body),
    timeoutMs: provider.timeoutMs,
    maxBytes: 256 * 1024,
    allowPrivateTargets: true,
    env,
    ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {})
  });

  if (!res.ok) {
    throw new Error(`Decision endpoint returned HTTP ${res.status}.`);
  }

  const json = JSON.parse(res.text) as unknown;
  const parsed = parseDecisionPayload(json);

  return {
    scenario: parsed.scenario,
    complexity: parsed.complexity,
    confidence: parsed.confidence,
    source: "auto_decision",
    signals: [`http:${provider.httpFormat}`],
    reason:
      parsed.reason ??
      `External decision (${provider.httpFormat}) classified as ${parsed.scenario}/${parsed.complexity}`,
    decisionMs: Math.max(0, Date.now() - startMs)
  };
}

const MAX_COMMAND_OUTPUT_BYTES = 64 * 1024;

function runSpawnedJsonCommand(
  command: string,
  args: string[],
  timeoutMs: number,
  opts: { stdinPayload?: string } = {}
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    // Invariant 8: strictly shell: false.
    const child = spawn(command, args, {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"]
    });

    const outChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    const terminateChild = (): void => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore if already exited.
      }
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore if already exited.
        }
      }, 1_000);
      killTimer.unref?.();
    };

    const fail = (err: Error, shouldKill = false): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (shouldKill) {
          terminateChild();
        } else if (killTimer) {
          clearTimeout(killTimer);
        }
        reject(err);
      }
    };

    const timer = setTimeout(() => {
      fail(new Error(`Decision command timed out after ${timeoutMs}ms.`), true);
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      outBytes += chunk.length;
      if (outBytes > MAX_COMMAND_OUTPUT_BYTES) {
        fail(new Error("Decision command stdout exceeded 64 KiB limit."), true);
        return;
      }
      outChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (settled) return;
      errBytes += chunk.length;
      if (errBytes > MAX_COMMAND_OUTPUT_BYTES) {
        fail(new Error("Decision command stderr exceeded 64 KiB limit."), true);
      }
    });
    child.once("error", (err) => {
      fail(err);
    });
    child.once("close", (code) => {
      if (killTimer) clearTimeout(killTimer);
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          // Never embed raw stderr text in fallbackReason/telemetry.
          reject(new Error(`Decision command exited with code ${code ?? "unknown"}.`));
          return;
        }
        resolve(Buffer.concat(outChunks).toString("utf8").trim());
      }
    });

    if (opts.stdinPayload !== undefined) {
      child.stdin.write(opts.stdinPayload);
    }
    child.stdin.end();
  });
}

export async function callCommandDecisionProvider(
  provider: DecisionProviderConfig,
  prompt: string
): Promise<TaskClassificationResult> {
  const startMs = Date.now();
  if (!provider.command) {
    throw new Error("Command decision provider requires command.");
  }

  const stdout = await runSpawnedJsonCommand(
    provider.command,
    provider.args,
    provider.timeoutMs,
    {
      stdinPayload: JSON.stringify({
        prompt: prompt.slice(0, 4000),
        scenarios: ["coding", "review", "research", "testing"],
        complexities: ["low", "medium", "high", "extreme"]
      })
    }
  );

  const parsed = parseDecisionPayload(JSON.parse(stdout) as unknown);
  return {
    scenario: parsed.scenario,
    complexity: parsed.complexity,
    confidence: parsed.confidence,
    source: "auto_decision",
    signals: ["command"],
    reason: parsed.reason ?? `Command decision classified as ${parsed.scenario}/${parsed.complexity}`,
    decisionMs: Math.max(0, Date.now() - startMs)
  };
}

/**
 * Local Agent skill mode is strictly host-Agent delegated (zero guessed script execution).
 *
 * The host Agent reads `routing.preferredDecisionSkill` from `submux_status`, invokes that
 * skill per its own `SKILL.md` (preserving its auth/URL/flags), and passes `taskScenario` /
 * `taskComplexity` into `submux_run`. When a direct caller invokes the daemon without
 * supplying those fields, degrade cleanly to deterministic rules with an explicit note.
 */
export async function callSkillDecisionProvider(
  provider: DecisionProviderConfig
): Promise<TaskClassificationResult> {
  const skillName = provider.skillName?.trim();
  if (!skillName) {
    throw new Error("Skill decision provider requires skillName.");
  }
  throw new Error(
    `Skill '/${skillName}' is host-delegated (pass taskScenario/taskComplexity from host Agent).`
  );
}

/**
 * Classifies a prompt using the configured pluggable DecisionProvider.
 * Any external skill/HTTP/command failure degrades cleanly to deterministic rules
 * with explicit `source: "fallback"` and `fallbackReason`.
 */
export async function classifyTask(
  provider: DecisionProviderConfig,
  prompt: string,
  opts: {
    requestedPermission?: PermissionLevel;
    env?: NodeJS.ProcessEnv;
    fetchFn?: typeof fetch;
    homeDir?: string;
  } = {}
): Promise<TaskClassificationResult> {
  if (provider.mode === "rules") {
    return classifyPromptByRules(prompt, opts.requestedPermission);
  }

  const startMs = Date.now();
  try {
    if (provider.mode === "skill") {
      return await callSkillDecisionProvider(provider);
    }
    if (provider.mode === "http") {
      return await callHttpDecisionProvider(provider, prompt, opts);
    }
    return await callCommandDecisionProvider(provider, prompt);
  } catch (err) {
    const fallbackReason = err instanceof Error ? err.message : String(err);
    const rules = classifyPromptByRules(prompt, opts.requestedPermission);
    const label =
      provider.mode === "skill" && provider.skillName ? `/${provider.skillName}` : provider.mode;
    return {
      ...rules,
      source: "fallback",
      fallbackReason: `${label}: ${fallbackReason}`.slice(0, 240),
      reason: `${rules.reason} (fallback after ${label})`,
      decisionMs: Math.max(0, Date.now() - startMs)
    };
  }
}
