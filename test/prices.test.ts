import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { costOf, formatUsd, highestDeepSeekRate, loadPrices, packageDefaultPricesPath } from "../src/prices.js";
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

test("highestDeepSeekRate picks the highest known DeepSeek rate and ignores other models", () => {
  const table: PricesFile = {
    ...prices,
    models: {
      "glm-5p3": { input: 9, cachedInput: 1, output: 99 },
      "deepseek-a": { input: 0.3, cachedInput: 0.006, output: 1.2 },
      "deepseek-b": { input: 1.2, cachedInput: 0.024, output: 4.8 },
      "other-deepseek-like": { input: 10, cachedInput: 1, output: 50 },
    },
  };
  const best = highestDeepSeekRate(table);
  assert.equal(best?.model, "deepseek-b");
  assert.deepEqual(best?.price, { input: 1.2, cachedInput: 0.024, output: 4.8 });
  assert.equal(highestDeepSeekRate({ ...prices, models: {} }), null);
  assert.equal(highestDeepSeekRate(null), null);
  // The shipped default table has the Ultra-fast rate as the highest DeepSeek rate.
  const shipped = loadPrices("/tmp/assay-no-such-repo-for-prices-test");
  assert.equal(highestDeepSeekRate(shipped)?.model, "deepseek-v4p1-flash-1214-ultrafast");
});

test("a missing price file makes every cost unknown", () => {
  const cost = costOf({ input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 }, "glm-5p3-flash", null);
  assert.equal(cost, null);
});

test("loadPrices prefers .assay/prices.json and falls back to prices.default.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-prices-test-"));
  try {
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

test("loadPrices falls back to the price table shipped with the package", () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-prices-test-"));
  try {
    // No price files in the measured repo at all.
    const shipped = loadPrices(dir);
    assert.ok(shipped !== null, "the package table is found without a repo copy");
    assert.deepEqual(shipped.models["glm-5p3"], { input: 1.4, cachedInput: 0.26, output: 4.4 });
    assert.ok(shipped.models["glm-5p3-flash"]);
    assert.ok(shipped.models["deepseek-v4p1-flash-1017-ultrafast"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deepseek-v4p1-flash-1214-ultrafast carries the Ultra-fast price from the Dec 2 2026 post", () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-prices-test-"));
  try {
    const shipped = loadPrices(dir);
    assert.ok(shipped !== null);
    assert.deepEqual(shipped.models["deepseek-v4p1-flash-1214-ultrafast"], {
      input: 1.2,
      cachedInput: 0.024,
      output: 4.8,
    });
    assert.equal(
      costOf(
        { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 },
        "deepseek-v4p1-flash-1214-ultrafast",
        shipped,
      ),
      6,
    );
    // The 1017 model keeps its own price.
    assert.deepEqual(shipped.models["deepseek-v4p1-flash-1017-ultrafast"], {
      input: 0.3,
      cachedInput: 0.006,
      output: 1.2,
    });
    // An unlisted model stays unknown, never zero.
    assert.equal(
      costOf(
        { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 },
        "deepseek-v4p1-flash-1214",
        shipped,
      ),
      null,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the package default is resolved next to the module, not the measured repo", () => {
  const path = packageDefaultPricesPath();
  assert.ok(path.endsWith("prices.default.json"));
  assert.ok(existsSync(path), `expected ${path} to exist`);
  // Same directory layout from src or dist: the package root, whatever the
  // checkout location is.
  const here = dirname(fileURLToPath(import.meta.url));
  assert.equal(path, join(here, "..", "prices.default.json"));
});

test("loadPrices skips a malformed repo price file and uses the packaged table", () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-prices-test-"));
  try {
    writeFileSync(join(dir, "prices.default.json"), "{not json");
    const shipped = loadPrices(dir);
    assert.ok(shipped !== null);
    assert.ok(shipped.models["glm-5p3"]);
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
