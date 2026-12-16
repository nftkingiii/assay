# Assay

Nexus shows how much money Auto routing saved. Assay shows whether the cheaper
model's work held up. It links each Nexus Auto turn to the model that served it
and the code it changed, runs your tests after the turn, and reports the cost
per passing change for each model, with a flag on every turn that broke the
tests and what it cost to fix.

![Assay report](docs/report.png)

## The problem

A router chooses a model before it sees the outcome, and a wrong choice costs
more than the money it saved. Nexus Usage reports savings against an all-frontier
baseline, not whether the work passed. Assay closes that gap with your own tests.

## Setup

You need Node 22 or newer, git, and the [Nexus CLI](https://nexus.fireworks.ai).

```bash
# 1. Route Claude Code through Nexus with open-weight models only
curl -fsSL https://nexus.fireworks.ai/install.sh | bash
nexus login
nexus auto --providers fireworks
nexus claude

# 2. Build Assay
npm install
npm run build
npm link

# 3. In the repo you want to measure
cd ~/my-project
assay init --test "npm test"
```

`assay init` writes `.assay/config.json` (your test command and a 300 second
timeout), copies the price table to `.assay/prices.json`, and adds a Stop hook
to `.claude/settings.local.json` that runs `assay record` after every Claude
Code turn. It also gitignores `.assay/` and `.claude/settings.local.json`.

Then code as usual. After each turn:

```bash
assay summary          # per-model table
assay summary --json   # the same numbers as JSON, for CI
assay doctor           # check the hook, CLI path, test command and model prices
assay export --out <f> # scrubbed copy of the ledger for publishing
assay report [--open]  # self-contained HTML report at .assay/report.html
assay explain <turn>   # ask Nexus Auto why a turn broke the tests
```

`assay explain` needs `FIREWORKS_API_KEY` in your shell. Without it the command
prints `Set FIREWORKS_API_KEY to use explain` and exits 0.

### Check your setup

`assay doctor` runs four checks and prints one plain PASS or FAIL line for
each, with a fix hint on every failure:

- the Stop hook is installed in `.claude/settings.local.json`;
- the CLI path inside that hook exists;
- the configured test command runs and passes;
- every model in the ledger has a price in `.assay/prices.json` or the
  packaged table.

It exits 1 if any check fails, so it can gate a CI job or a fresh setup.

### In CI

`assay summary --json` prints one JSON object and nothing else (example values):

```json
{
  "estimate": "list-price estimate",
  "generatedAt": "2026-12-15T12:00:00.000Z",
  "label": "Scripted demo: six prompts from docs/demo-script.md.",
  "prices": { "source": "...", "url": "...", "readDate": "2026-12-15", "unit": "USD per 1M tokens" },
  "models": [
    {
      "model": "glm-5p3-flash",
      "turns": 4,
      "changes": 3,
      "testedChanges": 3,
      "passedChanges": 3,
      "passRate": 1,
      "breaks": 0,
      "reworkCost": null,
      "totalCost": 0.12,
      "costPerPassingChange": 0.04
    }
  ],
  "totals": {
    "model": "Total",
    "turns": 4,
    "changes": 3,
    "testedChanges": 3,
    "passedChanges": 3,
    "passRate": 1,
    "breaks": 0,
    "reworkCost": null,
    "totalCost": 0.12,
    "costPerPassingChange": 0.04
  },
  "pricedOnly": null,
  "pendingTurns": [],
  "backfilledTurns": []
}
```

Costs are USD floats and `null` when the model's price is unknown or there is
no passing change; `null` never means zero. `passRate` is a fraction or `null`
when no change was tested. `reworkCost` is `null` when there were no breaks.
When some turns are priced and some are not, the totals stay `null` and
`pricedOnly` becomes `{ "cost", "turns", "totalTurns", "changes", "totalChanges" }`
for the priced turns only, matching the "Priced turns only" line in the table
and the report (a priced turn that changed no files still counts as a turn).
Gate on `totals.breaks`, `totals.passRate` or `totals.costPerPassingChange` as
your CI needs.

## Model settings

Claude Code runs through Nexus Auto with the Fireworks provider and open-weight
models only (`nexus auto --providers fireworks`). Assay reads the served model
from the transcript's `message.model` field, so each row names the concrete
model that answered, not the `auto` alias. If a field is missing, the row says
`unknown`; Assay never guesses a model name.

## How it works

**Hook.** `assay record` is called by the Stop hook after every turn. It reads
the hook JSON from stdin, finds the assistant entries added since the previous
recorded turn in that session, sums their token usage, and takes the model of
the entry that ended the turn.

**Checkpoints.** Each turn's working tree is captured as a commit on a hidden
ref (`refs/assay/<turn>`) using a temporary git index, so your own staging area
is never touched. The diff between consecutive checkpoints gives the files and
line counts for each turn. Files committed before `assay init` are not counted
as a turn's changes.

**Background tests.** If the turn changed files, `record` starts a detached
worker and returns at once (about 0.1 s). Workers queue in turn order behind a
lock file, run the configured command with the timeout, and write
`pass | fail | timeout | error`, the test counts when the runner prints them,
the duration and the last 40 lines of output back to that turn's ledger row.
Turns that change no files are marked `not run (no change)`.

**Attribution.** Over the ledger, a change turn that goes from a green test run
to a red one opens a break. Every turn after the break up to and including the
turn that goes green again is that break's rework, and their cost is charged to
the breaking turn.

## How cost is estimated

`.assay/prices.json` holds list-price rates per model: input, cached input and
output, in USD per 1M tokens. The shipped `prices.default.json` was read from
[Fireworks public pricing](https://fireworks.ai/pricing) on 2026-12-15 and
checked against the rate table in `nexus claude usage -v`. One id,
`deepseek-v4p1-flash-1214-ultrafast`, was added on 2026-12-16 at the Fireworks
Ultra-fast rate ($1.20 input, $0.024 cached input, $4.80 output per 1M tokens)
from Fireworks' Dec 2, 2026 post; the same rate is used for both ledger turn
costs and `assay check` runs.

Cost per turn is `input * input + output * output + cacheRead * cachedInput +
cacheWrite * input`, divided by one million. Fireworks lists no separate
cache-write rate for these models, so cache writes are priced at the input
rate. Every cost in the CLI and the report is a **list-price estimate**, not an
invoice.

`unknown` means the model id is not in the price table or no price file was
found. Unknown is never reported as zero. Add the model to
`.assay/prices.json` with rates from the pricing page to get a number.

## Real use

Four of the ledgers behind Assay come from real work, not demo runs:

- **Dogfood ledger:** `.assay/ledger.jsonl` in this repo, written by the Stop
  hook on every turn of building Assay itself.
- **Gasward run:** the ledger in the separate Gasward project
  (`~/gasward/.assay/ledger.jsonl`), written while working on Gasward through
  Nexus Auto.
- **Parallax run:** the ledger in the separate Parallax project
  (`~/parallax/.assay/ledger.jsonl`).
- **Goldrush run:** the ledger in the separate Goldrush project
  (`~/goldrush-gh/.assay/ledger.jsonl`).

To produce the numbers yourself, run these in each repo:

```bash
cd ~/assay && assay summary
cd ~/gasward && assay summary
cd ~/parallax && assay summary
cd ~/goldrush-gh && assay summary
```

For the machine-readable form or the report:

```bash
assay summary --json
assay report
```

To check where the rows came from, each row carries its session and transcript
path:

```bash
jq -r '[.turn, .timestamp, .model, .sessionId] | @tsv' .assay/ledger.jsonl
```

The output below is exactly as printed; nothing in this section is rounded or
edited. Exported copies of the four real ledgers are in `docs/evidence/`
(linked below), written with `assay export --out <file>`: transcript paths,
session ids, last uuids and home paths are removed, and each row carries its
list-price `cost` (null when the model's price is unknown).

Dogfood ledger (exported: [docs/evidence/assay.jsonl](docs/evidence/assay.jsonl)):

```
Assay summary (list-price estimate)
Prices read 2026-12-15 from https://fireworks.ai/pricing. All costs are list-price estimates.

Model                               Turns  Changes  Pass rate   Breaks  Rework cost  Cost per passing change
----------------------------------  -----  -------  ---------  -------  -----------  -----------------------
deepseek-v4p1-flash-1017-ultrafast     12       12       100%        0          n/a                    $0.17
deepseek-v4p1-flash-1214-ultrafast     11        9        89%  1 BROKE        $0.00                    $1.10
glm-5p3-flash                           1        1       100%        0          n/a                    $0.29
----------------------------------  -----  -------  ---------  -------  -----------  -----------------------
Total                                  24       22        95%  1 BROKE        $0.00                    $0.53

Backfilled turns: #1, #2 (test results were added later with assay test-turn).
```

In the dogfood ledger, total cost is $11.15 across 24 turns and cost per passing change is $0.53 (both list-price estimates).

Gasward run (exported: [docs/evidence/gasward.jsonl](docs/evidence/gasward.jsonl)):

```
Assay summary (list-price estimate)
Real use: Gasward, my own project, coded on Nexus Auto
Prices read 2026-12-15 from https://fireworks.ai/pricing. All costs are list-price estimates.

Model                               Turns  Changes  Pass rate  Breaks  Rework cost  Cost per passing change
----------------------------------  -----  -------  ---------  ------  -----------  -----------------------
deepseek-v4p1-flash-1017-ultrafast      5        4       100%       0          n/a                    $0.02
glm-5p3                                 3        3       100%       0          n/a                    $0.69
----------------------------------  -----  -------  ---------  ------  -----------  -----------------------
Total                                   8        7       100%       0          n/a                    $0.31
```

In the Gasward run, cost per passing change was $0.02 for deepseek-v4p1-flash-1017-ultrafast and $0.69 for glm-5p3 (total cost $2.16 across 8 turns).

Parallax run (exported: [docs/evidence/parallax.jsonl](docs/evidence/parallax.jsonl)):

```
Assay summary (list-price estimate)
Real use: parallax, my own project, coded on Nexus Auto
Prices read 2026-12-15 from https://fireworks.ai/pricing. All costs are list-price estimates.

Model                               Turns  Changes  Pass rate  Breaks  Rework cost  Cost per passing change
----------------------------------  -----  -------  ---------  ------  -----------  -----------------------
deepseek-v4p1-flash-1214-ultrafast      6        5       100%       0          n/a                    $0.08
deepseek-v4p1-flash-1017-ultrafast      2        2       100%       0          n/a                    $0.13
glm-5p3                                 2        2       100%       0          n/a                    $1.53
glm-5p3-flash                           1        1       100%       0          n/a                    $0.06
----------------------------------  -----  -------  ---------  ------  -----------  -----------------------
Total                                  11       10       100%       0          n/a                    $0.38
```

In the parallax run, total cost is $3.79 across 11 turns; cost per passing change was $0.08 for deepseek-v4p1-flash-1214-ultrafast at the Ultra-fast rate, $0.13 for deepseek-v4p1-flash-1017-ultrafast, $1.53 for glm-5p3 and $0.06 for glm-5p3-flash (all list-price estimates).

Goldrush run (exported: [docs/evidence/goldrush.jsonl](docs/evidence/goldrush.jsonl)):

```
Assay summary (list-price estimate)
Real use: goldrush, my own project, coded on Nexus Auto
Prices read 2026-12-15 from https://fireworks.ai/pricing. All costs are list-price estimates.

Model                               Turns  Changes  Pass rate  Breaks  Rework cost  Cost per passing change
----------------------------------  -----  -------  ---------  ------  -----------  -----------------------
deepseek-v4p1-flash-1214-ultrafast      6        6       100%       0          n/a                    $0.09
glm-5p3                                 1        0        n/a       0          n/a                      n/a
----------------------------------  -----  -------  ---------  ------  -----------  -----------------------
Total                                   7        6       100%       0          n/a                    $0.36
```

In the goldrush run, total cost is $2.16 across 7 turns; cost per passing change for deepseek-v4p1-flash-1214-ultrafast was $0.09 at the Ultra-fast rate; the single glm-5p3 turn changed no files (all list-price estimates).

The `examples/tiny-api` demo ledgers are separate and seeded; see the next
section.

## What is seeded and what is real

- **Real:** the dogfood ledger and the Gasward, Parallax and Goldrush runs (see
  Real use above). Assay
  was built in a Claude Code session on Nexus Auto and recorded its own turns;
  the rows in `.assay/ledger.jsonl` come from those real sessions.
- **Scripted run:** `~/tiny-api-demo` is the six-prompt run from
  `docs/demo-script.md`. Prompt 4 was written to break the month-end test, but
  it did not: DeepSeek's simplification kept the month-end clamp, and the tests
  stayed green. That outcome is a real result of the run, not an edited one.
- **Seeded break:** `~/tiny-api-seeded` is a second run in which the risky
  `addMonths` code was dictated word for word in the prompt, so the turn fails
  the month-end test and the next turn fixes it. This break is seeded: it was
  caused by the dictated code, not chosen by the model. It shows what Assay
  flags when a change really does break the tests.

`examples/tiny-api` is the small date and money module both runs used; it was
written for the demo, not organically.

## Limitations

- Costs are estimates from list prices; they do not match an invoice.
- Assay is only as strict as your tests: a change that breaks untested behaviour counts as passing.
- A turn is the transcript entries since the last recorded turn in that
  session. The first recorded turn of a session covers everything before it,
  so its token count can be large.
- Tests run on the working tree at the end of the turn, in the background. If
  you edit files while a test run is in flight, that run may see later edits.
  `assay test-turn <n> --checkpoint` reruns a turn's tests on its saved tree.
- Break detection needs a green run before the red one. The first recorded turn
  has no baseline, so it cannot be flagged as a break.
- Only Claude Code turns are recorded. Other tools are not covered.
- The Stop hook writes to `.assay/` and hidden refs; it does not change your
  commits, index or working tree.
- `assay explain` sends the turn's diff and test output to the Fireworks API.

## Development

```bash
npm run build
npm test
```

Node's built-in test runner, TypeScript and tsx are the only dev dependencies.
There are no runtime dependencies.

## AI disclosure

Written with Claude Code running on Fireworks Nexus Auto (open-weight models).
Starting components: none beyond the dev dependencies listed in
`package.json`.

## License

MIT.
