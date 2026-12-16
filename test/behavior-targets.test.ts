import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCheckpoint } from "../src/git.js";
import { isRunnable, parseExportedFunctions, scanTargets } from "../src/behavior/targets.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/behavior", import.meta.url));

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "assay-targets-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  return dir;
}

function pairTrees(beforeFile: string, afterFile: string, target = "src/mod.ts"): { root: string; before: string; after: string; cleanup: () => void } {
  const root = initRepo();
  mkdirSync(join(root, "src"), { recursive: true });
  copyFileSync(join(FIXTURES, beforeFile), join(root, target));
  const before = createCheckpoint(root, 1, null).tree;
  copyFileSync(join(FIXTURES, afterFile), join(root, target));
  const after = createCheckpoint(root, 2, null).tree;
  return { root, before, after, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("parseExportedFunctions finds function declarations and arrow functions, not objects or classes", () => {
  const parsed = parseExportedFunctions(
    [
      "export function a(x: number) { return x; }",
      "export async function b() { return 1; }",
      "export const c = (x: number) => x + 1;",
      "export const d = { one: 1, two: 2 };",
      "export class E {}",
      "export const f = async (x: number) => { return x; };",
    ].join("\n"),
  );
  assert.equal(parsed.get("a")?.isFunction, true);
  assert.equal(parsed.get("b")?.isFunction, true);
  assert.equal(parsed.get("c")?.isFunction, true);
  assert.equal(parsed.get("d")?.isFunction, false);
  assert.equal(parsed.get("E")?.isFunction, false);
  assert.equal(parsed.get("f")?.isFunction, true);
});

test("scanTargets lists a changed exported function present on both sides", () => {
  const pair = pairTrees("same-before.ts", "same-after.ts");
  try {
    const scan = scanTargets(pair.root, pair.before, pair.after);
    assert.equal(scan.functions.length, 1);
    const fn = scan.functions[0]!;
    assert.equal(fn.name, "sumRange");
    assert.equal(fn.file, "src/mod.ts");
    assert.equal(fn.existsBefore, true);
    assert.equal(fn.existsAfter, true);
    assert.equal(isRunnable(fn), true);
    assert.match(fn.beforeSource ?? "", /for \(let i/);
    assert.match(fn.afterSource ?? "", /const count/);
  } finally {
    pair.cleanup();
  }
});

test("scanTargets skips a function removed in the turn", () => {
  const pair = pairTrees("removed-before.ts", "removed-after.ts");
  try {
    const scan = scanTargets(pair.root, pair.before, pair.after);
    assert.equal(scan.functions.length, 1);
    const fn = scan.functions[0]!;
    assert.equal(fn.name, "oldExport");
    assert.equal(fn.existsBefore, true);
    assert.equal(fn.existsAfter, false);
    assert.equal(fn.skippedReason, "removed in this turn");
    assert.equal(isRunnable(fn), false);
  } finally {
    pair.cleanup();
  }
});

test("scanTargets skips an added function and keeps a changed one", () => {
  const pair = pairTrees("added-before.ts", "added-after.ts");
  try {
    const scan = scanTargets(pair.root, pair.before, pair.after);
    const byName = new Map(scan.functions.map((fn) => [fn.name, fn]));
    assert.equal(byName.get("existing")?.skippedReason, undefined);
    assert.equal(byName.get("existing")?.existsBefore, true);
    assert.equal(byName.get("brandNew")?.skippedReason, "added in this turn");
    assert.equal(byName.get("brandNew")?.existsBefore, false);
  } finally {
    pair.cleanup();
  }
});

test("scanTargets returns nothing when only a non-function export changed", () => {
  const root = initRepo();
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "constants.ts"), "export const LIMIT = 10;\n");
    const before = createCheckpoint(root, 1, null).tree;
    writeFileSync(join(root, "src", "constants.ts"), "export const LIMIT = 20;\n");
    const after = createCheckpoint(root, 2, null).tree;
    assert.deepEqual(scanTargets(root, before, after).functions, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("scanTargets finds addMonths changed in the tiny-api date module", () => {
  const root = initRepo();
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    const dateSource = fileURLToPath(new URL("../examples/tiny-api/src/date.ts", import.meta.url));
    copyFileSync(dateSource, join(root, "src", "date.ts"));
    const before = createCheckpoint(root, 1, null).tree;
    const original = readFileSync(join(root, "src", "date.ts"), "utf8");
    const seeded = original.replace(
      /export function addMonths[\s\S]*?\n}\n/,
      [
        "export function addMonths(date: Date, months: number): Date {",
        "  const result = new Date(date.getTime());",
        "  result.setUTCMonth(result.getUTCMonth() + months);",
        "  return result;",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(join(root, "src", "date.ts"), seeded);
    const after = createCheckpoint(root, 2, null).tree;
    const scan = scanTargets(root, before, after);
    const addMonths = scan.functions.find((fn) => fn.name === "addMonths");
    assert.ok(addMonths !== undefined, "addMonths should be listed");
    assert.equal(isRunnable(addMonths), true);
    assert.match(addMonths.beforeSource ?? "", /daysInMonth/);
    assert.match(addMonths.afterSource ?? "", /setUTCMonth/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
