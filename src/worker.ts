import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig } from "./config.js";
import { gitRoot } from "./git.js";
import { hasChange, readRows, testsOf, updateRow } from "./ledger.js";
import type { TestResult } from "./ledger.js";

const MAX_OUTPUT_BYTES = 200_000;
const TAIL_LINES = 40;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCounts(output: string): { passed: number | null; failed: number | null } {
  const passPatterns = [/# pass (\d+)/, /ℹ pass (\d+)/, /(\d+) passing/];
  const failPatterns = [/# fail (\d+)/, /ℹ fail (\d+)/, /(\d+) failing/];
  const find = (patterns: RegExp[]): number | null => {
    for (const pattern of patterns) {
      const match = pattern.exec(output);
      if (match?.[1] !== undefined) return Number.parseInt(match[1], 10);
    }
    return null;
  };
  return { passed: find(passPatterns), failed: find(failPatterns) };
}

function tailOf(output: string): string {
  return output.split("\n").slice(-TAIL_LINES).join("\n");
}

const FAIL_LINE = /^\s*not ok \d+ - /;
const TAP_NOISE =
  /^\s*(---|duration_ms:|type:|location:|failureType:|code:|name:|stack:|\.\.\.|operator:)/;

/**
 * Pull the real failures out of the full test output: every "not ok N - name"
 * line plus the lines that state what was expected and what was actually seen.
 * Capped at `maxLines` so the report card stays readable.
 */
export function extractFailingTests(output: string, maxLines = 12): string[] {
  const lines = output.split("\n");
  const found: string[] = [];
  for (let i = 0; i < lines.length && found.length < maxLines; i++) {
    const header = lines[i] ?? "";
    if (!FAIL_LINE.test(header)) continue;
    found.push(header.trim());
    for (let j = i + 1; j < lines.length && found.length < maxLines; j++) {
      const line = lines[j] ?? "";
      if (FAIL_LINE.test(line)) break;
      if (line.trim() === "" || TAP_NOISE.test(line)) continue;
      if (/^\s*error:\s*\|-?\s*$/.test(line)) continue;
      if (/expected|actual|!==|AssertionError|Error:/i.test(line)) {
        found.push(line.trim());
      }
    }
  }
  return found;
}

interface RunOutcome {
  status: "pass" | "fail" | "timeout" | "error";
  output: string;
  durationMs: number;
}

export function runTestCommand(
  command: string,
  timeoutSec: number,
  cwd: string,
): Promise<RunOutcome> {
  return new Promise((resolve) => {
    const started = Date.now();
    let output = "";
    let timedOut = false;
    let spawnFailed = false;

    const child = spawn(command, {
      cwd,
      shell: true,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });

    const append = (chunk: Buffer): void => {
      output += chunk.toString("utf8");
      if (output.length > MAX_OUTPUT_BYTES) {
        output = output.slice(-MAX_OUTPUT_BYTES);
      }
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    const timer = setTimeout(() => {
      timedOut = true;
      // Kill the whole process group: with shell:true the shell is the direct
      // child and the test runner sits under it.
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutSec * 1000);

    child.on("error", (error) => {
      spawnFailed = true;
      output += `\n${error.message}`;
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const status = timedOut ? "timeout" : spawnFailed ? "error" : code === 0 ? "pass" : "fail";
      resolve({ status, output, durationMs: Date.now() - started });
    });
  });
}

function readLockInfo(lockPath: string): { pid: number; at: number } | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(lockPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj["pid"] !== "number" || typeof obj["at"] !== "number") return null;
    return { pid: obj["pid"], at: obj["at"] };
  } catch {
    return null;
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function acquireLock(lockPath: string, turn: number): Promise<void> {
  const deadline = Date.now() + 60 * 60 * 1000;
  for (;;) {
    try {
      const fd = openSync(lockPath, "wx");
      writeSync(fd, JSON.stringify({ turn, pid: process.pid, at: Date.now() }));
      closeSync(fd);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      const info = readLockInfo(lockPath);
      const stale =
        info === null ||
        !processAlive(info.pid) ||
        Date.now() - info.at > 60 * 60 * 1000;
      if (stale) {
        try {
          unlinkSync(lockPath);
        } catch {
          // Another worker removed it first; retry the open.
        }
        continue;
      }
      if (Date.now() > deadline) throw new Error("Timed out waiting for the test lock");
      await sleep(250);
    }
  }
}

/** A pending predecessor older than this is treated as abandoned. */
const STALE_PENDING_MS = 15 * 60 * 1000;

/**
 * Wait until every earlier turn that changed files has a finished test result.
 * Only recent pending rows are waited on: a worker starts within milliseconds
 * of `record`, so a row still pending after STALE_PENDING_MS (well above the
 * test timeout) has no worker behind it and must not block the queue forever.
 */
async function waitForEarlierTurns(root: string, turn: number): Promise<void> {
  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  const deadline = Date.now() + 60 * 60 * 1000;
  for (;;) {
    const now = Date.now();
    const rows = readRows(ledgerPath);
    const blocked = rows.some((row) => {
      if (row.turn >= turn || !hasChange(row) || testsOf(row).status !== "pending") return false;
      const started = Date.parse(row.timestamp);
      return Number.isFinite(started) && now - started < STALE_PENDING_MS;
    });
    if (!blocked || now > deadline) return;
    await sleep(500);
  }
}

function logWorkerError(root: string, message: string): void {
  try {
    appendFileSync(join(root, ".assay", "errors.log"), `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // The worker must never crash the repo.
  }
}

function gitQuiet(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
}

/**
 * Check out a turn's checkpoint commit into a temporary worktree and link the
 * repo's node_modules into it, so the test command can run on exactly the tree
 * that turn produced. Returns the worktree path.
 */
function prepareCheckpointWorktree(root: string, commit: string): string {
  const dir = mkdtempSync(join(tmpdir(), "assay-turn-"));
  gitQuiet(root, ["worktree", "add", "--detach", dir, commit]);
  const modules = join(root, "node_modules");
  if (existsSync(modules) && !existsSync(join(dir, "node_modules"))) {
    symlinkSync(modules, join(dir, "node_modules"), "dir");
  }
  return dir;
}

function removeCheckpointWorktree(root: string, dir: string): void {
  try {
    gitQuiet(root, ["worktree", "remove", "--force", dir]);
  } catch {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort.
    }
  }
}

/**
 * Run the configured test command for one turn and write the result back to
 * that turn's ledger row. Workers run one at a time, in turn order.
 *
 * With `useCheckpoint`, the command runs on the turn's saved tree rather than
 * the current working tree; that is how a missed turn can be tested later
 * without mixing in work from later turns.
 */
export async function runTestsForTurn(turn: number, useCheckpoint = false): Promise<void> {
  const cwd = process.cwd();
  const root = gitRoot(cwd) ?? cwd;
  const config = readConfig(root);
  if (config === null) return;

  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  try {
    await waitForEarlierTurns(root, turn);
    const lockPath = join(root, ".assay", "test.lock");
    await acquireLock(lockPath, turn);
    let worktree: string | null = null;
    try {
      const rows = readRows(ledgerPath);
      const row = rows.find((candidate) => candidate.turn === turn);
      if (row === undefined) return;

      let testCwd = root;
      if (useCheckpoint) {
        const commit = row.checkpoint?.commit;
        if (commit === undefined || commit === null) {
          throw new Error(`turn ${turn} has no checkpoint to test`);
        }
        worktree = prepareCheckpointWorktree(root, commit);
        testCwd = worktree;
      }

      const outcome = await runTestCommand(config.testCommand, config.timeoutSec, testCwd);
      const counts = parseCounts(outcome.output);
      const result: TestResult = {
        status: outcome.status,
        passed: counts.passed,
        failed: counts.failed,
        durationMs: outcome.durationMs,
        outputTail: tailOf(outcome.output),
        failingTests: extractFailingTests(outcome.output),
      };
      const patch: Partial<typeof row> = { tests: result };
      if (useCheckpoint) {
        if (testsOf(row).status === "pending") {
          patch.backfilled = true;
        } else {
          patch.failingTestsBackfilled = true;
        }
      }
      updateRow(ledgerPath, turn, patch);
    } finally {
      if (worktree !== null) removeCheckpointWorktree(root, worktree);
      try {
        unlinkSync(lockPath);
      } catch {
        // Already gone.
      }
    }
  } catch (error) {
    logWorkerError(root, error instanceof Error ? (error.stack ?? error.message) : String(error));
  }
}

