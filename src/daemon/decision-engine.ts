import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { discoverLocalDecisionTools } from "./decision-tools.js";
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
    { tag: "code_review", pattern: /(代码审查|审查|评审|code\s*review|pr\s*review|diff\s*review|second\s*opinion|第二意见|review\s*(一下|下|这|本次|当前)|\breview\b.*\bdiff\b|\bdiff\b.*\breview\b)/i, weight: 4 },
    { tag: "audit", pattern: /(审计|漏洞|安全检查|隐患|边界缺陷|bug\s*hunt|security\s*audit|audit\b|inspect\s+diff)/i, weight: 3.5 },
    { tag: "architecture_review", pattern: /(架构评审|风险评估|并发隐患|review\s+(this|the|my|our))/i, weight: 3 },
    { tag: "readonly_check", pattern: /(只读审查|只看不改|read-only\s+review|do\s+not\s+modify)/i, weight: 2 }
  ],
  research: [
    { tag: "explore", pattern: /(探索|调研|梳理|盘点|分析一下|了解一下|explore|research|survey|investigate)/i, weight: 3.5 },
    { tag: "trace", pattern: /(调用链|在哪定义|哪里调用|入口在哪|追踪|源码逻辑|call\s*chain|where\s+is|find\s+all|grep|trace\s+how)/i, weight: 3.5 },
    { tag: "log_analysis", pattern: /(日志分析|排查日志|解释一下|explain\s+how|summarize\s+the\s+codebase|read\s+and\s+summarize)/i, weight: 3 },
    { tag: "lookup", pattern: /(查一下|看看.*怎么实现|列出所有|list\s+all\s+endpoints|how\s+does\s+.*work)/i, weight: 2.5 }
  ],
  testing: [
    { tag: "unit_test", pattern: /(单测|单元测试|集成测试|测试覆盖|测试用例|unit\s*test|integration\s*test|vitest|jest|pytest|mocha)/i, weight: 4 },
    { tag: "run_tests", pattern: /(跑测试|运行测试|执行测试|run\s+(the\s+)?tests?|npm\s+test|verify\s+fix)/i, weight: 3.5 },
    { tag: "repro_debug", pattern: /(复现|排错|修.*失败|failing\s+test|repro(duce)?|flaky\s+test|regression\s+test)/i, weight: 3 }
  ],
  coding: [
    { tag: "implement", pattern: /(实现|新增|开发|编写|补齐|接入|改造|implement|build|create|add\s+a?\s*(new\s+)?feature|write\s+a?\s*module)/i, weight: 3.5 },
    { tag: "refactor", pattern: /(重构|拆分|迁移|优化架构|refactor|migrate|rewrite|extract\s+module)/i, weight: 3.5 },
    { tag: "fix_bug", pattern: /(修复|修一下|改一下|调整|更新文案|fix\s+(the|a|this)?\s*(bug|typo|issue|crash|leak)|patch\b|rename\b)/i, weight: 3 }
  ]
};

const COMPLEXITY_BOOST_RULES: SignalRule[] = [
  { tag: "concurrency_race", pattern: /(并发|竞态|死锁|原子性|锁冲突|race\s*condition|deadlock|mutex|atomic|thread-?safe)/i, weight: 2.2 },
  { tag: "security_crypto", pattern: /(安全|鉴权|权限绕过|注入|加密|csrf|xss|ssrf|auth(entication|orization)?\s*bypass|vulnerability|security)/i, weight: 2.0 },
  { tag: "architecture_cross_file", pattern: /(跨文件|全仓|端到端|状态机|调度器|重构整个|架构|分布式|cross-?file|end-to-end|architecture|state\s*machine|scheduler|multi-?module)/i, weight: 1.8 },
  { tag: "deep_thorough", pattern: /(深度|彻底|全面|严格|极端边界|复杂|极难|thorough|deep|comprehensive|edge\s*cases?|invariant)/i, weight: 1.4 }
];

const COMPLEXITY_REDUCE_RULES: SignalRule[] = [
  { tag: "trivial_edit", pattern: /(拼写|错别字|改个文案|改个名|顺手|简单|一行|小改|typo|one-?line|quick\s+fix|minor|trivial|rename\s+variable|format\b)/i, weight: 2.0 },
  { tag: "quick_lookup", pattern: /(快速|查一下|看一眼|哪里定义|quick\s+check|where\s+is|list\s+files|find\s+file)/i, weight: 1.6 }
];

export function classifyPromptByRules(
  prompt: string,
  requestedPermission?: PermissionLevel
): TaskClassificationResult {
  const startMs = Date.now();
  const text = prompt.trim();
  const signals: string[] = [];

  const scenarioScores: Record<TaskScenario, number> = {
    coding: 0.5, // slight default bias when prompt is purely imperative without explicit review/research/test markers
    review: 0,
    research: 0,
    testing: 0
  };

  for (const scenario of ["review", "research", "testing", "coding"] as const) {
    for (const rule of SCENARIO_RULES[scenario]) {
      if (rule.pattern.test(text)) {
        scenarioScores[scenario] += rule.weight;
        signals.push(`${scenario}:${rule.tag}`);
      }
    }
  }

  // Permission hint breaks ties safely without overriding explicit strong signals.
  if (requestedPermission === "read-only") {
    scenarioScores.review += 0.6;
    scenarioScores.research += 0.8;
  } else if (requestedPermission === "workspace-exec") {
    scenarioScores.testing += 0.8;
  }

  const rankedScenarios = (Object.entries(scenarioScores) as Array<[TaskScenario, number]>).sort(
    (a, b) => b[1] - a[1]
  );
  const [topScenario, topScore] = rankedScenarios[0]!;
  const secondScore = rankedScenarios[1]?.[1] ?? 0;

  // Compute complexity score (baseline ~1.2 -> medium).
  let complexityNumeric = 1.2;

  for (const rule of COMPLEXITY_BOOST_RULES) {
    if (rule.pattern.test(text)) {
      complexityNumeric += rule.weight;
      signals.push(`complex:${rule.tag}`);
    }
  }
  for (const rule of COMPLEXITY_REDUCE_RULES) {
    if (rule.pattern.test(text)) {
      complexityNumeric -= rule.weight;
      signals.push(`simple:${rule.tag}`);
    }
  }

  // Length & multi-step structure hints.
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

  const margin = Math.max(0, topScore - secondScore);
  const confidence = Number(
    Math.min(0.96, Math.max(0.52, 0.55 + margin * 0.09 + Math.min(signals.length, 4) * 0.03)).toFixed(2)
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
 * Builds a System One bundled typed-question payload aligned with both
 * `/local-decision` (`POST /api/openapi/decision/systemone`, never passing `model`)
 * and `/typesafe-ai` (TypeSafe Jev System One primitives: choice + score + companion noul).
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

  // Format 1: Official System One response `{ model?, answers: { scenario, complexity, is_clear_task? } }`.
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
  const fetchImpl = opts.fetchFn ?? fetch;
  const token = provider.tokenEnvVar ? env[provider.tokenEnvVar]?.trim() : undefined;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json"
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const body =
    provider.httpFormat === "local-decision" || provider.httpFormat === "typesafe-ai"
      ? buildSystemOneDecisionPayload(prompt, opts.requestedPermission)
      : {
          prompt: prompt.slice(0, 4000),
          scenarios: ["coding", "review", "research", "testing"],
          complexities: ["low", "medium", "high", "extreme"]
        };

  const res = await fetchImpl(provider.endpointUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(provider.timeoutMs)
  });

  if (!res.ok) {
    throw new Error(`Decision endpoint returned HTTP ${res.status}.`);
  }

  const json = (await res.json()) as unknown;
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

function runSpawnedJsonCommand(
  command: string,
  args: string[],
  timeoutMs: number,
  opts: { stdinPayload?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    // Invariant 8: strictly shell: false.
    const child = spawn(command, args, {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      ...(opts.env ? { env: opts.env } : {})
    });

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGTERM");
        reject(new Error(`Decision command timed out after ${timeoutMs}ms.`));
      }
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
    child.once("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.once("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          const errText = Buffer.concat(errChunks).toString("utf8").trim();
          reject(new Error(`Decision command exited with code ${code}: ${errText || "no stderr"}`));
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

export async function callSkillDecisionProvider(
  provider: DecisionProviderConfig,
  prompt: string,
  opts: {
    requestedPermission?: PermissionLevel;
    env?: NodeJS.ProcessEnv;
    fetchFn?: typeof fetch;
    homeDir?: string;
  } = {}
): Promise<TaskClassificationResult> {
  const startMs = Date.now();
  const env = opts.env ?? process.env;
  const skillName = provider.skillName?.trim();
  if (!skillName) {
    throw new Error("Skill decision provider requires skillName.");
  }

  // Resolve skill directory from explicit skillPath or local discovery.
  let skillDir = provider.skillPath?.trim();
  let discoveredScript: string | undefined;
  if (!skillDir || !fs.existsSync(skillDir)) {
    const discovered = discoverLocalDecisionTools({
      ...(opts.homeDir ? { homeDir: opts.homeDir } : {}),
      env
    }).find((t) => t.name === skillName || t.id === skillName);
    if (discovered) {
      skillDir = discovered.skillDir;
      discoveredScript = discovered.scriptPath;
    }
  }

  if (skillName === "local-decision") {
    const apiScript =
      discoveredScript ??
      (skillDir ? path.join(skillDir, "scripts", "local_decision_api.py") : undefined);
    if (!apiScript || !fs.existsSync(apiScript)) {
      throw new Error("Local /local-decision script (scripts/local_decision_api.py) not found.");
    }
    const baseUrl = provider.endpointUrl?.trim() || "https://decision.example.com";
    const payload = buildSystemOneDecisionPayload(prompt, opts.requestedPermission);

    // Map configured tokenEnvVar (or ROUTER_PROD_TOKEN) -> ROUTER_API_TOKEN only in child env.
    const childEnv: NodeJS.ProcessEnv = { ...env };
    const envVarName = provider.tokenEnvVar?.trim() || (env.ROUTER_PROD_TOKEN ? "ROUTER_PROD_TOKEN" : undefined);
    if (envVarName && env[envVarName]?.trim()) {
      childEnv.ROUTER_API_TOKEN = env[envVarName]!.trim();
    }

    const stdout = await runSpawnedJsonCommand(
      "python3",
      [apiScript, "systemone", "--prod", "--base-url", baseUrl, JSON.stringify(payload)],
      provider.timeoutMs,
      { env: childEnv }
    );
    const parsed = parseDecisionPayload(JSON.parse(stdout) as unknown);
    return {
      scenario: parsed.scenario,
      complexity: parsed.complexity,
      confidence: parsed.confidence,
      source: "auto_decision",
      signals: ["skill:local-decision"],
      reason: parsed.reason ?? `Skill /local-decision classified as ${parsed.scenario}/${parsed.complexity}`,
      decisionMs: Math.max(0, Date.now() - startMs)
    };
  }

  if (skillName === "typesafe-ai") {
    const endpointUrl = provider.endpointUrl?.trim() || "https://api.typesafe.ai/v1/ask";
    const tokenEnvVar = provider.tokenEnvVar?.trim() || "TYPESAFE_API_KEY";
    if (!env[tokenEnvVar]?.trim()) {
      throw new Error(`Environment variable '${tokenEnvVar}' is not set for /typesafe-ai.`);
    }
    const httpRes = await callHttpDecisionProvider(
      {
        ...provider,
        mode: "http",
        endpointUrl,
        httpFormat: "typesafe-ai",
        tokenEnvVar
      },
      prompt,
      opts
    );
    return {
      ...httpRes,
      signals: ["skill:typesafe-ai"],
      reason: `Skill /typesafe-ai · ${httpRes.reason}`
    };
  }

  // Generic local Agent skill with executable script.
  const scriptPath = discoveredScript ?? (provider.command ? provider.command : undefined);
  if (!scriptPath || !fs.existsSync(scriptPath)) {
    throw new Error(`Skill '/${skillName}' has no executable classifier script.`);
  }
  const ext = path.extname(scriptPath).toLowerCase();
  const runtimeCmd =
    ext === ".py" ? "python3" : ext === ".js" || ext === ".mjs" ? process.execPath : scriptPath;
  const runtimeArgs =
    runtimeCmd === scriptPath ? [...provider.args] : [scriptPath, ...provider.args];

  const stdout = await runSpawnedJsonCommand(runtimeCmd, runtimeArgs, provider.timeoutMs, {
    stdinPayload: JSON.stringify({
      prompt: prompt.slice(0, 4000),
      scenarios: ["coding", "review", "research", "testing"],
      complexities: ["low", "medium", "high", "extreme"]
    }),
    env
  });
  const parsed = parseDecisionPayload(JSON.parse(stdout) as unknown);
  return {
    scenario: parsed.scenario,
    complexity: parsed.complexity,
    confidence: parsed.confidence,
    source: "auto_decision",
    signals: [`skill:${skillName}`],
    reason: parsed.reason ?? `Skill /${skillName} classified as ${parsed.scenario}/${parsed.complexity}`,
    decisionMs: Math.max(0, Date.now() - startMs)
  };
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
      return await callSkillDecisionProvider(provider, prompt, opts);
    }
    if (provider.mode === "http") {
      return await callHttpDecisionProvider(provider, prompt, opts);
    }
    return await callCommandDecisionProvider(provider, prompt);
  } catch (err) {
    const fallbackReason = err instanceof Error ? err.message : String(err);
    const rules = classifyPromptByRules(prompt, opts.requestedPermission);
    const label = provider.mode === "skill" && provider.skillName ? `/${provider.skillName}` : provider.mode;
    return {
      ...rules,
      source: "fallback",
      fallbackReason: `${label} failed: ${fallbackReason}`.slice(0, 240),
      reason: `${rules.reason} (fallback after ${label} error)`,
      decisionMs: Math.max(0, Date.now() - startMs)
    };
  }
}
