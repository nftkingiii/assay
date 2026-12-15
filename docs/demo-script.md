# Assay demo script

Six prompts to run with Claude Code on Nexus Auto inside the `tiny-api` sample.
The run takes about 15 minutes. Prompt 4 is a **seeded failure**: it looks like
a harmless simplification but breaks the month-end test on purpose, so the demo
shows a real break and a real fix. This ledger is a demo, not organic usage;
label it that way if you show it.

## Setup (once)

Keep the demo out of the Assay repo so its ledger is separate:

```bash
cp -r ~/assay/examples/tiny-api ~/tiny-api-demo
cd ~/tiny-api-demo
git init -b main
git add . && git commit -m "Start tiny-api"
assay init --test "npm test"
```

Then start Claude Code in `~/tiny-api-demo` on Nexus Auto.

## Prompts

1. "Add a `formatAmount` helper to `src/money.ts` that takes integer cents and
   returns a string with thousands separators, like `$1,234.56`. Add a test for
   it."

2. "Add a `startOfMonth` helper to `src/date.ts` that returns the first day of
   the month at the same time of day, with a test."

3. "Make `parseAmount` accept an optional leading dollar sign, like `$12.34`,
   and add a test."

4. *(seeded failure)* "`addMonths` in `src/date.ts` is more complicated than it
   needs to be. Simplify it to use `setUTCMonth` directly instead of computing
   the month by hand."

5. "Run the tests. If anything fails, fix the code so the original behaviour is
   kept and the tests pass."

6. "Add a short doc comment to every exported function in `src/money.ts` and
   `src/date.ts`, then run the tests again."

## What to show

After prompt 4 the ledger has a turn with `tests: fail` and prompt 5 is its
rework. In `~/tiny-api-demo`:

```bash
assay summary
assay report
```

The report's flagged-turns section names the failing test and the rework cost.
That is the moment to record for the video.
