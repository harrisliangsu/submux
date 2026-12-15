# 更新日志

每个版本为用户带来的实际变化，方便决定是否升级。

本文件是**简体中文**更新说明来源；英文版本位于 [CHANGELOG.md](CHANGELOG.md)。发版时由 [scripts/release-notes.mjs](scripts/release-notes.mjs) 按中文在前、英文在后自动拼装 GitHub Release 页面。打版本 tag **之前**请同步更新中英文两份日志。

## 0.29.0

- **可在设置中开启只读协助的源码引用核对。** 两道题的对照中主 Agent 用量增加，因此默认关闭。开启后，子 Agent 可以附上关键源码的短引文。`submux_wait` 在原回执里提示哪些行与当前工作区有出入。主 Agent 保留原始证据，自行判断推论是否成立，无需多调工具或填写核验报告。
- **复算重复读取，检查错误结论。** `submux bench handoff` 收录 8 次 Sphinx 和 Django 排查，以及 12 次独立的固定陈述核验。前两批试验可单独复算。可以区分同文件和同行段的读取，也可以查看引用正确、推论错误时的核验表现。

## 0.28.0

- **缩短只读核查的交接。** 主 Agent 可在有独立工作可并行推进时尽早发起 `assist`，子任务收到聚焦问题和引用证据的提示。是否委派、如何核验、何时答复仍由主 Agent 决定。
- **精简取回结果的回执。** `submux_wait` 对可选只读核查保留结果、分页、错误、动作和用量，省去重复的问题与路由详情。固定短输出测试中，启动加取回的中位大小从 2,312 降至 784 字节。常规任务保持原有格式。
- **复算委派和收尾耗时。** `submux bench parallel` 可以离线比较 12 次排查中的等待、子任务执行和结果取回后的耗时。另列两批修复，区分补丁通过与按时交付。两道排查题总耗时下降 10.9%，其中 Sphinx 慢了 1.5%。两版修复均仅交付 1/4 次。

## 0.27.0

- **一次调用发起并行核查。** 发现值得单独求证的线索时，主 Agent 可以给 `submux_run` 传入 `op: "assist"`、`cwd` 和 `prompt`。拿到简短回执后继续自己的工作，随后用 `submux_wait` 取回并核验证据。无需新增工具、前置查询或逐轮决策。
- **沿用已有设置。** 可选核查只读。仅允许显式委派、已有任务排队或没有空闲容量时会跳过。主 Agent 始终可以独立完成。常规派发、默认路由和写入权限保持不变。
- **同题比较两个版本。** `submux bench discovery` 可离线复算 12 次宿主运行，保留未委派的任务。加上 `--receipts` 可在本地用模拟后端测量启动回执大小。回执缩短本身不能证明交付改善。

## 0.26.0

- **比较不同任务的委派和交付。** 用 `submux bench modules` 离线查看主 Agent 何时求助、子任务是否完成、主 Agent 是否按时交付。Django、Sphinx 和 SymPy 各有一道跨模块题和一道同仓小题。
- **验证任务能否分开验收。** 用 `submux bench modules --preflight --out checks.json` 在 Docker 中分别测试原始代码、完整修复和局部修复，无需调用模型。报告单列需要联合验证的任务。
- **复现实验。** 用 `submux bench run swebench --study modules --dry-run` 预览 18 次宿主运行。三组时间预算一致，未委派、超时和判分缺失都保留。评测以外的宿主提示词和默认路由保持不变。

## 0.25.0

- **自主决定是否委派。** 精简 Antigravity 插件规则，补充独立复现、排查和审查的例子。主 Agent 仍可自己完成任务。
- **查看收尾时间。** 宿主知道截止时间时，可通过单次请求或专用 MCP 进程传入。状态、提交和等待回执会显示剩余时间。到期也不会自动取消任务或缩短等待。
- **复核实际效果。** `submux bench cues` 可离线分别核算委派提示和时间提示的影响。两道真实题都重复运行独立组，保留超时、未调用和用量缺失。

## 0.24.0

- **核算端到端交付。** 用 `submux bench study` 离线对照 12 个仓库里主 Agent 独立执行、允许自主委派和明确要求委派的结果。报告保留未委派与超时，列出子任务完成情况、用量覆盖和统计区间。
- **复现实验。** SWE-bench 支持三组对照、固定校准集、逐次保存进度和独立 Docker 复评。公开导出排除提示词和补丁。日常使用方式与路由默认值不变。

## 0.23.0

- **打开控制台无需等 Agent 探测完毕。** 首次探测期间就能查看任务、保存偏好。进入 Agents 页可看各项进度，刷新时保留已有结果。
- **展开任务再读取输出。** 队列跳过本地 Skill 扫描和结果全文。完整快照和详情接口继续可用。
- **区分产物通过和按时交付。** `submux bench report` 单列判题异常、未知结果和用量覆盖。判题器报错不再计入胜负。架构审查补充了历史实验的适用范围。

## 0.22.0

- **复用主 Agent 的验收结论。** 开启自进化后，沿用已有计划更新，记录主 Agent 对已完成步骤的验收或退回。性能页分开展示验收、退回、撤回和未确认状态，用户评分单独保留。设置中可以单独关闭采集。计划和分工仍由主 Agent 决定。
- **按需刷新 Agent 目录。** 增量刷新只在后台重查过期、缺失或不可用的条目，等待时仍可查看上次结果。可调刷新周期，也可以强制重查单项或全部。
- **离线复核。** 用 `submux bench quality` 核算六次真实编码记录并回放采集逻辑，用 `submux bench refresh` 对比模拟环境下的全量和增量刷新。

## 0.21.0

- **同时看时间、用量和质量反馈。** 开启自进化后，本地复盘对照单人和双人分工。性能页展示两项变化与评价覆盖情况。主 Agent 保留候选分组和决定权。
- **按需刷新单个 Agent。** 目录逐项展示进度和耗时，Kimi、Pi、Qoder 并行检查版本和模型列表。修复独立 CLI 在等待重试期间提前退出的问题。
- **复现优化效果。** 运行 `submux bench objectives` 和 `submux bench catalog`。三道配对题按新建议分工后，执行者总 Token 减少 49.04%，总用时减少 23.61%，两侧均通过 24/24 项检查。其中一题耗时增加，真实全量目录探测也未提速。

## 0.20.0

- **先看队列。** MCP App 和网页控制台在后台加载 Agent 目录。慢请求返回前，下一次轮询会等待，避免一直显示连接中。
- **让新任务参考同一项目的实测结果。** 开启自进化后，不同范围的双人和单人对照可用于新任务。建议会标明节省的指标，保留原有候选分组，由主 Agent 决定。可单独关闭跨任务建议。
- **默认每天复盘一次。** 周期可设为 10 秒到 7 天，升级保留已有设置，重启延续上次复盘时间。自进化默认关闭。
- **复现实测。** 用 `submux bench startup` 和 `submux bench transfer` 验证。在三道未见的修改题中，驱动采纳建议后总 Token 减少 44.38%，耗时增加 14.48%，两个版本均通过全部 24 项外部断言。

## 0.19.0

- **看清每次运行的耗时。** 在性能页选择柱条，查看入队前、后端探测、路由、排队、执行、进程注册、首个事件和 Token 用量。关闭自进化也能查看。
- **自进化默认关闭。** 在设置页开启后，submux 会在本机定期复盘。相同范围的两组分工反复排队或输入开销偏高时，可建议交给一个执行者。主 Agent 保留决定权，无需额外调用模型。
- **本地历史异步入库。** 事件先批量写入文件，后台在支持的环境中建立 SQLite 索引，状态查询走内存。清空记录会一起清除两份数据和复盘结果。
- **复现验证。** 用 `submux bench history` 测量本机耗时，用 `submux bench evolution` 复算真实执行者对照。

## 0.18.0

- **用实测结果辅助委派。** 主 Agent 可通过 `task.comparison` 提供本地执行与委派的配对结果。建议结合验收、返工、耗时和 Token 用量，沿用现有校准设置，最终由主 Agent 取舍。
- **核对实际执行开销。** 等待结束后可查看去重后的运行次数、含排队的耗时和用量覆盖情况。结果仍由主 Agent 验收。
- **离线复现。** 运行 `submux bench benefit` 回放决策，或附上配对记录 JSON 文件比较五种策略。

## 0.17.0

- **判断一次委派是否值得。** 有可比耗时时，建议会计入交接、排队和验收成本。少量文件共用验收条件时可以一起完成。耗时信息可省略，取舍由主 Agent 决定。
- **按验收边界分组。** 用 `task.keepTogether` 指明哪些路径需要共同负责人。不同模块里的同名文件可以通过对应目录匹配测试，主 Agent 已确认的独立改动也能带上各自的测试。
- **离线复现。** 运行 `submux bench granularity`。新旧版本都能表达的 13 题，建议符合预期的数量从 9 题增至 13 题。另有 14 题覆盖新增的可选信息。

## 0.16.0

- **七种 Agent 统一支持任务引导。** 主 Agent 可向原任务追加要求。优先使用原生引导，其余适配器中断当前轮次后在原会话继续。回执标明实际投递方式，是否采纳仍需核实最终成果。
- **在设置中控制长任务。** 可调整实时引导的开启方式、是否允许中断后继续、进度检查间隔和输出摘要。默认按任务开启，普通任务保持原有行为。
- **离线复现引导测试。** 运行 `submux bench supervision`，对比相同的脚本化修正。最终结果命中新目标的适配器由 0.15.0 的 1 个增至 7 个。

## 0.15.0

- **保留主 Agent 的分工。** `submux_status` 可预览主 Agent 的计划，也可针对当前子任务给出技术分组建议。原来读取自动生成的 `recommendation.plan` 的调用方，请改为提交自己的 `plan`。并发容量只影响派发批量。
- **识别需要复核的成果。** 计划检查点提示依赖失效的已验收结果和范围重叠的步骤。用 `submux bench planning` 离线回放。
- **在同一轮引导 Codex。** 启动时传 `steerable: true`，通过 `submux_wait` 的 `watch: true` 定期检查进度，用 `op: "steer"` 向原任务传递修正。普通任务保留原执行方式。用 `submux bench supervision` 离线验证。

## 0.14.0

- **等待出错后可找回已接收的任务。** 单任务内联等待失败时保留原任务 ID 和会话 ID。用 `submux bench recovery` 离线模拟 8 次故障，保留原 ID 的回执从 0 份增至 8 份，没有重复启动。
- **按需获取精简建议。** `submux_status` 支持 `brief: true`。3 个固定样本的建议一致，返回字节数减少 51%。运行记录可区分准备阶段与实际登记子进程的时间。
- **核实委派是否发生。** 用 `submux bench delegation` 离线核算实测数据。`submux bench run composite --with-explicit` 对比宿主独立执行、自主委派和明确要求委派，记录 MCP 调用、进程、文件改动和测试。可选的 `--allow-submux-tools` 仅在隔离插件会话中授权三个指定工具，默认权限保持不变。

## 0.13.0

- **分工建议可一次提交。** 空闲槽位超过 12 时，每批最多推荐 12 项任务，分组保留全部独立路径。已有计划可分批推进，后续步骤仍留在计划中。
- **主控能核验子任务交付。** MCP 回执新增 `nextAction`，压缩后仍能提示未观察到改动、出现未声明路径或审计证据不足。宿主指引强调验证实际成果。
- **离线复现交付检查。** 用 `submux bench delivery` 和 Git 在本机模拟执行器。8 档并发中可执行的计划从 4 档升至 8 档。另有两道真实任务，候选版宿主按时完成 1 道，未观察到子任务执行。

## 0.12.0

- **安装后即可离线核算。** `submux bench` 用随包样本逐题计算通过数、按时交付数、用时和用量覆盖。新收录的三对复合任务里，接入组通过 1 道，独立宿主通过 3 道。样本中没有观察到子任务执行。
- **复跑并比较两个版本。** `bench run` 支持复合任务和 SWE-bench Verified，`bench grade` 可用保存的补丁单独复评。用 `bench export` 导出不含代码和自由文本的记录，用 `bench compare` 查看同协议下的逐题变化和对照组波动。
- **减少智能路由的等待。** 已配置的守护进程预热、智能派发和预览会跳过已禁用的后端。保留手动规则和完整诊断。用 `submux bench probes` 在本地模拟慢后端并验证派发结果。

## 0.11.0

- **一次派发多个任务。** `submux_run({ runs, requestId })` 支持一组独立任务共用一次等待。部分失败时保留已接单回执，记录留存期间可以按原顺序重试同一请求。
- **分段取回长结果。** 大响应保留任务回执，使用 `submux_wait` 和返回的偏移量继续读取。指定工作目录后，状态查询只列出当前工作区明细，同时保留全局负载。
- **Antigravity 按需获取分工建议。** 可选插件规则指向实时策略，小范围只读检查可由宿主直接完成。仓库新增配对评测脚本，已有补丁可单独评分。

## 0.10.1

- **减少派发前的等待。** 配置初始化后，查询分工建议、计划进度或指定 `includeModels: false` 时跳过后端探测和已结束任务记录。需要模型列表时复用同一次查询的结果。控制台仍保留完整历史。

## 0.10.0

- **派发前先判断分工。** 给 `submux_status` 传入任务，可获得宿主直接处理、单次委派或分步计划的建议。已有计划可按 ID 查询下一步、待验收结果和失败项。预览不启动任务，可选 Skill 从实时配置读取策略。
- **按意图和同类历史路由。** 区分只读审查、调研、代码修改与测试执行。可比样本达到门槛后，结合完成情况、反馈、耗时和 token 用量选型。单次超时不再拖累无关任务。
- **回放分开统计分类与资源匹配。** 同一组 16 题逐题展示场景、复杂度、联合命中和档位与权限满足情况。无法分配的题目保留错误原因，样本不完整时省略整组资源估算与档位偏差率。

## 0.9.0

- **一次安装，按需接入。** 全局安装后，`submux init` 默认记录 Node 和包入口的绝对路径。可用 `--no-skill` 只接入 MCP，用 `submux doctor --hosts-only` 检查宿主。升级 npm 包后，运行 `submux update --dry-run` 预览受管文件同步。保留自定义命令、源码链接和本地修改。
- **派发重试可复用回执。** 单任务传入 `requestId` 后，相同请求可找回原任务，守护进程重启后仍有效。清理任务记录会同时清除重试保护。续接原生会话前核对工作区、后端和可观测的 CLI 安装信息。
- **保护进行中的工作。** 有待处理请求、排队或运行中的任务，或旧服务不支持条件关闭时，推迟切换。任务结束后请关闭旧客户端。派发时重新核对权限和禁用状态。多窗口保存时检查配置版本，冲突的规则或模型草稿可保留供复制。
- **按真实能力传递推理档位。** OpenCode 根据本机 CLI 的语法传递已探测到的变体，Kimi 提供 `default`。若原来保存的档位不受支持，请重新选择可用档位。
- **纠正执行统计。** 未启动的任务仍计入队列总量，排除在模型校准之外。仓库新增按原始任务配对的对比脚本，可比较直接执行、宿主原生委派和 submux 三种方式。

## 0.8.1

- **计划同步事务性、批量取消顺序与步骤生命周期加固。** 修复 [`src/daemon/scheduler.ts`](src/daemon/scheduler.ts)、[`src/daemon/server.ts`](src/daemon/server.ts)、[`src/daemon/store.ts`](src/daemon/store.ts) 与 [`src/shared/schema.ts`](src/shared/schema.ts) 中的多项高并发边界竞态：
  - 动态重规划（`skipStepIds`、`supersedeStepIds`、`updateSteps`、`appendSteps` 或重声明）触发批量取消时，先在同 Tick 同步摘除所有待取消 `queued` 任务（延迟 `pump()`），再并行终止 `running` 进程，彻底杜绝释放并发槽瞬间误启动待取消排队步骤。
  - 在提交内联 `plan` / `planPatch` 前统一完成会话存在性、单请求唯一 `planId`、重复 `stepId` 校验、步骤数上限与已跳过/已替代/并发清理状态（`409`）预检，并将计划提交与新任务 `enqueue` 收敛到同一同步事件循环 Tick 内原子完成。
  - 修复对历史失败尝试提交评价反馈时覆盖最新尝试 `latestRunId` 的问题、补齐先跑完任务后声明计划的终态回填、识别同波次步骤顺序及 `writePaths` 重声明变更、启动加载时重算 `completed + cancelled` 混合终态计划状态，并放宽持久化 Schema 的长路径（`>260` 字符）、纯空白文件名与 `>64` 步计划重载兼容上限。
- **文件系统大小写/Unicode/悬空软链写锁等价判定与子目录 `writePaths` 基准对齐。** 加固 [`src/daemon/workspace-lock.ts`](src/daemon/workspace-lock.ts) 与 [`src/adapters/types.ts`](src/adapters/types.ts)：
  - 新增基于目录 inode 探测的大小写不敏感卷识别（默认 macOS APFS 与 Windows）、macOS APFS Unicode NFC/NFD 等价归一化以及指向待创建文件的最多 16 跳符号链接追踪，防止通过大小写、重音编码或软链别名对同一物理文件并发取得两把写锁。
  - 从仓库子目录启动任务时将写集契约头路径格式化为相对当前 `cwd` 的精确路径；区分步骤声明写集归一化标记（`writePathsNormalized`）与单次运行临时 `writePaths` 覆盖，确保子目录重试与重声明 `writePaths: []`（回退 `repo-exclusive` 整仓锁）行为始终一致。
- **不可信 Git 配置隔离与写集哈希审计真实性加固。** 加固 [`src/daemon/write-set-ledger.ts`](src/daemon/write-set-ledger.ts) 与 [`src/daemon/repo-facts.ts`](src/daemon/repo-facts.ts)：
  - 守护进程侧 `git status` / `git diff` 显式禁用 `core.fsmonitor`、外部 diff/textconv（`--no-ext-diff --no-textconv`）与子模块递归（`--ignore-submodules=all`），前置拦截包含 `[filter]` / `[include]` / `worktree` 的不可信本地 `.git/config`，并改用校验祖先链路的 `O_NOFOLLOW` 文件描述符读取（纳入八进制权限位 `fstat.mode & 0o777` + SHA-256）及规范化 `realWorkspaceKey`（兼容 macOS `/var` → `/private/var`）。
  - 完整审计 `git mv` 重命名源路径与权限位变更；新增 `auditStatus: "verified" | "unverified"`，非 Git 目录或超限快照如实标记为「未覆盖」而非误报审计通过；修复 `collectRepoFacts` 在 `targetPaths: ["."]` 根目录及超长模块名下的统计过滤。
- **`< 512 KiB` MCP 快照保底压缩与 `QueueView` 详情合并修复。** 升级 [`src/mcp/server.ts`](src/mcp/server.ts) 与 [`ui/src/views/QueueView.tsx`](ui/src/views/QueueView.tsx)：
  - 步骤裁剪按 `running` > `queued`/`failed` > `planned` > 近期历史四级优先级保底，并新增紧凑队列运行态压缩层，确保 `420+` 并发活跃任务及第 `64` 步之后的活跃 `Host 直做` 步骤均完整保留且总载荷严格 `< 512 KiB`。
  - 仅带 `planId` 未绑定步骤的任务在计划卡内独立展示于「未绑定步骤关联任务」泳道（支持随时检视与停止），解耦计划步骤面板与独立任务卡片的详情拉取，并防止快照裁剪字段覆盖 `app_get_run_detail` 返回的完整写集与候选评分。

## 0.8.0

- **声明式滚动任务图与执行期动态重规划（`Plan → Wave → Step → Run Attempt`，严守 5 个 MCP 工具零额外往返）。** 在 [`src/shared/schema.ts`](src/shared/schema.ts)、[`src/daemon/store.ts`](src/daemon/store.ts) 与 [`src/daemon/scheduler.ts`](src/daemon/scheduler.ts) 中新增持久化任务计划模型：
  - 复合任务首包 `submux_run` 可同传 `plan` + `stepId` 原子建图并入队（0 额外前置往返），支持通过 `submux_run({ op: "sync_plan", ... })`（`POST /api/plans/sync`）同步 `Host 直做` 步骤与 `accepted` 主脑验收态，无缝兼容上层多阶段研发编排流的任务表 1:1 透传与原生主 Agent 三大标准拆解范式。
  - 支持未知根因场景下的 `horizon: "rolling"` 滚动规划（拒绝预编假步骤）与 `planPatch` 增量演进（`appendSteps`、`updateSteps`、`skipStepIds`、`supersedeStepIds`、`setHorizon`）；当用户中途纠偏或探查推翻旧步骤时，**原子取消已跳过/替代步骤绑定的排队及运行中子任务**并释放槽位与写锁，完整记录 `revisions` 演进时间轴。
  - `submux_status` 新增结构化 `delegationGuide`（`<= 2` 文件 / `<= 200` 行直做门槛与三大拆分范式）和 `activePlans`，同步更新 [`plugins/shared/skills/submux/SKILL.md`](plugins/shared/skills/submux/SKILL.md)；`clearFinished()` 与 `512 KiB` MCP 快照裁剪均完整保留进行中计划的步骤摘要，确保进度永不倒退。
- **`QueueView` 任务队列白盒泳道图与三问检视面板。** 升级 [`ui/src/views/QueueView.tsx`](ui/src/views/QueueView.tsx) 为先聚合后分页的三态统一视图（`Plan` 任务图卡 / `Batch` 并行批次卡 / 独立 `Run` 卡）：
  - 基于 CSS 容器查询自适应的波次泳道（宽屏同波次横向并排、窄侧边栏自动单列堆叠），同屏呈现 `Host 直做` 与 `Submux 委派` 分工、虚线滚动规划尾栏、`Rev N` 动态演进折叠抽屉与已跳过/替代步骤折叠区。
  - 点击任意步骤原地展开**三问白盒检视面板**：① **此刻为何排队**（调度器 `pump()` 原生输出 `write_lock_active` / `write_lock_starvation_guard` / `backend_limit` / `global_slot_full` / `session_fifo`，支持点击 `↗` 一键定位阻塞占用者）；② **分工与隔离范围**（锁等级、强制/协作范围徽章、声明 `writePaths` 与事后哈希越界审计结果）；③ **为何选此模型**（仓库事实探针命中项、异构交叉审查标记与候选评分对比），下方无缝衔接只读流式对话视图。
- **仓库事实复杂度探针与窄分差异构交叉审查。** 新增 [`src/daemon/repo-facts.ts`](src/daemon/repo-facts.ts)（`collectRepoFacts`），纯本地统计目标文件数/总行数、高敏路径（`auth/security/lock/scheduler/schema/migration`）以及排除 lockfile 与构建产物噪音的真实 Git Diff 规模（工作树干净时自动回退读取 `@{upstream}...HEAD` 或 `HEAD~1..HEAD` 已提交分支变更）；`review` 场景支持 `preferDifferentVendorFrom`，在满足能力下限且与榜首分差 `<= 0.04` 时给予 `+0.025` 异构交叉审查优选加分，并修复沙盘预览未显式传 `cwd` 时误扫守护进程目录的问题。
- **分级写集锁（`writePaths`）与活跃写集哈希越界账本。** 升级 [`src/daemon/workspace-lock.ts`](src/daemon/workspace-lock.ts) 并新增 [`src/daemon/write-set-ledger.ts`](src/daemon/write-set-ledger.ts)：显式声明不相交 `writePaths` 的 `workspace-write` 任务现可在**同一 Git 工作树内真正并行执行**（`shared-cooperative` 锁：`qoder` 自动追加 `--disallowed-tools Bash`、`pi` 使用无 Shell 工具集、全适配器自动注入写集边界契约头，并在任务结束时通过 SHA-256 脏文件指纹账本审计是否越出声明写集）；`workspace-exec` / `full-access` 始终保持整仓独占锁（`repo-exclusive` / `worktree-isolated`），彻底杜绝构建产物与 `.git/index.lock` 冲突。

## 0.7.4

- **模型排行榜表格重构为等高整齐样式（支持按需展开多档深度）。** 优化 [`ui/src/views/ProfilesView.tsx`](ui/src/views/ProfilesView.tsx) 与 [`ui/src/styles.css`](ui/src/styles.css) 中的「仅已接入」与「完整榜单」表格：所有条目保持严格等高（桌面端统一 `62px`），拆分独立的「最优深度」列与 `+N` 按需展开抽屉（点击展开全部实测思考深度，默认不撑高表格行），补充综合分迷你进度条、更宽的「来源」列以及右对齐「实测」列，并兼容中窄屏与移动端无溢出显示。
- **Agents 模型目录按评测分固定排序，手动开关不再跳行。** 修改 [`ui/src/views/AgentsView.tsx`](ui/src/views/AgentsView.tsx) 的排序逻辑：改为按不受手动开关影响的自然 Top-N 分层与评测综合分降序排列，不再按当前 `eligible` 开关状态动态重排；手动开启或关闭模型时条目位置纹丝不动、仅在原地平滑切换开关与状态徽章，同时优化「本机实测」列宽与不折行排版。

## 0.7.3

- **修复手动开关模型后瞬间回补 Top-N 的问题。** 修复 [`src/shared/candidate-pool.ts`](src/shared/candidate-pool.ts)，使同供应商 Top-N 排名与代际上限不再因用户手动关闭模型而重排：关闭 Top-N 内的模型会严格按用户意愿收缩候选池（例如 `4/12 → 3/12 → 1/12 → 0/12`），绝不再自动顺延启用旧代或低顺位模型；用户已手动关闭模型时不再触发 `fallback_only_available` 强行兜底。同时修复 [`src/daemon/capability-catalog.ts`](src/daemon/capability-catalog.ts) 仅开关模型或思考深度时误将来源标签改为「自定义评分」的问题，保留其真实榜单/内置先验来源。
- **修复 `agy` 与 `qoder`（及多 CLI）探测超时与误报「未登录供应商」。** 全面加固 [`src/adapters/agy-cli.ts`](src/adapters/agy-cli.ts)、[`src/adapters/qoder-cli.ts`](src/adapters/qoder-cli.ts)、[`src/adapters/process-utils.ts`](src/adapters/process-utils.ts)、[`src/adapters/types.ts`](src/adapters/types.ts) 及 `grok` / `kimi` / `opencode` / `pi` 适配器：
  - 将远程拉取模型列表的超时由 `8s`/`12s` 放宽至 `20s`，对瞬时超时、网络抖动、空输出及偶发 OAuth 刷新竞争自动重试 1 次。
  - 彻底区分超时/网络异常与未登录状态，不再将 `qoder --list-models` 或 `agy models` 的超时/网络错误误判为 `unauthenticated`；同时修正 `formatProbeFailure` 提示文案，模型列表超时准确显示 `model list check` 而非 `version check`。
  - 瞬时错误缓存 TTL 从 `60s` 缩短至 `5s`，后台 TTL 刷新遇瞬时网络异常时保留最近一次有效 `ready` 状态（手动点击「重新探测」仍返回实时结果，真实登出仍如实报告未登录），并发强制探测自动去重，并补齐 `agy --version` 版本号显示。

## 0.7.2

- **首次运行动态选配（彻底解除非 Codex 用户硬编码）。** 新增 [`src/daemon/config-seed.ts`](src/daemon/config-seed.ts)：首次启动且本地尚无 `~/.submux/config.json` 时，`DaemonServer` 在首轮探测完成后自动按本机已就绪的一期 CLI、实测模型目录、支持的思考深度与权限边界初始化默认目标和 4 条内置路由规则；对已有用户配置严格保持只读、绝不覆盖。
- **模块化 `plugins/` 与 `src/hosts/` 宿主机抽象 + 跨宿主控制台唤起。** 将原先单宿主的 `plugin/` 与单文件安装逻辑重构为与 `src/adapters/` 对称的 [`src/hosts/`](src/hosts/) 注册表架构与顶层 [`plugins/`](plugins/) 分宿主插件目录（清晰列出 **Antigravity**、**Codex**、**OpenCode**、**Kimi Code**、**Grok Build** 与 `shared/` 公共资产）；为 `submux_open_ui` 增加 `openBrowser` 参数，MCP Apps 图形宿主（Antigravity IDE、Codex Desktop App、OpenCode Desktop/Web）原生内嵌面板，终端 CLI 宿主一键安全打开 Web 控制台且不泄露 Token。
- **任务队列分页、检索与 2 行紧凑预览。** 优化 [`ui/src/views/QueueView.tsx`](ui/src/views/QueueView.tsx)，新增每页 5 条分页栏、顶部任务/模型/目录搜索过滤、折叠卡片 2 行 Prompt/错误截断（点击即可展开完整对话详情）以及窄屏自适应布局。
- **实测思考深度曲线校准与 Pi 过期 OAuth 剔除。** 对齐真实多档评测曲线重新校准 [`src/shared/routing-score.ts`](src/shared/routing-score.ts) 的思考深度衰减与耗时/成本乘数，并对仅测单档（`max`）的远距外推引入保守置信惩罚，彻底修复旧代模型靠虚高外推压过当代实测模型的问题；去掉 `PiCliAdapter` 中 `pi auth check --json` 的 `--no-refresh`，自动过滤已失效 OAuth 供应商。
- **6-CLI 真实 `resume`/`cancel` 回归与 `3×` 高置信度复测。** 完成本机 6 个已登录一期 CLI（`agy`、`codex`、`kimi`、`opencode`、`pi`、`qoder`）真实双轮 `resume` 与中途强制取消（零残留子进程）验证及 `grok --help` 全参数审计；将开源基准升级至 **`3×` 独立交替复测（36 组配对 / 72 次真机 Codex 执行）**：通过率精确持平 `34/36 (94.4%)`、总耗时 **`-18.1%`**（`25/36` 更快，$p = 0.029$）、输出 Token **`-29.2%`**（`34/36` 更低，$p < 10^{-6}$）、同族归一化成本 **`-8.3%`**、Treatment 零超时；同步新增 12 题多 CLI 混合池真机评测（`qoder` / `codex` / `agy` 跨 3 CLI 路由通过 `11/12`）与亮/暗双版 SVG 基准图。

## 0.7.1

- **修复 Agents 模型目录表头文字重叠与滚动穿透。** 将 `.smx-model-table` 由纵向挤压的 flex 容器改为 block 布局，为粘性表头 `.smx-model-table-head` 补齐 `z-index: 4` 与多层不透明底色（彻底消除禁用行 `opacity < 1` 层叠覆盖及半透明宿主主题变量下的滚动穿透），并为其余限高滚动列表统一补齐 `flex-shrink: 0`。
- **修复路由费用/耗时估算倒挂并校准能力门槛。** 将 `estimateBenchmarkCostUsd()` 与 `estimateBenchmarkWallSec()` 改为锚定至最近实测档位按倍率单调缩放（修复仅测得 `max` 时反算出 `xhigh > max` 的倒挂问题）；校准 `review/high`、`review/extreme` 目标思考深度与五档 `capabilityFloors`，避免 `balanced` 档因旧代 `max` 失控多烧 Token，同时补齐英文单文件定位规则信号。
- **平滑清理旧配置残留后端。** `RoutingConfigSchema` 解析时自动剔除一期前已移除的 `claude` / `omp` / `gemini` / `qwen` 残留项并去重 `disabledBackends`，升级后不再出现虚高的自定义项计数。
- **开源可复现 `N = 12` 同族模型基准评测套件。** 新增 [`benchmarks/run-same-family.mjs`](benchmarks/run-same-family.mjs)、独立 `mini-ledger` 测试固件与全量原始结果（`benchmarks/results/same-family-v0.7.1.json`）：同族 Codex 24 轮交替实测在保持相同 `91.7% (11/12)` 通过率下，总耗时 **`-25.4%`**（中位数 **`-27.7%`**，11/12 题更快）、输出 Token **`-38.3%`**、同族归一化花费 **`-25.1%`**。

## 0.7.0

- **聚焦一期主/子 Agent 支持边界（100% 真机端到端验证）。** 正式收敛为 **5 组主 Agent**（`Antigravity / agy CLI`、`Codex / Codex CLI`、`Kimi Code / Kimi Code CLI`、`Grok Build`、`OpenCode`，均支持 `submux init --target <host|all>` 幂等一键接入）与 **7 个子 Agent CLI**（`agy`、`codex`、`kimi`、`grok`、`opencode`、`pi`、`qoder`），移除未真机验证的适配器（`claude`、`omp`、`gemini`、`qwen`）与宿主（`claude`、`cursor`）。
- **新增 `agy`（Antigravity CLI）与 `grok`（Grok Build）适配器。** 实现 `AgyCliAdapter`（自动聚合 `*-low/medium/high/xhigh` 思考深度变体、流式 NDJSON、`--resume` 续接与用量统计）和 `GrokCliAdapter`（真实鉴权探测 + `--output-format streaming-json` 执行），并补齐 `xAI / Grok` 供应商归类与内置能力先验。
- **候选池默认筛选可调与一键重置默认。** 将默认同供应商 `topModelsPerProvider` 由 `2` 调升至 **`4`**（默认涵盖最新与次新代，如 `gpt-6.2-*` 与 `gpt-6.1-*`）；在 **设置** 页新增独立的「候选池与默认筛选」面板（可调 `Top 1..6` / 全部、Pareto 深度裁剪开关、以及显示当前自定义项数的一键「重置为默认」），并在 **路由策略** 页、**Agents** 顶栏与单个自定义模型行均提供一键恢复默认。
- **控制台细节修复。** 统一「候选池」与「榜单激活池」的模型去重口径，消除计数偏差；修复英文只读对话记录步骤中的单复数格式（`1 file` / `1 tool`）。

## 0.6.0

- **三层候选池精选治理（Agent × 同供应商 Top-N × Pareto 思考深度裁剪）。** 在 **Agents** 页可一键控制任意 Agent 是否参与智能路由（`routing.disabledBackends`），手动钉选或排除单个模型（`enabledForAuto` / `disabledForAuto`），并点击单个思考深度胶囊单独启停（`enabledEfforts`）。
- **基于评测数据的默认取优。** 默认按模型供应商分组取 **Top 2**（`topModelsPerProvider = 2`），自动过滤跨代旧模型与未上榜模型；默认开启 **Pareto 深度裁剪**（`pruneInferiorEfforts = true`），依据公开评测的花费、耗时与得分自动剔除 Pareto 劣势、高耗低效以及极端的 `minimal` / `ultra` 档位。
- **五档量化性价比路由引擎。** 将路由偏好升级为**省钱优先**（`economy`）、**速度优先**（`fast`）、**均衡性价比**（`balanced`）、**效果优先**（`quality`）与**旗舰拉满**（`flagship`）五档，透明展示权重、参考美元预算与复杂度最低能力门槛 `Q_floor`，并加入复杂度动态权重偏移、邻近实测深度相对曲线锚定、官方原生 CLI 亲和度，以及首轮即生效的超时降权与缓存命中率校准。
- **回放评测新增相对成本倍率。** `submux replay` 与控制台**回放评测**卡片新增展示优化前后的相对成本倍率，与匹配率、过度思考率、相对耗时共同构成完整量化对比。
- **调度器与适配器边界加固。** 修复 `ensureAllBackendsProbed()` 缓存 TTL 刷新失效、超时任务保留流式已观测 `usage` 用量、同会话排队轮次防只读插队、CLI 退出码 0 伴随流式错误事件时的正确失败判定，以及空 `{}` `.credentials.json` 覆盖 Claude 明确 `loggedIn: false` 的探测缺陷。

## 0.5.0

- **触发方式与路由方式正交解耦。** 将**何时委派**（`triggerMode`：`explicit` / `auto`）与**如何路由**（`routing.mode`：`rules` / `smart`）彻底分离，支持「仅显式触发 + 智能路由」与「自动触发 + 路由表」自由组合。
- **路由表未命中策略显式化。** 新增 `routing.unmatchedPolicy`（`smart` / `default` / `reject`），在路由表模式下内置默认兜底目标编辑器，并在切到智能路由时完全隐藏静态规则列表。
- **控制台信息架构统一。** 统一顶栏与各模块术语（`路由策略`），将「主 / 子协作分工」收口到触发与协作面板，清理 Agents 页重复的榜单选择器，并为模型排行与 Agent 模型目录全面补齐每页 10 条分页。

## 0.4.1

- **模型排行与 Agent 模型目录分页。** 用每页 10 条标准分页替代只增不收的 `+N` 展开方式。
- **回放评测就地展示明细。** 回放对比卡片紧邻按钮就地展示，并支持展开查看全部 16 条标准用例的前后分配差异。
- **多宿主接入按需选择。** 设置页改为 8 宿主下拉切换，仅展示当前所选宿主的一键命令与 MCP 配置片段。

## 0.4.0

- **全量接入 9 个 Agent CLI 后端与三态登录检测。** 完整覆盖 **Codex CLI**、**Claude Code**、**Pi**、**OMP**、**OpenCode**（内置免费模型计为已就绪）、**Gemini CLI**、**Kimi Code**、**Qwen Code** 与 **Qoder CLI**，真实区分「已就绪」「未登录供应商」「未安装」「运行异常」并严格遵守只读隔离边界。
- **守护进程版本向上兼容检查。** 将 `isDaemonVersionCompatible()` 升级为 semver `>=` 判定，避免旧版常驻 MCP 进程误杀或反复降级新版 `submuxd`。
- **决策源保存态高亮与榜单精简。** 明确区分已生效与待保存状态，精简榜单右侧冗余深度列。

## 0.3.2

- **多公开评测源切换与双视图榜单。** 支持在 **Artificial Analysis Coding Agents**（含分深度得分、耗时与美元花费）、**LMArena Coding**、**SWE-bench Verified**、**LiveCodeBench** 与自定义 JSON/CSV URL 之间自由切换，并支持「仅已接入」与「完整榜单」双视图。
- **主 / 子协作分工与路由试测。** 新增「主思考 · 子执行」「主分派 · 子全权」「协同参与」三种协作模式，以及不实际执行的干跑**路由试测**（`submux preview` 及界面入口）。
- **通用本机 Agent 技能发现。** 移除硬编码分类技能名，自动扫描本机已安装技能并交由宿主 Agent 按其自身 `SKILL.md` 规范调用。

## 0.3.1

- **只读对话式任务详情视图。** 重构任务队列详情页，按只读对话样式展示委派提示词、可折叠执行步骤与格式化回复，原始事件流按需展开。
- **修复决策源表单轮询重置与透明排行。** 修复 2.5 秒轮询重置未保存表单草稿的问题，并在智能路由下公开展示模型排行与可信来源标签。

## 0.3.0

- **智能自动路由引擎与能力矩阵。** 新增可插拔任务分类器（双语确定性规则、外部 HTTP 通用/System One 协议、本地 stdio 命令 Hook）、内置与可同步能力先验矩阵、基于 `telemetry.ndjson` 的贝叶斯自校准、Agents 页自定义评分，以及 `submux replay` 量化回放评测。

## 0.2.0

- **全链路决策可观测与本机埋点账本。** 新增脱敏追加日志 `~/.submux/telemetry.ndjson`，完整记录路由来源、宿主覆盖、权限钳制、候选对比、排队/首字/运行耗时与一键结果反馈，并在 Agents 页展示分模型与深度的实测数据。

## 0.1.1

- **安全与边界缺陷加固。** 修复相对 Codex 路径、鉴权前畸形 URL 解析、异步探测后配置重校验、512 KiB MCP 快照结构化保活裁剪以及 Windows 跨盘符路径测试断言等 5 处问题。

## 0.1.0

- **首个可用版本发布。** 提供本地回环守护进程 `submuxd`（`127.0.0.1` + `0600` 锁文件鉴权 + 空闲自动退出）、无队头阻塞的工作区写锁并发调度器、`CodexCliAdapter`、SEP-1865 MCP App（`ui://submux/app.html`）与 `submux ui` 双模中英文控制台、`submux init` 多宿主初始化、`submux doctor` 诊断及 macOS / Linux / Windows 跨平台 CI。
