import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze } from "../src/attribution.js";
import type { PricesFile } from "../src/prices.js";
import { changed, makeRow, testResult } from "./helpers.js";

// 1M input tokens at $1/M = $1 per turn, so costs are easy to read.
const prices: PricesFile = {
  source: "test",
  url: "https://example.com/pricing",
  readDate: "2026-12-15",
  unit: "USD per 1M tokens",
  models: { "glm-5p3-flash": { input: 1, cachedInput: 0.1, output: 1 } },
};

const millionInput = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };

function row(turn: number, status: "pass" | "fail" | "timeout" | "error" | "pending", extra = {}) {
  return makeRow(turn, {
    ...changed(),
    tokens: millionInput,
    tests: testResult(status),
    ...extra,
  });
}

test("green -> red -> green records the break and its rework cost", () => {
  const analysis = analyze([row(1, "pass"), row(2, "fail"), row(3, "pass")], prices);

  assert.equal(analysis.breaks.length, 1);
  const breakInfo = analysis.breaks[0]!;
  assert.equal(breakInfo.turn, 2);
  assert.deepEqual(breakInfo.reworkTurns, [3]);
  assert.equal(breakInfo.reworkCost, 1);

  const breaker = analysis.turns.find((turn) => turn.turn === 2)!;
  assert.equal(breaker.broke, true);
  const fixer = analysis.turns.find((turn) => turn.turn === 3)!;
  assert.equal(fixer.fixed, true);
});

test("a test timeout counts as red and opens a break", () => {
  const analysis = analyze([row(1, "pass"), row(2, "timeout")], prices);
  assert.equal(analysis.breaks.length, 1);
  assert.equal(analysis.breaks[0]!.turn, 2);
  assert.equal(analysis.turns.find((turn) => turn.turn === 2)!.broke, true);
});

test("consecutive red turns are one break, not several", () => {
  const analysis = analyze([row(1, "pass"), row(2, "fail"), row(3, "fail"), row(4, "pass")], prices);
  assert.equal(analysis.breaks.length, 1);
  assert.equal(analysis.breaks[0]!.turn, 2);
  assert.deepEqual(analysis.breaks[0]!.reworkTurns, [3, 4]);
  assert.equal(analysis.breaks[0]!.reworkCost, 2);
});

test("an unknown model makes the rework cost unknown, not zero", () => {
  const analysis = analyze(
    [
      row(1, "pass", { model: "mystery-1" }),
      row(2, "fail", { model: "mystery-1" }),
      row(3, "pass", { model: "mystery-1" }),
    ],
    prices,
  );
  assert.equal(analysis.breaks.length, 1);
  assert.equal(analysis.breaks[0]!.reworkCost, null);
});

test("a turn with no file change is not a break and is skipped for transitions", () => {
  const noChange = makeRow(2, {
    tokens: millionInput,
    tests: testResult("not run (no change)"),
  });
  const analysis = analyze([row(1, "pass"), noChange, row(3, "fail")], prices);

  const skipped = analysis.turns.find((turn) => turn.turn === 2)!;
  assert.equal(skipped.changed, false);
  assert.equal(analysis.breaks.length, 1);
  assert.equal(analysis.breaks[0]!.turn, 3);
});

test("a break with no fix yet still reports its rework so far", () => {
  const analysis = analyze([row(1, "pass"), row(2, "fail"), row(3, "fail")], prices);
  assert.equal(analysis.breaks.length, 1);
  assert.deepEqual(analysis.breaks[0]!.reworkTurns, [3]);
  assert.equal(analysis.breaks[0]!.reworkCost, 1);
});

test("a first turn that is red is a break", () => {
  const analysis = analyze([row(1, "fail")], prices);
  assert.equal(analysis.breaks.length, 1);
  assert.equal(analysis.breaks[0]!.turn, 1);
});
