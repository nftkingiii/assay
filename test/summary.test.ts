import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatSummary, summarize, summaryToJson } from "../src/summary.js";
import { appendRow } from "../src/ledger.js";
import type { PricesFile } from "../src/prices.js";
import { changed, makeRow, testResult } from "./helpers.js";

const prices: PricesFile = {
  source: "test",
  url: "https://example.com/pricing",
  readDate: "2026-12-15",
  unit: "USD per 1M tokens",
  models: { "glm-5p3-flash": { input: 1, cachedInput: 0.1, output: 1 } },
};

const millionInput = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };

test("summary counts turns, changes, pass rate, breaks and rework cost per model", () => {
  const rows = [
    makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(2, { ...changed(), tokens: millionInput, tests: testResult("fail") }),
    makeRow(3, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(4, { tokens: millionInput, tests: testResult("not run (no change)") }),
  ];
  const summary = summarize(rows, prices);
  const model = summary.models[0]!;

  assert.equal(model.model, "glm-5p3-flash");
  assert.equal(model.turns, 4);
  assert.equal(model.changes, 3);
  assert.equal(model.testedChanges, 3);
  assert.equal(model.passedChanges, 2);
  assert.equal(model.passRate, 2 / 3);
  assert.equal(model.breaks, 1);
  assert.equal(model.reworkCost, 1);
  assert.equal(model.totalCost, 4);
  assert.equal(model.costPerPassingChange, 2);
});

test("totals add up across models and unknown prices propagate as unknown", () => {
  const rows = [
    makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(2, {
      ...changed(),
      model: "mystery-1",
      tokens: millionInput,
      tests: testResult("pass"),
    }),
  ];
  const summary = summarize(rows, prices);
  assert.equal(summary.models.length, 2);
  assert.equal(summary.totals.turns, 2);
  assert.equal(summary.totals.totalCost, null);
  assert.equal(summary.totals.costPerPassingChange, null);
});

test("a model with no passing change has no cost per passing change", () => {
  const rows = [makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("fail") })];
  const summary = summarize(rows, prices);
  assert.equal(summary.models[0]!.costPerPassingChange, null);
  assert.equal(summary.models[0]!.passRate, 0);
});

test("pending test results are counted separately", () => {
  const rows = [
    makeRow(1, { ...changed(), tests: testResult("pass") }),
    makeRow(2, { ...changed(), tests: testResult("pending") }),
  ];
  const summary = summarize(rows, prices);
  assert.equal(summary.pendingTests, 1);
  assert.deepEqual(summary.pendingTurns, [2]);
});

test("the summary opens with the list-price line and shows BROKE for breaks", () => {
  const rows = [
    makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(2, { ...changed(), tokens: millionInput, tests: testResult("fail") }),
  ];
  const text = formatSummary(summarize(rows, prices));
  assert.equal(text.split("\n")[0], "Assay summary (list-price estimate)");
  assert.match(text, /1 BROKE/);
});

test("colour is off by default and on only when asked", () => {
  const rows = [
    makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(2, { ...changed(), tokens: millionInput, tests: testResult("fail") }),
  ];
  const summary = summarize(rows, prices);
  assert.doesNotMatch(formatSummary(summary), /\u001b\[/);
  assert.match(formatSummary(summary, { color: true }), /\u001b\[31m.*BROKE/);
});

test("a missing price prints unknown, while no passing change prints n/a", () => {
  const unknown = formatSummary(
    summarize(
      [makeRow(1, { ...changed(), model: "mystery-1", tokens: millionInput, tests: testResult("pass") })],
      prices,
    ),
  );
  assert.match(unknown, /unknown/);

  const noPass = formatSummary(
    summarize(
      [makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("not run (no change)") })],
      prices,
    ),
  );
  assert.match(noPass, /n\/a/);
  assert.doesNotMatch(noPass, /unknown/);
});

test("the config label appears under the summary title", () => {
  const text = formatSummary(summarize([], prices), { label: "Seeded demo: dictated code" });
  assert.equal(text.split("\n")[1], "Seeded demo: dictated code");
});

test("partial pricing adds a clearly labelled priced-turns-only line and JSON field", () => {
  const rows = [
    makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(2, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(3, {
      ...changed(),
      model: "mystery-1",
      tokens: millionInput,
      tests: testResult("pass"),
    }),
  ];
  const summary = summarize(rows, prices);
  assert.deepEqual(summary.pricedOnly, {
    cost: 2,
    turns: 2,
    totalTurns: 3,
    changes: 2,
    totalChanges: 3,
  });
  assert.equal(summary.totals.totalCost, null, "the total stays unknown");
  const text = formatSummary(summary);
  assert.match(
    text,
    /Priced turns only: \$2\.00 for 2 of 3 turns, covering 2 of 3 changes \(list-price estimate\)/,
  );
  assert.deepEqual(summaryToJson(summary).pricedOnly, {
    cost: 2,
    turns: 2,
    totalTurns: 3,
    changes: 2,
    totalChanges: 3,
  });
});

test("a priced turn with no file changes still counts in the partial line", () => {
  // Like the goldrush ledger: one priced GLM planning turn that changed no
  // files, six unpriced deepseek turns that did.
  const planning = makeRow(1, {
    model: "glm-5p3-flash",
    tokens: { input: 1_620_000, output: 0, cacheRead: 0, cacheWrite: 0 },
    tests: testResult("not run (no change)"),
  });
  const unpriced = Array.from({ length: 6 }, (_, index) =>
    makeRow(index + 2, {
      ...changed(),
      model: "deepseek-v4p1-flash-1214-ultrafast",
      tokens: millionInput,
      tests: testResult("pass"),
    }),
  );
  const summary = summarize([planning, ...unpriced], prices);
  assert.deepEqual(summary.pricedOnly, {
    cost: 1.62,
    turns: 1,
    totalTurns: 7,
    changes: 0,
    totalChanges: 6,
  });
  assert.match(
    formatSummary(summary),
    /Priced turns only: \$1\.62 for 1 of 7 turns, covering 0 of 6 changes \(list-price estimate\)/,
  );
  assert.deepEqual(summaryToJson(summary).pricedOnly, {
    cost: 1.62,
    turns: 1,
    totalTurns: 7,
    changes: 0,
    totalChanges: 6,
  });
});

test("no partial line when every turn is priced", () => {
  const rows = [makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") })];
  const summary = summarize(rows, prices);
  assert.equal(summary.pricedOnly, null);
  assert.doesNotMatch(formatSummary(summary), /Priced turns only/);
  assert.equal(summaryToJson(summary).pricedOnly, null);
});

test("no partial line when no turn is priced", () => {
  const rows = [
    makeRow(1, {
      ...changed(),
      model: "mystery-1",
      tokens: millionInput,
      tests: testResult("pass"),
    }),
  ];
  const summary = summarize(rows, prices);
  assert.equal(summary.pricedOnly, null);
  assert.doesNotMatch(formatSummary(summary), /Priced turns only/);
});

test("--json carries the same per-model numbers as the table", () => {
  const rows = [
    makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(2, { ...changed(), tokens: millionInput, tests: testResult("fail") }),
    makeRow(3, { ...changed(), tokens: millionInput, tests: testResult("pass"), backfilled: true }),
  ];
  const json = summaryToJson(summarize(rows, prices), {
    label: "CI run",
    generatedAt: new Date("2026-12-15T12:00:00.000Z"),
  });

  assert.equal(json.estimate, "list-price estimate");
  assert.equal(json.generatedAt, "2026-12-15T12:00:00.000Z");
  assert.equal(json.label, "CI run");
  assert.equal(json.prices?.readDate, "2026-12-15");
  assert.equal(json.models.length, 1);
  const model = json.models[0]!;
  assert.equal(model.model, "glm-5p3-flash");
  assert.equal(model.turns, 3);
  assert.equal(model.changes, 3);
  assert.equal(model.testedChanges, 3);
  assert.equal(model.passedChanges, 2);
  assert.equal(model.passRate, 2 / 3);
  assert.equal(model.breaks, 1);
  assert.equal(model.reworkCost, 1);
  assert.equal(model.totalCost, 3);
  assert.equal(model.costPerPassingChange, 1.5);
  assert.equal(json.totals.turns, 3);
  assert.deepEqual(json.backfilledTurns, [3]);
  assert.deepEqual(json.pendingTurns, []);
});

test("--json uses null for unknown prices and unknown pass rates", () => {
  const rows = [
    makeRow(1, {
      ...changed(),
      model: "mystery-1",
      tokens: millionInput,
      tests: testResult("pass"),
    }),
  ];
  const json = summaryToJson(summarize(rows, prices));
  const model = json.models[0]!;
  assert.equal(model.costPerPassingChange, null);
  assert.equal(model.totalCost, null);
  assert.equal(model.reworkCost, null);
  assert.equal(summaryToJson(summarize(rows, null)).prices, null);
  assert.equal(summaryToJson(summarize([], prices)).models.length, 0);
});

test("assay summary --json prints parseable JSON from the CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-json-test-"));
  try {
    mkdirSync(join(dir, ".assay"));
    appendRow(
      join(dir, ".assay", "ledger.jsonl"),
      makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    );
    writeFileSync(
      join(dir, ".assay", "config.json"),
      JSON.stringify({ testCommand: "npm test", timeoutSec: 300, label: "CI" }),
    );
    writeFileSync(join(dir, ".assay", "prices.json"), JSON.stringify(prices));

    const cliPath = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");
    const result = spawnSync(process.execPath, [cliPath, "summary", "--json"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout) as { label: string; models: Array<{ turns: number }> };
    assert.equal(parsed.label, "CI");
    assert.equal(parsed.models[0]?.turns, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("backfilled turns are listed", () => {
  const rows = [
    makeRow(1, { ...changed(), tests: testResult("pass"), backfilled: true }),
    makeRow(2, { ...changed(), tests: testResult("pass") }),
  ];
  const text = formatSummary(summarize(rows, prices));
  assert.match(text, /Backfilled turns: #1/);
});

test("formatSummary labels costs as list-price estimates and prints a table", () => {
  const rows = [makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") })];
  const text = formatSummary(summarize(rows, prices));
  assert.match(text, /list-price estimates/);
  assert.match(text, /2026-12-15/);
  assert.match(text, /Model/);
  assert.match(text, /Cost per passing change/);
  assert.match(text, /glm-5p3-flash/);
});

test("summary counts behavior checked, differs and silent changes per model", () => {
  const behavior = (status: "same-so-far" | "differs" | "error") => ({
    status,
    budgetSec: 20,
    model: "glm-5p3-flash",
    rounds: 1,
    inputsTried: 10,
    functions: [{ file: "src/a.ts", name: "f", inputsTried: 10, differences: status === "differs" ? 2 : 0 }],
    differences: [],
    tokens: { input: 1, output: 1 },
    costUsd: 0,
    at: "2026-12-16T00:00:00.000Z",
  });
  const rows = [
    makeRow(1, { ...changed(), tests: testResult("pass"), behavior: behavior("differs") }),
    makeRow(2, { ...changed(), tests: testResult("pass"), behavior: behavior("same-so-far") }),
    makeRow(3, { ...changed(), tests: testResult("fail"), behavior: behavior("differs") }),
    makeRow(4, { ...changed(), tests: testResult("pass"), behavior: behavior("error") }),
  ];
  const summary = summarize(rows, prices);
  const model = summary.models[0]!;
  assert.equal(model.behaviorChecked, 3);
  assert.equal(model.behaviorDiffers, 2);
  assert.equal(model.silentChanges, 1);
  assert.equal(summary.totals.behaviorChecked, 3);
  assert.equal(summary.totals.silentChanges, 1);
  assert.match(formatSummary(summary), /Behavior/);
  assert.match(formatSummary(summary), /3 checked, 2 differs, 1 silent/);
  const json = summaryToJson(summary);
  assert.equal(json.models[0]?.behaviorChecked, 3);
  assert.equal(json.models[0]?.behaviorDiffers, 2);
  assert.equal(json.models[0]?.silentChanges, 1);
});

test("a model with no checked turns shows not checked", () => {
  const rows = [makeRow(1, { ...changed(), tests: testResult("pass") })];
  assert.match(formatSummary(summarize(rows, prices)), /not checked/);
});

test("an empty ledger says so plainly", () => {
  const text = formatSummary(summarize([], prices));
  assert.match(text, /No turns recorded yet/);
});
