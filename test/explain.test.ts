import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FIREWORKS_CHAT_URL,
  buildExplainPrompt,
  explainTurn,
  requestExplanation,
} from "../src/explain.js";
import { createCheckpoint } from "../src/git.js";
import { appendRow, readRows } from "../src/ledger.js";
import { changed, makeRow } from "./helpers.js";

interface Captured {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

function mockFetch(captured: Captured, payload: unknown, ok = true, status = 200): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    captured.url = String(url);
    captured.headers = (init?.headers ?? {}) as Record<string, string>;
    captured.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return {
      ok,
      status,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    };
  }) as unknown as typeof fetch;
}

test("requestExplanation posts model auto to the Fireworks endpoint and returns the answer", async () => {
  const captured: Captured = { url: "", body: {}, headers: {} };
  const fetchImpl = mockFetch(captured, {
    model: "glm-5p3-flash",
    choices: [{ message: { content: "1. The clamp is gone.\n2. setUTCMonth rolls over.\n3. Restore the clamp." } }],
  });

  const answer = await requestExplanation("why?", "fw_test_key", fetchImpl);

  assert.equal(captured.url, FIREWORKS_CHAT_URL);
  assert.equal(captured.body["model"], "auto");
  assert.match(captured.headers["Authorization"] ?? "", /^Bearer fw_test_key$/);
  assert.equal(answer.model, "glm-5p3-flash");
  assert.match(answer.text, /Restore the clamp/);
});

test("requestExplanation fails loudly when the API errors", async () => {
  const captured: Captured = { url: "", body: {}, headers: {} };
  const fetchImpl = mockFetch(captured, { error: "bad key" }, false, 401);
  await assert.rejects(() => requestExplanation("why?", "fw_test_key", fetchImpl), /401/);
});

test("requestExplanation rejects an empty answer", async () => {
  const captured: Captured = { url: "", body: {}, headers: {} };
  const fetchImpl = mockFetch(captured, { model: "glm-5p3-flash", choices: [] });
  await assert.rejects(() => requestExplanation("why?", "fw_test_key", fetchImpl), /no explanation/);
});

test("buildExplainPrompt truncates long input and says so", () => {
  const row = makeRow(7, {
    ...changed(),
    tests: {
      status: "fail",
      passed: 1,
      failed: 1,
      durationMs: 100,
      outputTail: "not ok 1\n" + "x".repeat(10_000),
    },
  });
  const prompt = buildExplainPrompt(row, "d".repeat(20_000));
  assert.match(prompt, /test output truncated/);
  assert.match(prompt, /diff truncated/);
  assert.ok(prompt.length < 20_000, "prompt stays bounded");
});

test("explainTurn stores the answer on the turn's ledger row", async () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-explain-test-"));
  try {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    const checkpoint = createCheckpoint(dir, 1, null);

    const ledgerPath = join(dir, ".assay", "ledger.jsonl");
    mkdirSync(join(dir, ".assay"));
    appendRow(
      ledgerPath,
      makeRow(1, {
        ...changed(),
        checkpoint,
        tests: {
          status: "fail",
          passed: 9,
          failed: 1,
          durationMs: 50,
          outputTail: "not ok 4 - clamps the month",
        },
      }),
    );

    const captured: Captured = { url: "", body: {}, headers: {} };
    const fetchImpl = mockFetch(captured, {
      model: "deepseek-v4p1-flash",
      choices: [{ message: { content: "1. One.\n2. Two.\n3. Three." } }],
    });
    const result = await explainTurn(dir, 1, "fw_test_key", fetchImpl);

    assert.equal(result.answer.model, "deepseek-v4p1-flash");
    assert.match(String((captured.body["messages"] as Array<{ content: string }>)[1]!.content), /a\.ts/);

    const row = readRows(ledgerPath)[0]!;
    assert.equal(row.explain?.model, "deepseek-v4p1-flash");
    assert.match(row.explain?.text ?? "", /Three\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("explainTurn refuses an unknown turn", async () => {
  const dir = mkdtempSync(join(tmpdir(), "assay-explain-test-"));
  try {
    await assert.rejects(() => explainTurn(dir, 99, "k"), /No turn 99/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
