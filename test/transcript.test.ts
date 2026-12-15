import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseTranscriptLines, summarizeTurn, turnAfter } from "../src/transcript.js";

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "transcript.jsonl");

function fixtureEntries() {
  return parseTranscriptLines(readFileSync(fixturePath, "utf8").split("\n"));
}

test("parse keeps only assistant entries and skips junk lines", () => {
  const entries = fixtureEntries();
  assert.equal(entries.length, 5);
});

test("parse extracts the served model from message.model", () => {
  const entries = fixtureEntries();
  assert.equal(entries[0]!.model, "glm-5p3");
  assert.equal(entries[2]!.model, "kimi-k3");
});

test("parse reports a missing model as null, never a guess", () => {
  const entries = fixtureEntries();
  assert.equal(entries[3]!.model, null);
});

test("parse extracts token usage fields", () => {
  const entries = fixtureEntries();
  assert.deepEqual(entries[0]!.tokens, {
    input: 1000,
    output: 200,
    cacheRead: 5000,
    cacheWrite: 0,
  });
});

test("turnAfter with no previous row returns every entry", () => {
  const entries = fixtureEntries();
  assert.equal(turnAfter(entries, null).length, 5);
  assert.equal(turnAfter(entries, "").length, 5);
});

test("turnAfter returns only the entries after the last recorded one", () => {
  const entries = fixtureEntries();
  const rest = turnAfter(entries, "a-0002");
  assert.deepEqual(rest.map((entry) => entry.uuid), ["a-0003", "a-0004", "a-0005"]);
});

test("turnAfter returns nothing when the marker is missing, to avoid double counting", () => {
  const entries = fixtureEntries();
  assert.equal(turnAfter(entries, "no-such-uuid").length, 0);
});

test("summarizeTurn sums tokens across the turn's entries", () => {
  const entries = fixtureEntries();
  const summary = summarizeTurn(entries.slice(0, 2));
  assert.deepEqual(summary.tokens, { input: 1100, output: 250, cacheRead: 11000, cacheWrite: 100 });
});

test("summarizeTurn takes the model of the entry that ended the turn", () => {
  const entries = fixtureEntries();
  const summary = summarizeTurn(turnAfter(entries, "a-0002"));
  assert.equal(summary.model, "deepseek-v4p1-flash");
  assert.equal(summary.lastUuid, "a-0005");
});

test("summarizeTurn reports an unknown model as unknown", () => {
  const entries = fixtureEntries();
  const summary = summarizeTurn([entries[3]!]);
  assert.equal(summary.model, "unknown");
  assert.deepEqual(summary.tokens, { input: 50, output: 20, cacheRead: 0, cacheWrite: 0 });
});
