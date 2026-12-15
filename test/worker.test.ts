import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendRow, readRows, testsOf } from "../src/ledger.js";
import { createCheckpoint } from "../src/git.js";
import { runTestCommand, runTestsForTurn } from "../src/worker.js";
import { changed, makeRow, testResult } from "./helpers.js";

function makeRepo(testCommand: string, timeoutSec = 10): string {
  const dir = mkdtempSync(join(tmpdir(), "assay-worker-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  writeFileSync(join(dir, "a.txt"), "hello\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-qm", "start"], { cwd: dir });
  mkdirSync(join(dir, ".assay"));
  writeFileSync(join(dir, ".assay", "config.json"), JSON.stringify({ testCommand, timeoutSec }));
  return dir;
}

function withCwd<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const previous = process.cwd();
  process.chdir(dir);
  return fn().finally(() => process.chdir(previous));
}

test("a passing test run is written back to the turn's row with counts and a tail", async () => {
  const dir = makeRepo('node -e "console.log(\'# pass 3\'); console.log(\'# fail 0\')"');
  try {
    appendRow(join(dir, ".assay", "ledger.jsonl"), makeRow(1, { ...changed(), tests: testResult("pending") }));
    await withCwd(dir, () => runTestsForTurn(1));

    const row = readRows(join(dir, ".assay", "ledger.jsonl"))[0]!;
    const tests = testsOf(row);
    assert.equal(tests.status, "pass");
    assert.equal(tests.passed, 3);
    assert.equal(tests.failed, 0);
    assert.ok((tests.durationMs ?? 0) > 0);
    assert.match(tests.outputTail ?? "", /# pass 3/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failing test run records fail and keeps the output tail", async () => {
  const dir = makeRepo('node -e "console.log(\'# pass 1\'); console.log(\'# fail 2\'); process.exit(1)"');
  try {
    appendRow(join(dir, ".assay", "ledger.jsonl"), makeRow(1, { ...changed(), tests: testResult("pending") }));
    await withCwd(dir, () => runTestsForTurn(1));

    const tests = testsOf(readRows(join(dir, ".assay", "ledger.jsonl"))[0]!);
    assert.equal(tests.status, "fail");
    assert.equal(tests.passed, 1);
    assert.equal(tests.failed, 2);
    assert.match(tests.outputTail ?? "", /# fail 2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a test run past its timeout is recorded as timeout", async () => {
  const dir = makeRepo('node -e "setTimeout(() => {}, 10000)"', 1);
  try {
    appendRow(join(dir, ".assay", "ledger.jsonl"), makeRow(1, { ...changed(), tests: testResult("pending") }));
    const started = Date.now();
    await withCwd(dir, () => runTestsForTurn(1));
    const elapsed = Date.now() - started;

    const tests = testsOf(readRows(join(dir, ".assay", "ledger.jsonl"))[0]!);
    assert.equal(tests.status, "timeout");
    assert.ok(elapsed < 5000, `timeout should fire quickly, took ${elapsed}ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a command that cannot start is recorded as a failure, not a pass", async () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-worker-test-"));
  try {
    const outcome = await runTestCommand("definitely-not-a-real-command-xyz", 5, dir);
    assert.equal(outcome.status, "fail");
    assert.match(outcome.output, /not found/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workers finish in turn order: turn 2 waits for turn 1", async () => {
  const dir = makeRepo('node -e "console.log(\'# pass 1\')"');
  try {
    const ledgerPath = join(dir, ".assay", "ledger.jsonl");
    appendRow(ledgerPath, makeRow(1, { ...changed(), tests: testResult("pending") }));
    appendRow(ledgerPath, makeRow(2, { ...changed(), tests: testResult("pending") }));

    await withCwd(dir, async () => {
      const second = runTestsForTurn(2);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const first = runTestsForTurn(1);
      await Promise.all([first, second]);
    });

    const rows = readRows(ledgerPath);
    assert.equal(testsOf(rows[0]!).status, "pass");
    assert.equal(testsOf(rows[1]!).status, "pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkpoint mode tests the turn's saved tree, not the current working tree", async () => {
  const dir = makeRepo('grep -q old a.txt');
  try {
    const ledgerPath = join(dir, ".assay", "ledger.jsonl");
    writeFileSync(join(dir, "a.txt"), "old\n");
    const checkpoint = createCheckpoint(dir, 1, null);
    writeFileSync(join(dir, "a.txt"), "hello\n");

    appendRow(
      ledgerPath,
      makeRow(1, { ...changed(), checkpoint, tests: testResult("pending") }),
    );
    appendRow(ledgerPath, makeRow(2, { ...changed(), tests: testResult("pending") }));

    await withCwd(dir, async () => {
      await runTestsForTurn(1, true);
      await runTestsForTurn(2);
    });

    const rows = readRows(ledgerPath);
    assert.equal(testsOf(rows[0]!).status, "pass", "checkpoint tree has 'old'");
    assert.equal(testsOf(rows[1]!).status, "fail", "working tree has 'hello'");
    assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "hello\n", "working tree untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an abandoned pending row does not block later turns forever", async () => {
  const dir = makeRepo('node -e "console.log(\'# pass 1\')"');
  try {
    const ledgerPath = join(dir, ".assay", "ledger.jsonl");
    appendRow(
      ledgerPath,
      makeRow(1, {
        ...changed(),
        timestamp: "2020-01-01T00:00:00.000Z",
        tests: testResult("pending"),
      }),
    );
    appendRow(ledgerPath, makeRow(2, { ...changed(), tests: testResult("pending") }));

    const started = Date.now();
    await withCwd(dir, () => runTestsForTurn(2));
    const elapsed = Date.now() - started;

    assert.ok(elapsed < 5000, `should not wait on the stale row, took ${elapsed}ms`);
    const rows = readRows(ledgerPath);
    assert.equal(testsOf(rows[1]!).status, "pass");
    assert.equal(testsOf(rows[0]!).status, "pending");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
