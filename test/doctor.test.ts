import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatDoctor, runDoctor } from "../src/doctor.js";
import { appendRow } from "../src/ledger.js";
import { changed, makeRow, testResult } from "./helpers.js";

const realCli = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");

interface RepoOptions {
  testCommand?: string;
  hookCommand?: string | null;
  model?: string;
  priced?: boolean;
}

function makeRepo(options: RepoOptions = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "assay-doctor-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  mkdirSync(join(dir, ".assay"));
  writeFileSync(
    join(dir, ".assay", "config.json"),
    JSON.stringify({ testCommand: options.testCommand ?? 'node -e "process.exit(0)"', timeoutSec: 20 }),
  );
  appendRow(
    join(dir, ".assay", "ledger.jsonl"),
    makeRow(1, {
      ...changed(),
      model: options.model ?? "glm-5p3-flash",
      tests: testResult("pass"),
    }),
  );
  if (options.priced !== false) {
    writeFileSync(
      join(dir, ".assay", "prices.json"),
      JSON.stringify({
        source: "test",
        url: "https://example.com/pricing",
        readDate: "2026-12-15",
        unit: "USD per 1M tokens",
        models: { "glm-5p3-flash": { input: 1, cachedInput: 0.1, output: 1 } },
      }),
    );
  }
  if (options.hookCommand !== null) {
    mkdirSync(join(dir, ".claude"));
    writeFileSync(
      join(dir, ".claude", "settings.local.json"),
      JSON.stringify({
        hooks: {
          Stop: [
            {
              matcher: "",
              hooks: [
                { type: "command", command: options.hookCommand ?? `node ${realCli} record`, timeout: 10 },
              ],
            },
          ],
        },
      }),
    );
  }
  return dir;
}

test("doctor passes when the hook, path, test command and prices are all fine", async () => {
  const dir = makeRepo();
  try {
    const checks = await runDoctor(dir);
    assert.deepEqual(
      checks.map((check) => [check.name, check.ok]),
      [
        ["Stop hook installed", true],
        ["Hook CLI path exists", true],
        ["Test command runs", true],
        ["Every model has a price", true],
      ],
    );
    const text = formatDoctor(checks);
    assert.match(text, /PASS {2}Stop hook installed/);
    assert.match(text, /4 passed, 0 failed\./);
    assert.doesNotMatch(text, /fix:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing hook fails with an init hint", async () => {
  const dir = makeRepo({ hookCommand: null });
  try {
    const checks = await runDoctor(dir);
    assert.equal(checks[0]?.ok, false);
    assert.match(checks[0]?.detail ?? "", /no \.claude\/settings\.local\.json/);
    assert.match(checks[0]?.fix ?? "", /assay init/);
    assert.equal(checks[1]?.ok, false, "no hook command to check");
    const text = formatDoctor(checks);
    assert.match(text, /FAIL {2}Stop hook installed/);
    assert.match(text, /fix: run assay init/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a hook pointing at a missing CLI fails the path check", async () => {
  const dir = makeRepo({ hookCommand: "node /tmp/assay-not-installed/dist/cli.js record" });
  try {
    const checks = await runDoctor(dir);
    assert.equal(checks[0]?.ok, true, "the hook is installed");
    assert.equal(checks[1]?.ok, false);
    assert.match(checks[1]?.detail ?? "", /missing: \/tmp\/assay-not-installed/);
    assert.match(checks[1]?.fix ?? "", /npm run build/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failing test command fails with a fix hint", async () => {
  const dir = makeRepo({ testCommand: 'node -e "process.exit(1)"' });
  try {
    const checks = await runDoctor(dir);
    const testCheck = checks.find((check) => check.name === "Test command runs")!;
    assert.equal(testCheck.ok, false);
    assert.match(testCheck.detail, /fail in/);
    assert.match(testCheck.fix ?? "", /\.assay\/config\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a model without a price is named with a price-file hint", async () => {
  const dir = makeRepo({ model: "mystery-1" });
  try {
    const checks = await runDoctor(dir);
    const priceCheck = checks.find((check) => check.name === "Every model has a price")!;
    assert.equal(priceCheck.ok, false);
    assert.match(priceCheck.detail, /mystery-1/);
    assert.match(priceCheck.fix ?? "", /\.assay\/prices\.json/);
    assert.match(priceCheck.fix ?? "", /fireworks\.ai\/pricing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a model missing from both the repo and packaged price tables is reported", async () => {
  const dir = makeRepo({ priced: false, model: "mystery-2" });
  try {
    const checks = await runDoctor(dir);
    const priceCheck = checks.find((check) => check.name === "Every model has a price")!;
    assert.equal(priceCheck.ok, false);
    assert.match(priceCheck.detail, /mystery-2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty ledger has nothing to price", async () => {
  const dir = makeRepo({ priced: false });
  try {
    rmSync(join(dir, ".assay", "ledger.jsonl"));
    const checks = await runDoctor(dir);
    const priceCheck = checks.find((check) => check.name === "Every model has a price")!;
    assert.equal(priceCheck.ok, true);
    assert.match(priceCheck.detail, /no turns recorded yet/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
