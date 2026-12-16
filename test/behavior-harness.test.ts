import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCheckpoint } from "../src/git.js";
import { runDifferential, runInputs, strippedEnv } from "../src/behavior/harness.js";
import { materializeTrees } from "../src/behavior/trees.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/behavior", import.meta.url));

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "assay-harness-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  return dir;
}

interface TreePair {
  root: string;
  beforeDir: string;
  afterDir: string;
  cleanup: () => void;
}

function pairTrees(beforeFile: string, afterFile: string): TreePair {
  const root = initRepo();
  mkdirSync(join(root, "src"), { recursive: true });
  copyFileSync(join(FIXTURES, beforeFile), join(root, "src", "mod.ts"));
  const beforeTree = createCheckpoint(root, 1, null).tree;
  copyFileSync(join(FIXTURES, afterFile), join(root, "src", "mod.ts"));
  const afterTree = createCheckpoint(root, 2, null).tree;
  const trees = materializeTrees(root, beforeTree, afterTree);
  return {
    root,
    beforeDir: trees.beforeDir,
    afterDir: trees.afterDir,
    cleanup: () => {
      trees.cleanup();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("materializeTrees extracts both sides, links node_modules and cleans up", () => {
  const root = initRepo();
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
    const beforeTree = createCheckpoint(root, 1, null).tree;
    writeFileSync(join(root, "src", "a.ts"), "export const a = 2;\n");
    const afterTree = createCheckpoint(root, 2, null).tree;

    const trees = materializeTrees(root, beforeTree, afterTree);
    try {
      assert.equal(existsSync(join(trees.beforeDir, "src", "a.ts")), true);
      assert.equal(existsSync(join(trees.afterDir, "src", "a.ts")), true);
      assert.equal(existsSync(join(trees.beforeDir, "node_modules")), true);
      assert.equal(existsSync(join(trees.afterDir, "node_modules")), true);
    } finally {
      trees.cleanup();
    }
    assert.equal(existsSync(trees.beforeDir), false);
    assert.equal(existsSync(trees.afterDir), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("same behavior is reported as same on every input", async () => {
  const pair = pairTrees("same-before.ts", "same-after.ts");
  try {
    const results = await runDifferential({
      before: { cwd: pair.beforeDir, modulePath: "src/mod.ts", exportName: "sumRange" },
      after: { cwd: pair.afterDir, modulePath: "src/mod.ts", exportName: "sumRange" },
      inputs: [[1, 5], [3, 3], [5, 2]],
    });
    assert.deepEqual(
      results.map((r) => r.classification),
      ["same", "same", "same"],
    );
    assert.equal(results[0]?.after.canonical, "15");
  } finally {
    pair.cleanup();
  }
});

test("a month-end date change is reported as a difference", async () => {
  const pair = pairTrees("month-end-before.ts", "month-end-after.ts");
  try {
    const results = await runDifferential({
      before: { cwd: pair.beforeDir, modulePath: "src/mod.ts", exportName: "addMonths" },
      after: { cwd: pair.afterDir, modulePath: "src/mod.ts", exportName: "addMonths" },
      inputs: [
        ["2025-01-31", 1],
        ["2025-03-31", 1],
        ["2025-01-15", 2],
      ],
    });
    assert.equal(results[0]?.classification, "differs");
    assert.equal(results[0]?.before.canonical, '"2025-02-28"');
    assert.equal(results[0]?.after.canonical, '"2025-03-03"');
    assert.equal(results[1]?.classification, "differs");
    assert.equal(results[2]?.classification, "same");
  } finally {
    pair.cleanup();
  }
});

test("returned value vs thrown error is reported as a difference", async () => {
  const pair = pairTrees("thrown-before.ts", "thrown-after.ts");
  try {
    const results = await runDifferential({
      before: { cwd: pair.beforeDir, modulePath: "src/mod.ts", exportName: "parsePositive" },
      after: { cwd: pair.afterDir, modulePath: "src/mod.ts", exportName: "parsePositive" },
      inputs: [[-1], [5]],
    });
    assert.equal(results[0]?.classification, "differs");
    assert.equal(results[0]?.before.canonical, "null");
    assert.match(results[0]?.after.canonical ?? "", /RangeError/);
    assert.equal(results[1]?.classification, "same");
  } finally {
    pair.cleanup();
  }
});

test("a call that hangs is cut off by the per-call timeout", async () => {
  const pair = pairTrees("timeout-before.ts", "timeout-after.ts");
  try {
    const results = await runDifferential({
      before: { cwd: pair.beforeDir, modulePath: "src/mod.ts", exportName: "work" },
      after: { cwd: pair.afterDir, modulePath: "src/mod.ts", exportName: "work" },
      inputs: [[1], [2]],
      callTimeoutMs: 250,
      batchTimeoutMs: 5000,
    });
    assert.equal(results[0]?.classification, "same");
    assert.equal(results[0]?.after.canonical, "2");
    assert.equal(results[1]?.classification, "differs");
    assert.equal(results[1]?.before.canonical, "4");
    assert.equal(results[1]?.after.status, "timeout");
    assert.equal(results[1]?.after.canonical, "{timeout}");
  } finally {
    pair.cleanup();
  }
});

test("an input whose two after runs disagree is marked nondeterministic", async () => {
  const pair = pairTrees("nondeterministic-before.ts", "nondeterministic-after.ts");
  try {
    const results = await runDifferential({
      before: { cwd: pair.beforeDir, modulePath: "src/mod.ts", exportName: "pick" },
      after: { cwd: pair.afterDir, modulePath: "src/mod.ts", exportName: "pick" },
      inputs: [[1]],
    });
    assert.equal(results[0]?.classification, "nondeterministic");
  } finally {
    pair.cleanup();
  }
});

test("strippedEnv removes FIREWORKS_API_KEY and *_KEY, *_TOKEN, *_SECRET variables", async () => {
  const clean = strippedEnv({
    PATH: "/usr/bin",
    HOME: "/tmp/fake-home",
    FIREWORKS_API_KEY: "fw_secret",
    API_KEY: "key",
    SOME_TOKEN: "token",
    MY_SECRET: "secret",
  });
  assert.equal(clean["FIREWORKS_API_KEY"], undefined);
  assert.equal(clean["API_KEY"], undefined);
  assert.equal(clean["SOME_TOKEN"], undefined);
  assert.equal(clean["MY_SECRET"], undefined);
  assert.equal(clean["PATH"], "/usr/bin");
  assert.equal(clean["HOME"], "/tmp/fake-home");

  const root = initRepo();
  try {
    copyFileSync(join(FIXTURES, "env-check.ts"), join(root, "env-check.ts"));
    const results = await runInputs({
      cwd: root,
      modulePath: "env-check.ts",
      exportName: "readEnv",
      inputs: [[]],
      env: {
        PATH: process.env["PATH"] ?? "/usr/bin",
        HOME: "/tmp/fake-home",
        FIREWORKS_API_KEY: "fw_secret",
        API_KEY: "key",
        SOME_TOKEN: "token",
        MY_SECRET: "secret",
      },
    });
    const canonical = results[0]?.canonical ?? "";
    assert.match(canonical, /"fireworks":null/);
    assert.match(canonical, /"apiKey":null/);
    assert.match(canonical, /"token":null/);
    assert.match(canonical, /"secret":null/);
    // HOME and TMPDIR are overridden to a fresh temp dir, not the passed value.
    assert.doesNotMatch(canonical, /\/tmp\/fake-home/);
    const home = /"home":"([^"]+)"/.exec(canonical)?.[1] ?? "";
    assert.ok(home.includes("assay-home-"), canonical);
    assert.ok(canonical.includes(`"tmp":${JSON.stringify(home)}`));
    assert.doesNotMatch(canonical, /fw_secret/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("temp root and harness argv path are replaced with <root> in canonical output", async () => {
  const first = initRepo();
  const second = initRepo();
  try {
    copyFileSync(join(FIXTURES, "path-echo.ts"), join(first, "path-echo.ts"));
    copyFileSync(join(FIXTURES, "path-echo.ts"), join(second, "path-echo.ts"));
    const a = await runInputs({
      cwd: first,
      modulePath: "path-echo.ts",
      exportName: "where",
      inputs: [[]],
    });
    const b = await runInputs({
      cwd: second,
      modulePath: "path-echo.ts",
      exportName: "where",
      inputs: [[]],
    });
    assert.equal(a[0]?.canonical, '"<root>|<root>"');
    assert.equal(b[0]?.canonical, '"<root>|<root>"');
    assert.equal(a[0]?.canonical, b[0]?.canonical);
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});

test("the child HOME and TMPDIR are a fresh temp dir, not the real home", async () => {
  const root = initRepo();
  const realHomeProbe = join(process.env.HOME ?? "", "assay-home-probe.txt");
  assert.equal(existsSync(realHomeProbe), false);
  try {
    copyFileSync(join(FIXTURES, "home-check.ts"), join(root, "home-check.ts"));
    const results = await runInputs({
      cwd: root,
      modulePath: "home-check.ts",
      exportName: "probe",
      inputs: [[]],
    });
    const canonical = results[0]?.canonical ?? "";
    const home = /"home":"([^"]+)"/.exec(canonical)?.[1] ?? "";
    assert.ok(home.includes("assay-home-"), canonical);
    assert.notEqual(home, process.env.HOME);
    assert.ok(canonical.includes(`"tmp":${JSON.stringify(home)}`));
    assert.match(canonical, /"same":true/);
    assert.equal(existsSync(realHomeProbe), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a module that fails to load returns an error outcome for every input", async () => {
  const root = initRepo();
  try {
    writeFileSync(join(root, "broken.ts"), "export function nope( { syntax error\n");
    const results = await runInputs({
      cwd: root,
      modulePath: "broken.ts",
      exportName: "nope",
      inputs: [[1]],
    });
    assert.equal(results[0]?.status, "error");
    assert.match(results[0]?.error ?? "", /failed to load/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
