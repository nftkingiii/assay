# Behavior check: measured runs (2026-12-16)

All numbers below are exactly as measured by `assay check` on 2026-12-16. All
costs are list-price estimates, not invoices. Cost figures are total spend for
the runs described (not cost per passing change).

## Model ids and routers

The handoff named pinned Fireworks ids
`accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast` and
`accounts/fireworks/models/deepseek-v4p1-flash`. On this Nexus plan both
returned HTTP 403 ("Model ... is not included"; only `firerouter`, `nexus` and
`auto` are included), so these runs use Nexus router ids instead:

- `auto`: expected to serve `deepseek-v4p1-flash-1214-ultrafast` (Ultra-fast).
- `firerouter`: expected to serve `deepseek-v4p1-flash-1214` (standard, same
  model and version, only the speed tier differs).

`response.model` was recorded for every round (saved in each run's
`roundModels`). A run that served any model other than its expected model is
marked below and left out of the speed comparison.

## Speed comparison (run first)

Command: `assay check <turn> --budget 90 --max-usd 0.50 --model <id> --json`
in `~/assay`. Turn 2 and turn 3, one auto/firerouter pair each, plus one
repeat pair on turn 2 (6 runs). No speed run stopped on cost; all stopped on
budget.

| Run | Turn | Requested | Models served (rounds) | Valid for comparison | Rounds | Inputs tried | Differences | Tokens in/out | Cost (list-price estimate) | Wall ms |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 2 | auto | deepseek-v4p1-flash-1214-ultrafast (13), glm-5p3 (5) | No: mixed, served non-ultrafast glm-5p3 | 18 | 117 | 109 | 70657 / 46934 | $0.2620 | 91356 |
| 2 | 2 | firerouter | deepseek-v4p1-flash-1214 (3) | Yes | 3 | 40 | 36 | 10131 / 6585 | unknown (estimated $0.0396) | 91020 |
| 3 | 2 repeat | auto | deepseek-v4p1-flash-1214-ultrafast (15), glm-5p3 (3) | No: mixed, served non-ultrafast glm-5p3 | 18 | 133 | 131 | 69369 / 47771 | $0.2568 | 91037 |
| 4 | 2 repeat | firerouter | deepseek-v4p1-flash-1214 (2), glm-5p3 (2) | No: mixed, served glm-5p3 | 4 | 30 | 29 | 13173 / 6410 | unknown (estimated $0.0330; total cap spend $0.0379) | 91208 |
| 5 | 3 | auto | deepseek-v4p1-flash-1214-ultrafast (23), glm-5p3 (9) | No: mixed, served non-ultrafast glm-5p3 | 32 | 219 | 0 | 82160 / 39596 | $0.2344 | 90965 |
| 6 | 3 | firerouter | glm-5p3 (10), deepseek-v4p1-flash-1214 (3) | No: mixed, served glm-5p3 | 13 | 114 | 0 | 30490 / 4659 | unknown (estimated $0.0279; total cap spend $0.0413) | 91195 |

Result of the comparison: only run 2 served the expected model on every
round. Every `auto` run and two of three `firerouter` runs were mixed with
`glm-5p3` by the router, so no clean pair under the run rule was obtained and
no speed conclusion is claimed from these runs. These six runs are kept as
"no clean pair under the run rule".

`deepseek-v4p1-flash-1214` (standard) has no price in `prices.default.json`,
so its ledger cost is `"unknown"`. The `--max-usd 0.50` cap for those runs used
the highest known DeepSeek rate (`deepseek-v4p1-flash-1214-ultrafast`,
$1.20 / $0.024 / $4.80 per 1M tokens) as a labeled estimate; the cap never
bound (all six runs stopped on budget).

Speed runs total (list-price estimate, including the DeepSeek-rate estimate
for the standard model): $0.8720. Priced rounds alone sum to $0.7532; the
remaining $0.1187 is the estimate for unpriced `deepseek-v4p1-flash-1214`
rounds.

## Real turns

Rule (fixed before running): every turn in the four repos whose ledger diff
changed more than 50 lines and that changed at least one exported function
present on both sides. 14 turns. Command:
`assay check <turn> --budget 20 --max-usd 0.07 --json` in each repo. All runs
completed; none stopped with status `error`.

| Repo | Turn | Status | Rounds | Inputs tried | Differences | Functions checked (inputs / differences) | Models served | Tokens in/out | Cost (list-price estimate) | Stopped by |
|---|---|---|---|---|---|---|---|---|---|---|
| assay | 2 | differs | 4 | 40 | 36 | init 40/36 | deepseek-v4p1-flash-1214-ultrafast | 14139 / 10116 | $0.0520 | budget |
| assay | 3 | same-so-far (no difference found in 91 inputs) | 6 | 91 | 0 | runTestsForTurn 91/0 | deepseek-v4p1-flash-1214-ultrafast, glm-5p3 | 14900 / 5100 | $0.0290 | budget |
| assay | 4 | same-so-far (no difference found in 19 inputs) | 1 | 19 | 0 | readRows 19/0 | glm-5p3 | 990 / 87 | $0.0017 | budget |
| assay | 6 | differs | 5 | 75 | 74 | init 35/34, loadPrices 40/40 | deepseek-v4p1-flash-1214-ultrafast, glm-5p3 | 10972 / 8934 | $0.0554 | budget |
| assay | 8 | differs | 6 | 62 | 38 | readConfig 20/0, init 20/17, noChangeTests 1/1, pendingTests 1/1, writeReport 20/19 | glm-5p3, deepseek-v4p1-flash-1214-ultrafast | 11326 / 7747 | $0.0503 | budget |
| assay | 14 | differs | 4 | 36 | 14 | createCheckpoint 20/0, init 16/14 | deepseek-v4p1-flash-1214-ultrafast | 10283 / 11810 | $0.0686 | budget |
| assay | 15 | same-so-far (no difference found in 11 inputs) | 2 | 11 | 0 | formatSummary 11/0 | glm-5p3, deepseek-v4p1-flash-1214-ultrafast | 5051 / 5018 | $0.0297 | budget |
| gasward | 2 | differs | 4 | 60 | 14 | readLedger 20/6, verifyLedger 20/8, createFakeChain 20/0 | deepseek-v4p1-flash-1214-ultrafast | 7899 / 9542 | $0.0553 | budget |
| gasward | 6 | differs | 4 | 20 | 9 | buildCalldata 20/9 | glm-5p3, deepseek-v4p1-flash-1214-ultrafast | 5048 / 6826 | $0.0362 | budget |
| gasward | 7 | same-so-far (no difference found in 80 inputs) | 5 | 80 | 0 | createRpc 80/0 | deepseek-v4p1-flash-1214-ultrafast | 10706 / 13643 | $0.0754 | cost |
| parallax | 8 | same-so-far (no difference found in 39 inputs) | 3 | 39 | 0 | points 39/0 | deepseek-v4p1-flash-1214-ultrafast | 9161 / 10548 | $0.0577 | budget |
| parallax | 9 | error (no valid inputs generated) | 1 | 0 | 0 | markdown, scoreRound, samplesOf: 0 inputs tried | glm-5p3 | 2649 / 2596 | $0.0151 | budget |
| parallax | 10 | error (no valid inputs generated) | 3 | 0 | 0 | plan: 0 inputs tried | deepseek-v4p1-flash-1214-ultrafast | 8598 / 12000 | $0.0615 | budget |
| goldrush-gh | 3 | same-so-far (no difference found in 40 inputs) | 3 | 40 | 0 | loadStore 40/0 | deepseek-v4p1-flash-1214-ultrafast, glm-5p3 | 8704 / 5421 | $0.0339 | budget |

Superseded rows: the first-run results for assay turns 2, 6, 8 and 14 are
superseded: temp-path noise, fixed in ba3e82d. Re-run results are in the next
section.

Notes on individual rows:
- Invalid model replies dropped (not JSON / empty): assay 2: 2, 3: 1, 6: 1,
  8: 1, 14: 6, 15: 1; gasward 2: 1, 6: 22, 7: 1; parallax 8: 1, 9: 1, 10: 3;
  goldrush-gh 3: 1.
- parallax turn 9 and turn 10 tried 0 inputs because every model reply in those
  runs was empty or invalid JSON. Their status is `error` with reason
  `no valid inputs generated` (ledger rows corrected), not `same-so-far`.
- assay turn 2, 6, 8 and 14 differ partly because `init` is side-effecting and
  its output contains the temp-tree path (`/tmp/assay-before-...` vs
  `/tmp/assay-after-...`) and the harness child's argv path, as well as real
  output-line changes (for example `init` on turn 2 added the
  `prices: no prices.default.json found next to the CLI` line; turn 8 added a
  `label:` line; turn 14 added `baseline: none (not a git repo)`). These are
  reported as behavior differs, not called bugs.
- gasward turn 2 and 6 differences are thrown error classes, for example
  `readLedger(["package.json"])` threw `SyntaxError` before and `Error` after;
  `buildCalldata([{"fn":"   "}])` threw `TypeError` before and `Error` after;
  `verifyLedger(["src/ledger.mjs"])` threw `SyntaxError` before and returned
  `{ok:false, why:...}` after. These are reported as behavior differs, not
  called bugs.
- Regression test files written (pinning the old behavior) for every differing
  turn: `~/assay/.assay/checks/turn-{2,6,8,14}.test.ts` and
  `~/gasward/.assay/checks/turn-2.test.ts`, `turn-6.test.ts`.

Real runs total (list-price estimate): $0.6218 across 14 turns.

## Step 4 total (list-price estimates)

- Speed runs total: $0.8720 (includes $0.1187 labeled estimate for unpriced
  standard-model rounds).
- Real runs total: $0.6218.
- Step 4 total: $1.4938. Cumulative add-on spending including earlier probe
  and seeded runs: about $2.34 of the $5 week limit.

## Re-runs after fixes (commit ba3e82d)

Fixes in `ba3e82d`: canonical output replaces each side's temp root and the
harness argv path with `<root>` before comparing; the child `HOME` and `TMPDIR`
are a fresh temp dir; a run that tried 0 inputs is status `error` with reason
`no valid inputs generated`; per-round generation wall time and
`response.model` are recorded (`roundTimings`).

Speed rule (written before the new runs): "Compare per-round generation time
of rounds served by deepseek-v4p1-flash-1214-ultrafast vs rounds served by
deepseek-v4p1-flash-1214, all rounds from the new runs, median and range;
rounds served by any other model are excluded and counted."

New speed runs: assay turn 3, one auto and one firerouter run,
`--budget 90 --max-usd 0.50`, twice (4 runs). Results are appended below after
the runs.

Real re-runs: assay turns 2, 6, 8 and 14 with the same
`--budget 20 --max-usd 0.07`. Results are appended below after the runs.
