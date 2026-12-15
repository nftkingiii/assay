import { test } from "node:test";
import assert from "node:assert/strict";
import { formatSummary, summarize } from "../src/summary.js";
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

test("an empty ledger says so plainly", () => {
  const text = formatSummary(summarize([], prices));
  assert.match(text, /No turns recorded yet/);
});
