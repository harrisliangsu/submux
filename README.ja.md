<p align="center">
  <img src="plugin/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>単純なサブタスクにフラッグシップ枠と最高推論深度を浪費するのは、もう終わりに。</b><br>
  1 つのチャットからローカルの <b>Claude Code・Codex・OpenCode など 9 つの AI CLI</b> をタスク難易度に応じて最適ルーティング——MCP App 組み込み UI &amp; Localhost Web UI 対応。
</p>

<p align="center">
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/badge/Latest_Release-000000?style=for-the-badge&logo=github&logoColor=white" alt="最新リリースをダウンロード"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/submux"><img src="https://img.shields.io/npm/v/submux?color=CB3837&logo=npm&logoColor=white" alt="npm"></a>
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/github/v/release/harrisliangsu/submux?color=black" alt="最新リリース"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22+">
  <a href="https://github.com/harrisliangsu/submux/actions/workflows/ci.yml"><img src="https://github.com/harrisliangsu/submux/actions/workflows/ci.yml/badge.svg" alt="CI Build"></a>
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue" alt="MIT License"></a>
  <a href="https://github.com/harrisliangsu/submux/stargazers"><img src="https://img.shields.io/github/stars/harrisliangsu/submux?color=black" alt="GitHub Stars"></a>
  <a href="https://github.com/harrisliangsu/submux/releases"><img src="https://img.shields.io/github/downloads/harrisliangsu/submux/total?color=black" alt="Downloads"></a>
  <a href="https://github.com/harrisliangsu/submux/issues"><img src="https://img.shields.io/github/issues/harrisliangsu/submux?color=black" alt="Open Issues"></a>
  <a href="https://github.com/harrisliangsu/submux/commits/main"><img src="https://img.shields.io/github/last-commit/harrisliangsu/submux?color=black" alt="Last Commit"></a>
</p>

<p align="center">
  <sub><b>macOS · Linux · Windows</b> · Node.js 22+ · <a href="README.md"><b>English</b></a> · <a href="README.zh-CN.md"><b>简体中文</b></a> · <a href="README.zh-Hant.md"><b>繁體中文</b></a> · <b>日本語</b> · <a href="README.ko.md"><b>한국어</b></a> · <a href="README.ru.md"><b>Русский</b></a></sub>
</p>

<p align="center">
  <img src="docs/images/demo.gif" width="800" alt="submux 24 秒実機デモ：5 段階コスパスマートルーティング・リアルタイム試算・9 CLI 候補プールと Pareto 最適化・キャッシュ率とトレース可視化">
</p>

- **1 つのローカルデーモンで全ホストを統合** — **Antigravity**、**Codex CLI**、**Claude Code**、**Cursor**、**OpenCode**、**Pi / OMP**、その他標準 stdio MCP クライアントを単一の `submuxd` に接続し、同時実行上限・FIFO キュー・同一ワークスペースの書き込み直列化を一元管理します。
- **9 種類の Agent CLI バックエンドと認証状態の自動判定** — Codex CLI、Claude Code、Pi、OMP、OpenCode、Gemini CLI、Kimi Code、Qwen Code、Qoder CLI の実行可否とログイン状態（`Ready` / `Not Signed In` / `Not Installed` / `Error`）を自動検証します。
- **3 層候補プール管理と 5 段階の定量的ルーティング** — Agent 単位・ベンダーごとの Top-N モデル・Pareto 最適化された推論深度（reasoning effort）を個別に制御可能。公開ベンチマークとローカル実績キャリブレーションに基づき、**Cost Saver / Fast / Balanced / Quality / Flagship** の 5 段階で調整できます。
- **完全ローカル動作・平文シークレット不要** — `127.0.0.1` のみにバインドし `0600` 権限ロックファイルの Bearer トークンで保護。全サブプロセスを `shell: false` で起動し、設定ファイルに API キーを保存せず既存のローカルログインをそのまま利用します。

<p align="center">
  <sub>submux がマルチエージェント運用とレート制限対策に役立ったら、ぜひ ⭐ で応援してください。</sub>
</p>

---

## クイックスタート（ワンコマンド導入）

**Node.js 22 以降**が必要です。

```bash
# 1. ホスト Agent を接続（antigravity | codex | claude | cursor | all；--dry-run で事前確認可）
npx -y submux init --target all

# 2. 環境診断とローカル Web コンソール起動
npx -y submux doctor && npx -y submux ui
```

グローバル導入する場合は `npm i -g submux` を実行してください。

その他のホスト（OpenCode、Pi / OMP、Gemini / Qwen / Qoder / Kimi、汎用 MCP クライアント）の接続方法は [docs/host-setup.md](docs/host-setup.md)（英語）を参照してください。

### 誠実なベンチマーク比較（4 課題・同一条件）

| 構成 | 候補プール | 4 課題完了率 | 合計経過時間 | 出力トークン | 参考コスト比 |
|---|---:|---:|---:|---:|---:|
| 単一フラッグシップ（`xhigh`）基準 | `1` モデル | `100% (4/4)` | `1,062s` | `213.4k` | `1.00x` |
| 無選別マルチ Agent（`v0.5`） | `397` 組 | `50% (2/4)` | `724s` *(2 件失敗)* | — | — |
| **submux `v0.6`（`Balanced`・Codex プール）** | **`8` 組に精選** | **`100% (4/4)`** | **`226s`（`4.7x` 高速）** | **`11.2k`（`-94.7%`）** | **`0.19x`（`-81.1%`）** |

> **注記**：ルーター自体が単一モデルを魔法のように安価にするわけではありません。単純な調査や定型コーディングで `xhigh` 推論を浪費しないこと、キャッシュヒット率 `75%–93%` の専用 CLI へ振り分けること、そして旧世代モデルを Top-2 + Pareto 剪定で除外することが実測改善の要因です。

---

## 主な機能

- **トリガー方式とルーティング方式の独立設計** — 委譲タイミング（`Explicit Only` / `Auto Trigger`）と選定方式（`Smart Routing` / `Routing Table`）を分離し、ルール不一致時の挙動（スマートフォールバック / デフォルト対象 / 厳格拒否）とホスト・サブ間の役割分担を明示できます。
- **3 層候補プールと 5 段階コストパフォーマンス調整** — デフォルトでベンダーごとに上位 2 モデル（Top-2）を選出し旧世代や未掲載モデルを自動除外。さらに Pareto 劣位または費用対効果の低い推論深度を自動剪定し、**Route Simulator** と **16 ケースの Replay Eval** で変更前後を定量比較できます。
- **複数公開ベンチマーク同期** — **Artificial Analysis Coding Agents**、**LMArena Coding**、**SWE-bench Verified**、**LiveCodeBench**、または任意の JSON/CSV URL と同期可能。
- **ワークスペース書き込みロックと可観測性** — `.git` ルートおよび親子ディレクトリ重複を正規化して書き込み衝突を防止し、読み取り専用タスクはロックなしで並列実行。ルーティング根拠・トークン/キャッシュ率・実行履歴を `~/.submux/telemetry.ndjson` に匿名保存します。

<p align="center">
  <img src="docs/images/agents-console.png" width="760" alt="submux Agents タブ：9 つの CLI 状態、Smart Routing スイッチ、クリック可能な推論深度ボタン">
</p>

<p align="center">
  <img src="docs/images/queue-console.png" width="760" alt="submux Queue タブ：並行プール状況、ルーティング根拠、読み取り専用チャット履歴">
</p>

詳細仕様（英語）：[docs/features.md](docs/features.md) · 対応エージェント一覧：[docs/supported-agents.md](docs/supported-agents.md) · CLI / MCP リファレンス：[docs/reference.md](docs/reference.md)。

---

## プライバシーとセキュリティ

- `submuxd` は `127.0.0.1` のみにバインドし、`0600` 権限の `~/.submux/daemon.lock` に保存した 256-bit Bearer トークンで認証します。
- `~/.submux/config.json` には API キーやトークンを一切保存しません（スキーマで拒否）。
- テレメトリはローカルの `~/.submux/telemetry.ndjson` に匿名集計値のみ保存され、プロンプト原文や認証情報は含まれず外部送信もしません。

セキュリティ方針と脆弱性報告：[SECURITY.md](SECURITY.md)。

---

## ソースからのビルドとコントリビュート

```bash
git clone https://github.com/harrisliangsu/submux.git
cd submux
npm ci && npm run typecheck && npm run build && npm test
node dist/cli/index.js init --target antigravity --local
```

コントリビュート手順：[CONTRIBUTING.md](CONTRIBUTING.md) · ドキュメント目次：[docs/README.md](docs/README.md) · 変更履歴：[CHANGELOG.md](CHANGELOG.md) / [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)。

---

## ライセンス

[MIT License](LICENSE) のもとで公開されています。

---

## Star History

<a href="https://star-history.com/#harrisliangsu/submux&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
  </picture>
</a>
