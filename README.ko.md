<p align="center">
  <img src="plugins/shared/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>단순한 하위 작업에 플래그십 한도와 최고 추론 깊이를 낭비하지 마세요.</b><br>
  하나의 대화에서 로컬에 로그인된 <b>Antigravity (`agy`) · Codex · Kimi Code · Grok Build · OpenCode · Pi · Qoder</b> 7개 AI CLI를 작업 난이도에 맞춰 자동 라우팅 — 내장 MCP App &amp; Localhost Web UI 제공.
</p>

<p align="center">
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/badge/Latest_Release-000000?style=for-the-badge&logo=github&logoColor=white" alt="최신 릴리스 다운로드"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/submux"><img src="https://img.shields.io/npm/v/submux?color=CB3837&logo=npm&logoColor=white" alt="npm"></a>
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/github/v/release/harrisliangsu/submux?color=black" alt="최신 릴리스"></a>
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
  <sub><b>macOS · Linux · Windows</b> · Node.js 22+ · <a href="README.md"><b>English</b></a> · <a href="README.zh-CN.md"><b>简体中文</b></a> · <a href="README.zh-Hant.md"><b>繁體中文</b></a> · <a href="README.ja.md"><b>日本語</b></a> · <b>한국어</b> · <a href="README.ru.md"><b>Русский</b></a></sub>
</p>

<p align="center">
  <img src="docs/images/demo.gif" width="800" alt="submux 실기 데모: 5단계 가성비 스마트 라우팅, 실시간 라우트 시뮬레이터, 7개 CLI 후보 풀 및 Top-4 조정·리셋, 큐 캐시 지표와 실행 로그, 5개 호스트 연동">
</p>

- **하나의 로컬 데몬으로 5개 호스트 연결** — **Antigravity / `agy` CLI**, **Codex / Codex CLI**, **Kimi Code / Kimi Code CLI**, **Grok Build**, **OpenCode** 및 모든 표준 stdio MCP 클라이언트를 단일 `submuxd`로 연결해 동시성 한도, FIFO 큐, 동일 워크스페이스 쓰기 직렬화를 통합 관리합니다.
- **7개 Agent CLI 백엔드와 실제 로그인 상태 검증** — **Antigravity CLI (`agy`)**, **Codex CLI**, **Kimi Code CLI**, **Grok Build**, **OpenCode**, **Pi**, **Qoder CLI**의 바이너리 및 인증 상태(`Ready` / `Not Signed In` / `Not Installed` / `Error`)를 정확하게 탐지합니다.
- **3단계 후보 풀 거버넌스와 5단계 정량 라우팅** — **Settings** 및 **Routing**에서 벤더별 기본 **Top-N**(기본 Top 4, `gpt-6.2` · `gpt-6.1` 등 최신/직전 세대 포함)과 **Pareto 추론 깊이 가지치기**를 조절할 수 있으며, Agent·모델·추론 깊이를 수동으로 켜고 끈 뒤 **원클릭 기본값 복원**이 가능합니다. **Cost Saver / Fast / Balanced / Quality / Flagship** 5단계로 비용과 성능을 정량 조절합니다.
- **완전 로컬 실행 및 평문 키 미저장** — `127.0.0.1` 루프백과 `0600` Bearer 락파일로만 통신하고, 모든 하위 프로세스를 `shell: false`로 실행하며, API 키를 설정 파일에 저장하지 않고 기존 로컬 로그인을 그대로 사용합니다.

<p align="center">
  <sub>submux가 멀티 에이전트 작업과 사용량 관리에 도움이 되었다면 ⭐로 응원해 주세요.</sub>
</p>

---

## 빠른 시작

**Node.js 22 이상**이 필요합니다.

한 번 전역 설치한 뒤 필요한 호스트를 연결하세요.

```bash
npm install -g submux
# antigravity | codex | kimi | grok | opencode | all
submux init --target codex
submux doctor --hosts-only
submux ui
```

MCP만 연결하려면 `--no-skill`을, 변경 사항을 미리 보려면 `--dry-run`을 추가하세요. 업그레이드할 때는 `npm install -g submux@latest`와 `submux update`를 차례로 실행하세요. `npx -y submux init --target codex`로도 연결할 수 있습니다.

전체 호스트 및 일반 stdio MCP 클라이언트 연동 가이드는 [docs/host-setup.md](docs/host-setup.md)(영문)를 참고하세요.

`submux bench study`로 [저장소 12개의 기한 내 완료 결과](docs/delegation-study.md)를 오프라인에서 다시 계산할 수 있습니다. 자동 위임 그룹에는 호스트가 직접 처리한 작업도 포함됩니다.
`submux bench cues`로 실제 이슈 두 건에서 [위임 안내와 남은 시간 표시](docs/delegation-cues.md)의 영향을 각각 확인할 수 있습니다.

`submux bench modules`로 Django, Sphinx, SymPy에서 [여러 모듈에 걸친 수정과 같은 저장소의 작은 작업](docs/module-study.md)을 비교할 수 있습니다.

`submux bench discovery`로 [같은 과제에서 두 버전의 결과](docs/delegation-discovery.md)를 비교하세요. 두 버전 모두 호스트가 위임 여부를 결정합니다. `--receipts`를 추가하면 모델 호출 없이 응답 크기를 측정할 수 있습니다.

`submux bench parallel`로 [위임 후 걸린 시간](docs/parallel-finish.md)을 다시 계산할 수 있습니다. 대기 시간과 결과 수신 후 마무리 시간, 테스트를 통과한 패치에 대해 기한 내에 답변했는지 확인하세요.

`submux bench handoff`로 [근거를 받은 뒤의 검증 과정](docs/evidence-handoff.md)을 확인할 수 있습니다. 인용은 정확하지만 결론이 틀린 사례도 포함합니다.

`submux bench`로 [쌍별 평가](benchmarks/README.md)를 오프라인에서 다시 계산하고 기한 내 완료, 시간 초과, 실제 위임과 사용량 기록 범위를 확인하세요. `submux bench probes`는 느린 백엔드를 모의해 로컬 작업 배정 시간을 측정합니다. `submux bench delivery`는 스크립트로 작업자를 모의하여 계획, 파일 변경 및 요약된 실행 결과를 오프라인으로 검증합니다. 실제 복합 작업 평가에 `--with-explicit`을 추가하면 호스트 단독 실행, 자동 위임, 명시적 위임 요청에서 워커가 시작되었는지 비교할 수 있습니다. `submux bench delegation`으로 실측 결과를 오프라인에서 다시 계산할 수 있습니다.

`submux bench granularity`은 위임 판단과 함께 처리할 파일 묶음을 검증합니다.

`submux bench benefit`으로 직접 실행과 위임 중 어떤 방식이 유리한지 확인하세요. 두 방식의 측정값을 짝지은 JSON 파일을 지정하면 다섯 가지 전략을 비교할 수 있습니다.

**Performance**에서 실행별 타임라인과 단계별 백분위수, 토큰 사용량을 확인하세요. [자가 개선](docs/features.md#local-delegation-review)은 기본적으로 꺼져 있으며 설정에서 로컬 주기 분석을 켤 수 있습니다. `submux bench history`로 로컬 성능을 측정하고 `submux bench evolution`으로 실행 결과를 다시 계산하세요.

기본 분석 주기는 하루이며 변경할 수 있습니다. 작업 간 제안은 별도로 끌 수 있습니다. 에이전트를 불러오는 동안에도 대기열이 표시됩니다. `submux bench startup`과 `submux bench transfer`로 [측정을 재현](benchmarks/README.md#cross-task-advice-and-console-startup)하세요.

`submux bench objectives`로 시간, 토큰 사용량과 테스트 결과를 비교하세요. Agents에서 개별 항목을 새로 고치거나 `submux bench catalog`로 [탐색 시간을 측정](benchmarks/README.md#multiple-objectives-and-agent-discovery)할 수 있습니다.

`submux bench quality`로 호스트 검증 결과의 기록을 확인하고 `submux bench refresh`로 전체 새로 고침과 증분 새로 고침을 오프라인에서 비교할 수 있습니다.

`submux bench planning`은 작업 그룹과 의존성을 확인합니다. `submux bench supervision`은 7개 에이전트의 모의 실행기로 진행 상황 확인과 실시간 지시 전달을 테스트합니다.

### 이전 라우팅 실험 · v0.7.2 · 12 × 3

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/benchmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/benchmark-light.svg" />
    <img src="docs/images/benchmark-light.svg" width="820" alt="submux v0.7.2 3x 반복 동종 모델 벤치마크(36페어/72실행): 통과율 34/36 동일, 총 시간 -18.1%, 출력 토큰 -29.2%, 비용 -8.3%" />
  </picture>
</p>

독립 오픈소스 픽스처 `benchmarks/fixtures/mini-ledger`의 12개 자동 채점 과제를 **동일한 Codex CLI 및 동종 모델군**에서 **3회 교차 반복(`36` 페어 / `72`회 실행)**한 결과:

| 구성 | 통과율 | 총 소요 시간 | 중앙값 시간 | 출력 토큰 | 동종 정규화 비용 |
|---|---:|---:|---:|---:|---:|
| Control (`gpt-6.2-sol @ xhigh` 고정) | `34/36 (94.4%)` | `2265.7s` | `54.0s` | `116,992` | `2,371.85` (`1.00x`) |
| **Treatment (`submux v0.7.2` Balanced · Top-4)** | **`34/36 (94.4%)`** | **`1854.9s` (`-18.1%` / `1.22x`)** | **`49.6s` (`-8.1%`)** | **`82,776` (`-29.2%`)** | **`2,174.33` (`-8.3%`)** |

> 같은 12개 과제를 세 번씩 실행했습니다. 총 소요 시간은 10개 과제에서 줄었습니다. 통과 횟수는 1개에서 증가했고 10개는 같았으며 1개는 감소했습니다. 1개 과제는 사용량이 누락됐습니다. 이 결과만으로 품질이 동등하거나 현재 버전의 위임이 유리하다고 판단할 수 없습니다. [재집계와 한계](benchmarks/README.md#task-level-reanalysis) · [설계 검토와 다음 단계](docs/architecture-review.md)

---

## 주요 기능

- **트리거 모드와 라우팅 전략의 분리** — 위임 시점(`Explicit Only` / `Auto Trigger`)과 대상 선정 방식(`Smart Routing` / `Routing Table`)을 독립적으로 제어하고, 미일치 정책(스마트 폴백 / 기본 모델 / 엄격 거부)과 호스트-서브 역할 분담을 설정합니다.
- **3단계 후보 풀 및 5단계 정량 비용-성능 엔진** — 벤더별 기본 Top 4(`Top 1..6` 또는 전체 선택 가능)로 구세대 모델을 자동 제외하고, 벤치마크 데이터로 비효율적인 추론 깊이를 Pareto 가지치기합니다. 개별 Agent·모델·추론 깊이 수동 토글 및 원클릭 **기본값 복원**을 지원하며 **Route Simulator**와 **16개 표준 케이스 Replay Eval**로 변경 전후를 즉시 비교합니다. 리플레이는 시나리오와 난이도의 정확도를 추론 수준 및 권한의 적합률과 구분해 표시합니다.
- **다중 공개 벤치마크 동기화** — **Artificial Analysis Coding Agents**, **LMArena Coding**, **SWE-bench Verified**, **LiveCodeBench** 및 사용자 지정 JSON/CSV URL을 지원합니다.
- **워크스페이스 쓰기 격리 및 관측성** — `.git` 루트와 상위/하위 경로 겹침을 정규화하여 쓰기 충돌을 방지하고 읽기 전용 작업은 락 없이 병렬 실행합니다. 라우팅 근거, 토큰/캐시 적중률, 실행 이력은 `~/.submux/telemetry.ndjson`에 익명으로 기록됩니다.

<p align="center">
  <img src="docs/images/routing-console.png" width="760" alt="submux Smart Routing 콘솔: 5단계 가성비 선택기, 후보 풀 관리, 공개 벤치마크 순위">
</p>

<p align="center">
  <img src="docs/images/agents-console.png" width="760" alt="submux Agents 탭: 7개 Agent CLI 준비 상태, Smart Routing 스위치, Top-4 모델과 클릭 가능한 추론 깊이 토글">
</p>

<p align="center">
  <img src="docs/images/queue-console.png" width="760" alt="submux Queue 탭: 동시성 풀, 라우팅 근거, 읽기 전용 대화 로그">
</p>

전체 기능 문서(영문): [docs/features.md](docs/features.md) · 지원 백엔드 목록: [docs/supported-agents.md](docs/supported-agents.md) · CLI / MCP 레퍼런스: [docs/reference.md](docs/reference.md).

---

## 지원 호스트 및 서브 에이전트

| 구분 | 지원 목록 |
|---|---|
| **호스트 MCP 클라이언트 (5종)** | **Antigravity / `agy` CLI** (네이티브 MCP App + Skill), **Codex / Codex CLI**, **Kimi Code / Kimi Code CLI**, **Grok Build**, **OpenCode** 및 모든 표준 stdio MCP 클라이언트 ([호스트 설정 가이드](docs/host-setup.md)) |
| **서브 에이전트 CLI 백엔드 (7종)** | **Antigravity CLI (`agy`)**, **Codex CLI**, **Kimi Code CLI**, **Grok Build**, **OpenCode**, **Pi**, **Qoder CLI** ([백엔드 및 인증 매트릭스](docs/supported-agents.md)) |

---

## 개인정보 및 보안

- `submuxd`는 `127.0.0.1`에만 바인딩되며 `~/.submux/daemon.lock`(`0600`)의 256-bit Bearer 토큰으로 인증합니다.
- `~/.submux/config.json`에는 어떠한 API 키나 토큰도 평문 저장할 수 없으며, 모든 외부 벤치마크 동기화에는 SSRF 보호가 적용됩니다.
- 로컬 텔레메트리(`~/.submux/telemetry.ndjson`)에는 원본 프롬프트나 자격 증명이 저장되지 않으며 외부 서버로 전송되지 않습니다.

보안 정책 및 취약점 제보: [SECURITY.md](SECURITY.md).

---

## 소스 빌드 및 기여

```bash
git clone https://github.com/harrisliangsu/submux.git
cd submux
npm ci && npm run typecheck && npm run build && npm test
node dist/cli/index.js init --target antigravity --local
```

기여 가이드: [CONTRIBUTING.md](CONTRIBUTING.md) · 문서 목차: [docs/README.md](docs/README.md) · 변경 이력: [CHANGELOG.md](CHANGELOG.md) / [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md).

---

## 라이선스

[MIT License](LICENSE)를 따릅니다.

---

## Star History

<a href="https://star-history.com/#harrisliangsu/submux&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
  </picture>
</a>
