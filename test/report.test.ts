import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport } from "../src/report.js";
import type { PricesFile } from "../src/prices.js";
import { changed, makeRow, testResult } from "./helpers.js";

const prices: PricesFile = {
  source: "Fireworks public pricing",
  url: "https://fireworks.ai/pricing",
  readDate: "2026-12-15",
  unit: "USD per 1M tokens",
  models: { "glm-5p3-flash": { input: 1, cachedInput: 0.1, output: 1 } },
};

const millionInput = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };
const now = new Date("2026-12-15T12:00:00.000Z");

function ledgerWithBreak() {
  return [
    makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(2, {
      ...changed({ files: [{ path: "src/date.ts", added: 6, removed: 2 }] }),
      tokens: millionInput,
      tests: {
        status: "fail",
        passed: 9,
        failed: 1,
        durationMs: 800,
        outputTail: "not ok 10 - parses end of month\n  AssertionError: expected 31, got 30",
      },
    }),
    makeRow(3, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
  ];
}

test("the report answers the question with real numbers", () => {
  const html = buildReport(ledgerWithBreak(), prices, now);
  assert.match(html, /3 changes recorded across 3 turns/);
  assert.match(html, /2 of 3 passed the project's tests/);
  assert.match(html, /1 change broke the tests/);
  assert.match(html, /Cost per passing change: \$1\.50/);
});

test("the report contains the per-model table and timeline labels", () => {
  const html = buildReport(ledgerWithBreak(), prices, now);
  assert.match(html, /Cost per passing change/);
  assert.match(html, /glm-5p3-flash/);
  assert.match(html, /class="badge pass">Pass/);
  assert.match(html, /class="badge fail">Fail/);
  assert.match(html, /Turn #2 broke the tests/);
});

test("flagged turns show the diff stat, failing lines and rework cost", () => {
  const html = buildReport(ledgerWithBreak(), prices, now);
  assert.match(html, /src\/date\.ts/);
  assert.match(html, /not ok 10 - parses end of month/);
  assert.match(html, /Rework in #3/);
  assert.match(html, /Rework cost: \$1\.00/);
});

test("the footer names the data sources, price date and the estimate label", () => {
  const html = buildReport(ledgerWithBreak(), prices, now);
  assert.match(html, /\.assay\/ledger\.jsonl/);
  assert.match(html, /message\.model/);
  assert.match(html, /2026-12-15/);
  assert.match(html, /list-price estimates/);
});

test("the report is self-contained: no external scripts, styles or images", () => {
  const html = buildReport(ledgerWithBreak(), prices, now);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<link/i);
  assert.doesNotMatch(html, /src="http/i);
  assert.doesNotMatch(html, /@import/i);
});

test("an empty ledger shows a real empty state", () => {
  const html = buildReport([], prices, now);
  assert.match(html, /No turns recorded yet\. Run assay init, then code as usual\./);
  assert.match(html, /No turn broke the tests\. Nothing to flag\./);
});

test("unknown costs say unknown and model names are escaped", () => {
  const rows = [
    makeRow(1, {
      ...changed(),
      model: 'bad<script>alert(1)</script>',
      tokens: millionInput,
      tests: testResult("pass"),
    }),
  ];
  const html = buildReport(rows, prices, now);
  assert.match(html, /unknown/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test("a missing price file is stated plainly", () => {
  const html = buildReport(ledgerWithBreak(), null, now);
  assert.match(html, /No price file found/);
});
