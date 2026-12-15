import { test } from "node:test";
import assert from "node:assert/strict";
import { addCents, formatCents, parseAmount } from "../src/money.ts";

test("formatCents pads the cents", () => {
  assert.equal(formatCents(1205), "$12.05");
});

test("formatCents keeps the sign for negative amounts", () => {
  assert.equal(formatCents(-350), "-$3.50");
});

test("parseAmount reads dollars and cents", () => {
  assert.equal(parseAmount("12.34"), 1234);
});

test("parseAmount rejects text that is not an amount", () => {
  assert.throws(() => parseAmount("12,34"), /not a dollar amount/);
});

test("addCents sums a list", () => {
  assert.equal(addCents(199, 1, -50), 150);
});
