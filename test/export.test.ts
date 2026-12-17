import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exportRows, formatExport } from "../src/export.js";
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

test("export drops transcriptPath, sessionId and lastUuid and adds the cost", () => {
  const row = makeRow(1, {
    ...changed(),
    sessionId: "sess-abc-123",
    lastUuid: "uuid-last-1",
    transcriptPath: "/home/USER/secret/transcript.jsonl",
    tokens: millionInput,
    tests: testResult("pass"),
  });
  const [exported] = exportRows([row], prices);
  assert.ok(exported !== undefined);
  assert.equal("transcriptPath" in exported, false);
  assert.equal("sessionId" in exported, false);
  assert.equal("lastUuid" in exported, false);

  assert.equal(exported.model, "glm-5p3-flash");
  assert.deepEqual(exported.tokens, millionInput);
  assert.deepEqual(exported.files, row.files);
  assert.equal(exported.linesAdded, row.linesAdded);
  assert.equal(exported.linesRemoved, row.linesRemoved);
  assert.equal(
    typeof exported.tests === "string" ? exported.tests : exported.tests.status,
    "pass",
  );
  assert.equal(exported.cost, 1);
  assert.equal(exported.turn, 1);
});

test("an unpriced model exports a null cost, never zero", () => {
  const row = makeRow(1, { ...changed(), model: "mystery-1", tokens: millionInput });
  const [exported] = exportRows([row], prices);
  assert.equal(exported?.cost, null);
});

test("export contains no /home/, fw_ or session id, even inside test output or explain text", () => {
  const sessionId = "00000000-0000-4000-8000-0000000000ff";
  const row = makeRow(1, {
    ...changed(),
    sessionId,
    lastUuid: "uuid-secret-2",
    transcriptPath: "/home/USER/.claude/projects/x.jsonl",
    tests: {
      status: "fail",
      passed: 0,
      failed: 1,
      durationMs: 10,
      outputTail: "at /home/USER/project/src/date.ts:12\nAuthorization: Bearer fw_abcdef123456",
      failingTests: ["not ok 1 - clamps", "file /home/USER/project/test/date.test.ts", sessionId],
    },
    explain: { text: "See /home/USER/project/src/date.ts and fw_abcdef123456", model: "auto", at: "2026-12-16T00:00:00.000Z" },
  });
  const text = formatExport([row], prices);

  assert.doesNotMatch(text, /\/home\//);
  assert.doesNotMatch(text, /fw_/);
  assert.doesNotMatch(text, new RegExp(sessionId));
  assert.doesNotMatch(text, /uuid-secret-2/);
  assert.match(text, /not ok 1 - clamps/);
  assert.match(text, /~\/project\/src\/date\.ts/);
});

test("export keeps the behavior field and scrubs its strings", () => {
  const sessionId = "00000000-0000-4000-8000-0000000000aa";
  const row = makeRow(2, {
    ...changed(),
    sessionId,
    behavior: {
      status: "differs",
      budgetSec: 90,
      model: "glm-5p3-flash",
      rounds: 2,
      inputsTried: 3,
      functions: [{ file: "src/a.ts", name: "f", inputsTried: 3, differences: 1 }],
      differences: [
        {
          file: "src/a.ts",
          name: "f",
          args: ["/home/USER/secret/input", "fw_abcdef123456", sessionId],
          before: "Date(\"2026-01-01T00:00:00.000Z\")",
          after: "Date(\"2026-02-01T00:00:00.000Z\")",
        },
      ],
      tokens: { input: 100, output: 50 },
      costUsd: 0.01,
      at: "2026-12-16T00:00:00.000Z",
    },
  });
  const [exported] = exportRows([row], prices);
  assert.ok(exported !== undefined);
  assert.equal(exported.behavior?.status, "differs");
  assert.equal(exported.behavior?.functions[0]?.differences, 1);
  assert.equal(exported.behavior?.differences[0]?.before, 'Date("2026-01-01T00:00:00.000Z")');
  const text = formatExport([row], prices);
  assert.doesNotMatch(text, /\/home\//);
  assert.doesNotMatch(text, /fw_/);
  assert.doesNotMatch(text, new RegExp(sessionId));
  assert.match(text, /~\/secret\/input/);
});

test("assay export --out writes one scrubbed JSON line per turn", () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-export-test-"));
  try {
    mkdirSync(join(dir, ".assay"));
    appendRow(
      join(dir, ".assay", "ledger.jsonl"),
      makeRow(1, {
        ...changed(),
        sessionId: "sess-cli-42",
        transcriptPath: "/home/USER/private/t.jsonl",
        tokens: millionInput,
        tests: testResult("pass"),
      }),
    );
    writeFileSync(join(dir, ".assay", "prices.json"), JSON.stringify(prices));

    const cliPath = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");
    const result = spawnSync(process.execPath, [cliPath, "export", "--out", "out/ledger.jsonl"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Exported 1 turn/);

    const text = readFileSync(join(dir, "out", "ledger.jsonl"), "utf8");
    assert.equal(text.trim().split("\n").length, 1);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    assert.equal(parsed["model"], "glm-5p3-flash");
    assert.equal(parsed["cost"], 1);
    assert.doesNotMatch(text, /\/home\//);
    assert.doesNotMatch(text, /sess-cli-42/);

    const missing = spawnSync(process.execPath, [cliPath, "export"], { cwd: dir, encoding: "utf8" });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Usage: assay export --out <file>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
