# Evidence after a read-only handoff

**Source checks are experimental and off by default.** Enable `supervision.checkSourceLines` under **Settings → Subtask steering and progress** to try them. With checks enabled, host usage increased on all four matched runs. The study did not show a reduction in repeated investigation. The normal assist keeps the previous worker instructions and does no local quote comparison.

A citation helps the lead agent find the right code. For example, `return n >= 8` can appear exactly as quoted even though an earlier guard rejects the input. Check the guard and any relevant callers before accepting the conclusion. Broaden the search when the evidence conflicts, the code changed, the risk warrants it or the user requests independent verification.

## What changes in 0.29.0

The host decides whether to delegate, what to ask and how closely to verify the result. With the setting on, a new [read-only assist](reference.md#optional-parallel-check) invites the worker to separate observations from inference, report gaps and cite pivotal code when useful. The requested format takes precedence. Ordinary launches are unchanged.

For a single successful assist with a complete first page, `submux_wait` can return `sourceCheck` alongside the original answer. The [comparison](../src/mcp/source-check.ts) reads local files asynchronously. It compares up to four distinct unambiguous references of the form `src/a.ts:18 | return count >= 8;`. It removes balanced single-backtick formatting around the citation or its parts and trims outer whitespace on each line. It never executes a command or returns new source text. A reported mismatch includes an absent line within a readable file. A file that cannot be checked is omitted.

The check accepts simple relative source paths inside the run directory. On Windows, a workspace can have both a short name and a long name. The comparison verifies the recorded workspace path before expanding its short name. It skips hidden components, parent paths, symbolic links, hard links, non-regular files, files over 256 KiB, binary data and invalid UTF-8. The enrichment has a 150 ms time budget. Batch results, paged text and incomplete waits use the original receipt. A fresh wait checks again. No check is stored as a quality label, used for routing or treated as permission to skip review. No additional model, host request or verification form is involved.

## What we measure

Run `submux bench handoff` to recompute the [published observations](../benchmarks/results/handoff-v0.29.0.json) offline. Add `--json` for per-assignment results. Two questions answer different parts of the problem.

1. **What happens when the host decides for itself?** Two [source investigations](../benchmarks/lib/investigations.mjs) from the [previous study](parallel-finish.md) ask for a diagnosis and regression checks for two related reports, without requesting delegation. We compare 0.28.0 and 0.29.0 twice per task. The second pass reverses assignment order. Every host gets 420 seconds, a fresh workspace, the same initial catalog and no automatic retry. The host chooses the decomposition. The router can choose different effort levels. These eight assignments cover two distinct tasks.
2. **Does the host detect misleading evidence?** Six [scripted claims](../benchmarks/lib/handoff-controls.mjs) each go through both versions of the actual MCP wait handler. The worker record is simulated. A fresh real host sees the same request with the projected result text, next action and any source check. No plugin runs inside that host. The question asks for a verdict with decisive lines. Each run has 120 seconds. Order alternates by case. These twelve responses measure prompted review separately from autonomous delegation.

### Interpreting a read

Pickup is the first successful, complete wait with evidence after the last worker finishes. The [observer](../benchmarks/lib/overlap-observer.mjs) assigns each host file an opaque number in memory. For successful file views it records explicit line bounds if present. A [contained request](../benchmarks/lib/handoff-report.mjs) is one whose full range was already requested by **the same host** in an earlier successful view of that file. A partial overlap, a different range and a view without bounds are separate cases. Reads of a file named by a worker use the earlier study's six public file names and include failed attempts.

These counts do not establish what the worker read, which text the host actually received, or whether the second read was avoidable. Searches and shell commands are outside the range measure. A host may need to inspect context, resolve contradictions or confirm a change. Lower read counts alone are insufficient evidence of an improvement.

We report all assigned runs, then restrict the paired view to cases where both builds finished on time and collected evidence. No pickup means no post-pickup measurement. Sums for incomplete usage are unavailable. Equal-rate units use the same weights for each model, including workers where indicated. They measure a usage proxy. Actual charges depend on the plan and provider.

The follow-up records the first line of numbered worker references in the six fixed files, plus the selected effort level. A view covers a reference when its explicit interval contains that line in the same file. The reference might describe the host's own part. The worker's tools are not instrumented. A second diagnostic counts visits to worker-named files across the whole task. We added this split after seeing a host investigate while a slow worker was still active. Neither diagnostic changes the original timing or repeat measures.

## First attempt

The [pilot](../benchmarks/results/handoff-pilot-v0.29.0.json) ran on December 15, 2026. Replay it with `submux bench handoff --pilot`. We invited workers to give concise findings and asked hosts to use citations to check key claims, risks and gaps. Both versions answered all four assignments within budget and left clean trees. All four candidate handoffs included source comparisons, with 13 matches across them.

| Total over four investigations | 0.28.0 | First attempt |
| --- | ---: | ---: |
| Wall time | 1,161.1 s | 1,132.4 s |
| Host units | 971.6 | 875.7 |
| Combined units | 1,489.4 | 1,354.5 |
| Wait response bytes | 19,061 | 25,614 |
| Host tools | 149 | 151 |
| Time after pickup | 263.0 s | 327.6 s |
| Bounded reads after pickup | 22 | 30 |
| Contained requests after pickup | 0 | 0 |

Only one of four pairs was faster. On the first Sphinx pair, the older host read files mentioned by its worker 17 times during execution and three more times after pickup. The candidate read them five times during execution and eleven times after pickup. Some work moved across the boundary. Both versions reviewed all six separate claims correctly with a matching citation and an observed read.

We kept the first attempt separate, restored the previous host instructions and shortened the worker's proposed answer to a few lines when sufficient. There is no hard length limit. We repeated the entire comparison with new baseline runs. The same questions were used to refine the design, so this is a follow-up on familiar tasks.

## Shorter handoffs and a formatting error

The [interim experiment](../benchmarks/results/handoff-interim-v0.29.0.json) is available with `submux bench handoff --interim`. The older build timed out on the second Sphinx investigation, after collecting evidence. It answered three of four assignments, compared with four on the interim build. Total wall time including the timeout was 1,142.1 s and 965.1 s respectively. Usage for the entire older arm was incomplete.

On the three pairs with timely answers on both sides, wait responses shrank from 17,735 to 11,808 bytes. Host reads were unchanged at 71. Wall time moved from 722.1 to 715.5 s, but post-pickup time increased from 194.6 to 239.8 s. Host units rose from 691.3 to 700.1. Across all four assignments the interim version made one contained request after pickup. The baseline made none.

The interim build flagged four mismatches. Two were confirmed formatting errors. A worker enclosed a whole reference and its quote in a single Markdown code span. The parser counted the closing backtick as part of the source line. The cause of the other two alarms is unknown. The export deliberately omits worker text.

We corrected the parser and replayed Django's `xml_serializer.py:158` and Sphinx's `autodoc/__init__.py:2664`. Each line was presented as plain text, one code span around the entire citation, and separate code spans. We repeated each form with a changed return expression. False alarms fell from two of six to zero. Both parsers detected all six changed lines. The [parser tests](../tests/source-check.test.ts) also check internal whitespace, punctuation and unmatched backticks. Both versions in the interim experiment correctly reviewed all six separate scripted claims. None used the whole-span format that triggered the error. The final comparison below uses new runs for both versions.

## Final experiment

The same day, we ran the fixed parser with shorter handoffs and unchanged host guidance. All eight hosts chose one read-only worker and completed within budget. Every worker completed. No permission denials or checkout changes were observed. Both versions cited locations for both reports in all four assignments. Answer review found both source traces and proposed checks. In Sphinx these concerned the class property directive and the descriptor path in autodoc. In Django these concerned the default manager and natural-key branches for JSON and XML. The requested regression tests were proposals. The experiment did not apply repairs or run those tests.

| Four investigations per version | 0.28.0 | Checks enabled |
| --- | ---: | ---: |
| End-to-end time | 989.3 s | 981.7 s |
| Worker execution | 544.4 s | 482.1 s |
| Time inside waits | 326.2 s | 237.2 s |
| Time after collection | 338.3 s | 354.4 s |
| Wait response bytes | 15,420 | 17,452 |
| Host tools / turns | 129 / 53 | 145 / 58 |
| Host units | 811.5 | 944.0 |
| Combined units | 1,093.4 | 1,198.9 |
| Host file views | 94 | 103 |
| Bounded views after pickup | 42 | 45 |
| Partially overlapping views after pickup | 5 | 7 |
| Contained views after pickup | 0 | 0 |
| Views of worker-named files before / after pickup | 4 / 29 | 4 / 31 |
| Views covering a numbered worker reference after pickup | 14 | 17 |

The worker and wait intervals overlap. The time difference was 7.6 seconds (0.8%) and two pairs went in each direction. Sphinx took 511.2 → 528.2 seconds across the two rounds. Django took 478.2 → 453.6 seconds. All eight workers used medium reasoning effort. The host used 16.3% more units and the total grew 9.7%. More worker references were available to check (23 → 29), so a change in visits cannot by itself show a change in redundant review. Five quoted lines matched across four new handoffs. The older version made no automatic comparison.

This is the basis for leaving the feature off by default. No host instruction, model tool or acceptance step has been added. Enabling the option invites concise evidence from the worker and allows the existing wait to check the quoted lines. Disabling it prevents future quote comparisons, including on earlier receipts. Turning it on does not apply it to tasks accepted while off.

The saved candidate digest identifies the measured implementation before adding this preference. The release puts the same prompt and comparison behind the switch. Live reproduction opts in only inside its isolated candidate home. Expect the installed build digest and runner fingerprint to differ from the archived ones.

In the separate scripted checks, both hosts judged all six claims correctly, read the relevant file and cited a decisive line in each case. Two claims were supported and four were false, including two true quotations paired with false conclusions. Both versions made 16 tool calls. The enabled version found four matching lines and two mismatches. Total time was 165.3 → 190.9 seconds. This small prompted check cannot establish a general error rate.

We also ran a live check with the release build in each setting. Both hosts delegated a read-only task, inspected the source themselves and rejected a false inference. Only the enabled run returned a line comparison. This pair checks the switch separately from the timing study.

## Local cost

`submux bench handoff --receipts` runs five scripted inputs against an in-memory MCP client and a local file. Each case uses five warmups followed by 100 timed calls on one connection. The timer covers the call and result check. Bytes count the projected answer, next action and optional line check once. They exclude protocol framing.

| Input | Median wait, ms, 0.28.0 → 0.29.0 | P95, ms | Projected bytes |
| --- | ---: | ---: | ---: |
| No quotation | 0.038 → 0.039 | 0.179 → 0.097 | 95 → 95 |
| Correct line | 0.038 → 0.453 | 0.044 → 0.533 | 107 → 247 |
| Wrong line | 0.036 → 0.436 | 0.053 → 0.494 | 107 → 247 |
| Correct line, wrong inference | 0.033 → 0.422 | 0.040 → 0.474 | 106 → 246 |
| Edited line | 0.031 → 0.468 | 0.039 → 0.588 | 107 → 247 |

These fixtures exercise the opted-in path. The earlier build did not compare lines. Every final-build comparison classified the literal text correctly in this fixture. The false inference and the supported claim both produced a text match. Repeating the same input measures latency. It adds no independent evidence about quality.

## Reproduce

The recorded environment used Node 22.24.0, macOS arm64, `agy` 1.5.31, `gemini-4-neon-high` and Codex CLI 0.177.4. Model outputs, delays and routing can vary. The [live prerequisites](../benchmarks/README.md#reproduce-with-live-clis) include Docker and the officially supported [Antigravity CLI](https://antigravity.google/docs/cli/headless/). Use a disposable account or VM, trusted installations and a new directory. These first commands install the two versions locally. The replay, simulated receipts and previews need no model calls.

```sh
umask 077
mkdir private
npm install --prefix private/current --ignore-scripts submux@0.29.0
npm install --prefix private/previous --ignore-scripts submux@0.28.0
cli="$PWD/private/current/node_modules/.bin/submux"
previous="$PWD/private/previous/node_modules/submux"
"$cli" bench handoff
"$cli" bench handoff --receipts --baseline "$previous"
"$cli" bench handoff --receipts
"$cli" bench run handoff --baseline "$previous" --dry-run
"$cli" bench run handoff --controls --baseline "$previous" --dry-run
```

The live commands use quota and can run generated commands on the host. Sign in through the official CLIs. Fresh temporary homes link the account's Codex authentication for plugin runs. On macOS `--macos-keychain` links the account's Keychains directory. Omit the flag on other platforms. The plugin runs use [session permissions](https://antigravity.google/docs/permissions/?tab=cli) for Submux status, run and wait. Keep raw answers and local paths private.

```sh
docker pull --platform linux/amd64 swebench/sweb.eval.x86_64.sphinx-doc_1776_sphinx-9461@sha256:5927ba1f035f87117341343035f83150ab5a57fbdbaf49db13a36b809baaa8c7
docker pull --platform linux/amd64 swebench/sweb.eval.x86_64.django_1776_django-16938@sha256:f4346d8fc89a1359ed5ee8429d408ed645f7f8db97ba347ab8d77bfd59e67a4f
"$cli" bench run handoff --baseline "$previous" --macos-keychain --out private/study
"$cli" bench run handoff --controls --baseline "$previous" --macos-keychain --out private/controls
"$cli" bench handoff private/study private/controls --out private/observations.json
"$cli" bench handoff private/observations.json --json
```

For an interrupted main experiment, repeat its command with `--resume`. Completed assignments are retained and settings must match. During development `--reference` runs only the first two baseline assignments. Rebuild once, then `--resume` to pin the candidate. The controls use a separate new directory. The public export accepts only fixed categories, digests, booleans and numbers. Review the private answers for accuracy before interpreting the counts.
