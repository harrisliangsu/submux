<p align="center">
  <img src="plugin/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>透過單一本地控制平面，將編碼、審查、調研與測試子任務精準路由至你已安裝的各類 AI CLI Agent。</b><br>
  開源跨宿主 MCP 子智能體路由與並行排程器，同時提供原生內嵌 MCP App 與 Localhost Web 控制台。
</p>

<p align="center">
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/badge/%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC-000000?style=for-the-badge&logo=github&logoColor=white" alt="查看最新版本"></a>
</p>

<p align="center">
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
  <img src="docs/images/routing-console.png" width="760" alt="submux 智慧路由控制台：五檔性價比選擇、三層候選池治理與公開評測榜單">
</p>

- **單一本地常駐程式，串聯所有宿主**——將 **Antigravity**、**Codex CLI**、**Claude Code**、**Cursor**、**OpenCode**、**Pi / OMP** 或任何標準 stdio MCP 用戶端連接至同一個 `submuxd`，統一管理並行上限、FIFO 排隊與工作區寫入互斥鎖。
- **內建 9 款 Agent CLI 後端與真實登入狀態檢測**——自動識別「已就緒」「未登入供應商」「未安裝」「執行異常」，涵蓋 Codex CLI、Claude Code、Pi、OMP、OpenCode、Gemini CLI、Kimi Code、Qwen Code 與 Qoder CLI。
- **三層候選池精選 + 五檔量化性價比引擎**——可依 Agent、同供應商 Top-N 模型與 Pareto 裁剪後的思考深度逐層開關，並在**省錢優先 / 速度優先 / 均衡性價比 / 效果優先 / 旗艦拉滿**之間量化調校。
- **純本地執行，零明文金鑰**——僅綁定 `127.0.0.1` 並以 `0600` 鎖檔 Bearer Token 驗證，子行程皆以 `shell: false` 啟動，不儲存任何 API 金鑰，直接沿用你本機既有的登入與訂閱。

<p align="center">
  <sub>如果 submux 幫助你更有效率地編排多 Agent 子任務，點一顆 ⭐ 可以讓更多人發現它。</sub>
</p>

---

## 快速上手

需要 **Node.js 22 或更新版本**。

### 1. 連接宿主 Agent

```bash
# Antigravity（原生 MCP App + Skill）
npx submux init --target antigravity

# Codex CLI（~/.codex/config.toml + SKILL.md）
npx submux init --target codex

# Claude Code（~/.claude.json + SKILL.md）
npx submux init --target claude

# Cursor（~/.cursor/mcp.json + SKILL.md）
npx submux init --target cursor

# 一次設定以上所有宿主（可加 --dry-run 預覽）
npx submux init --target all
```

### 2. 環境檢查與開啟控制台

```bash
# 檢查 Node、單檔 UI、常駐程式健康狀態、後端探測與宿主安裝狀態
npx submux doctor

# 在瀏覽器開啟本地 Web 控制台（按需自動啟動 submuxd）
npx submux ui
```

完整多宿主設定指南請見 [docs/host-setup.md](docs/host-setup.md)（英文）。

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
