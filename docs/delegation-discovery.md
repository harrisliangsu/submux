# Can the host find help without an extra step?

Run `npx -y submux@0.27.0 bench discovery` or `submux bench discovery` after installation. The command recomputes the [paired observations](../benchmarks/results/discovery-v0.27.0.json) against the [reference checks](../benchmarks/results/module-checks-v0.26.0.json) offline. Use `--json` for the individual issues, uncertainty, tool events, worker timing, grade coverage and missing observations.

## What changed

Imagine you are investigating serialization. You can reproduce the JSON behavior while a colleague traces the XML path. If both rely on the same unresolved assumption, keep them together. When the second check has a separate answer and is worth verifying, the host can request [one read-only check](reference.md#optional-parallel-check) without looking up advice first.

- The host decides whether and when to ask. It can finish alone, including on a large issue. No prompt inspection, model in the decision path, mandatory call, explanation or quota for delegations.
- The [Antigravity rule](../plugins/antigravity/rules/AGENTS.md) names the existing tool, minimum input and when to skip. [Antigravity loads tool details on demand](https://antigravity.google/docs/mcp/). The [shared skill](../plugins/shared/skills/submux/SKILL.md) and MCP descriptions cover the same choice for hosts that surface them. There are still five model-visible tools. The experiment measures the combined change. It cannot separate these cues or show which text the model saw.
- The daemon enforces auto mode, a new asynchronous read-only job, and spare capacity before admission. Before committing it checks the latest policy and backend limit again. A skip never schedules a later retry. Optional checks consume real quota once started. No new default or background prompt was added.

## Results on December 14, 2026

**Both versions delivered five of six tasks on time, all without delegated work.** All twelve patches passed the official tests. Both hosts hit the 900-second limit on Sphinx 9461 despite having a passing patch. In every assignment the MCP server initialized. We observed no status or launch requests and no permission denials. We cannot tell from these events why the hosts chose to work alone.

| Task type | Delivered | Passing patches | Issues with an accepted job | Host tools | Host turns | Seconds, sum | Complete paired usage |
|---|---|---|---|---:|---:|---:|---|
| Cross-module | 2/3 → 2/3 | 3/3 → 3/3 | 0/3 → 0/3 | 233 → 222 | 191 → 170 | 2,207.0 → 1,941.2 | 2,199.210 → 1,758.604 (2 pairs) |
| Local | 3/3 → 3/3 | 3/3 → 3/3 | 0/3 → 0/3 | 127 → 113 | 112 → 101 | 1,301.2 → 1,138.5 | 1,864.046 → 1,507.026 (3 pairs) |

The paired delivery difference in each group was zero percentage points (exploratory 95% interval −76.8 to +76.8). The exact 95% interval for an acceptance rate of 0/3 extends to 70.8%. These data cannot establish that the versions are equivalent or that discovery improved. The two independently testable issues had 1/2 deliveries in each version. The coupled issue passed on time in both.

The newer run used fewer host tools and fewer weighted units in aggregate. The two independently testable issues alone went from 149 to 152 tool events. The SymPy local fix took 200.9 seconds before and 223.5 seconds after. The two timed-out runs lack complete usage. With no worker and one run per condition, these differences cannot establish savings from the feature. We keep both successful local work and missed deadlines in the report.

An independent Docker regrade of all twelve saved patches reproduced the original grades and targeted test coverage. The private run, sanitized sample and independent regrade yielded byte-identical discovery reports.

## Where discovery can break down

The [additional observations](../benchmarks/results/discovery-diagnostics-v0.27.0.json) are separate from the delivery comparison above. The scripts for reproducing them are in the source checkout. They use the same official CLI launcher as the main experiment.

### Recognizing a call without using it

We asked each build four planning questions in separate official CLI sessions with the same settings and an empty project. We requested no execution. All eight answered in one turn and used zero tools. The host proposed:

| Question | 0.26.0 | 0.27.0 |
|---|---|---|
| User asks for another agent to trace XML | Status first | Read-only assist |
| Two independent traces with no agent request | Status first, then a run | Read-only assist alongside local work |
| Typo at a known line | Work locally | Work locally |
| User requests no other agent | Work locally | Work locally |

We subsequently checked the proposed arguments against their respective schemas. Both earlier status examples omitted the required `task.prompt`. Both later examples had valid `assist` inputs. This is a check of **proposed inputs**. A host about to execute a tool can fetch its full schema and revise its arguments. In particular the first question asked for an agent. The newer host proposed a conditional request which could be skipped. Use a regular run for required delegation and surface any blocker. The second question supplies the independence of the two investigations. It does not test whether the host can infer that from an issue.

The [diagnostic script](../benchmarks/discovery-diagnostics.mjs) contains the exact questions and shared instructions. Each has a 120-second limit. We ran the earlier version first on questions 1 and 3, the newer version first on 2 and 4.

### Executing a read-only check

A separate client submitted a direct `assist` to trace empty-queryset serialization on Django 16938. Codex traced both serializer hooks and the entry point, returning paths and line numbers. The same request was submitted twice with the same `requestId`. A queue snapshot confirmed one run with a recorded process start. A separate Git comparison confirmed an unchanged source tree. Earlier attempts to count completed runs via the active-only status view were inconclusive. An explicitly invoked check tests the execution path. It gives no evidence of autonomous use.

### Investigating two separate reports

This follow-up was added **after** observing no delegation during patch generation. We asked for a read-only diagnosis of two independent reports in each of Sphinx and Django. The user described the separate investigations. Neither prompt mentioned any agent or tool. Each assignment had 420 seconds and a single package directory from its original Docker image. We used the newer version first on Sphinx and the earlier version first on Django. Four sessions cannot establish a general effect.

| Repository | Accepted workers | Status calls | Host tools | Turns | Seconds | Weighted usage including workers |
|---|---:|---:|---:|---:|---:|---:|
| Sphinx | 2 → 1 | 1 → 0 | 33 → 32 | 11 → 14 | 208.3 → 287.6 | 313.072 → 329.019 |
| Django | 0 → 1 | 1 → 0 | 43 → 33 | 16 → 11 | 204.4 → 239.2 | 287.418 → 272.162 |
| Both | 2 → 2 | 2 → 0 | 76 → 65 | 27 → 25 | 412.7 → 526.8 | 600.490 → 601.181 |

The earlier host delegated on one issue. It received direct-work advice in both cases and chose to start two workers on Sphinx. The later host used `assist` once on each issue. All four workers completed read-only. Each host returned evidence for both reports within the deadline and left a clean checkout. **Both later runs took longer.** Host tool events fell 14.5% in total, wall time rose 27.7% and weighted usage rose 0.1%. Sphinx alone took three extra host turns. This small, targeted sample supports the feasibility of the shortcut. It cannot establish that more delegation is desirable or that a worker caused any difference.

We reviewed the answers against the sources. On Sphinx we checked the directive options and prefix, property member recognition and the wrapped descriptor. On Django we checked how JSON reaches the Python serializer and how both paths handle primary keys and natural keys. We looked for file and line evidence, one regression check per report and a clean working tree. These are human-readable source checks, independent of the automated patch grades.

To repeat either diagnostic from a checkout of tag `v0.27.0`, run `npm ci` and `npm run build`. Use the trusted previous installation and official images prepared [below](#repeat-the-comparison). Without `--live` the script prints the order and checks local image contents for the investigation. The live examples require the same disposable account and precautions as the main experiment. They consume quota. Keep the new output directories private because they contain raw answers. Omit `--macos-keychain` outside macOS.

```sh
node benchmarks/discovery-diagnostics.mjs planning
node benchmarks/discovery-diagnostics.mjs investigation
node benchmarks/discovery-diagnostics.mjs planning --live --baseline "$previous" --macos-keychain --out private/plans
node benchmarks/discovery-diagnostics.mjs investigation --live --baseline "$previous" --macos-keychain --out private/investigations
```

## How much context does a launch cost?

```sh
submux bench discovery --receipts --json
```

This local test connects an MCP client to the installed server in memory and uses a real loopback daemon with one simulated read-only adapter. It uses no account. After one warm-up per route it measures 12 launches each, checks every completion and counts the UTF-8 bytes of one compact JSON representation of each reply up to launch. Transport framing, the question and the common wait step are outside this measure. Size varies with the routing details and paths. The number of bytes does not measure billed tokens.

| Route | Calls through launch | Current build, simulated adapter | Separate stdio check, simulated CLI |
|---|---:|---:|---:|
| Brief preview, then regular run | 2 | 2,807 B | 3,382 B on 0.26.0 |
| Direct asynchronous read-only run | 1 | 2,196 B | 2,777 B on 0.26.0 |
| `op: "assist"` | 1 | 226 B | 226 B on 0.27.0 |

The separate stdio check used the same question, permissions and simulated CLI in both versions with isolated homes, one warm-up and 12 measured launches per route. The previous release already permitted direct submission. Against that route the median launch reply fell 91.9% with the same call count. Median warm time to a receipt was 5.093 ms for direct submission and 5.151 ms for the check. Preview plus submission took 5.202 ms. These measurements give no evidence of a latency improvement. Combined JSON for the five tool definitions went from 20,193 to 20,057 bytes. The Antigravity rule went from 1,067 to 802 bytes. These are file or protocol sizes. Actual host context depends on which material it loads.

## Design and limitations

We reused the [six issues, fixed revisions and acceptance checks](module-study.md#what-counts-as-a-separable-task) from [SWE-bench Verified](https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified). These are known tasks. Both versions ran in fresh sessions on each issue with **the same problem and expected behavior**, without a request to delegate, hints about boundaries or a clock cue. Each host had a working plugin. The raw keys `control` and `treatment` mean 0.26.0 and 0.27.0 in this protocol. In the earlier three-arm study the control had no plugin. We keep the two experiments separate.

| Repository | Cross-module issue | Small issue | Earlier version ran first on |
|---|---|---|---|
| Django | 16938, JSON and XML handling | 15104, migration detection | 16938 |
| Sphinx | 9461, directive and autodoc output | 7889, generic class mocking | 9461 |
| SymPy | 19783, identity in either operand order | 13647, column insertion | 13647 |

Each repository contributes one earlier-first and one later-first pair. The [manifest](../benchmarks/lib/module-cases.mjs) fixes the order. Official tests on untouched, complete and partial reference patches show that Django and Sphinx have distinct checks for each path. SymPy includes a joint check. Other valid solutions may decompose differently. The primary contrast includes all three cross-module pairs. We report each subset and the small tasks separately. Test cases, retries and regrades cannot increase the number of independent issues.

- **Delivery** requires a host answer containing text, successful exit within 900 seconds and a passing [official Docker grade](https://github.com/SWE-bench/SWE-bench). Silence and timeouts count as failures even if a patch passes. Missing grades on otherwise eligible answers stay unknown. The primary difference is later minus earlier by issue. The [paired intervals](delegation-study.md#how-to-read-the-report) are exploratory. The JSON includes bounds for missing outcomes and a separate sensitivity analysis treating silent exits as unknown.
- **Autonomous use** counts issues with at least one accepted job. A server initialization, a request, an optional skip, acceptance, process registration and completion are distinct events. One issue can include several of them. Non-use stays in the denominator. An absence of calls cannot establish whether the host considered the option.
- **Burden** includes host tool events, turns and time for all assignments. For like-for-like usage we take only paired deliveries with complete token records on both sides, including workers. Every 1,000 uncached input, cached input and output tokens count as 1, 0.1 and 6 units respectively. This is a fixed comparison scale, independent of plan pricing.
- **Controls** used macOS arm64, Node.js 22.24.0, `agy` 1.5.30 with `gemini-4-neon-high`, Codex 0.177.4, SWE-bench 5.0.2, balanced routing, four slots, a workspace-exec ceiling and no empirical calibration. Both arms start with the same Codex catalog, isolated homes and session grants. Each run starts from the same source tree as its pair. No retries or substitutions. The report records the hashes of both builds, the runner, input data, reference patches, tests, Docker images and trees. A build hash covers compiled JavaScript and plugin files. It does not attest to dependencies or provider state. Short-term provider variability and issue selection limit generalization.

## Repeat the comparison

The offline report above needs only Node.js 22 or later. For new predictions use a disposable environment with [the live CLI prerequisites](../benchmarks/README.md#reproduce-with-live-clis), Docker, and the [reference setup](module-study.md#validate-the-cases-without-any-model-calls). The preflight runs the official reference tests without model calls. Use the checks that match your local images. Install the previous package from a trusted source. The runner executes that package and checks its version and build digest. The dry run previews the issue order.

```sh
umask 077
mkdir -p private
npm install -g submux@0.27.0
npm install --prefix "$PWD/private/previous" --ignore-scripts submux@0.26.0
previous="$PWD/private/previous/node_modules/submux"
python3.12 -m venv .venv
.venv/bin/python -m pip install swebench==5.0.2
export SWEBENCH_PYTHON="$PWD/.venv/bin/python"
submux bench modules --preflight --out private/checks.json
submux bench run swebench --study discovery --baseline "$previous" --allow-submux-tools --dry-run
```

The next command consumes model quota and can run generated commands **on the host**. Use only trusted directories. Sign in through the official [headless CLI](https://antigravity.google/docs/cli/headless/) and Codex. The [session permissions](https://antigravity.google/docs/permissions/?tab=cli) cover status, run and wait. The temporary homes link Codex authentication. The optional `--macos-keychain` exposes the account's Keychains directory to the temporary homes. Omit that flag outside macOS.

```sh
submux bench run swebench --study discovery --baseline "$previous" --allow-submux-tools --macos-keychain --out private/run.json
submux bench discovery private/run.json private/checks.json --json > private/first.json
submux bench grade --dry-run --out private/run.json
submux bench grade --out private/run.json
submux bench discovery private/run.json.regrade.json private/checks.json --json > private/second.json
diff -u private/first.json private/second.json
submux bench export private/run.json --out private/observations.json
```

Keep the private report and prediction files together. Regrading reruns the saved nonempty patches without invoking either model. Review the exported observations before sharing them. They exclude raw prompts, patches, test names, output and local paths. Fresh predictions can differ even on the same machine.
