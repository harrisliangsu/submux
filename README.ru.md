<p align="center">
  <img src="plugin/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>Хватит сжигать флагманские квоты и максимальную глубину рассуждений на рутинных подзадачах.</b><br>
  Маршрутизируйте задачи между <b>Claude Code, Codex, OpenCode и ещё 6 локальными AI CLI</b> по сложности из одного чата — со встроенным MCP App и Localhost Web UI.
</p>

<p align="center">
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/badge/Latest_Release-000000?style=for-the-badge&logo=github&logoColor=white" alt="Последний релиз"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/submux"><img src="https://img.shields.io/npm/v/submux?color=CB3837&logo=npm&logoColor=white" alt="npm"></a>
  <a href="https://github.com/harrisliangsu/submux/releases/latest"><img src="https://img.shields.io/github/v/release/harrisliangsu/submux?color=black" alt="Последний релиз"></a>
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
  <sub><b>macOS · Linux · Windows</b> · Node.js 22+ · <a href="README.md"><b>English</b></a> · <a href="README.zh-CN.md"><b>简体中文</b></a> · <a href="README.zh-Hant.md"><b>繁體中文</b></a> · <a href="README.ja.md"><b>日本語</b></a> · <a href="README.ko.md"><b>한국어</b></a> · <b>Русский</b></sub>
</p>

<p align="center">
  <img src="docs/images/demo.gif" width="800" alt="24-секундное демо submux: 5 уровней цена/качество, симулятор маршрутизации, пул из 9 AI CLI с Top-N и Pareto-отсевом, кэш-метрики и лог выполнения">
</p>

- **Единый локальный демон для всех клиентов** — Подключайте **Antigravity**, **Codex CLI**, **Claude Code**, **Cursor**, **OpenCode**, **Pi / OMP** и любой стандартный stdio MCP-клиент к одному процессу `submuxd` с общими лимитами параллелизма, очередью FIFO и сериализацией записи по репозиториям.
- **9 встроенных CLI-агентов с реальной проверкой авторизации** — Определяет наличие бинарного файла и статус входа (`Ready` / `Not Signed In` / `Not Installed` / `Error`) для Codex CLI, Claude Code, Pi, OMP, OpenCode, Gemini CLI, Kimi Code, Qwen Code и Qoder CLI.
- **Трёхуровневый пул кандидатов и 5 уровней баланса цены и качества** — Отдельные переключатели для агентов, отбор Top-N моделей от каждого провайдера (по умолчанию Top 2) и Pareto-отсев неэффективных уровней глубины рассуждений. Переключайтесь между **Cost Saver**, **Fast**, **Balanced**, **Quality** и **Flagship** на основе публичных бенчмарков и локальной калибровки.
- **Только локально, без открытых секретов** — Демон слушает строго `127.0.0.1` с Bearer-токеном в `~/.submux/daemon.lock` (`0600`), запускает все процессы с `shell: false`, не хранит API-ключи в конфигурации и использует уже существующие локальные сессии CLI.

<p align="center">
  <sub>Если submux помогает экономить квоты и ускорять работу субагентов, ⭐ поможет другим разработчикам найти проект.</sub>
</p>

---

## Быстрый старт (одной командой)

Требуется **Node.js 22 или выше**.

```bash
# 1. Подключить хост-агент (antigravity | codex | claude | cursor | all; --dry-run для предпросмотра)
npx -y submux init --target all

# 2. Диагностика окружения и запуск локальной Web-консоли
npx -y submux doctor && npx -y submux ui
```

Для глобальной установки используйте `npm i -g submux`.

Настройка OpenCode, Pi/OMP, Gemini/Qwen/Qoder/Kimi и универсальных MCP-клиентов: [docs/host-setup.md](docs/host-setup.md) (на английском).

### Честный бенчмарк (4 задачи, равные условия)

| Конфигурация | Пул кандидатов | Выполнение | Общее время | Выходные токены | Отн. стоимость |
|---|---:|---:|---:|---:|---:|
| Один флагман (`xhigh`) | `1` модель | `100% (4/4)` | `1,062s` | `213.4k` | `1.00x` |
| Полный пул без фильтра (`v0.5`) | `397` комбинаций | `50% (2/4)` | `724s` *(2 сбоя)* | — | — |
| **submux `v0.6` (`Balanced`, пул Codex)** | **`8` отобранных** | **`100% (4/4)`** | **`226s` (`4.7x` быстрее)** | **`11.2k` (`-94.7%`)** | **`0.19x` (`-81.1%`)** |

> **Честное примечание:** маршрутизатор сам по себе не делает одну модель дешевле. Реальный эффект дают отказ от `xhigh`-рассуждений на простых задачах, распределение на специализированные CLI с `75%–93%` попаданий в кэш промпта и очистка пула через Top-2 + Pareto-отсев.

---

## Ключевые возможности

- **Независимые политики запуска и маршрутизации** — Отдельно управляйте тем, *когда* делегировать (`Explicit Only` / `Auto Trigger`), и тем, *как* выбирать исполнителя (`Smart Routing` / `Routing Table`), с явной политикой для несовпавших задач и режимами разделения ролей между хостом и субагентом.
- **Трёхуровневый пул кандидатов и количественный скоринг** — Автоматически отсекает устаревшие поколения моделей и невыгодные уровни рассуждений по данным бенчмарков, поддерживает интерактивный **Route Simulator** и **Replay Eval** на 16 эталонных сценариях (точность, избыточные размышления, задержка и относительная стоимость).
- **Синхронизация публичных лидербордов** — **Artificial Analysis Coding Agents**, **LMArena Coding**, **SWE-bench Verified**, **LiveCodeBench** и произвольные JSON/CSV URL.
- **Блокировки записи и наблюдаемость** — Нормализация `realpath` и корня `.git` с учётом вложенных директорий, параллельное выполнение `read-only` задач без блокировок и локальный журнал телеметрии `~/.submux/telemetry.ndjson` с байесовской самокалибровкой.

<p align="center">
  <img src="docs/images/agents-console.png" width="760" alt="Вкладка Agents в submux: статус 9 CLI-агентов, переключатели Smart Routing и уровни глубины рассуждений">
</p>

<p align="center">
  <img src="docs/images/queue-console.png" width="760" alt="Вкладка Queue в submux: пул параллелизма, обоснование маршрутизации и журнал выполнения">
</p>

Подробная документация (на английском): [docs/features.md](docs/features.md) · Матрица агентов: [docs/supported-agents.md](docs/supported-agents.md) · Справочник CLI и MCP: [docs/reference.md](docs/reference.md).

---

## Приватность и безопасность

- `submuxd` привязывается только к `127.0.0.1` и защищён случайным 256-битным Bearer-токеном в `~/.submux/daemon.lock` (`0600`).
- В `~/.submux/config.json` запрещено хранить API-ключи и токены в открытом виде; внешние запросы синхронизации бенчмарков защищены от SSRF.
- Локальная телеметрия `~/.submux/telemetry.ndjson` хранит только обезличенные метрики без текстов промптов, diff-ов и учётных данных.

Политика безопасности и порядок сообщения об уязвимостях: [SECURITY.md](SECURITY.md).

---

## Сборка из исходников и вклад в проект

```bash
git clone https://github.com/harrisliangsu/submux.git
cd submux
npm ci && npm run typecheck && npm run build && npm test
node dist/cli/index.js init --target antigravity --local
```

Руководство для контрибьюторов: [CONTRIBUTING.md](CONTRIBUTING.md) · Карта документации: [docs/README.md](docs/README.md) · История изменений: [CHANGELOG.md](CHANGELOG.md) / [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md).

---

## Лицензия

Распространяется под лицензией [MIT](LICENSE).

---

## Star History

<a href="https://star-history.com/#harrisliangsu/submux&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=harrisliangsu/submux&type=Date" />
  </picture>
</a>
