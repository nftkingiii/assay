import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig } from "../src/config.js";

function repoWithConfig(config: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "assay-config-test-"));
  mkdirSync(join(dir, ".assay"));
  writeFileSync(join(dir, ".assay", "config.json"), JSON.stringify(config));
  return dir;
}

test("readConfig returns the test command, timeout and label", () => {
  const dir = repoWithConfig({ testCommand: "npm test", timeoutSec: 60, label: "Seeded demo" });
  try {
    assert.deepEqual(readConfig(dir), {
      testCommand: "npm test",
      timeoutSec: 60,
      label: "Seeded demo",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readConfig defaults the timeout and ignores a blank label", () => {
  const dir = repoWithConfig({ testCommand: "npm test", label: "   " });
  try {
    const config = readConfig(dir);
    assert.equal(config?.timeoutSec, 300);
    assert.equal(config?.label, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readConfig returns null when the config is missing or has no test command", () => {
  const empty = mkdtempSync(join(tmpdir(), "assay-config-test-"));
  const noCommand = repoWithConfig({ timeoutSec: 10 });
  try {
    assert.equal(readConfig(empty), null);
    assert.equal(readConfig(noCommand), null);
  } finally {
    rmSync(empty, { recursive: true, force: true });
    rmSync(noCommand, { recursive: true, force: true });
  }
});
