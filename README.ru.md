<p align="center">
  <img src="plugins/shared/assets/logo.svg" width="96" alt="submux">
</p>

<h1 align="center">submux</h1>

<p align="center">
  <b>Хватит сжигать флагманские квоты и максимальную глубину рассуждений на рутинных подзадачах.</b><br>
  Маршрутизируйте задачи между <b>Antigravity (`agy`), Codex, Kimi Code, Grok Build, OpenCode, Pi и Qoder</b> (7 локальных AI CLI) по сложности из одного чата — со встроенным MCP App и Localhost Web UI.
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
  <img src="docs/images/demo.gif" width="800" alt="Демо submux: 5 уровней цена/качество, симулятор маршрутизации, пул из 7 AI CLI с настраиваемым Top-4 и сбросом по умолчанию, кэш-метрики и лог выполнения">
</p>

- **Единый локальный демон для 5 хост-клиентов** — Подключайте **Antigravity / `agy` CLI**, **Codex / Codex CLI**, **Kimi Code / Kimi Code CLI**, **Grok Build**, **OpenCode** и любой стандартный stdio MCP-клиент к одному процессу `submuxd` с общими лимитами параллелизма, очередью FIFO и сериализацией записи по репозиториям.
- **7 встроенных CLI-агентов с реальной проверкой авторизации** — Определяет наличие бинарного файла и статус входа (`Ready` / `Not Signed In` / `Not Installed` / `Error`) для **Antigravity CLI (`agy`)**, **Codex CLI**, **Kimi Code CLI**, **Grok Build**, **OpenCode**, **Pi** и **Qoder CLI**.
- **Трёхуровневый пул кандидатов и 5 уровней баланса цены и качества** — Настраивайте **Top-N моделей на провайдера** (по умолчанию Top 4 — охватывает текущее и предыдущее поколения, например `gpt-6.2` и `gpt-6.1`) и **Pareto-отсев глубины рассуждений** прямо в **Settings** и **Routing**, включайте/отключайте отдельных агентов, модели и уровни рассуждений вручную и сбрасывайте всё в один клик (**Reset to Defaults**). Переключайтесь между **Cost Saver**, **Fast**, **Balanced**, **Quality** и **Flagship** на основе публичных бенчмарков и локальной калибровки.
- **Только локально, без открытых секретов** — Демон слушает строго `127.0.0.1` с Bearer-токеном в `~/.submux/daemon.lock` (`0600`), запускает все процессы с `shell: false`, не хранит API-ключи в конфигурации и использует уже существующие локальные сессии CLI.

<p align="center">
  <sub>Если submux помогает экономить квоты и ускорять работу субагентов, ⭐ поможет другим разработчикам найти проект.</sub>
</p>

---

## Быстрый старт

Требуется **Node.js 22 или выше**.

Установите пакет один раз и подключите нужные хосты.

```bash
npm install -g submux
# antigravity | codex | kimi | grok | opencode | all
submux init --target codex
submux doctor --hosts-only
submux ui
```

Для подключения только MCP добавьте `--no-skill`, для предварительного просмотра — `--dry-run`. Для обновления выполните `npm install -g submux@latest`, затем `submux update`. Можно также подключиться через `npx -y submux init --target codex`.

Подробная настройка всех 5 хостов и универсальных stdio MCP-клиентов: [docs/host-setup.md](docs/host-setup.md) (на английском).

Команда `submux bench study` пересчитывает [результаты по 12 репозиториям](docs/delegation-study.md) без сети. В группе автоматического делегирования учитываются и задачи, которые основной агент выполнил сам.
Команда `submux bench cues` позволяет отдельно проверить [подсказки о делегировании и оставшемся времени](docs/delegation-cues.md) на двух задачах.

Команда `submux bench modules` сравнивает [изменения в нескольких модулях и небольшие задачи](docs/module-study.md) в одних и тех же репозиториях Django, Sphinx и SymPy.

Команда `submux bench discovery` [сравнивает две версии на одних и тех же задачах](docs/delegation-discovery.md). В обоих случаях основной агент сам решает, нужна ли помощь. Флаг `--receipts` позволяет измерить размер ответов без вызова модели.

Команда `submux bench parallel` [показывает время ожидания и подготовки ответа](docs/parallel-finish.md). Отдельно можно проверить, успел ли агент ответить в срок, когда исправление прошло тесты.

Команда `submux bench handoff` [показывает, что проверяет основной агент после получения ответа](docs/evidence-handoff.md). Среди примеров есть точная цитата с неверным выводом.

Команда `submux bench` пересчитывает [парные измерения](benchmarks/README.md) без сети. Проверьте сроки, тайм-ауты, фактические запуски и полноту учёта токенов. Команда `submux bench probes` измеряет задержку запуска с имитацией медленных адаптеров. Команда `submux bench delivery` проверяет планы, изменения файлов и сокращённые ответы локально с имитацией исполнителя. Ключ `--with-explicit` в испытании составных задач позволяет проверить запуск исполнителя в трёх режимах (хост без плагина, автоматическое делегирование и явный запрос). Проверить результаты без сети можно командой `submux bench delegation`.

`submux bench granularity` проверяет рекомендации по делегированию и группировке связанных файлов.

Команда `submux bench benefit` проверяет выбор между локальной работой и делегированием. Укажите JSON-файл с парными измерениями, чтобы сравнить все пять стратегий.

Раздел **Performance** показывает длительность этапов, перцентили и расход токенов. [Самообучение](docs/features.md#local-delegation-review) по умолчанию отключено. Периодический локальный анализ можно включить в настройках. Команда `submux bench history` измеряет локальную производительность, а `submux bench evolution` пересчитывает результаты испытаний.

По умолчанию анализ выполняется раз в сутки. Интервал можно изменить, а подсказки по другим задачам отключить отдельно. Очередь доступна во время загрузки агентов. Команды `submux bench startup` и `submux bench transfer` позволяют [повторить измерения](benchmarks/README.md#cross-task-advice-and-console-startup).

Сравните время, токены и результаты тестов командой `submux bench objectives`. На вкладке Agents можно обновить одного агента. Для [замера времени обнаружения](benchmarks/README.md#multiple-objectives-and-agent-discovery) запустите `submux bench catalog`.

Команда `submux bench quality` проверяет учёт решений основного агента, а `submux bench refresh` позволяет сравнить полное и частичное обновление без подключения к сети.

`submux bench planning` проверяет группировку задач и зависимости. `submux bench supervision` проверяет ход работы и передачу уточнений на имитаторах семи агентов.

### Архивный тест маршрутизации · v0.7.2 · 12 × 3

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/benchmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/benchmark-light.svg" />
    <img src="docs/images/benchmark-light.svg" width="820" alt="Бенчмарк submux v0.7.2 (3x повтора, 36 пар / 72 запуска): точность 34/36 без потерь, время -18.1%, выходные токены -29.2%, стоимость -8.3%" />
  </picture>
</p>

На независимом проекте `benchmarks/fixtures/mini-ledger` (12 задач с автопроверкой) проведены **3 чередующихся прогона (`36` пар / `72` реальных запуска Codex CLI)** в одном семействе моделей:

| Конфигурация | Прохождение | Общее время | Медиана | Выходные токены | Норм. стоимость |
|---|---:|---:|---:|---:|---:|
| Control (`gpt-6.2-sol @ xhigh` всегда) | `34/36 (94.4%)` | `2265.7s` | `54.0s` | `116,992` | `2,371.85` (`1.00x`) |
| **Treatment (`submux v0.7.2` Balanced · Top-4)** | **`34/36 (94.4%)`** | **`1854.9s` (`-18.1%` / `1.22x`)** | **`49.6s` (`-8.1%`)** | **`82,776` (`-29.2%`)** | **`2,174.33` (`-8.3%`)** |

> Каждую из 12 задач запускали трижды. Суммарное время сократилось у 10 задач. Число успешных проверок выросло у одной задачи, не изменилось у десяти и снизилось у одной. Для одной задачи неполны данные о токенах. Этих данных недостаточно, чтобы подтвердить равенство качества или пользу делегирования в текущей версии. [Расчёт и ограничения](benchmarks/README.md#task-level-reanalysis) · [Архитектура и планы](docs/architecture-review.md)

---

## Ключевые возможности

- **Независимые политики запуска и маршрутизации** — Отдельно управляйте тем, *когда* делегировать (`Explicit Only` / `Auto Trigger`), и тем, *как* выбирать исполнителя (`Smart Routing` / `Routing Table`), с явной политикой для несовпавших задач и режимами разделения ролей между хостом и субагентом.
- **Трёхуровневый пул кандидатов, сброс и количественный скоринг** — Автоматически оставляет Top-4 модели на провайдера (настраивается `Top 1..6` или все) и отсекает неэффективные уровни рассуждений по данным бенчмарков, с ручным переопределением и сбросом к значениям по умолчанию в один клик. Включает интерактивный **Route Simulator** и **Replay Eval** на 16 эталонных сценариях. Точность определения сценария и сложности показана отдельно от соответствия уровня рассуждений и прав доступа.
- **Синхронизация публичных лидербордов** — **Artificial Analysis Coding Agents**, **LMArena Coding**, **SWE-bench Verified**, **LiveCodeBench** и произвольные JSON/CSV URL.
- **Блокировки записи и наблюдаемость** — Нормализация `realpath` и корня `.git` с учётом вложенных директорий, параллельное выполнение `read-only` задач без блокировок и локальный журнал телеметрии `~/.submux/telemetry.ndjson` с байесовской самокалибровкой.

<p align="center">
  <img src="docs/images/routing-console.png" width="760" alt="Консоль Smart Routing в submux: 5 уровней цена/качество, управление пулом кандидатов и публичный рейтинг моделей">
</p>

<p align="center">
  <img src="docs/images/agents-console.png" width="760" alt="Вкладка Agents в submux: статус 7 CLI-агентов, переключатели Smart Routing, модели Top-4 и уровни глубины рассуждений">
</p>

<p align="center">
  <img src="docs/images/queue-console.png" width="760" alt="Вкладка Queue в submux: пул параллелизма, обоснование маршрутизации и журнал выполнения">
</p>

Подробная документация (на английском): [docs/features.md](docs/features.md) · Матрица агентов: [docs/supported-agents.md](docs/supported-agents.md) · Справочник CLI и MCP: [docs/reference.md](docs/reference.md).

---

## Поддерживаемые хосты и субагенты

| Категория | Поддерживаемые клиенты и бэкенды |
|---|---|
| **Хост-клиенты MCP (5)** | **Antigravity / `agy` CLI** (встроенный MCP App + Skill), **Codex / Codex CLI**, **Kimi Code / Kimi Code CLI**, **Grok Build**, **OpenCode**, а также любой стандартный stdio MCP-клиент ([Руководство по настройке](docs/host-setup.md)) |
| **CLI-бэкенды субагентов (7)** | **Antigravity CLI (`agy`)**, **Codex CLI**, **Kimi Code CLI**, **Grok Build**, **OpenCode**, **Pi**, **Qoder CLI** ([Полная матрица и авторизация](docs/supported-agents.md)) |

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
