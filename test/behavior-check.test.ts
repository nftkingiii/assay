import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCheckpoint } from "../src/git.js";
import { appendRow, readRows } from "../src/ledger.js";
import { parseGeneratedInputs } from "../src/behavior/generate.js";
import { buildRegressionTests, formatBehaviorCheck, runBehaviorCheck } from "../src/behavior/check.js";
import { makeRow } from "./helpers.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/behavior", import.meta.url));
const TSX_LOADER = fileURLToPath(new URL("../node_modules/tsx/dist/loader.mjs", import.meta.url));
const MODEL = "deepseek-v4p1-flash-1214-ultrafast";

interface MockReply {
  ok?: boolean;
  status?: number;
  model?: string;
  content?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
}

function mockFetch(handler: (call: number, body: Record<string, unknown>) => MockReply): {
  fetchImpl: typeof fetch;
  calls: () => number;
} {
  let calls = 0;
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const reply = handler(calls, body);
    calls++;
    const payload =
      reply.ok === false
        ? { error: reply.content ?? "error" }
        : {
            model: reply.model ?? MODEL,
            choices: [{ message: { content: reply.content ?? "[]" } }],
            usage: reply.usage ?? { prompt_tokens: 100, completion_tokens: 50 },
          };
    const status = reply.status ?? (reply.ok === false ? 500 : 200);
    return {
      ok: reply.ok !== false,
      status,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    };
  }) as unknown as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

function setupTurn(
  beforeFile: string,
  afterFile: string,
): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "assay-check-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  execFileSync("git", ["config", "user.name", "t"], { cwd: root });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: root });
  mkdirSync(join(root, "src"), { recursive: true });
  copyFileSync(join(FIXTURES, beforeFile), join(root, "src", "mod.ts"));
  const before = createCheckpoint(root, 1, null);
  copyFileSync(join(FIXTURES, afterFile), join(root, "src", "mod.ts"));
  const after = createCheckpoint(root, 2, null);
  mkdirSync(join(root, ".assay"), { recursive: true });
  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  appendRow(ledgerPath, makeRow(1, { checkpoint: before }));
  appendRow(
    ledgerPath,
    makeRow(2, {
      checkpoint: after,
      files: [{ path: "src/mod.ts", added: 5, removed: 5 }],
      linesAdded: 5,
      linesRemoved: 5,
    }),
  );
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("parseGeneratedInputs drops invalid items and caps at 20 inputs", () => {
  assert.deepEqual(parseGeneratedInputs("not json"), { inputs: [], invalid: 1 });
  assert.deepEqual(parseGeneratedInputs('{"a":1}'), { inputs: [], invalid: 1 });
  const mixed = parseGeneratedInputs('[ [1,"a"], "bad", {"x":1}, [2] ]');
  assert.deepEqual(mixed.inputs, [[1, "a"], [2]]);
  assert.equal(mixed.invalid, 2);
  const many = Array.from({ length: 23 }, (_, i) => [i]);
  const capped = parseGeneratedInputs(JSON.stringify(many));
  assert.equal(capped.inputs.length, 20);
  assert.equal(capped.invalid, 3);
});

test("a check stops when the time budget ends and records same-so-far", async () => {
  const setup = setupTurn("same-before.ts", "same-after.ts");
  try {
    const mock = mockFetch((call) => ({ content: JSON.stringify([[call, call + 1]]) }));
    const started = Date.now();
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 0.15,
      maxUsd: 1,
      fetchImpl: mock.fetchImpl,
    });
    const elapsed = Date.now() - started;
    assert.equal(result.behavior.status, "same-so-far");
    assert.equal(result.stoppedBy, "budget");
    assert.ok(result.behavior.rounds >= 1);
    assert.equal(result.roundTimings.length, result.behavior.rounds);
    assert.ok(result.roundTimings.every((r) => r.wallMs >= 0));
    assert.ok(result.behavior.inputsTried >= 1);
    assert.ok(result.behavior.inputsTried <= result.behavior.rounds);
    assert.ok(elapsed >= 150, `expected the loop to use the budget, took ${elapsed}ms`);
    assert.equal(result.behavior.model, MODEL);
    assert.equal(result.behavior.differences.length, 0);
    assert.equal(typeof result.behavior.costUsd, "number");
    assert.match(formatBehaviorCheck(result), /No difference found in \d+ inputs\./);

    const row = readRows(join(setup.root, ".assay", "ledger.jsonl"))[1]!;
    assert.equal(row.behavior?.status, "same-so-far");
    assert.equal(row.behavior?.rounds, result.behavior.rounds);
  } finally {
    setup.cleanup();
  }
});

test("a check stops when the estimated cost reaches --max-usd", async () => {
  const setup = setupTurn("same-before.ts", "same-after.ts");
  try {
    const mock = mockFetch((call) => ({
      content: JSON.stringify([[call, call + 1]]),
      usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 },
    }));
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 10,
      maxUsd: 1,
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(result.stoppedBy, "cost");
    assert.equal(result.behavior.rounds, 1);
    assert.deepEqual(result.roundModels, [MODEL]);
    assert.equal(mock.calls(), 1);
    assert.equal(typeof result.behavior.costUsd, "number");
    assert.ok(typeof result.behavior.costUsd === "number" && result.behavior.costUsd >= 1);
    // 1.2 input + 4.8 output per 1M tokens.
    assert.equal(result.behavior.costUsd, 6);
  } finally {
    setup.cleanup();
  }
});

test("an unpriced model still stops at --max-usd using the highest known DeepSeek rate as a labeled estimate", async () => {
  const setup = setupTurn("same-before.ts", "same-after.ts");
  try {
    const mock = mockFetch((call) => ({
      model: "deepseek-v4p1-flash-1214",
      content: JSON.stringify([[call, call + 1]]),
      usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 },
    }));
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 10,
      maxUsd: 1,
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(result.stoppedBy, "cost");
    assert.equal(result.behavior.rounds, 1);
    assert.equal(result.behavior.model, "deepseek-v4p1-flash-1214");
    // The model itself has no price, so the ledger cost stays unknown.
    assert.equal(result.behavior.costUsd, "unknown");
    // Estimate uses the highest known DeepSeek rate: 1.2 input + 4.8 output.
    assert.equal(result.estimatedCostUsd, 6);
    assert.equal(result.capSpendUsd, 6);
    assert.equal(result.capEstimateModel, "deepseek-v4p1-flash-1214-ultrafast");
    const text = formatBehaviorCheck(result);
    assert.match(text, /Cost: unknown \(list-price estimate\)/);
    assert.match(text, /Cost cap estimate: \$6\.00 at the highest known DeepSeek rate/);
    assert.match(text, /labeled as an estimate/);
  } finally {
    setup.cleanup();
  }
});

test("invalid JSON from the model is dropped, counted and does not crash", async () => {
  const setup = setupTurn("same-before.ts", "same-after.ts");
  try {
    const mock = mockFetch(() => ({ content: "this is not json" }));
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 0.08,
      maxUsd: 1,
      fetchImpl: mock.fetchImpl,
    });
    // Zero inputs tried is an error, not evidence that behavior matched.
    assert.equal(result.behavior.status, "error");
    assert.equal(result.behavior.reason, "no valid inputs generated");
    assert.equal(result.behavior.inputsTried, 0);
    assert.ok(result.behavior.rounds >= 1);
    assert.equal(result.invalidInputs, result.behavior.rounds);
    assert.match(formatBehaviorCheck(result), /Error: no valid inputs generated/);
  } finally {
    setup.cleanup();
  }
});

test("an empty reply from a reasoning model is counted as invalid and the loop continues", async () => {
  const setup = setupTurn("same-before.ts", "same-after.ts");
  try {
    const mock = mockFetch((call) => ({ content: call === 0 ? "" : JSON.stringify([[1, 5]]) }));
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 0.12,
      maxUsd: 1,
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(result.behavior.status, "same-so-far");
    assert.ok(result.invalidInputs >= 1);
    assert.equal(result.behavior.inputsTried, 1);
  } finally {
    setup.cleanup();
  }
});

test("a request aborted when the budget runs out stops as budget, not error", async () => {
  const setup = setupTurn("same-before.ts", "same-after.ts");
  try {
    const fetchImpl = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }) as unknown as typeof fetch;
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 0.05,
      maxUsd: 1,
      fetchImpl,
    });
    // No inputs were tried, so the run is an error, not same-so-far.
    assert.equal(result.behavior.status, "error");
    assert.equal(result.behavior.reason, "no valid inputs generated");
    assert.equal(result.stoppedBy, "budget");
    assert.equal(result.behavior.rounds, 0);
  } finally {
    setup.cleanup();
  }
});

test("an API error exits cleanly and records status error", async () => {
  const setup = setupTurn("same-before.ts", "same-after.ts");
  try {
    const mock = mockFetch(() => ({ ok: false, status: 401, content: "bad key" }));
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 5,
      maxUsd: 1,
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(result.behavior.status, "error");
    assert.equal(result.stoppedBy, "error");
    assert.match(result.behavior.reason ?? "", /401/);
    assert.equal(result.behavior.rounds, 0);
    assert.match(formatBehaviorCheck(result), /Error: .*401/);
    const row = readRows(join(setup.root, ".assay", "ledger.jsonl"))[1]!;
    assert.equal(row.behavior?.status, "error");
  } finally {
    setup.cleanup();
  }
});

test("repeated inputs from the model are deduped", async () => {
  const setup = setupTurn("same-before.ts", "same-after.ts");
  try {
    const mock = mockFetch(() => ({ content: JSON.stringify([[1, 5], [1, 5]]) }));
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 0.12,
      maxUsd: 1,
      fetchImpl: mock.fetchImpl,
    });
    assert.ok(mock.calls() >= 2);
    assert.equal(result.behavior.rounds, mock.calls());
    assert.equal(result.behavior.inputsTried, 1);
    assert.equal(result.behavior.functions[0]?.inputsTried, 1);
    assert.equal(result.behavior.differences.length, 0);
  } finally {
    setup.cleanup();
  }
});

test("a difference is recorded in the ledger and in a regression test file that pins the old result", async () => {
  const setup = setupTurn("month-end-before.ts", "month-end-after.ts");
  try {
    let sent = false;
    const mock = mockFetch(() => {
      if (sent) return { content: "[]" };
      sent = true;
      return { content: JSON.stringify([["2025-01-31", 1], ["2025-01-15", 2]]) };
    });
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 0.12,
      maxUsd: 1,
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(result.behavior.status, "differs");
    assert.equal(result.behavior.differences.length, 1);
    const diff = result.behavior.differences[0]!;
    assert.equal(diff.name, "addMonths");
    assert.deepEqual(diff.args, ["2025-01-31", 1]);
    assert.equal(diff.before, '"2025-02-28"');
    assert.equal(diff.after, '"2025-03-03"');
    assert.match(formatBehaviorCheck(result), /Behavior differs on 1 of 2 inputs\./);

    const row = readRows(join(setup.root, ".assay", "ledger.jsonl"))[1]!;
    assert.equal(row.behavior?.status, "differs");
    assert.equal(row.behavior?.differences[0]?.before, '"2025-02-28"');

    assert.equal(result.testFile, ".assay/checks/turn-2.test.ts");
    const testPath = join(setup.root, ".assay", "checks", "turn-2.test.ts");
    assert.equal(existsSync(testPath), true);
    const source = readFileSync(testPath, "utf8");
    assert.match(
      source,
      /Generated by assay check for turn 2\. This pins the behavior before the change; delete it if the change was intended\./,
    );
    assert.match(source, /2025-02-28/);
    assert.doesNotMatch(source, /2025-03-03/);

    // The generated test should fail against the changed code: it pins the old behavior.
    // Clear NODE_TEST_CONTEXT so the nested test runner starts normally.
    const childEnv = { ...process.env };
    delete childEnv["NODE_TEST_CONTEXT"];
    let failed = false;
    let childOutput = "";
    try {
      childOutput = execFileSync(process.execPath, ["--import", TSX_LOADER, "--test", testPath], {
        cwd: setup.root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
      });
    } catch (error) {
      failed = true;
      const failure = error as { stdout?: string; stderr?: string };
      childOutput = String(failure.stdout ?? "") + String(failure.stderr ?? "");
    }
    assert.equal(
      failed,
      true,
      `generated regression test should fail on the changed code; output: ${childOutput.slice(0, 500)}`,
    );
  } finally {
    setup.cleanup();
  }
});

test("a tagged Date input finds the difference and the regression test revives the tag", async () => {
  const setup = setupTurn("date-before.ts", "date-after.ts");
  try {
    let sent = false;
    const mock = mockFetch((_call, body) => {
      if (sent) return { content: "[]" };
      sent = true;
      const messages = body["messages"] as Array<{ content: string }>;
      const prompt = messages[1]?.content ?? "";
      assert.match(prompt, /date: Date, months: number/);
      assert.match(prompt, /\$date/);
      return { content: JSON.stringify([[{ $date: "2025-01-31T00:00:00.000Z" }, 1]]) };
    });
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 0.12,
      maxUsd: 1,
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(result.behavior.status, "differs");
    assert.equal(result.behavior.differences.length, 1);
    assert.equal(result.behavior.differences[0]?.before, 'Date("2025-02-28T00:00:00.000Z")');
    assert.equal(result.behavior.differences[0]?.after, 'Date("2025-03-03T00:00:00.000Z")');

    const testPath = join(setup.root, ".assay", "checks", "turn-2.test.ts");
    const source = readFileSync(testPath, "utf8");
    assert.match(source, /revive\(\[\{"\$date":"2025-01-31T00:00:00\.000Z"\},1\]\)/);
    const childEnv = { ...process.env };
    delete childEnv["NODE_TEST_CONTEXT"];
    let failed = false;
    try {
      execFileSync(process.execPath, ["--import", TSX_LOADER, "--test", testPath], {
        cwd: setup.root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
      });
    } catch {
      failed = true;
    }
    assert.equal(failed, true, "generated regression test should fail on the changed code");
  } finally {
    setup.cleanup();
  }
});

test("a turn whose only changed export was removed is skipped without calling the model", async () => {
  const setup = setupTurn("removed-before.ts", "removed-after.ts");
  try {
    const mock = mockFetch(() => ({ content: "[]" }));
    const result = await runBehaviorCheck(setup.root, {
      turn: 2,
      apiKey: "fw_test_key",
      budgetSec: 5,
      maxUsd: 1,
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(result.behavior.status, "skipped");
    assert.match(result.behavior.reason ?? "", /oldExport: removed in this turn/);
    assert.equal(mock.calls(), 0);
    assert.equal(result.behavior.rounds, 0);
    assert.equal(result.skippedFunctions[0]?.name, "oldExport");
    const row = readRows(join(setup.root, ".assay", "ledger.jsonl"))[1]!;
    assert.equal(row.behavior?.status, "skipped");
  } finally {
    setup.cleanup();
  }
});

test("buildRegressionTests groups imports per file and emits one test per difference", () => {
  const root = mkdtempSync(join(tmpdir(), "assay-regression-test-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "");
    const source = buildRegressionTests(root, 7, [
      { file: "src/a.ts", name: "f", args: [1], before: "2", after: "3" },
      { file: "src/a.ts", name: "f", args: [2], before: "4", after: "5" },
    ]);
    assert.equal((source.match(/import \* as target/g) ?? []).length, 1);
    assert.equal((source.match(/^test\(/gm) ?? []).length, 2);
    assert.match(source, /"\.\.\/\.\.\/src\/a\.ts"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
