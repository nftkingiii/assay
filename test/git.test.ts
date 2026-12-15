import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baselineCommit, createCheckpoint, diffCheckpoints, gitRoot } from "../src/git.js";

function makeTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "assay-git-test-"));
  const run = (args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  run(["init", "-q", "-b", "main"]);
  run(["config", "user.name", "assay-test"]);
  run(["config", "user.email", "assay-test@example.com"]);
  writeFileSync(join(dir, "README.md"), "# demo\n\ntwo lines\n");
  run(["add", "."]);
  run(["commit", "-q", "-m", "start"]);
  return dir;
}

test("checkpoints capture tracked and untracked files without touching the index", () => {
  const dir = makeTempRepo();
  try {
    const stagedBefore = execFileSync("git", ["diff", "--cached", "--name-only"], {
      cwd: dir,
      encoding: "utf8",
    });
    writeFileSync(join(dir, "README.md"), "# demo\n\ntwo lines\n\nthree more\n");
    writeFileSync(join(dir, "untracked.txt"), "brand new\nfile\n");

    const first = createCheckpoint(dir, 1, null);
    const diff = diffCheckpoints(dir, null, first.commit);

    assert.equal(gitRoot(dir), dir);
    assert.equal(stagedBefore, "", "the user's index must stay untouched");
    assert.deepEqual(
      diff.files.map((file) => file.path).sort(),
      ["README.md", "untracked.txt"],
    );
    assert.equal(diff.linesAdded, 7);
    assert.equal(diff.linesRemoved, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("baselineCommit returns the refs/assay/0 checkpoint once taken", () => {
  const dir = makeTempRepo();
  try {
    assert.equal(baselineCommit(dir), null);
    const checkpoint = createCheckpoint(dir, 0, null, "assay baseline (after init)");
    assert.equal(baselineCommit(dir), checkpoint.commit);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the second checkpoint diffs against the first", () => {
  const dir = makeTempRepo();
  try {
    writeFileSync(join(dir, "a.ts"), "const a = 1;\n");
    const first = createCheckpoint(dir, 1, null);
    writeFileSync(join(dir, "a.ts"), "const a = 2;\nconst b = 3;\n");
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib", "b.ts"), "export const b = 3;\n");
    const second = createCheckpoint(dir, 2, first.commit);

    const diff = diffCheckpoints(dir, first.commit, second.commit);
    assert.deepEqual(
      diff.files.map((file) => file.path).sort(),
      ["a.ts", "lib/b.ts"],
    );
    assert.equal(diff.linesAdded, 3);
    assert.equal(diff.linesRemoved, 1);

    const again = diffCheckpoints(dir, second.commit, second.commit);
    assert.deepEqual(again, { files: [], linesAdded: 0, linesRemoved: 0 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
