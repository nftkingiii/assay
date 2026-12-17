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

test("the verdict stamp answers the question with real numbers", () => {
  const html = buildReport(ledgerWithBreak(), prices, now, "assay");
  assert.match(html, /3 changes recorded across 3 turns/);
  assert.match(html, /2 of 3 passed the project's tests/);
  assert.match(html, /1 change broke the tests/);
  assert.match(html, /Cost per passing change: \$1\.50/);
  assert.match(html, /class="figures"/);
  assert.match(html, /pass rate after change/);
});

test("the header has the title and one muted line only", () => {
  const html = buildReport(ledgerWithBreak(), prices, now, "assay");
  const header = /<header>\s*<h1>Assay report<\/h1>\s*<p class="sub">assay · 2026-12-15 · 3 turns<\/p>\s*<\/header>/;
  assert.match(html, header);
  assert.doesNotMatch(html, /<body>\s*<(?!div class="page")/);
});

test("the page is a grid with min-width zero on children and only tables scroll", () => {
  const html = buildReport(ledgerWithBreak(), prices, now, "assay");
  assert.match(html, /\.page \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(html, /\.page > \* \{ min-width: 0; \}/);
  assert.match(html, /\.table-wrap \{ overflow-x: auto;/);
});

test("the model table and cost bars are present, with unknown shown as a word", () => {
  const html = buildReport(ledgerWithBreak(), prices, now, "assay");
  assert.match(html, /Cost per passing change/);
  assert.match(html, /glm-5p3-flash/);
  assert.match(html, /class="bar-row"/);
  assert.match(html, />\$1\.50</);

  const unknown = buildReport(
    [makeRow(1, { ...changed(), model: "mystery-1", tokens: millionInput, tests: testResult("pass") })],
    prices,
    now,
  );
  assert.match(unknown, /class="bar-unknown">unknown</);
  assert.doesNotMatch(unknown, /width="0" height="8"/);
});

test("the timeline is a fixed-slot strip with labels, turn numbers and codes", () => {
  const html = buildReport(ledgerWithBreak(), prices, now, "assay");
  assert.match(html, /class="timeline" style="--turns: 3"/);
  assert.match(html, /grid-template-columns: repeat\(var\(--turns\), minmax\(44px, 1fr\)\)/);
  assert.match(html, /gap: 8px/);
  assert.match(html, /class="tl-label">pass</);
  assert.match(html, /class="tl-label">fail</);
  assert.match(html, /class="tl-turn">#2</);
  assert.match(html, /class="tl-code">G</);
  assert.match(html, /class="tl-legend">.*G<\/span> glm-5p3-flash/);
});

test("the timeline uses model codes, not full names, under the bars", () => {
  const rows = [
    makeRow(1, { ...changed(), tests: testResult("pass") }),
    makeRow(2, {
      ...changed(),
      model: "deepseek-v4p1-flash-1017-ultrafast",
      tests: testResult("pass"),
    }),
  ];
  const html = buildReport(rows, prices, now, "assay");
  const slots = html.match(/<div class="tl-slot"[\s\S]*?<\/div>\s*<\/div>/g) ?? [];
  assert.ok(slots.length >= 2, "one slot per turn");
  // The full name may appear in the hover title; it must not appear as visible text.
  for (const slot of slots) {
    assert.doesNotMatch(slot.replace(/ title="[^"]*"/g, ""), /deepseek-v4p1-flash-1017-ultrafast/);
  }
  assert.match(html, /class="tl-code">G</);
  assert.match(html, /class="tl-code">D</);
  assert.match(html, /class="tl-legend">.*G<\/span> glm-5p3-flash.*D<\/span> deepseek-v4p1-flash-1017-ultrafast/);
});

test("no-change turns are labelled, not drawn as data", () => {
  const rows = [makeRow(1, { tokens: millionInput, tests: testResult("not run (no change)") })];
  const html = buildReport(rows, prices, now);
  assert.match(html, /class="tl-label">no change</);
});

test("no SVG text is smaller than 12px and no CSS text is either", () => {
  const html = buildReport(ledgerWithBreak(), prices, now, "assay");
  const svgTextSizes = [...html.matchAll(/<text[^>]*font-size="(\d+(?:\.\d+)?)"/g)].map((match) =>
    Number.parseFloat(match[1]!),
  );
  assert.ok(svgTextSizes.length > 0, "the cost bars still render SVG text");
  for (const size of svgTextSizes) assert.ok(size >= 12, `SVG text ${size}px is too small`);

  const cssSizes = [...html.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((match) =>
    Number.parseFloat(match[1]!),
  );
  for (const size of cssSizes) assert.ok(size >= 12, `CSS text ${size}px is too small`);
});

test("cost bars start at the same x and use slate", () => {
  const rows = [
    makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(2, {
      ...changed(),
      model: "deepseek-v4p1-flash-1017-ultrafast",
      tokens: millionInput,
      tests: testResult("pass"),
    }),
  ];
  const html = buildReport(rows, prices, now);
  assert.match(html, /grid-template-columns: minmax\(0, 260px\) minmax\(0, 1fr\)/);
  assert.match(html, /\.bar-label \{ font-size: 14px/);
  assert.match(html, /fill="#4b5563"/);
  assert.doesNotMatch(html, /fill="#8a6a1f"/);
});

test("a break card shows the chain, diff stat, failing lines and cost", () => {
  const html = buildReport(ledgerWithBreak(), prices, now, "assay");
  assert.match(
    html,
    /Turn 2 \(glm-5p3-flash\) broke 1 test\. Turn 3 fixed it\. Rework cost \$1\.00 \(list-price estimate\)\./,
  );
  assert.match(html, /src\/date\.ts/);
  assert.match(html, /not ok 10 - parses end of month/);
  assert.doesNotMatch(html, /-&gt;/);
});

test("several rework turns are shown as a range", () => {
  const rows = [
    makeRow(1, { ...changed(), tests: testResult("pass") }),
    makeRow(2, { ...changed(), tests: testResult("fail") }),
    makeRow(3, { ...changed(), tests: testResult("fail") }),
    makeRow(4, { ...changed(), tests: testResult("pass") }),
  ];
  const html = buildReport(rows, prices, now);
  assert.match(html, /Turn 2 \(glm-5p3-flash\) broke 1 test\. Turns 3-4 fixed it\./);
});

test("stored failing test lines are rendered on the card", () => {
  const rows = [
    makeRow(1, { ...changed(), tests: testResult("pass") }),
    makeRow(2, {
      ...changed(),
      tests: {
        status: "fail",
        passed: 3,
        failed: 1,
        durationMs: 20,
        outputTail: "# fail 1",
        failingTests: [
          "not ok 4 - addMonths clamps 31 January to the end of February",
          "Expected values to be strictly equal:",
          "'2026-03-03' !== '2026-02-28'",
        ],
      },
    }),
    makeRow(3, { ...changed(), tests: testResult("pass") }),
  ];
  const html = buildReport(rows, prices, now);
  assert.match(html, /not ok 4 - addMonths clamps 31 January to the end of February/);
  assert.match(html, /'2026-03-03' !== '2026-02-28'/);
});

test("a backfilled failing-test detail is tagged", () => {
  const rows = [
    makeRow(1, { ...changed(), tests: testResult("pass") }),
    makeRow(2, {
      ...changed(),
      tests: {
        status: "fail",
        passed: 0,
        failed: 1,
        durationMs: 10,
        outputTail: null,
        failingTests: ["not ok 1 - x"],
      },
      failingTestsBackfilled: true,
    }),
    makeRow(3, { ...changed(), tests: testResult("pass") }),
  ];
  const html = buildReport(rows, prices, now);
  assert.match(html, /<h4>Failing test lines <span class="tag backfilled">backfilled<\/span><\/h4>/);
});

test("a silent change card shows tests passed, inputs tried and before/after examples", () => {
  const rows = [
    makeRow(8, {
      ...changed(),
      model: "deepseek-v4p1-flash-1214",
      tests: { status: "pass", passed: 35, failed: 0, durationMs: 10, outputTail: null },
      behavior: {
        status: "differs",
        budgetSec: 20,
        model: "deepseek-v4p1-flash-1214-ultrafast",
        rounds: 3,
        inputsTried: 260,
        functions: [{ file: "src/score.ts", name: "score", inputsTried: 260, differences: 3 }],
        differences: [
          { file: "src/score.ts", name: "score", args: ["x"], before: "0.72", after: "0.70" },
        ],
        tokens: { input: 1, output: 1 },
        costUsd: 0.01,
        at: "2026-12-16T00:00:00.000Z",
      },
    }),
  ];
  const html = buildReport(rows, prices, now);
  assert.match(
    html,
    /Turn 8 \(deepseek-v4p1-flash-1214\) passed 35\/35 tests, but behavior differs on 3 of 260 inputs:/,
  );
  assert.match(
    html,
    /<p class="diff-head"><span class="mono">src\/score\.ts score\(\[&quot;x&quot;\]\)<\/span><\/p>/,
  );
  assert.match(
    html,
    /<span class="diff-label">before<\/span><div class="mono diff-value" title="0\.72">0\.72<\/div>/,
  );
  assert.match(
    html,
    /<span class="diff-label">after<\/span><div class="mono diff-value" title="0\.70">0\.70<\/div>/,
  );
  assert.match(html, /class="diff-cols"/);
  assert.match(html, /\.diff-cols \{[^}]*grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/);
  assert.match(html, /Showing 1 of 3 differences/);
});

test("long difference values are cut with an ellipsis and keep the full value in title", () => {
  const long = "x".repeat(300);
  const rows = [
    makeRow(2, {
      ...changed(),
      tests: testResult("pass"),
      behavior: {
        status: "differs",
        budgetSec: 20,
        model: "glm-5p3-flash",
        rounds: 1,
        inputsTried: 5,
        functions: [{ file: "src/a.ts", name: "f", inputsTried: 5, differences: 1 }],
        differences: [{ file: "src/a.ts", name: "f", args: [], before: long, after: "ok" }],
        tokens: { input: 1, output: 1 },
        costUsd: 0,
        at: "2026-12-16T00:00:00.000Z",
      },
    }),
  ];
  const html = buildReport(rows, prices, now);
  assert.match(html, new RegExp(`title="${long}"`));
  assert.match(html, new RegExp(`>${"x".repeat(140)}…<`));
  assert.match(html, /\.diff-value \{[^}]*overflow-wrap: anywhere/);
});

test("a turn that failed tests and differs is not a silent change card", () => {
  const rows = [
    makeRow(2, {
      ...changed(),
      tests: testResult("fail"),
      behavior: {
        status: "differs",
        budgetSec: 20,
        model: "glm-5p3-flash",
        rounds: 1,
        inputsTried: 5,
        functions: [{ file: "src/a.ts", name: "f", inputsTried: 5, differences: 1 }],
        differences: [{ file: "src/a.ts", name: "f", args: [], before: "1", after: "2" }],
        tokens: { input: 1, output: 1 },
        costUsd: 0,
        at: "2026-12-16T00:00:00.000Z",
      },
    }),
  ];
  const html = buildReport(rows, prices, now);
  assert.doesNotMatch(html, /but behavior differs/);
});

test("timeline tags checked turns as checked · same or checked · differs and the table has numeric behavior columns", () => {
  const rows = [
    makeRow(1, {
      ...changed(),
      tests: testResult("pass"),
      behavior: {
        status: "same-so-far",
        budgetSec: 20,
        model: "glm-5p3-flash",
        rounds: 1,
        inputsTried: 5,
        functions: [{ file: "src/a.ts", name: "f", inputsTried: 5, differences: 0 }],
        differences: [],
        tokens: { input: 1, output: 1 },
        costUsd: 0,
        at: "2026-12-16T00:00:00.000Z",
      },
    }),
    makeRow(2, {
      ...changed(),
      tests: testResult("pass"),
      behavior: {
        status: "differs",
        budgetSec: 20,
        model: "glm-5p3-flash",
        rounds: 1,
        inputsTried: 5,
        functions: [{ file: "src/a.ts", name: "f", inputsTried: 5, differences: 1 }],
        differences: [{ file: "src/a.ts", name: "f", args: [], before: "1", after: "2" }],
        tokens: { input: 1, output: 1 },
        costUsd: 0,
        at: "2026-12-16T00:00:00.000Z",
      },
    }),
    makeRow(3, { ...changed(), tests: testResult("pass") }),
  ];
  const html = buildReport(rows, prices, now);
  assert.match(html, /<span class="tag checked-same">checked · same<\/span>/);
  assert.match(html, /<span class="tag checked-differs">checked · differs<\/span>/);
  assert.equal((html.match(/class="tag checked-/g) ?? []).length, 2);
  assert.match(html, /\.tag\.checked-same \{ color: var\(--pass-text\); background: var\(--pass-bg\); \}/);
  assert.match(html, /\.tag\.checked-differs \{ color: var\(--fail-text\); background: var\(--fail-bg\); \}/);
  assert.match(html, /<th scope="col">Checked · differs · silent<\/th>/);
  assert.match(html, /<td class="num mono">2 · 1 · 1<\/td>/);
  assert.match(html, /padding: 8px 6px/);
});

test("the verdict stamp adds a fifth silent changes figure and extends the sentence when turns were checked", () => {
  const behavior = (status: "same-so-far" | "differs") => ({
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
  ];
  const html = buildReport(rows, prices, now);
  assert.match(html, /class="figures five"/);
  assert.match(html, /<span class="fig-num">1<\/span><span class="fig-label">silent changes<\/span>/);
  assert.match(html, /2 of 2 passed the project's tests; 1 of 2 checked changes behave differently\./);
  assert.match(html, /\.figures\.five \{ grid-template-columns: repeat\(5, minmax\(0, 1fr\)\); \}/);
  // Without checked turns there is no fifth figure.
  const plain = buildReport(ledgerWithBreak(), prices, now);
  assert.doesNotMatch(plain, /class="figures five"/);
  assert.doesNotMatch(plain, /silent changes/);
});

test("the config label is a muted line under the title", () => {
  const html = buildReport(ledgerWithBreak(), prices, now, "assay", "Seeded demo: dictated code");
  assert.match(
    html,
    /<h1>Assay report<\/h1>\s*<p class="sub report-label">Seeded demo: dictated code<\/p>\s*<p class="sub">/,
  );
});

test("long failing output is cut at 12 lines with show all", () => {
  const tail = Array.from({ length: 20 }, (_, index) => `not ok ${index + 1} - case ${index + 1}`).join("\n");
  const rows = [
    makeRow(1, { ...changed(), tests: testResult("pass") }),
    makeRow(2, {
      ...changed(),
      tests: { status: "fail", passed: 0, failed: 20, durationMs: 10, outputTail: tail },
    }),
    makeRow(3, { ...changed(), tests: testResult("pass") }),
  ];
  const html = buildReport(rows, prices, now);
  assert.match(html, /<details><summary>show all 20 lines<\/summary>/);
  const shown = html.match(/<pre class="output">([\s\S]*?)<\/pre>/)?.[1] ?? "";
  assert.equal(shown.split("\n").length, 12);
});

test("backfilled turns get a dashed bar, a dashed tag and a footer line", () => {
  const rows = [
    makeRow(1, { ...changed(), tests: testResult("pass"), backfilled: true }),
    makeRow(2, { ...changed(), tests: testResult("pass") }),
  ];
  const html = buildReport(rows, prices, now, "assay");
  assert.match(html, /class="tag backfilled">backfilled</);
  assert.match(html, /Backfilled rows: #1/);
  assert.match(html, /class="tl-bar pass backfilled"/);
  assert.match(html, /\.tl-bar\.backfilled \{ border: 1px dashed #9aa3ad; \}/);
});

test("pending tests are labelled tests running", () => {
  const rows = [makeRow(1, { ...changed(), tests: testResult("pending") })];
  const html = buildReport(rows, prices, now);
  assert.match(html, /Tests running/);
  assert.match(html, /class="tl-label">running</);
});

test("the footer names the sources, the estimate label and the price date", () => {
  const html = buildReport(ledgerWithBreak(), prices, now, "assay");
  assert.match(html, /\.assay\/ledger\.jsonl/);
  assert.match(html, /message\.model/);
  assert.match(html, /All costs are list-price estimates/);
  assert.match(html, /2026-12-15/);
});

test("the report is self-contained: no external scripts, styles, images or fonts", () => {
  const html = buildReport(ledgerWithBreak(), prices, now, "assay");
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<link/i);
  assert.doesNotMatch(html, /src="http/i);
  assert.doesNotMatch(html, /@import/i);
  assert.doesNotMatch(html, /gradient/i);
});

test("an empty ledger shows the empty state", () => {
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

test("a missing price shows unknown in the figure; no passing change shows n/a", () => {
  const unknown = buildReport(
    [makeRow(1, { ...changed(), model: "mystery-1", tokens: millionInput, tests: testResult("pass") })],
    prices,
    now,
  );
  assert.match(unknown, /<span class="fig-num">unknown<\/span>/);

  const noPass = buildReport(
    [makeRow(1, { ...changed(), model: "mystery-1", tokens: millionInput, tests: testResult("fail") })],
    prices,
    now,
  );
  assert.match(noPass, /<span class="fig-num">n\/a<\/span>/);
});

test("partial pricing puts the priced-turns-only line in the verdict box", () => {
  const rows = [
    makeRow(1, { ...changed(), tokens: millionInput, tests: testResult("pass") }),
    makeRow(2, {
      ...changed(),
      model: "mystery-1",
      tokens: millionInput,
      tests: testResult("pass"),
    }),
  ];
  const html = buildReport(rows, prices, now, "assay");
  assert.match(
    html,
    /<p class="priced-only">Priced turns only: \$1\.00 for 1 of 2 turns, covering 1 of 2 changes \(list-price estimate\)<\/p>/,
  );

  const allPriced = buildReport(ledgerWithBreak(), prices, now, "assay");
  assert.doesNotMatch(allPriced, /class="priced-only"/);
});

test("a missing price file is stated plainly", () => {
  const html = buildReport(ledgerWithBreak(), null, now);
  assert.match(html, /No price file found/);
});
