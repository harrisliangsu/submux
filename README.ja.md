<p align="center">
  <img src="plugins/shared/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>単純なサブタスクにフラッグシップ枠と最高推論深度を浪費するのは、もう終わりに。</b><br>
  1 つのチャットからローカルの <b>Antigravity (`agy`)・Codex・Kimi Code・Grok Build・OpenCode・Pi・Qoder</b> の 7 つの AI CLI をタスク難易度に応じて最適ルーティング——MCP App 組み込み UI &amp; Localhost Web UI 対応。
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
  <img src="docs/images/demo.gif" width="800" alt="submux 実機デモ：5 段階コスパスマートルーティング・リアルタイム試算・7 CLI 候補プールと Top-4 調整/リセット・キャッシュ率とトレース可視化・5 ホスト接続">
</p>

- **1 つのローカルデーモンで 5 ホストを統合** — **Antigravity / `agy` CLI**、**Codex / Codex CLI**、**Kimi Code / Kimi Code CLI**、**Grok Build**、**OpenCode**、その他標準 stdio MCP クライアントを単一の `submuxd` に接続し、同時実行上限・FIFO キュー・同一ワークスペースの書き込み直列化を一元管理します。
- **7 種類の Agent CLI バックエンドと認証状態の自動判定** — **Antigravity CLI (`agy`)**、**Codex CLI**、**Kimi Code CLI**、**Grok Build**、**OpenCode**、**Pi**、**Qoder CLI** の実行可否とログイン状態（`Ready` / `Not Signed In` / `Not Installed` / `Error`）を自動検証します。
- **3 層候補プール管理と 5 段階の定量的ルーティング** — 設定画面とルーティング画面からベンダーごとのデフォルト **Top-N**（既定 Top-4、`gpt-6.2`・`gpt-6.1` など現行＋前世代をカバー）と **Pareto 深度剪定** を調整でき、Agent・モデル・推論深度を個別にオン/オフしつつ**ワンクリックで既定値へリセット**可能。公開ベンチマークとローカル実績キャリブレーションに基づき **Cost Saver / Fast / Balanced / Quality / Flagship** の 5 段階で調整できます。
- **完全ローカル動作・平文シークレット不要** — `127.0.0.1` のみにバインドし `0600` 権限ロックファイルの Bearer トークンで保護。全サブプロセスを `shell: false` で起動し、設定ファイルに API キーを保存せず既存のローカルログインをそのまま利用します。

<p align="center">
  <sub>submux がマルチエージェント運用とレート制限対策に役立ったら、ぜひ ⭐ で応援してください。</sub>
</p>

---

## クイックスタート

**Node.js 22 以降**が必要です。

グローバルに一度インストールし、使うホストを個別に接続します。

```bash
npm install -g submux
# antigravity | codex | kimi | grok | opencode | all
submux init --target codex
submux doctor --hosts-only
submux ui
```

MCP だけを使うには `--no-skill`、変更の確認には `--dry-run` を追加します。更新時は `npm install -g submux@latest`、`submux update` の順で実行します。`npx -y submux init --target codex` でも接続できます。

詳細な多ホスト接続手順（汎用 stdio MCP クライアント含む）は [docs/host-setup.md](docs/host-setup.md)（英語）を参照してください。

`submux bench study` で [12 リポジトリの期限内の完了状況](docs/delegation-study.md)をオフラインで再集計できます。自動委任の集計にはホストが自分で処理した課題も含みます。
`submux bench cues` では、2 件の課題で[委任の案内と残り時間の表示](docs/delegation-cues.md)を個別に検証できます。

`submux bench modules` では、Django、Sphinx、SymPy で[複数のモジュールにまたがる修正と同じリポジトリの小さな課題](docs/module-study.md)を比較できます。

`submux bench discovery` で[同じ課題に対する 2 バージョンの結果](docs/delegation-discovery.md)を比較できます。どちらでも委任の判断はホストに任せます。`--receipts` を付けるとモデルを呼び出さずに応答サイズを測れます。

`submux bench parallel` で[委任後の所要時間](docs/parallel-finish.md)を再集計できます。待ち時間、結果を受け取ってから回答するまでの時間、テストに合格した修正に期限内の回答が伴ったかを確認できます。

`submux bench handoff` で[証拠を受け取った後の確認](docs/evidence-handoff.md)を調べられます。引用が正しくても結論が誤っている例も含みます。

`submux bench` で[ペア比較の結果](benchmarks/README.md)をオフラインで再集計し、期限内の完了数、タイムアウト、実際の委任、トークン記録の範囲を確認できます。`submux bench probes` は低速なバックエンドを模擬してローカルでの振り分け時間を測ります。`submux bench delivery` はスクリプトでワーカーを模擬し、計画、ファイルの変更、簡略化された実行結果をオフラインで検証します。 実際の複合タスク評価に `--with-explicit` を追加すると、ホスト単独・自動委任・明示的な委任依頼でワーカーが起動したかを確認できます。 実測結果は `submux bench delegation` でオフライン集計できます。

`submux bench granularity` は委任の判断と、まとめて扱うファイルの組み合わせを検証します。

`submux bench benefit` でローカル実行と委任の判断を再現できます。対にした実測値の JSON ファイルを指定すると、5 つの戦略を比較できます。

**Performance** で実行ごとのタイムライン、各段階のパーセンタイル、トークン数を確認できます。[自己改善](docs/features.md#local-delegation-review)は初期状態でオフです。設定で定期的なローカル分析を有効にできます。`submux bench history` でローカル性能を測定し、`submux bench evolution` で実行結果を再集計できます。

既定の間隔は1日で、変更できます。タスク間の提案は個別に無効化できます。エージェントの読み込み中もキューを表示します。`submux bench startup` と `submux bench transfer` で[計測を再現](benchmarks/README.md#cross-task-advice-and-console-startup)できます。

`submux bench objectives` で時間、トークン数、テスト結果を比較できます。Agents で個別に更新し、`submux bench catalog` で[検出時間を計測](benchmarks/README.md#multiple-objectives-and-agent-discovery)できます。

`submux bench quality` でホストの検証結果の記録を確認し、`submux bench refresh` で全件更新と差分更新をオフラインで比較できます。

`submux bench planning` は作業のグループ分けと依存関係を検証します。`submux bench supervision` は7 種類のエージェントの模擬ワーカーで進捗確認と実行中の指示変更を検証します。

### 過去のルーティング実験 · v0.7.2 · 12 × 3

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/benchmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/benchmark-light.svg" />
    <img src="docs/images/benchmark-light.svg" width="820" alt="submux v0.7.2 3x 反復同系モデルベンチマーク（36 ペア / 72 実行）：通過率 34/36 維持、総時間 -18.1%、出力トークン -29.2%、コスト -8.3%" />
  </picture>
</p>

独立したテストフィクスチャ `benchmarks/fixtures/mini-ledger` 上で 12 課題を**同一の Codex CLI・同系モデル群**にて **3 回交互反復（`36` ペア / `72` 回実測）**した結果：

| 構成 | 通過率 | 合計経過時間 | 中央値時間 | 出力トークン | 同系正規化コスト |
|---|---:|---:|---:|---:|---:|
| Control（`gpt-6.2-sol @ xhigh` 固定） | `34/36 (94.4%)` | `2265.7s` | `54.0s` | `116,992` | `2,371.85` (`1.00x`) |
| **Treatment（`submux v0.7.2` Balanced・Top-4）** | **`34/36 (94.4%)`** | **`1854.9s` (`-18.1%` / `1.22x`)** | **`49.6s` (`-8.1%`)** | **`82,776` (`-29.2%`)** | **`2,174.33` (`-8.3%`)** |

> 同じ 12 課題を 3 回ずつ実行し、課題ごとの合計時間は 10 課題で短縮しました。合格回数は 1 課題で増加、10 課題で同数、1 課題で減少しました。1 課題の使用量は不完全です。品質の同等性や現行版の委任効果は判断できません。 [再集計と制約](benchmarks/README.md#task-level-reanalysis) · [設計の検証と次の課題](docs/architecture-review.md)

---

## 主な機能

- **トリガー方式とルーティング方式の独立設計** — 委譲タイミング（`Explicit Only` / `Auto Trigger`）と選定方式（`Smart Routing` / `Routing Table`）を分離し、ルール不一致時の挙動（スマートフォールバック / デフォルト対象 / 厳格拒否）とホスト・サブ間の役割分担を明示できます。
- **3 層候補プールと 5 段階コストパフォーマンス調整** — 既定でベンダーごとに上位 4 モデル（Top-4、設定で `Top 1..6` または全件に変更可能）を選出して旧世代モデルを自動除外。さらに Pareto 劣位または費用対効果の低い推論深度を自動剪定し、手動オーバーライドとワンクリックの**既定値リセット**に対応します。**Route Simulator** と **16 ケースの Replay Eval** で変更前後を定量比較できます。 シナリオと難易度の正解率を、推論レベルと権限の適合率と分けて表示します。
- **複数公開ベンチマーク同期** — **Artificial Analysis Coding Agents**、**LMArena Coding**、**SWE-bench Verified**、**LiveCodeBench**、または任意の JSON/CSV URL と同期可能。
- **ワークスペース書き込みロックと可観測性** — `.git` ルートおよび親子ディレクトリ重複を正規化して書き込み衝突を防止し、読み取り専用タスクはロックなしで並列実行。ルーティング根拠・トークン/キャッシュ率・実行履歴を `~/.submux/telemetry.ndjson` に匿名保存します。

<p align="center">
  <img src="docs/images/routing-console.png" width="760" alt="submux Smart Routing コンソール：5 段階コスパ設定、候補プール管理、公開ベンチマークランキング">
</p>

<p align="center">
  <img src="docs/images/agents-console.png" width="760" alt="submux Agents タブ：7 つの CLI 状態、Smart Routing スイッチ、Top-4 モデルとクリック可能な推論深度ボタン">
</p>

<p align="center">
  <img src="docs/images/queue-console.png" width="760" alt="submux Queue タブ：並行プール状況、ルーティング根拠、読み取り専用チャット履歴">
</p>

詳細仕様（英語）：[docs/features.md](docs/features.md) · 対応エージェント一覧：[docs/supported-agents.md](docs/supported-agents.md) · CLI / MCP リファレンス：[docs/reference.md](docs/reference.md)。

---

## 対応ホスト・サブエージェント

| カテゴリ | 対応一覧 |
|---|---|
| **ホスト MCP クライアント（5 種）** | **Antigravity / `agy` CLI**（ネイティブ MCP App + Skill）、**Codex / Codex CLI**、**Kimi Code / Kimi Code CLI**、**Grok Build**、**OpenCode**、および任意の標準 stdio MCP クライアント（[ホスト設定ガイド](docs/host-setup.md)） |
| **サブエージェント CLI バックエンド（7 種）** | **Antigravity CLI (`agy`)**、**Codex CLI**、**Kimi Code CLI**、**Grok Build**、**OpenCode**、**Pi**、**Qoder CLI**（[対応・認証マトリクス](docs/supported-agents.md)） |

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
