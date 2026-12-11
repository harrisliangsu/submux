<p align="center">
  <img src="plugin/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>别再把旗舰模型和满血思考深度浪费在简单子任务上。</b><br>
  在一个对话里自动调度本机已登录的 <b>Claude Code、Codex、OpenCode 等 9 个 AI CLI</b>，按任务难度精准匹配模型与思考深度——内置原生 MCP App 与 Localhost Web 控制台。
</p>

<p align="center">
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/badge/%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC-000000?style=for-the-badge&logo=github&logoColor=white" alt="查看最新版本"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/submux"><img src="https://img.shields.io/npm/v/submux?color=CB3837&logo=npm&logoColor=white" alt="npm"></a>
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/github/v/release/harrisliangsu/submux?color=black" alt="最新版本"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22+">
  <a href="https://github.com/harrisliangsu/submux/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/harrisliangsu/submux/ci.yml?label=%E6%9E%84%E5%BB%BA%E7%8A%B6%E6%80%81" alt="构建状态"></a>
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MIT-blue" alt="MIT 开源许可"></a>
  <a href="https://github.com/harrisliangsu/submux/stargazers"><img src="https://img.shields.io/github/stars/harrisliangsu/submux?label=%E6%98%9F%E6%A0%87&color=black" alt="GitHub 星标"></a>
  <a href="https://github.com/harrisliangsu/submux/releases"><img src="https://img.shields.io/github/downloads/harrisliangsu/submux/total?label=%E4%B8%8B%E8%BD%BD%E9%87%8F&color=black" alt="下载量"></a>
  <a href="https://github.com/harrisliangsu/submux/issues"><img src="https://img.shields.io/github/issues/harrisliangsu/submux?label=%E9%97%AE%E9%A2%98&color=black" alt="待处理问题"></a>
  <a href="https://github.com/harrisliangsu/submux/commits/main"><img src="https://img.shields.io/github/last-commit/harrisliangsu/submux?label=%E6%9C%80%E8%BF%91%E6%8F%90%E4%BA%A4&color=black" alt="最近提交"></a>
</p>

<p align="center">
  <sub><b>macOS · Linux · Windows</b> · Node.js 22+ · <a href="README.md"><b>English</b></a> · <b>简体中文</b> · <a href="README.zh-Hant.md"><b>繁體中文</b></a> · <a href="README.ja.md"><b>日本語</b></a> · <a href="README.ko.md"><b>한국어</b></a> · <a href="README.ru.md"><b>Русский</b></a></sub>
</p>

<p align="center">
  <img src="docs/images/demo.gif" width="800" alt="submux 24 秒实机演示：五档性价比智能路由、实时路由试测、9 个本地 AI CLI 候选池与 Pareto 深度裁剪、任务队列缓存指标与只读过程流、多宿主接入">
</p>

- **一个本地守护进程，打通所有宿主**——将 **Antigravity**、**Codex CLI**、**Claude Code**、**Cursor**、**OpenCode**、**Pi / OMP** 或任意标准 stdio MCP 客户端接入同一个本地 `submuxd`，统一管理并发上限、FIFO 排队与同工作区写锁。
- **内置 9 个 Agent CLI 后端，真实校验登录态**——自动区分「已就绪」「未登录供应商」「未安装」「运行异常」，覆盖 Codex CLI、Claude Code、Pi、OMP、OpenCode、Gemini CLI、Kimi Code、Qwen Code、Qoder CLI，未登录不会误选，也不静默降级。
- **三层候选池治理 + 五档量化性价比引擎**——支持按 Agent、同供应商 Top-N 模型、Pareto 裁剪后的思考深度三层精细开关，并在**省钱优先 / 速度优先 / 均衡性价比 / 效果优先 / 旗舰拉满**五档之间量化权衡，结合公开评测与本机实测持续自校准。
- **纯本地运行，零明文密钥**——严格监听 `127.0.0.1` 并使用 `0600` 权限锁文件 Bearer Token 鉴权，子进程全部 `shell: false`，配置文件不存 API Key，直接复用你本机已有的 CLI 登录与订阅。

<p align="center">
  <sub>如果 submux 帮你更稳、更省地编排多 Agent 子任务，点个 ⭐ 能让更多人发现它。</sub>
</p>

---

## 快速开始（一行命令开箱即用）

需要 **Node.js 22 或更高版本**。

```bash
# 1. 一键接入宿主 Agent（antigravity | codex | claude | cursor | all；可加 --dry-run 预览）
npx -y submux init --target all

# 2. 环境自检并打开本地 Web 控制台
npx -y submux doctor && npx -y submux ui
```

也可全局安装：`npm i -g submux`，之后直接使用 `submux init --target all` 与 `submux ui`。

在 **Antigravity** 中，可直接在左侧边栏（`Plugins → Submux`）或右侧辅助栏（`aux_pane`）原生打开控制台，也可随时点击右上角 **Web 版 ↗** 在独立浏览器窗口中查看。

更多宿主（OpenCode、Pi / OMP、Gemini / Qwen / Qoder / Kimi 及通用 MCP 客户端）接入方式见 [docs/host-setup.md](docs/host-setup.md)。

---

## 为什么必须做候选池治理与分档路由（诚实实测）

在 4 题同口径实测（精确代码调研、3 路并发只读审计、隐藏回归测试 Bug 修复、18 项隐藏边界单测规范编码）中，**把本机全部探测模型不加筛选地放进自动路由反而会拉垮稳定性**——完成率掉到 50%（极轻模型 0 次工具调用直接幻觉 + 慢后端并发超时）。开启 **同供应商 Top-2 + Pareto 思考深度裁剪 + 五档均衡性价比路由** 后，完成率重回 100%，对比单旗舰满血基线总耗时与参考花费显著下降：

| 配置组 | 候选池规模 | 四题有效完成率 | 四题总墙钟耗时 | 输出 Token | 等单价参考花费 |
|---|---:|---:|---:|---:|---:|
| 单旗舰满血（`xhigh`）对照组 | `1` 模型 | `100% (4/4)` | `1,062s`（`17m 42s`） | `213.4k` | `1.00x`（`$6.87`） |
| 全量未筛选多 Agent 池（`v0.5`） | `397` 组合（6 CLI） | `50% (2/4)` *（幻觉 + 超时）* | `724s` *（2 题失败）* | — | — |
| **submux `v0.6`（均衡性价比 · Codex 池）** | **`8` 精选组合** *（6 CLI 全开为 `87`）* | **`100% (4/4)`** *（12/12 真缺陷 + 18/18 隐藏单测）* | **`226s`（`3m 46s`，快 `4.7x`）** | **`11.2k`（`-94.7%`）** | **`0.19x`（`$1.30`，省 `81.1%`）** |

> **诚实口径说明**：路由层本身不会变魔术让同一个模型变快或变便宜。真实收益来自 **① 避免简单调研和常规编码继续烧旗舰 `xhigh` 思考 Token**、**② 将专精任务分流给提示词缓存命中率高达 `75%–93%` 的本地 CLI**、以及 **③ 通过 Top-N 与 Pareto 裁剪清掉旧模型与低效深度档的噪音**。

---

## 核心特性

### 触发方式与路由方式正交解耦
- **独立控制**——**何时委派**（`仅显式触发` / `自动触发`）与**如何选型**（`智能路由` / `路由表`）完全解耦，可自由组合。
- **明确的未命中策略**——使用路由表时，未命中规则的任务可显式配置为：回退智能路由、回退默认兜底目标（可直接在界面编辑 Agent / 模型 / 深度），或严格拒绝交还宿主自行处理。
- **主 / 子协作分工**——支持**主思考 · 子执行**（`host-plan-sub-exec`）、**主分派 · 子全权**（`sub-full`）与**协同参与**（`collaborative`），动态对齐子智能体的目标思考深度。

### 三层候选池精选与五档量化性价比引擎
- **按 Agent / 模型 / 思考深度逐层启停**——在 **Agents** 页可一键开关任意 Agent 是否参与智能路由，手动钉选或排除单个模型，并点击每个思考深度胶囊（`low`..`max`）单独启停。
- **基于评测数据的智能默认**——按模型供应商分组，默认启用**同供应商 Top 2**（自动过滤旧代模型与未上榜模型），并默认开启 **Pareto 深度裁剪**，依据公开评测的花费、耗时与得分曲线自动剔除被严格支配或高耗低效的思考档位。
- **五档性价比调节与量化验证**——提供**省钱优先**（`economy`）、**速度优先**（`fast`）、**均衡性价比**（`balanced`）、**效果优先**（`quality`）与**旗舰拉满**（`flagship`）五档，透明展示权重、参考美元预算和复杂度最低能力门槛 `Q_floor`，并内置**路由试测**与 **16 用例回放评测**（输出匹配率、过度思考率、相对耗时与相对成本倍率）。
- **多评测源切换与可插拔分类器**——支持按需同步 **Artificial Analysis Coding Agents**、**LMArena Coding**、**SWE-bench Verified**、**LiveCodeBench** 或自定义 JSON/CSV URL；任务分类支持内置规则（`0ms`）、本机已安装 Agent 技能、外部 HTTP 服务或本地命令 Hook。

<p align="center">
  <img src="docs/images/routing-console.png" width="760" alt="submux 智能路由控制台：五档性价比选择、三层候选池治理与公开评测榜单">
</p>

<p align="center">
  <img src="docs/images/agents-console.png" width="760" alt="submux Agents 页：9 个 Agent CLI 就绪态、智能路由开关、同供应商 Top-N 标签与可点击思考深度胶囊">
</p>

### 并发安全隔离、端到端可观测与双模控制台
- **无队头阻塞的工作区写锁**——基于 `realpath` 与 `.git` 根目录归一化工作区并识别父子目录重叠；同工作区写任务严格串行，同会话轮次严格 FIFO，只读任务完全免锁并行。
- **最小权限硬上限**——每次执行权限均受调用请求、规则/场景默认权限、全局权限上限与适配器能力的四重钳制；省略权限启动时默认安全落位为 `workspace-write`。
- **全链路可观测与本机自校准**——每条任务记录完整路由决策依据、候选对比分、排队/首字/运行耗时、Token 与缓存命中率（超时也会保留已观测中间用量）及一键反馈，匿名存于 `~/.submux/telemetry.ndjson`，并用于贝叶斯实测自校准。
- **单文件双模 UI（简体中文 / English）**——构建为单个自包含 HTML（`dist/ui/app.html`），零外部静态资源依赖，既兼容 SEP-1865 MCP App 严格 `default-src 'none'` CSP，也支持 `submux ui` 本地浏览器访问。

<p align="center">
  <img src="docs/images/queue-console.png" width="760" alt="submux 任务队列页：并发池概览、路由决策来源、Token 与缓存指标及只读对话记录">
</p>

**完整功能说明**（英文）：[docs/features.md](docs/features.md)。

---

## 支持的宿主与 Agent 后端

| 类别 | 支持范围 |
|---|---|
| **宿主 MCP 客户端** | Antigravity（原生 MCP App + Skill）、Codex CLI、Claude Code、Cursor、OpenCode、Pi / OMP、Gemini / Qwen / Qoder / Kimi 及任意标准 stdio MCP 客户端（[多宿主接入指南](docs/host-setup.md)） |
| **执行后端 CLI（9 个）** | Codex CLI、Claude Code、Pi、OMP、OpenCode、Gemini CLI、Kimi Code、Qwen Code、Qoder CLI（[完整后端与登录检测矩阵](docs/supported-agents.md)） |

---

## 隐私与安全

- **仅本机回环通信**——`submuxd` 严格绑定 `127.0.0.1`，使用 `0600` 权限 `~/.submux/daemon.lock` 中的随机 256 位 Bearer Token 鉴权，空闲超时自动退出。
- **零明文密钥**——`~/.submux/config.json` 禁止存储任何 API Key 或令牌（Schema 校验直接拒绝）；外部 HTTP 决策器仅配置环境变量名。
- **安全执行边界**——全部子进程以 `shell: false` 启动，停止时按进程组 `SIGTERM → 宽限期 → SIGKILL` 清理；错误显式返回，绝不静默切换模型；公开榜单拉取内置 SSRF 与私网重定向防护。
- **匿名本机埋点**——`~/.submux/telemetry.ndjson` 仅存脱敏路由/耗时/Token 统计，不存原始提示词、代码 Diff 或凭证，绝不上传到任何远端服务器。

安全策略与漏洞私密上报方式见 [SECURITY.md](SECURITY.md)。

---

## 从源码构建

```bash
git clone https://github.com/harrisliangsu/submux.git
cd submux
npm ci
npm run typecheck
npm run build
npm test

# 将本地构建链接到 Antigravity / Codex / Claude Code / Cursor
node dist/cli/index.js init --target antigravity --local
```

CLI 命令、MCP 工具契约与配置项详见 [docs/reference.md](docs/reference.md)；本地开发与校验见 [docs/development.md](docs/development.md)；发版流程见 [docs/releasing.md](docs/releasing.md)。

---

## 参与贡献

欢迎直接提交 PR——缺陷修复、新 Agent CLI 适配器、榜单解析器、文档完善与多语言翻译均无需提前开 Issue 审批。流程与文档规范见 [CONTRIBUTING.md](CONTRIBUTING.md)，主题文档索引见 [docs/README.md](docs/README.md)。

---

## 更新日志

- 简体中文：[CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)
- English：[CHANGELOG.md](CHANGELOG.md)

---

## 开源许可

本项目遵循 [MIT 开源许可协议](LICENSE)。

---

## Star 增长曲线

<a href="https://star-history.com/#harrisliangsu/submux&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
  </picture>
</a>
