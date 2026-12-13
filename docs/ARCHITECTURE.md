# `submux` v0.1 架构设计文档

> **一句话定位**：`submux`（SubAgent Multiplexer）是一个跨 Coding Agent 的本地子智能体路由与并发控制面——让 Antigravity / `agy` CLI、Codex、Kimi Code、Grok Build、OpenCode 等任意主 Agent 共享同一套**触发策略、场景路由、并发排队与可视化控制台**。

---

## 一、v0.1 范围锁定与扩展边界

| 维度 | v0.1 必做 | 架构预留（v0.2+ 平滑扩展） |
|---|---|---|
| **执行后端** | 7 款一期本地 CLI（`agy`、`codex`、`kimi`、`grok`、`opencode`、`pi`、`qoder`） | 统一 `BackendAdapter` 接口，后续可零重构扩展更多 CLI 或 Direct-API |
| **技术栈与分发** | **Node.js (≥ 22) + TypeScript (ESM)** + Vite/React 单文件 UI，单 npm 包（`npx submux`） | 与官方 `@modelcontextprotocol/sdk` / `@modelcontextprotocol/ext-apps` 原生对齐 |
| **UI 形态** | **一套 React 前端双模运行**：<br>① **官方 MCP App**（Antigravity 左侧栏全局页 `global` + 右侧辅助栏 `aux_pane` 原生内嵌，零 CDP 魔改）；<br>② **Localhost Web UI**（Codex CLI / Kimi Code / Grok Build / OpenCode 等纯终端宿主浏览器打开） | 未来新增支持 SEP-1865 MCP Apps 的客户端自动获得原生内嵌体验 |
| **触发与路由** | 触发模式（`explicit` / `profile` / `auto`）+ 单一抽象 **Profile**（内置 4 场景 + 自定义角色） | 项目级 `.submux.json` 局部覆盖 |
| **并发治理** | 单机全局并发池 + FIFO 队列 + 无队头阻塞同工作区写互斥 + 原子取消/Stop | 按后端/供应商独立并发限流 + 可选 Git Worktree 隔离（v0.3） |

---

## 二、总体架构与进程拓扑

核心设计原则：**Thin MCP Proxy 与单机调度 Daemon 解耦**。无论用户同时打开多少个 Antigravity 窗口、Codex / Kimi / Grok 终端还是 OpenCode 会话，所有请求都汇入同一个本地 Daemon 实例，彻底解决纯 stdio MCP 跨窗口无法共享并发池、无法统一取消、易受宿主残缺 `PATH` 影响的顽疾。

```mermaid
flowchart TB
  subgraph Hosts["多宿主客户端（同一套配置通用）"]
    AGY["Antigravity (原生 MCP App + SKILL.md)"]
    CX["Codex CLI (MCP stdio + Browser UI)"]
    CC["Kimi Code / Grok Build / OpenCode (MCP stdio + Browser UI)"]
  end

  subgraph Entry["接入层（薄代理，极低启动开销）"]
    PROXY["submux mcp (Thin stdio MCP Server)<br/>5 个模型工具 + 6 个 App-only 工具 + ui://submux/app.html"]
  end

  subgraph Daemon["单机本地守护进程 submuxd（按需自启 / 空闲自动休眠）"]
    API["Loopback IPC / HTTP API (127.0.0.1 + Bearer Token)"]
    CFG["Config & Policy Engine (config.json + Profile 解析 + 权限钳制)"]
    SCHED["Concurrency Scheduler (全局槽位 + FIFO 队列 + 同目录写互斥)"]
    STORE["Run Store (持久化运行记录、事件流与清理保护)"]
    WEB["静态 Web UI 托管 (复用于浏览器端)"]
    ADAPTERS["BackendAdapter Registry"]
  end

  subgraph Backends["执行后端层"]
    CODEX["v0.1: CodexCliAdapter (codex exec --json / resume / 动态模型探测)"]
    FUTURE["v0.2+: ClaudeCliAdapter / DirectApiAdapter"]
  end

  AGY -->|"MCP stdio + SEP-1865 MCP App"| PROXY
  CX -->|"MCP stdio"| PROXY
  CC -->|"MCP stdio"| PROXY
  PROXY -->|"自动拉起或复用单一实例"| API
  CX -.->|"submux ui 浏览器直连"| WEB
  CC -.->|"submux ui 浏览器直连"| WEB
  API --> CFG
  API --> SCHED
  API --> STORE
  WEB --> API
  SCHED --> ADAPTERS
  ADAPTERS --> CODEX
  ADAPTERS -.-> FUTURE
```

### Daemon 生命周期与安全边界
- 多个宿主通过各自的 stdio 代理连接同一数据目录内的守护进程。启动方核对进程、端口、版本和启动时间。健康检查超时且原进程仍存活时保留锁。新进程取得独占锁后才加载配置、任务和遥测，避免用过期内存覆盖前任进程的最终写入。
- 升级只在旧服务支持条件关闭且没有正在接收、排队或运行的任务时发起。否则新代理报告 `upgradeDeferred`，跳过常驻保活并在下次请求时重新检查。升级前请让任务完成并退出旧客户端。
- 单次提交可带 `requestId`。异步路由前后各检查一次，第二次检查和计划更新、入队在同一同步区间完成。清理运行记录后，重试保护随之失效。
- 后端探测按请求用途区分。首次初始化、完整模型清单和路由回放需要全部后端。已有配置时，启动预热、智能派发和预览只探测智能路由启用的后端。手动规则仍按指定后端检查。等待探测期间如果切换规则或启用新后端，派发前重新获取清单。相同后端沿用探测中的请求和适配器缓存，权限与身份在执行前继续核对。
- 派发前复核规则、权限上限、后端及模型禁用状态。原生会话按后端、工作区和可观测的 CLI 安装信息复用。执行适配器用实际启动探测结果再核对一次。
- **空闲自动退出**：无 `queued`/`running` 任务且无活跃 SSE/MCP 连接持续超过 `idleExitMs`（默认 10 分钟）后自动优雅退出，杜绝后台空转吃 CPU。
- **仅监听本机回环**：绑定 `127.0.0.1` 随机空闲端口，所有 API 强制校验 `Authorization: Bearer <token>`（`daemon.lock` 权限 `0600`），不暴露外网。
- **崩溃自愈**：Daemon 重启扫描 Run Store 时，将历史残留的 `queued` / `running` 记录统一标记为 `stale`，**绝不自动重放写任务**。

---

## 三、仓库目录结构（TypeScript ESM 单仓）

```text
submux/
├── package.json                  # 单 npm 包分发（bin: submux）
├── tsconfig.json
├── src/
│   ├── cli/
│   │   ├── index.ts              # submux [mcp | daemon | ui | init | status | doctor]
│   │   └── init.ts               # 幂等写入 Antigravity / Codex / Kimi / Grok / OpenCode 配置
│   ├── daemon/
│   │   ├── server.ts             # Loopback HTTP + SSE 推流 + 静态 Web UI 托管
│   │   ├── lifecycle.ts          # daemon.lock、按需自启、版本热换、空闲自动退出
│   │   ├── scheduler.ts          # 并发池、FIFO 排队、无队头阻塞同目录写互斥、原子取消
│   │   ├── policy.ts             # TriggerMode + Profile 路由解析 + 权限交集钳制
│   │   ├── store.ts              # 持久化运行记录、流式事件日志、清理与保护
│   │   └── workspace-lock.ts     # realpath / Git 根归并、父子路径冲突判定
│   ├── adapters/
│   │   ├── types.ts              # BackendAdapter 统一接口（v0.2 扩展锚点）
│   │   └── codex-cli.ts          # v0.1 Codex CLI 探测、模型目录、exec/resume NDJSON 流解析
│   ├── mcp/
│   │   ├── server.ts             # Thin MCP Server（5 Model Tools + App-only Tools + ui:// resource）
│   │   └── daemon-client.ts      # MCP Proxy 到 Daemon 的轻量客户端
│   └── shared/
│       ├── schema.ts             # Zod 强类型配置与 RPC Schema（前后端共享零漂移）
│       └── types.ts
├── ui/                           # 单文件前端（Vite + React + vite-plugin-singlefile）
│   ├── index.html
│   ├── vite.config.ts            # 构建为 dist/ui/app.html（单文件，满足 MCP App CSP）
│   └── src/
│       ├── transport/
│       │   ├── index.ts          # 自动检测运行环境：MCP App vs Browser HTTP
│       │   ├── mcp-app.ts        # @modelcontextprotocol/ext-apps (callServerTool + useHostStyles)
│       │   └── http-daemon.ts    # Browser fetch + SSE
│       ├── views/
│       │   ├── QueueView.tsx     # 实时运行/排队/历史、流式日志、文件 Diff、一键 Stop
│       │   ├── ProfilesView.tsx  # 触发模式 + 内置 4 Profile + 自定义 Profile 编辑器
│       │   └── SettingsView.tsx  # 并发上限、写互斥、全局权限天花板、Codex 探测、多宿主接入
│       └── App.tsx
│   ├── hosts/                    # 宿主机插件集成抽象层（与 src/adapters/ 对称：Antigravity / Codex / Kimi / Grok / OpenCode）
│   │   ├── types.ts              # HostIntegration 接口（含 UI 能力声明）
│   │   ├── registry.ts           # 统一宿主注册表
│   │   ├── fs-utils.ts           # 原子写入、JSON/TOML 非破坏性合并
│   │   └── {antigravity,codex,kimi,grok,opencode}.ts
├── plugins/                      # 顶层分宿主插件清单目录（一眼可见已集成的所有主 Agent 插件）
│   ├── README.md                 # 各宿主嵌入式 MCP App 与 Web 控制台能力矩阵
│   ├── shared/                   # 共享资产（assets/logo.svg）与通用 Skill（skills/submux/SKILL.md）
│   ├── antigravity/              # Antigravity IDE 原生 MCP App 插件清单
│   ├── codex/                    # Codex Desktop App / CLI 原生插件清单（.codex-plugin + .mcp.json）
│   ├── opencode/                 # OpenCode MCP 模板（Desktop/Web 支持标准 MCP Apps）
│   ├── kimi/                     # Kimi Code 插件清单（kimi.plugin.json + mcp.json）
│   └── grok/                     # Grok Build 插件清单（.claude-plugin + /submux-ui 命令）
└── tests/
    ├── scheduler.test.ts
    ├── policy.test.ts
    ├── codex-adapter.test.ts
    ├── mcp-server.test.ts
    └── init.test.ts
```

---

## 四、配置模型与单一抽象（`Profile`）

只保留**一个统一路由抽象：`Profile`（场景角色）**，配置文件存于 `~/.submux/config.json`（不保存任何 API Key）：

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "triggerMode": "profile",
  "concurrency": {
    "maxConcurrent": 2,
    "serializeSameWorkspaceWrites": true,
    "backendLimits": {
      "codex": 2
    }
  },
  "defaults": {
    "backend": "codex",
    "model": "gpt-6.2-sol",
    "reasoningEffort": "high",
    "permissionCeiling": "workspace-write",
    "allowCallerOverride": false
  },
  "profiles": [
    {
      "id": "coding",
      "name": "代码实现与重构",
      "builtin": true,
      "enabled": true,
      "whenToUse": "跨文件代码实现、模块重构、功能补齐",
      "backend": "codex",
      "model": "gpt-6.2-sol",
      "reasoningEffort": "high",
      "permission": "workspace-write"
    },
    {
      "id": "review",
      "name": "代码审查与第二意见",
      "builtin": true,
      "enabled": true,
      "whenToUse": "Diff 深度审查、架构与边界缺陷复核（严格只读）",
      "backend": "codex",
      "model": "gpt-6.2-astra",
      "reasoningEffort": "max",
      "permission": "read-only"
    },
    {
      "id": "research",
      "name": "代码库探索与调研",
      "builtin": true,
      "enabled": true,
      "whenToUse": "大范围代码检索、调用链梳理、日志分析（严格只读）",
      "backend": "codex",
      "model": "gpt-6.2-sol",
      "reasoningEffort": "low",
      "permission": "read-only"
    },
    {
      "id": "testing",
      "name": "测试与排错",
      "builtin": true,
      "enabled": true,
      "whenToUse": "执行单测、复现故障、验证修复",
      "backend": "codex",
      "model": "gpt-6.2-sol",
      "reasoningEffort": "medium",
      "permission": "workspace-exec"
    }
  ]
}
```

### 关键策略不变量
1. **三档触发模式（`triggerMode`）**：
   - `explicit`（仅显式触发）：仅当用户明确要求调用外部子智能体时由主会话委派；
   - `profile`（按场景触发，推荐默认）：仅启用的 `profiles` 允许委派，**服务端对未启用的 `profile` 硬拒绝并返回 `PROFILE_DISABLED`**；
   - `auto`（自主委派）：由主模型按 `SKILL.md` 自主判断。
2. **显式解析、绝不静默降级**：
   - 命中 `profile` 时，按 `profile -> defaults` 建立配置基线；是否允许调用方覆盖模型/思考深度由 `allowCallerOverride` 控制。
   - 后端不可用或模型非法时，直接返回明确错误码（`BACKEND_UNAVAILABLE` / `INVALID_MODEL`），绝不静默换模型。
3. **权限硬天花板**：
   - 实际执行权限 = `clamp(requested ?? defaultForLaunch, profile.permission, defaults.permissionCeiling, adapter.supportedPermissions)`；
   - 省略 `permission` 启动时默认最高只给 `workspace-write`（即使全局上限为 `full-access`）。

---

## 五、并发调度与排队引擎

### 1. 状态机与槽位合同
```text
enqueue -> [queued] --(acquire slot + write lock)--> [running] --> [completed | failed | cancelled | timed_out]
               \                                        \
                `--(UI Stop / submux_cancel)-----------> [cancelled]   (进程异常退出重启 -> [stale])
```
- **一次受理固定 `(sessionId, runId)`**：在入队瞬间分配不可变 `runId`；续写新轮次时保留上一轮历史，按新 `runId` 查询绝不误回旧的 `completed` 结果。
- **仅新建执行轮次占槽**：`submux_wait`、状态查询、日志拉取永不占槽；`maxConcurrent = 1` 时对已完成 session 的续写不会自锁。
- **无队头阻塞的同工作区写互斥**（`serializeSameWorkspaceWrites: true`）：
  - 锁键基于 `realpathSync(cwd)` 与最近 `.git` 根归一化，并检测父子目录包含关系（`/repo` 与 `/repo/packages/a` 互斥）；
  - `read-only` 任务不申请写锁，可按最大并发自由并行；
  - 扫描队列采用**「最早可执行任务优先，冲突写根内保序」**，并发槽与写锁原子获取（等锁绝不空占槽位）。

### 2. 双时钟与取消语义
- **`waitMs`（单次工具等待）**：默认 `0` 或显式 `50..150000ms`（严格低于宿主 180s MCP 硬限）；超时返回当前观测状态（`queued` 含 `queuePosition`，或 `running`），后台继续推进。
- **`timeoutMs` / `idleTimeoutMs`**：严格从 `queued → running` 获得槽位起算，不将排队时间计入执行超时。
- **取消语义严格分离**：
  - MCP `notifications/cancelled` 仅中止当前工具等待，不杀后台任务；
  - `submux_cancel(runId)` / UI **Stop**：排队态原子出队置 `cancelled`（保证实际启动次数为 0）；运行态 `SIGTERM` 宽限 3s 后 `SIGKILL` 进程组。
- **清理保护**：「清空已完成」仅清理终态记录，绝不删除 `queued` 或 `running` 会话。

---

## 六、Backend Adapter 抽象与 v0.1 Codex CLI 适配器

```ts
export interface BackendAdapter {
  readonly id: string; // 'codex' | 'claude' | 'direct-api'
  probe(opts?: { force?: boolean }): Promise<BackendProbeResult>;
  run(req: AdapterRunRequest, onEvent: (ev: RunStreamEvent) => void, signal: AbortSignal): Promise<AdapterRunResult>;
}
```

### 本地历史和可选复盘

```text
运行终态 / 用户反馈 ──→ 任务状态与原有恢复逻辑
         │
         └─→ 脱敏事件 ──→ 内存增量统计 ──→ 状态、路由、性能页
                   │            └─→ 用户开启后定时复盘 ──→ 临时粒度建议
                   └─→ 本机 NDJSON ──→ 独立线程按游标写入 SQLite
```

调度器仍按原方式持久化任务、事件、队列与计划。分析记录使用单独的 `telemetry.ndjson`。守护进程获得独占锁后读取一次历史，按运行 ID 合并执行和最新反馈，增量更新分位数与模型统计。普通窗口和实际开始的运行分别保留最近 500 条候选，模型评分取后者的 200 条。冷启动仍需读取全量文件。索引内存随不同运行数量增长。

记录先进入内存和有序队列，最多 128 条合并一次异步追加。文件写完后合并通知，单个工作线程用 [Node SQLite](https://nodejs.org/api/sqlite.html) 更新 `history.sqlite`。事务每 500 条同时提交事件和字节游标，保留未完成的尾行供下次读取。源文件变化、缩短或已读末尾指纹不符时重建。事件摘要去重，`outcomes` 视图按运行 ID 取最终结果和最新评价，`reviews` 保存本地复盘摘要。索引不保存提示词、补丁、反馈正文或原始文件路径。

运行时状态查询不等 SQLite。正常关停先收尾任务，再等待历史写入并释放锁。进程被强杀时尚在内存的分析事件可能丢失。写文件失败时每 5 秒重试，待写达到 4096 条时舍弃新的分析事件并计入异常。索引不可用时仍保留文件和内存统计，下次追加或重启再追赶。清空记录会等待在途写入，删除两份历史并丢弃学习结果。

自进化默认关闭。开启后才记录工作区与规范化写入路径的组合指纹。允许跨任务建议时，还会按工作区、路由模式与策略、技术场景、扩展名和源码或测试角色计算指纹。复盘只读内存中最近 200 条合并记录，最多回看 30 天。同一项目的不同范围都要有双人和单人执行的对照，同一范围只计一票。分批记录从首次入队到最后完成的跨度，汇总含缓存的 Token，用同模型同推理档的用量近似成本。复盘复用当前策略的速度和成本权重，均衡档要求总耗时和总用量都不增加，至少一项减少。质量与旗舰档还要求每个样本都有用户好评或主 Agent 明确验收。缺少反馈时保留未知状态，失败、越界或负面反馈可撤回建议。主 Agent 保留候选分组、任务决策和验收权。详见[匹配与撤回规则](features.md#local-delegation-review)。

计划同步成功后，若已启用自进化和验收采集，守护进程将主 Agent 明确提交的验收或退回关联到步骤最近一次已完成的执行。通过依赖链检查后才采信验收。重试、改计划或撤回依赖可使旧验收失效。事件 `plan_verdict` 只含运行标识、基础执行属性、结论、时间与修订号，沿用异步日志，通过 `runId` 合并到内存记录。SQLite 视图 `plan_verdicts` 保留每次执行的最新结论。用户评分独立存储，执行次数保持不变。

守护进程默认每隔一天检查变化，周期可调。后台异步写入临时文件并重命名为 `telemetry.ndjson.review`，只保存复盘时间。到期前重启按原截止时间重建建议，新增的失败或负反馈能立即撤回相关建议。到期后启动可补算。清空记录会移除时间文件。计时器随守护进程退出。

### v0.1 `CodexCliAdapter` 要点
- **干净环境探测**：由 Daemon 探测本机 `codex` 二进制（含登录 Shell `PATH` 补齐、常见路径与用户覆盖路径），避开宿主受限 stdio 环境。
- **动态模型与思考深度目录**：探测 Codex 支持的模型 slug 与 `supportedReasoningEfforts`（60s 缓存 + 手动刷新），UI 直接下拉选择，绝不手填 slug。
- **流式执行与续写**：以 `shell: false` 启动 `codex exec --json` / `codex exec resume <threadId>`，实时将 NDJSON 映射为统一 `RunStreamEvent`（`phase` / `thinking` / `tool_start` / `tool_end` / `delta` / `usage` / `diff_summary` / `done` / `error`）。

---

## 七、MCP 工具契约与双模 UI（MCP App + Localhost Web UI）

### 1. 模型可见工具（仅 5 个，极简容错 Schema）
| 工具名 | 用途 | 关键参数 |
|---|---|---|
| `submux_status` | 查触发策略、运行占用、分工建议和计划下一步 | `brief?`、`includeModels?`、`cwd?`、`task?`、`planId?` |
| `submux_run` | 派发新任务或续接已有会话 | `prompt`、`cwd`、`profile?`、`model?`、`reasoningEffort?`、`permission?`、`sessionId?`、`batchId?`、`async?`、`waitMs?`、`timeoutMs?` |
| `submux_wait` | 等待单任务或批次（`until: "all" \| "any"`） | `runIds?`、`batchId?`、`until?`、`waitMs?` |
| `submux_cancel` | 显式停止/取消排队中或运行中的任务 | `runId` |
| `submux_open_ui` | 打开交互控制台（`{}` 空参可开），声明 `ui://submux/app.html` 与 `entrypoints: [aux_pane, global]` | `view?`、`runId?` |

[配对评测](../benchmarks/README.md)在独立数据目录运行，采集宿主、子任务和判分结果。发布样本只保留固定字段。离线核算和跨版本比较共用计分函数，未知用量不计为零。受控探测实验走实际守护进程和回环 HTTP，模拟适配器固定返回时间，单独验证首个回执、实际启动次数和诊断清单。

三组评测分别记录宿主单独执行、允许自主委派和用户明确要求委派的结果。评测只在临时插件进程订阅 `submux.delegation`，读取固定事件名，区分 MCP 握手、有效请求、分工建议、提交和等待。守护进程接收任务后，调度器在运行结束时记录从开始执行到适配器首次登记子进程的 `timing.processStartMs`。零表示同一毫秒，空值表示未观察到登记，字段缺失表示证据未知。宿主工具调用、进程登记、任务完成、最终行为判分和新增测试各自独立计数。

单任务提交成功后，如果内联等待出错，MCP 返回原任务 ID 与会话 ID，保留错误标记和 `phase: "wait"`。宿主可以直接查原任务，避免再次提交写操作。

#### 主 Agent 负责需求和流程

```text
用户目标、限制与修正
        ↓
主 Agent 结合工作流阶段、验收条件和可选的 TODO 选择当前子任务
        ↓                                    ↑
submux_status 评估技术范围和依赖  →  主 Agent 决定保留、拆分或合并
        ↓
submux_run 按步骤派发  →  守护进程路由、排队、锁定写入范围
        ↓                                    ↑
submux_wait 检查进展  →  主 Agent 复核方向、定向引导或修订剩余计划
```

[技术建议](../src/mcp/scope-advice.ts) 只针对当前子任务。宿主声明路径可分后，路径别名、父子目录及能唯一配对的测试和实现会放在同一组。候选只引用输入下标，测试归属不清时保留给主 Agent 判断。文件数、关键词和并发容量都不能代替业务判断。宿主可以直接保留一个任务。

`keepTogether` 表达宿主已知的共同验收边界。先合并这些约束和规范化路径冲突，再基于同一组边界匹配测试。多个同名实现只有在模块目录能唯一对应时才用目录区分。明确可拆分的子任务可以同时包含实现和测试。范围完整且工作量很小时，建议按合并后的成果数判断是否值得交接。若宿主提供同口径耗时，预览比较直接完成时间与子任务关键路径加协调时间。没有数据时不推算耗时，已有计划、用户指派与独立评审优先。

[计划检查点](../src/mcp/delegation.ts) 对宿主草案与已登记计划使用相同算法。先沿已验收步骤的依赖边迭代，只有全部祖先均已验收的证据可交接。失效结果在 `revalidate` 中提示复核，记录状态保持不变。最早未完成波次里的无关步骤仍可用。再在[单批上限](../src/mcp/wave.ts)内检查声明的写入和输入交集，按空闲容量给出可提交的步骤。检查点只提建议，守护进程在实际派发时检查权限和写锁。

#### 长任务进度与引导

[运行控制](../src/daemon/run-control.ts) 的生命周期只覆盖一个运行。主 Agent 可周期性调用 `submux_wait` 的 `watch` 模式，读取活动计数、距可观察进展的时间、有限输出及范围外变动信号。等待结束或取消等待不影响执行。主 Agent 对照用户的期望和实际证据判断方向。没有观察到工具活动不代表任务已经停滞。

[适配器](../src/adapters/types.ts) 通过探测结果声明引导方式。主 Agent 选择目标和修正内容，MCP 与调度器只处理原 `runId`、稳定的 `requestId`、能力、设置和权限。适配器持有原生会话及回执。原生输入、停止当前轮次后在同一会话继续分别标记为 `native`、`interrupt_resume`。详见[适配器说明](supported-agents.md#live-guidance)。

同一运行内，同键同内容共享一次投递。回执不确定时不自动重发。[中断恢复](../src/adapters/interrupt-resume.ts) 等待原进程组退出，重新检查配置、权限和取消状态后才带上原会话 ID 继续。工作区锁、执行槽和超时时钟贯穿整个过程。已产生的副作用保留，恢复提示要求先复核已完成的操作。进度检查间隔和输出摘要受 `supervision` 设置控制。主 Agent 仍负责判断方向和验收。

[回执建议](../src/mcp/delivery.ts) 在分页和压缩之前从运行状态、权限、已有的 Git 审计与输出计算。它不读取新文件，不修改运行和计划状态。等待条件满足后，宿主仍需逐项检查原始运行 ID，核实改动并完成验收。没有观察到改动时也应检查提交历史，不能据此自动重试。

### 2. App-only 工具（`visibility: ["app"]`，对大模型隐藏）
控制台首屏调用 `app_get_snapshot({ cached: true })` 或 `GET /api/snapshot?view=console`，直接返回队列、配置和已有目录，后台合并探测请求。MCP App 在前一个快照返回后才继续轮询，Web 页面合并并发期间到达的更新事件。新安装先完成首次配置初始化再允许编辑。Agent 目录按后端合并结果，保留探测耗时。Web 端把 80 毫秒内的探测进度合成一个事件，MCP 端仅在目录页有待返回的后端时加快轮询。目录为各个后端分别计时，默认 60 秒有效。普通增量刷新只重查到期、缺失或不可用的后端，立即返回已有结果和待完成的后端列表。普通缓存命中不会延长有效期。初次没有可用模型时等待下个周期再自动尝试，允许手动重试。用户也可以强制刷新单行或全部后端。原有完整快照、模型可见的状态查询和执行前探测仍沿用各自的语义。

`app_get_snapshot`、`app_get_run_detail`（按需拉大日志/Diff，避开 1 MiB 轨迹上限）、`app_save_config`（编辑即落盘）、`app_probe_backends`、`app_cancel_run`、`app_clear_finished`。

### 3. 一套前端双模运行
- **单文件构建**：`dist/ui/app.html`（`vite-plugin-singlefile`，兼容 `default-src 'none'` 严格 CSP）。
- **主题自适应**：MCP App 内通过 `@modelcontextprotocol/ext-apps/react`（`useHostStyles`）自动跟随 Antigravity 深浅色与 CSS 变量；浏览器端自动回退同名变量。
- **3 个核心视图**：
  1. **Queue & Runs**：并发槽位条（`运行中 X / 上限 Y · 排队 Z`）、实时任务卡、展开看流式日志与文件 Diff、一键 Stop；
  2. **Profiles & Routing**：三档触发模式 + 内置 4 场景卡 + 自定义角色弹窗；
  3. **Settings & Backends**：最大并发、同目录写互斥、全局权限天花板、Codex 探测与多宿主接入状态。

---

## 八、跨宿主接入

- `npm install -g submux` 全局安装一次。运行 `submux init --target codex` 或选择 `antigravity`、`kimi`、`grok`、`opencode`、`all`。全局模式记录 Node 与包入口的绝对路径。源码调试使用 `--local`，需要可移植配置时用 `--npx`。
- MCP 提供工具和实时委派指引。Skill 提供触发与协作提示，`--no-skill` 可省略安装，保留已有文件。
- `submux doctor --hosts-only` 检查启动方式、入口和模板状态。升级 npm 包后用 `submux update --dry-run` 预览要同步的受管文件。详见[宿主接入](host-setup.md)。
- 多窗口保存使用配置摘要作为写入前提。旧版本写入返回 `CONFIG_CONFLICT`，编辑中的规则或模型有外部变更时保留草稿并提示重新打开。

---

## 九、v0.1 实施里程碑

- **M1**：仓库骨架、Zod Schema、`workspace-lock.ts`、`scheduler.ts`、`store.ts`、`daemon/server.ts` + `lifecycle.ts` + 全套调度器边界单测。
- **M2**：`BackendAdapter`、`CodexCliAdapter`、`mcp/server.ts`（5 Model Tools + 6 App-only Tools + `ui://` 资源）+ 协议与适配器单测。
- **M3**：`ui/` 单文件 React 双模控制台（MCP App + Localhost Web UI）+ Antigravity 真机侧栏与浏览器双端验收。
- **M4**：`submux init` 多宿主幂等接入、`SKILL.md`、跨平台 CI（Ubuntu / macOS / Windows）与文档打磨。
