import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { costOf, formatUsd, loadPrices } from "../src/prices.js";
import type { PricesFile } from "../src/prices.js";

const prices: PricesFile = {
  source: "test",
  url: "https://example.com/pricing",
  readDate: "2026-12-15",
  unit: "USD per 1M tokens",
  models: {
    "glm-5p3-flash": { input: 0.15, cachedInput: 0.03, output: 0.5 },
  },
};

test("costOf uses input, output and cached-input rates per million tokens", () => {
  const cost = costOf(
    { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 0 },
    "glm-5p3-flash",
    prices,
  );
  assert.ok(cost !== null);
  assert.ok(Math.abs(cost - (0.15 + 0.5 + 0.03)) < 1e-9);
});

test("costOf prices cache writes at the input rate", () => {
  const cost = costOf(
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 1_000_000 },
    "glm-5p3-flash",
    prices,
  );
  assert.ok(cost !== null);
  assert.ok(Math.abs(cost - 0.15) < 1e-9);
});

test("an unknown model has an unknown cost, never zero", () => {
  const cost = costOf({ input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 }, "mystery-1", prices);
  assert.equal(cost, null);
});

test("a missing price file makes every cost unknown", () => {
  const cost = costOf({ input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 }, "glm-5p3-flash", null);
  assert.equal(cost, null);
});

test("loadPrices prefers .assay/prices.json and falls back to prices.default.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-prices-test-"));
  try {
    assert.equal(loadPrices(dir), null);
    writeFileSync(join(dir, "prices.default.json"), JSON.stringify(prices));
    const fallback = loadPrices(dir);
    assert.equal(fallback?.models["glm-5p3-flash"]?.input, 0.15);

    mkdirSync(join(dir, ".assay"));
    writeFileSync(
      join(dir, ".assay", "prices.json"),
      JSON.stringify({ ...prices, models: { "glm-5p3-flash": { input: 1, cachedInput: 2, output: 3 } } }),
    );
    assert.equal(loadPrices(dir)?.models["glm-5p3-flash"]?.input, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadPrices ignores a malformed price file", () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-prices-test-"));
  try {
    writeFileSync(join(dir, "prices.default.json"), "{not json");
    assert.equal(loadPrices(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("formatUsd shows unknown for missing costs and keeps small values legible", () => {
  assert.equal(formatUsd(null), "unknown");
  assert.equal(formatUsd(0.00259), "$0.0026");
  assert.equal(formatUsd(0.0259), "$0.03");
  assert.equal(formatUsd(1.5), "$1.50");
});
