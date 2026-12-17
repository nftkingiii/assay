import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCheckpoint } from "../src/git.js";
import { runInputs } from "../src/behavior/harness.js";
import { reviveTagged } from "../src/behavior/tags.js";
import { runDifferential } from "../src/behavior/harness.js";
import { materializeTrees } from "../src/behavior/trees.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/behavior", import.meta.url));

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "assay-tags-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  return dir;
}

test("reviveTagged revives each tagged JSON value", () => {
  const date = reviveTagged({ $date: "2025-01-31T00:00:00.000Z" });
  assert.ok(date instanceof Date);
  assert.equal(date.toISOString(), "2025-01-31T00:00:00.000Z");

  assert.equal(reviveTagged({ $bigint: "123456789012345678901234567890" }), 123456789012345678901234567890n);

  assert.equal(reviveTagged({ $undefined: true }), undefined);
  assert.ok(Number.isNaN(reviveTagged({ $nan: true })));
  assert.equal(reviveTagged({ $inf: 1 }), Infinity);
  assert.equal(reviveTagged({ $inf: -1 }), -Infinity);

  const map = reviveTagged({ $map: [[{ $bigint: "1" }, { $date: "2025-01-01T00:00:00.000Z" }], ["b", 2]] });
  assert.ok(map instanceof Map);
  assert.equal(map.get(1n)?.toISOString(), "2025-01-01T00:00:00.000Z");
  assert.equal(map.get("b"), 2);

  const set = reviveTagged({ $set: [1, { $nan: true }, "x"] });
  assert.ok(set instanceof Set);
  assert.equal(set.size, 3);
  assert.ok(Number.isNaN([...set][1]));
});

test("reviveTagged recurses into arrays and plain objects", () => {
  const revived = reviveTagged({
    list: [{ $date: "2025-02-28T00:00:00.000Z" }, { plain: { $inf: -1 } }],
    kept: "text",
  }) as { list: unknown[]; kept: string };
  assert.ok(revived.list[0] instanceof Date);
  assert.equal((revived.list[1] as { plain: number }).plain, -Infinity);
  assert.equal(revived.kept, "text");
  assert.deepEqual(reviveTagged({ a: 1, b: [2, 3] }), { a: 1, b: [2, 3] });
});

test("the harness revives every tag before calling the function", async () => {
  const root = initRepo();
  try {
    copyFileSync(join(FIXTURES, "tags-echo.ts"), join(root, "tags-echo.ts"));
    const results = await runInputs({
      cwd: root,
      modulePath: "tags-echo.ts",
      exportName: "types",
      inputs: [
        [
          { $date: "2025-01-31T00:00:00.000Z" },
          { $bigint: "123" },
          { $undefined: true },
          { $nan: true },
          { $inf: 1 },
          { $inf: -1 },
          { $map: [["a", 1]] },
          { $set: [1, 2] },
        ],
      ],
    });
    const canonical = results[0]?.canonical ?? "";
    assert.match(canonical, /Date:2025-01-31T00:00:00\.000Z/);
    assert.match(canonical, /BigInt:123/);
    assert.match(canonical, /undefined/);
    assert.match(canonical, /NaN/);
    assert.match(canonical, /Infinity/);
    assert.match(canonical, /-Infinity/);
    assert.match(canonical, /Map:\[\[\\"a\\",1\]\]/);
    assert.match(canonical, /Set:\[1,2\]/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Date parameter change is detected through tagged arguments", async () => {
  const root = initRepo();
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    copyFileSync(join(FIXTURES, "date-before.ts"), join(root, "src", "mod.ts"));
    const beforeTree = createCheckpoint(root, 1, null).tree;
    copyFileSync(join(FIXTURES, "date-after.ts"), join(root, "src", "mod.ts"));
    const afterTree = createCheckpoint(root, 2, null).tree;
    const trees = materializeTrees(root, beforeTree, afterTree);
    try {
      const results = await runDifferential({
        before: { cwd: trees.beforeDir, modulePath: "src/mod.ts", exportName: "addMonths" },
        after: { cwd: trees.afterDir, modulePath: "src/mod.ts", exportName: "addMonths" },
        inputs: [
          [{ $date: "2025-01-31T00:00:00.000Z" }, 1],
          [{ $date: "2025-01-15T00:00:00.000Z" }, 2],
        ],
      });
      assert.equal(results[0]?.classification, "differs");
      assert.equal(results[0]?.before.canonical, 'Date("2025-02-28T00:00:00.000Z")');
      assert.equal(results[0]?.after.canonical, 'Date("2025-03-03T00:00:00.000Z")');
      assert.equal(results[1]?.classification, "same");
    } finally {
      trees.cleanup();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
