<p align="center">
  <img src="plugin/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>別再把旗艦模型與滿血思考深度浪費在簡單子任務上。</b><br>
  在一個對話中自動排程本機已登入的 <b>Claude Code、Codex、OpenCode 等 9 款 AI CLI</b>，依任務難度精準配對模型與思考深度——內建原生 MCP App 與 Localhost Web 控制台。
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
  <img src="docs/images/demo.gif" width="800" alt="submux 24 秒實機演示：五檔性價比智慧路由、即時路由試測、9 款本地 AI CLI 候選池與 Pareto 深度裁剪、佇列快取指標與唯讀執行紀錄">
</p>

- **單一本地常駐程式，串聯所有宿主**——將 **Antigravity**、**Codex CLI**、**Claude Code**、**Cursor**、**OpenCode**、**Pi / OMP** 或任何標準 stdio MCP 用戶端連接至同一個 `submuxd`，統一管理並行上限、FIFO 排隊與工作區寫入互斥鎖。
- **內建 9 款 Agent CLI 後端與真實登入狀態檢測**——自動識別「已就緒」「未登入供應商」「未安裝」「執行異常」，涵蓋 Codex CLI、Claude Code、Pi、OMP、OpenCode、Gemini CLI、Kimi Code、Qwen Code 與 Qoder CLI。
- **三層候選池精選 + 五檔量化性價比引擎**——可依 Agent、同供應商 Top-N 模型與 Pareto 裁剪後的思考深度逐層開關，並在**省錢優先 / 速度優先 / 均衡性價比 / 效果優先 / 旗艦拉滿**之間量化調校。
- **純本地執行，零明文金鑰**——僅綁定 `127.0.0.1` 並以 `0600` 鎖檔 Bearer Token 驗證，子行程皆以 `shell: false` 啟動，不儲存任何 API 金鑰，直接沿用你本機既有的登入與訂閱。

<p align="center">
  <sub>如果 submux 幫助你更有效率地編排多 Agent 子任務，點一顆 ⭐ 可以讓更多人發現它。</sub>
</p>

---

## 快速上手（一行指令即可使用）

需要 **Node.js 22 或更新版本**。

```bash
# 1. 連接宿主 Agent（antigravity | codex | claude | cursor | all；可加 --dry-run 預覽）
npx -y submux init --target all

# 2. 環境檢查並開啟本地 Web 控制台
npx -y submux doctor && npx -y submux ui
```

亦可全域安裝：`npm i -g submux`，之後直接執行 `submux init --target all` 與 `submux ui`。

完整多宿主設定指南請見 [docs/host-setup.md](docs/host-setup.md)（英文）。

### 誠實評測對比（4 題同口徑基準）

| 配置組 | 候選池規模 | 4 題完成率 | 總耗時 | 輸出 Token | 參考成本比 |
|---|---:|---:|---:|---:|---:|
| 單旗艦滿血（`xhigh`）對照組 | `1` 模型 | `100% (4/4)` | `1,062s` | `213.4k` | `1.00x` |
| 全量未篩選多 Agent 池（`v0.5`） | `397` 組合 | `50% (2/4)` | `724s` *（2 題失敗）* | — | — |
| **submux `v0.6`（均衡性價比 · Codex 池）** | **`8` 精選組合** | **`100% (4/4)`** | **`226s`（快 `4.7x`）** | **`11.2k`（`-94.7%`）** | **`0.19x`（省 `81.1%`）** |

> **誠實說明**：路由層本身不會讓單一模型憑空變便宜；真實收益來自避免簡單查詢繼續燒 `xhigh` 思考深度、將任務分流至快取命中率 `75%–93%` 的專精 CLI，並以 Top-2 + Pareto 裁剪移除舊模型雜訊。

---

## 核心功能

### 觸發模式與路由策略正交分離
- **獨立切換**——「何時委派」（`僅顯式觸發` / `自動觸發`）與「如何選型」（`智慧路由` / `路由表`）完全獨立。
- **明確的未命中處理**——路由表模式下，未命中規則的任務可選擇回退智慧路由、回退預設模型，或嚴格拒絕交回宿主處理。
- **主 / 子協作分工**——提供**主思考 · 子執行**、**主分派 · 子全權**與**協同參與**三種分工模式。

### 三層候選池治理與五檔量化性價比
- **逐層精細開關**——在 **Agents** 分頁可單獨開關 Agent、釘選或排除特定模型，並點擊思考深度膠囊逐項啟停。
- **以評測數據為依據的預設精選**——依供應商取 **Top 2**（自動過濾舊代與未上榜模型），搭配 **Pareto 深度裁剪**剔除被支配或高成本低收益的思考檔位。
- **五檔性價比調校與回放評測**——支援 `economy` / `fast` / `balanced` / `quality` / `flagship` 五檔，公開呈現權重、參考美元預算與複雜度最低能力門檻，並提供即時**路由試測**與 **16 案例回放評測**。
- **多來源公開榜單**——可同步 **Artificial Analysis Coding Agents**、**LMArena Coding**、**SWE-bench Verified**、**LiveCodeBench** 或自訂 JSON/CSV URL。

<p align="center">
  <img src="docs/images/agents-console.png" width="760" alt="submux Agents 分頁：9 款 Agent CLI 狀態、智慧路由開關與可點擊思考深度">
</p>

### 並行隔離、全鏈路可觀測與雙模介面
- **無隊頭阻塞的工作區寫入鎖**——正規化 `realpath` 與 `.git` 根目錄並偵測父子目錄重疊；同工作區寫入串行、同會話輪次 FIFO，唯讀任務免鎖並行。
- **最小權限硬上限與完整觀測**——記錄路由決策依據、候選評分、耗時、Token 與快取命中率（逾時亦保留已觀測用量），並提供單檔雙模介面（MCP App 與 `submux ui`）。

<p align="center">
  <img src="docs/images/queue-console.png" width="760" alt="submux 任務佇列分頁：並行池總覽、路由決策與唯讀對話紀錄">
</p>

**完整功能說明**（英文）：[docs/features.md](docs/features.md)。支援的 9 款 Agent CLI 與驗證矩陣：[docs/supported-agents.md](docs/supported-agents.md)。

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
