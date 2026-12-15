import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { init } from "../src/init.js";

const realCli = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "assay-init-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  return dir;
}

function withCwd<T>(dir: string, fn: () => T): T {
  const previous = process.cwd();
  process.chdir(dir);
  try {
    return fn();
  } finally {
    process.chdir(previous);
  }
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

test("init writes config, label, prices and one Stop hook, even when run twice through a symlink", () => {
  const dir = makeRepo();
  try {
    const link = join(dir, "assay-link");
    symlinkSync(realCli, link);

    withCwd(dir, () => {
      init(["--test", "npm test", "--label", "Demo label"], { cliPath: link });
      init(["--test", "npm test", "--label", "Demo label"], { cliPath: link });
    });

    const config = readJson(join(dir, ".assay", "config.json"));
    assert.equal(config["testCommand"], "npm test");
    assert.equal(config["label"], "Demo label");
    assert.equal(config["timeoutSec"], 300);

    const prices = readJson(join(dir, ".assay", "prices.json"));
    assert.ok((prices["models"] as Record<string, unknown>)["glm-5p3"], "packaged prices copied");

    const settings = readJson(join(dir, ".claude", "settings.local.json"));
    const stop = settings["hooks"] as Record<string, Array<Record<string, unknown>>>;
    assert.equal(stop["Stop"]?.length, 1);
    const hooks = stop["Stop"]?.[0]?.["hooks"] as Array<Record<string, unknown>>;
    assert.equal(hooks.length, 1);
    assert.match(String(hooks[0]?.["command"]), /dist\/cli\.js record$/);
    assert.doesNotMatch(String(hooks[0]?.["command"]), /assay-link/);

    const gitignore = readFileSync(join(dir, ".gitignore"), "utf8");
    assert.match(gitignore, /^\.assay\/$/m);
    assert.match(gitignore, /^\.claude\/settings\.local\.json$/m);

    // A baseline checkpoint is taken after init's own edits.
    const baseline = execFileSync("git", ["rev-parse", "--verify", "refs/assay/0"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    assert.match(baseline, /^[0-9a-f]{40}$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("init keeps other hooks and rewrites only its own", () => {
  const dir = makeRepo();
  try {
    mkdirSync(join(dir, ".claude"));
    writeFileSync(
      join(dir, ".claude", "settings.local.json"),
      JSON.stringify({
        hooks: {
          Stop: [
            { matcher: "", hooks: [{ type: "command", command: "echo other", timeout: 5 }] },
            { matcher: "", hooks: [{ type: "command", command: `node ${realCli} record`, timeout: 10 }] },
          ],
        },
      }),
    );

    withCwd(dir, () => init(["--test", "npm test"], { cliPath: realCli }));

    const settings = readJson(join(dir, ".claude", "settings.local.json"));
    const stop = (settings["hooks"] as Record<string, Array<Record<string, unknown>>>)["Stop"] ?? [];
    const commands = stop.flatMap((group) =>
      ((group["hooks"] as Array<Record<string, unknown>>) ?? []).map((hook) => hook["command"]),
    );
    assert.equal(commands.filter((command) => command === "echo other").length, 1);
    assert.equal(commands.filter((command) => String(command).endsWith("record")).length, 1);
    assert.ok(existsSync(join(dir, ".assay", "config.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
