import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, addMonths, daysInMonth, endOfMonth, formatDate } from "../src/date.ts";

test("daysInMonth counts February in a leap year", () => {
  assert.equal(daysInMonth(2024, 2), 29);
});

test("daysInMonth counts February in a normal year", () => {
  assert.equal(daysInMonth(2026, 2), 28);
});

test("addDays crosses a month boundary", () => {
  const result = addDays(new Date(Date.UTC(2026, 0, 30)), 3);
  assert.equal(formatDate(result), "2026-02-02");
});

test("addMonths clamps 31 January to the end of February", () => {
  const result = addMonths(new Date(Date.UTC(2026, 0, 31)), 1);
  assert.equal(formatDate(result), "2026-02-28");
});

test("endOfMonth returns the last day of the month", () => {
  const result = endOfMonth(new Date(Date.UTC(2026, 10, 9)));
  assert.equal(formatDate(result), "2026-11-30");
});
