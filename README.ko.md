<p align="center">
  <img src="plugin/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>코딩, 코드 리뷰, 탐색, 테스트 하위 작업을 로컬의 여러 AI CLI 에이전트로 하나의 컨트롤 플레인에서 최적 라우팅합니다.</b><br>
  내장 MCP App과 Localhost Web UI를 함께 제공하는 오픈소스 MCP 서브에이전트 라우터 및 동시성 스케줄러.
</p>

<p align="center">
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/badge/Latest_Release-000000?style=for-the-badge&logo=github&logoColor=white" alt="최신 릴리스 다운로드"></a>
</p>

<p align="center">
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
  <img src="docs/images/routing-console.png" width="760" alt="submux 스마트 라우팅 콘솔: 5단계 가성비 티어, 후보 풀 관리, 공개 벤치마크 순위">
</p>

- **하나의 로컬 데몬으로 모든 호스트 연결** — **Antigravity**, **Codex CLI**, **Claude Code**, **Cursor**, **OpenCode**, **Pi / OMP** 및 모든 표준 stdio MCP 클라이언트를 단일 `submuxd`로 연결해 동시성 한도, FIFO 큐, 동일 워크스페이스 쓰기 직렬화를 통합 관리합니다.
- **9개 Agent CLI 백엔드와 실제 로그인 상태 검증** — Codex CLI, Claude Code, Pi, OMP, OpenCode, Gemini CLI, Kimi Code, Qwen Code, Qoder CLI의 바이너리 및 인증 상태(`Ready` / `Not Signed In` / `Not Installed` / `Error`)를 정확하게 탐지합니다.
- **3단계 후보 풀 거버넌스와 5단계 정량 라우팅** — Agent별 스위치, 벤더별 Top-N 모델 선별(기본 Top 2), Pareto 추론 깊이(reasoning effort) 가지치기를 지원하며 **Cost Saver / Fast / Balanced / Quality / Flagship** 5단계로 비용과 성능을 정량 조절합니다.
- **완전 로컬 실행 및 평문 키 미저장** — `127.0.0.1` 루프백과 `0600` Bearer 락파일로만 통신하고, 모든 하위 프로세스를 `shell: false`로 실행하며, API 키를 설정 파일에 저장하지 않고 기존 로컬 로그인을 그대로 사용합니다.

<p align="center">
  <sub>submux가 멀티 에이전트 작업과 사용량 관리에 도움이 되었다면 ⭐로 응원해 주세요.</sub>
</p>

---

## 빠른 시작

**Node.js 22 이상**이 필요합니다.

```bash
# 호스트 에이전트 자동 연결 (--dry-run으로 미리보기 가능)
npx submux init --target antigravity
npx submux init --target codex
npx submux init --target claude
npx submux init --target cursor

# 환경 진단 및 로컬 Web 콘솔 열기
npx submux doctor
npx submux ui
```

OpenCode, Pi/OMP, Gemini/Qwen/Qoder/Kimi 및 일반 MCP 클라이언트 연동은 [docs/host-setup.md](docs/host-setup.md)(영문)를 참고하세요.

---

## 주요 기능

- **트리거 모드와 라우팅 전략의 분리** — 위임 시점(`Explicit Only` / `Auto Trigger`)과 대상 선정 방식(`Smart Routing` / `Routing Table`)을 독립적으로 제어하고, 미일치 정책(스마트 폴백 / 기본 모델 / 엄격 거부)과 호스트-서브 역할 분담을 설정합니다.
- **3단계 후보 풀 및 5단계 정량 비용-성능 엔진** — 구세대 및 미검증 모델을 자동 제외하고, 벤치마크 비용·지연·점수 데이터로 비효율적인 추론 깊이를 Pareto 가지치기합니다. **Route Simulator**와 **16개 표준 케이스 Replay Eval**로 변경 전후의 매칭률, 지연, 상대 비용을 즉시 비교할 수 있습니다.
- **다중 공개 벤치마크 동기화** — **Artificial Analysis Coding Agents**, **LMArena Coding**, **SWE-bench Verified**, **LiveCodeBench** 및 사용자 지정 JSON/CSV URL을 지원합니다.
- **워크스페이스 쓰기 격리 및 관측성** — `.git` 루트와 상위/하위 경로 겹침을 정규화하여 쓰기 충돌을 방지하고 읽기 전용 작업은 락 없이 병렬 실행합니다. 라우팅 근거, 토큰/캐시 적중률, 실행 이력은 `~/.submux/telemetry.ndjson`에 익명으로 기록됩니다.

<p align="center">
  <img src="docs/images/agents-console.png" width="760" alt="submux Agents 탭: 9개 Agent CLI 준비 상태, Smart Routing 스위치, 클릭 가능한 추론 깊이 토글">
</p>

<p align="center">
  <img src="docs/images/queue-console.png" width="760" alt="submux Queue 탭: 동시성 풀, 라우팅 근거, 읽기 전용 대화 로그">
</p>

전체 기능 문서(영문): [docs/features.md](docs/features.md) · 지원 백엔드 목록: [docs/supported-agents.md](docs/supported-agents.md) · CLI / MCP 레퍼런스: [docs/reference.md](docs/reference.md).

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
