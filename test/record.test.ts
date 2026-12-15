import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRows, testsOf } from "../src/ledger.js";

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, "..", "dist", "cli.js");
const fixturePath = join(here, "fixtures", "transcript.jsonl");

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "assay-record-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  writeFileSync(join(dir, "a.txt"), "hello\n");
  writeFileSync(join(dir, ".gitignore"), ".assay/\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-qm", "start"], { cwd: dir });
  mkdirSync(join(dir, ".assay"));
  writeFileSync(
    join(dir, ".assay", "config.json"),
    JSON.stringify({
      testCommand: 'node -e "console.log(\'# pass 5\'); console.log(\'# fail 0\')"',
      timeoutSec: 10,
    }),
  );
  return dir;
}

async function waitForResult(ledgerPath: string, turn: number, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = readRows(ledgerPath).find((candidate) => candidate.turn === turn);
    if (row !== undefined && testsOf(row).status !== "pending") return testsOf(row);
    if (Date.now() > deadline) throw new Error(`turn ${turn} still pending after ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test("record writes a ledger row from hook JSON and starts the test worker", async () => {
  const dir = makeRepo();
  try {
    writeFileSync(join(dir, "b.txt"), "new file\n");
    const hook = {
      session_id: "00000000-0000-4000-8000-000000000001",
      transcript_path: fixturePath,
      cwd: dir,
      hook_event_name: "Stop",
    };
    const result = spawnSync(process.execPath, [cliPath, "record"], {
      cwd: dir,
      input: JSON.stringify(hook),
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);

    const ledgerPath = join(dir, ".assay", "ledger.jsonl");
    const rows = readRows(ledgerPath);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.model, "deepseek-v4p1-flash");
    assert.equal(rows[0]!.files.some((file) => file.path === "b.txt"), true);

    const tests = await waitForResult(ledgerPath, 1);
    assert.equal(tests.status, "pass");
    assert.equal(tests.passed, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("record on a turn with no file changes marks tests not run and starts no worker", () => {
  const dir = makeRepo();
  try {
    const hook = {
      session_id: "00000000-0000-4000-8000-000000000001",
      transcript_path: fixturePath,
      cwd: dir,
    };
    const result = spawnSync(process.execPath, [cliPath, "record"], {
      cwd: dir,
      input: JSON.stringify(hook),
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);

    const rows = readRows(join(dir, ".assay", "ledger.jsonl"));
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.files.length, 0);
    assert.equal(testsOf(rows[0]!).status, "not run (no change)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the first turn after init does not count init's own .gitignore edit", () => {
  const dir = makeRepo();
  try {
    const initResult = spawnSync(
      process.execPath,
      [cliPath, "init", "--test", 'node -e "process.exit(0)"'],
      { cwd: dir, encoding: "utf8" },
    );
    assert.equal(initResult.status, 0, initResult.stderr);
    assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /\.claude\/settings\.local\.json/);

    writeFileSync(join(dir, "a.txt"), "hello\nfrom the model\n");
    const hook = {
      session_id: "00000000-0000-4000-8000-000000000009",
      transcript_path: fixturePath,
      cwd: dir,
    };
    const result = spawnSync(process.execPath, [cliPath, "record"], {
      cwd: dir,
      input: JSON.stringify(hook),
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);

    const rows = readRows(join(dir, ".assay", "ledger.jsonl"));
    assert.equal(rows.length, 1);
    assert.deepEqual(
      rows[0]!.files.map((file) => file.path),
      ["a.txt"],
      "init's .gitignore lines are in the baseline, not in turn 1",
    );
    assert.equal(rows[0]!.linesAdded, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("record with junk stdin exits 0 and writes nothing", () => {
  const dir = makeRepo();
  try {
    const result = spawnSync(process.execPath, [cliPath, "record"], {
      cwd: dir,
      input: "not json",
      encoding: "utf8",
    });
    assert.equal(result.status, 0);
    const ledgerPath = join(dir, ".assay", "ledger.jsonl");
    let content = "";
    try {
      content = readFileSync(ledgerPath, "utf8");
    } catch {
      content = "";
    }
    assert.equal(content, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
