import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendRow, updateRow } from "../src/ledger.js";
import { writeReport } from "../src/report.js";
import { LIVE_HOST, startReportServer } from "../src/serve.js";
import { changed, makeRow, testResult } from "./helpers.js";

function makeRepo(): { root: string; ledgerPath: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "assay-serve-test-"));
  mkdirSync(join(root, ".assay"));
  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  appendRow(
    ledgerPath,
    makeRow(1, {
      ...changed(),
      model: "glm-5p3-flash",
      tests: testResult("pass"),
      behavior: {
        status: "differs",
        budgetSec: 20,
        model: "glm-5p3-flash",
        rounds: 1,
        inputsTried: 10,
        functions: [{ file: "src/a.ts", name: "f", inputsTried: 10, differences: 2 }],
        differences: [{ file: "src/a.ts", name: "f", args: [1], before: "1", after: "2" }],
        tokens: { input: 1, output: 1 },
        costUsd: 0,
        at: "2026-12-16T00:00:00.000Z",
      },
    }),
  );
  writeFileSync(
    join(root, ".assay", "prices.json"),
    JSON.stringify({
      source: "test",
      url: "https://example.com/pricing",
      readDate: "2026-12-15",
      unit: "USD per 1M tokens",
      models: { "glm-5p3-flash": { input: 1, cachedInput: 0.1, output: 1 } },
    }),
  );
  return { root, ledgerPath, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("the static report file contains no live script or live status", () => {
  const repo = makeRepo();
  try {
    const { path } = writeReport(repo.root, false);
    const html = readFileSync(path, "utf8");
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /\/version/);
    assert.doesNotMatch(html, /id="live-status"/);
    assert.doesNotMatch(html, /Live: updated/);
  } finally {
    repo.cleanup();
  }
});

test("the server listens on 127.0.0.1 only and returns the report HTML with behavior results", async () => {
  const repo = makeRepo();
  const running = await startReportServer(repo.root, 0);
  try {
    assert.equal(running.host, LIVE_HOST);
    assert.equal(running.host, "127.0.0.1");
    const address = running.server.address();
    assert.ok(typeof address === "object" && address !== null);
    assert.equal(address.address, "127.0.0.1");

    const response = await fetch(running.url);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/html/);
    const html = await response.text();
    assert.match(html, /Assay report/);
    assert.match(html, /Live: updated/);
    assert.match(html, /id="live-status"/);
    assert.match(html, /<script>/);
    assert.match(html, /\/version/);
    // Behavior check results appear in the live page the same way as static.
    assert.match(html, /behavior differs on 2 of 10 inputs/);
    assert.match(html, /class="tag checked-differs">checked · differs</);
  } finally {
    await running.close();
    repo.cleanup();
  }
});

test("/version changes after a row is written with updateRow", async () => {
  const repo = makeRepo();
  const running = await startReportServer(repo.root, 0);
  try {
    const first = (await (await fetch(`${running.url}/version`)).json()) as {
      size: number;
      mtimeMs: number;
    };
    assert.ok(first.size > 0);
    assert.ok(first.mtimeMs > 0);

    updateRow(repo.ledgerPath, 1, { model: "a-much-longer-model-name-for-size-change" });
    const second = (await (await fetch(`${running.url}/version`)).json()) as {
      size: number;
      mtimeMs: number;
    };
    assert.notDeepEqual(second, first);

    const html = await (await fetch(running.url)).text();
    assert.match(html, /a-much-longer-model-name-for-size-change/);
  } finally {
    await running.close();
    repo.cleanup();
  }
});

test("the server returns 404 for unknown paths and 405 for other methods", async () => {
  const repo = makeRepo();
  const running = await startReportServer(repo.root, 0);
  try {
    const missing = await fetch(`${running.url}/nope`);
    assert.equal(missing.status, 404);
    const post = await fetch(running.url, { method: "POST" });
    assert.equal(post.status, 405);
  } finally {
    await running.close();
    repo.cleanup();
  }
});
