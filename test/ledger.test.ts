import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendRow, lastRowForSession, parseHookInput, readRows } from "../src/ledger.js";
import type { LedgerRow } from "../src/ledger.js";

function row(turn: number, sessionId: string): LedgerRow {
  return {
    turn,
    timestamp: "2026-12-15T09:00:00.000Z",
    sessionId,
    model: "glm-5p3",
    tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
    files: [],
    linesAdded: 0,
    linesRemoved: 0,
    tests: "pending",
    checkpoint: null,
    lastUuid: `u-${turn}`,
    transcriptPath: "/tmp/fake-project/transcript.jsonl",
  };
}

test("appendRow writes one JSON line per row and readRows skips bad lines", () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-ledger-test-"));
  try {
    const path = join(dir, "ledger.jsonl");
    appendRow(path, row(1, "s1"));
    appendRow(path, row(2, "s1"));
    writeFileSync(path, "{not json}\n", { flag: "a" });

    const rows = readRows(path);
    assert.equal(rows.length, 2);
    assert.equal(rows[1]!.turn, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readRows on a missing file returns an empty list", () => {
  assert.deepEqual(readRows("/tmp/assay-does-not-exist-anywhere.jsonl"), []);
});

test("readRows names the file when it cannot be read", () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-ledger-test-"));
  try {
    const path = join(dir, "ledger-as-directory");
    mkdirSync(path);
    assert.throws(() => readRows(path), (error: Error) => {
      assert.match(error.message, new RegExp(`Could not read .*ledger-as-directory`));
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lastRowForSession finds the newest row for that session", () => {
  const rows = [row(1, "s1"), row(2, "s2"), row(3, "s1")];
  assert.equal(lastRowForSession(rows, "s1")?.turn, 3);
  assert.equal(lastRowForSession(rows, "s2")?.turn, 2);
  assert.equal(lastRowForSession(rows, "nope"), null);
});

test("parseHookInput accepts the hook JSON and rejects junk", () => {
  const parsed = parseHookInput('{"session_id":"s1","transcript_path":"/tmp/t.jsonl"}');
  assert.equal(parsed?.session_id, "s1");
  assert.equal(parseHookInput("nope"), null);
  assert.equal(parseHookInput("[]"), null);
});
