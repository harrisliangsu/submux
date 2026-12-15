<p align="center">
  <img src="plugins/shared/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>別再把旗艦模型與滿血思考深度浪費在簡單子任務上。</b><br>
  在一個對話中自動排程本機已登入的 <b>Antigravity (`agy`)、Codex、Kimi Code、Grok Build、OpenCode、Pi、Qoder</b> 7 款 AI CLI，依任務難度精準配對模型與思考深度——內建原生 MCP App 與 Localhost Web 控制台。
</p>

<p align="center">
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/badge/%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC-000000?style=for-the-badge&logo=github&logoColor=white" alt="查看最新版本"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/submux"><img src="https://img.shields.io/npm/v/submux?color=CB3837&logo=npm&logoColor=white" alt="npm"></a>
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/github/v/release/harrisliangsu/submux?color=black" alt="最新版本"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22+">
  <a href="https://github.com/harrisliangsu/submux/actions/workflows/ci.yml"><img src="https://github.com/harrisliangsu/submux/actions/workflows/ci.yml/badge.svg" alt="CI 建置狀態"></a>
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E6%8E%88%E6%AC%8A-MIT-blue" alt="MIT 授權條款"></a>
  <a href="https://github.com/harrisliangsu/submux/stargazers"><img src="https://img.shields.io/github/stars/harrisliangsu/submux?color=black" alt="GitHub Stars"></a>
  <a href="https://github.com/harrisliangsu/submux/releases"><img src="https://img.shields.io/github/downloads/harrisliangsu/submux/total?color=black" alt="下載次數"></a>
  <a href="https://github.com/harrisliangsu/submux/issues"><img src="https://img.shields.io/github/issues/harrisliangsu/submux?color=black" alt="未處理議題"></a>
  <a href="https://github.com/harrisliangsu/submux/commits/main"><img src="https://img.shields.io/github/last-commit/harrisliangsu/submux?color=black" alt="最近提交"></a>
</p>

<p align="center">
  <sub><b>macOS · Linux · Windows</b> · Node.js 22+ · <a href="README.md"><b>English</b></a> · <a href="README.zh-CN.md"><b>简体中文</b></a> · <b>繁體中文</b> · <a href="README.ja.md"><b>日本語</b></a> · <a href="README.ko.md"><b>한국어</b></a> · <a href="README.ru.md"><b>Русский</b></a></sub>
</p>

<p align="center">
  <img src="docs/images/demo.gif" width="800" alt="submux 實機演示：五檔性價比智慧路由、即時路由試測、7 款本地 AI CLI 候選池與 Top-4 可調重置、佇列快取指標與唯讀執行紀錄、5 宿主接入">
</p>

- **單一本地常駐程式，串聯 5 組主流宿主**——將 **Antigravity / `agy` CLI**、**Codex / Codex CLI**、**Kimi Code / Kimi Code CLI**、**Grok Build**、**OpenCode** 或任何標準 stdio MCP 用戶端連接至同一個 `submuxd`，統一管理並行上限、FIFO 排隊與工作區寫入互斥鎖。
- **內建 7 款實機驗證的 Agent CLI 後端，真實檢測登入狀態**——自動識別「已就緒」「未登入供應商」「未安裝」「執行異常」，涵蓋 **Antigravity CLI（`agy`）**、**Codex CLI**、**Kimi Code CLI**、**Grok Build**、**OpenCode**、**Pi** 與 **Qoder CLI**。
- **三層候選池精選 + 五檔量化性價比引擎**——在**設定 / 路由策略 / Agents** 中自由調整同供應商預設 Top-N（預設 Top 4，同時保留旗艦與次新代如 `gpt-6.2` / `gpt-6.1`）、開關 Pareto 思考深度裁剪、手動啟停單一 Agent / 模型 / 思考深度，並支援**一鍵重置回預設**；在**省錢優先 / 速度優先 / 均衡性價比 / 效果優先 / 旗艦拉滿**之間量化調校。
- **純本地執行，零明文金鑰**——僅綁定 `127.0.0.1` 並以 `0600` 鎖檔 Bearer Token 驗證，子行程皆以 `shell: false` 啟動，不儲存任何 API 金鑰，直接沿用你本機既有的登入與訂閱。

<p align="center">
  <sub>如果 submux 幫助你更有效率地編排多 Agent 子任務，點一顆 ⭐ 可以讓更多人發現它。</sub>
</p>

---

## 快速上手

需要 **Node.js 22 或更新版本**。

全域安裝一次，再依需求連接各宿主。

```bash
npm install -g submux
# antigravity | codex | kimi | grok | opencode | all
submux init --target codex
submux doctor --hosts-only
submux ui
```

只需 MCP 可加 `--no-skill`，預覽加 `--dry-run`。升級時依序執行 `npm install -g submux@latest` 和 `submux update`。也可直接用 `npx -y submux init --target codex` 連接。

完整多宿主設定指南請見 [docs/host-setup.md](docs/host-setup.md)（英文）。

用 `submux bench study` 離線重算 [12 個儲存庫的準時交付結果](docs/delegation-study.md)。自動組也計入主 Agent 自行完成的任務。
用 `submux bench cues` 查看兩道實際問題上[委派提示與剩餘時間的個別對照](docs/delegation-cues.md)。

用 `submux bench modules` 比較 Django、Sphinx 和 SymPy 中[跨模組修正與同一儲存庫的小任務](docs/module-study.md)的委派及交付結果。

用 `submux bench discovery` [比較兩個版本在相同任務上的交付結果](docs/delegation-discovery.md)，兩組主 Agent 都能自行決定是否委派。加上 `--receipts` 即可在本機測量回覆大小，無須呼叫模型。

用 `submux bench parallel` [重算委派後的時間分布](docs/parallel-finish.md)，查看主 Agent 等待與收尾所需時間，以及修補程式通過測試後能否準時答覆。

用 `submux bench handoff` [查看主 Agent 收到證據後的查核](docs/evidence-handoff.md)，包括引文正確但推論有誤的案例。

用 `submux bench` 離線重算[配對評測](benchmarks/README.md)，同時查看準時交付、逾時、實際委派及用量覆蓋。`submux bench probes` 可模擬慢速後端並測量本機派發開銷。`submux bench delivery` 以指令碼模擬執行端，離線驗證分工計畫、檔案變更與精簡回執。 實際複合任務評測加 `--with-explicit`，可比較宿主獨立執行、自主委派和明確要求委派三種情形，核實子程序是否啟動。 `submux bench delegation` 可離線重算三組實測結果。

`submux bench granularity` 驗證委派建議及需要一起完成的檔案分組。

用 `submux bench benefit` 重播本機執行與委派的取捨。附上自己的成對觀測 JSON 檔案，即可比較五種策略的建議。

在**效能**頁查看每次執行的時間軸、各階段百分位數及 Token 用量。[自我演進](docs/features.md#local-delegation-review)預設關閉，可在設定中開啟本機定期檢視。用 `submux bench history` 測本機效能，用 `submux bench evolution` 重新計算執行結果。

預設每天檢視一次，週期可調，可單獨關閉跨任務建議。主控台先顯示佇列，在背景載入 Agent。用 `submux bench startup` 和 `submux bench transfer` [重現測試](benchmarks/README.md#cross-task-advice-and-console-startup)。

用 `submux bench objectives` 比較時間、Token 和測試結果。在 Agents 頁面可單獨重新整理一個後端，用 `submux bench catalog` [測量探測時間](benchmarks/README.md#multiple-objectives-and-agent-discovery)。

用 `submux bench quality` 核對主 Agent 的驗收紀錄，用 `submux bench refresh` 離線比較完整與增量重新整理。

`submux bench planning` 驗證技術分組與相依關係變化。`submux bench supervision` 用模擬執行器驗證七種 Agent 的進度檢查與即時引導。

### 歷史路由實驗 · v0.7.2 · 12 × 3

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/benchmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/benchmark-light.svg" />
    <img src="docs/images/benchmark-light.svg" width="820" alt="submux v0.7.2 3x 同族模型複測對比圖（36 組配對 / 72 次執行）：通過率持平 34/36，總耗時 -18.1%，輸出 Token -29.2%，同族費用 -8.3%" />
  </picture>
</p>

於獨立開源測試固件 `benchmarks/fixtures/mini-ledger` 對 12 題自動評分任務執行 **3 輪交替複測（`36` 組配對 / `72` 次 Codex 實機執行）**，在**相同 Codex CLI 與同模型族**下跨題與跨輪交替執行：

| 配置組 | 通過率（護欄） | 總耗時 | 中位數單題耗時 | 輸出 Token | 同族歸一化費用 |
|---|---:|---:|---:|---:|---:|
| Control（固定 `gpt-6.2-sol @ xhigh`） | `34/36 (94.4%)` | `2265.7s` | `54.0s` | `116,992` | `2,371.85`（`1.00x`） |
| **Treatment（`submux v0.7.2` 均衡檔 · Top-4）** | **`34/36 (94.4%)`** | **`1854.9s`（`-18.1%` / `1.22x`）** | **`49.6s`（`-8.1%`）** | **`82,776`（`-29.2%`）** | **`2,174.33`（`-8.3%`）** |

> 同一批 12 道題各跑 3 輪。按題加總，10 道耗時較短。通過次數 1 道增加、10 道持平、1 道減少。1 道缺少用量紀錄。樣本不足以證明品質等價，也無法推論目前版本的委派效益。 [重算與樣本限制](benchmarks/README.md#task-level-reanalysis) · [架構檢視與下一步](docs/architecture-review.md)

---

## 核心功能

### 觸發模式與路由策略正交分離
- **獨立切換**——「何時委派」（`僅顯式觸發` / `自動觸發`）與「如何選型」（`智慧路由` / `路由表`）完全獨立。
- **明確的未命中處理**——路由表模式下，未命中規則的任務可選擇回退智慧路由、回退預設模型，或嚴格拒絕交回宿主處理。
- **主 / 子協作分工**——提供**主思考 · 子執行**、**主分派 · 子全權**與**協同參與**三種分工模式。

### 三層候選池治理與五檔量化性價比
- **逐層精細開關與一鍵重置**——在 **Agents** 分頁可單獨開關 Agent、釘選或排除特定模型，並點擊思考深度膠囊逐項啟停；在**設定**與**路由策略**可自訂同供應商 Top-N（`Top 1..6` 或全部）與 Pareto 深度裁剪，隨時一鍵重置回預設值。
- **以評測數據為依據的預設精選**——依供應商預設取 **Top 4**（保留最新與次新主力如 `gpt-6.2` / `gpt-6.1`，同時自動過濾更舊世代模型），搭配 **Pareto 深度裁剪**剔除被支配或高成本低收益的思考檔位。
- **五檔性價比調校與回放評測**——支援 `economy` / `fast` / `balanced` / `quality` / `flagship` 五檔，公開呈現權重、參考美元預算與複雜度最低能力門檻，並提供即時**路由試測**與 **16 案例回放評測**。 回放分開顯示情境與複雜度命中率，以及推理等級和權限的符合率。
- **多來源公開榜單**——可同步 **Artificial Analysis Coding Agents**、**LMArena Coding**、**SWE-bench Verified**、**LiveCodeBench** 或自訂 JSON/CSV URL。

<p align="center">
  <img src="docs/images/routing-console.png" width="760" alt="submux 智慧路由控制台：五檔性價比選擇器、候選池治理與公開榜單">
</p>

<p align="center">
  <img src="docs/images/agents-console.png" width="760" alt="submux Agents 分頁：7 款 Agent CLI 狀態、智慧路由開關、Top-4 模型與可點擊思考深度">
</p>

### 並行隔離、全鏈路可觀測與雙模介面
- **無隊頭阻塞的工作區寫入鎖**——正規化 `realpath` 與 `.git` 根目錄並偵測父子目錄重疊；同工作區寫入串行、同會話輪次 FIFO，唯讀任務免鎖並行。
- **最小權限硬上限與完整觀測**——記錄路由決策依據、候選評分、耗時、Token 與快取命中率（逾時亦保留已觀測用量），並提供單檔雙模介面（MCP App 與 `submux ui`）。

<p align="center">
  <img src="docs/images/queue-console.png" width="760" alt="submux 任務佇列分頁：並行池總覽、路由決策與唯讀對話紀錄">
</p>

**完整功能說明**（英文）：[docs/features.md](docs/features.md)。支援的 5 組宿主與 7 款 Agent CLI 矩陣：[docs/supported-agents.md](docs/supported-agents.md)。

---

## 支援的宿主與子 Agent

| 類別 | 支援清單 |
|---|---|
| **宿主 MCP 用戶端（5 組）** | **Antigravity / `agy` CLI**（原生 MCP App + Skill）、**Codex / Codex CLI**、**Kimi Code / Kimi Code CLI**、**Grok Build**、**OpenCode**，以及任何標準 stdio MCP 用戶端（[多宿主設定指南](docs/host-setup.md)） |
| **子 Agent CLI 後端（7 款）** | **Antigravity CLI（`agy`）**、**Codex CLI**、**Kimi Code CLI**、**Grok Build**、**OpenCode**、**Pi**、**Qoder CLI**（[完整驗證矩陣](docs/supported-agents.md)） |

---

## 隱私與安全

- `submuxd` 僅監聽 `127.0.0.1` 並以 `0600` 鎖檔 256 位元 Bearer Token 驗證，閒置逾時自動退出。
- `~/.submux/config.json` 嚴禁存放任何明文 API Key 或 Token；所有子行程皆以 `shell: false` 啟動。
- `~/.submux/telemetry.ndjson` 僅留存匿名統計指標，不含原始提示詞或程式碼內容，且永不上傳至遠端伺服器。

安全回報與威脅模型請參閱 [SECURITY.md](SECURITY.md)。

---

## 從原始碼建置

```bash
git clone https://github.com/harrisliangsu/submux.git
cd submux
npm ci && npm run typecheck && npm run build && npm test
node dist/cli/index.js init --target antigravity --local
```

CLI 與 MCP 參考：[docs/reference.md](docs/reference.md) · 開發指南：[docs/development.md](docs/development.md) · 參與貢獻：[CONTRIBUTING.md](CONTRIBUTING.md) · 更新日誌：[CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md) / [CHANGELOG.md](CHANGELOG.md)。

---

## 授權條款

本專案採用 [MIT 授權條款](LICENSE)。

---

## Star 成長曲線

<a href="https://star-history.com/#harrisliangsu/submux&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
  </picture>
</a>
