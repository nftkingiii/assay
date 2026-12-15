import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { baselineCommit, createCheckpoint, diffCheckpoints, gitRoot, headCommit, isGitRepo } from "./git.js";
import {
  appendRow,
  lastRowForSession,
  noChangeTests,
  parseHookInput,
  pendingTests,
  readRows,
} from "./ledger.js";
import type { HookInput, LedgerRow } from "./ledger.js";
import { parseTranscriptLines, summarizeTurn, turnAfter } from "./transcript.js";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function logError(root: string, error: unknown): void {
  try {
    const dir = join(root, ".assay");
    mkdirSync(dir, { recursive: true });
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    appendFileSync(join(dir, "errors.log"), `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // Nothing left to do: the hook must never fail a session.
  }
}

function recordTurn(hook: HookInput, root: string): void {
  const sessionId =
    typeof hook.session_id === "string" && hook.session_id !== "" ? hook.session_id : "unknown";
  const transcriptPath =
    typeof hook.transcript_path === "string" && hook.transcript_path !== ""
      ? hook.transcript_path
      : null;
  if (transcriptPath === null || !existsSync(transcriptPath)) return;

  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  const rows = readRows(ledgerPath);
  const previousForSession = lastRowForSession(rows, sessionId);

  const entries = parseTranscriptLines(readFileSync(transcriptPath, "utf8").split("\n"));
  if (entries.length === 0) return;

  const newEntries = turnAfter(entries, previousForSession?.lastUuid ?? null);
  if (newEntries.length === 0) return;

  const summary = summarizeTurn(newEntries);
  const turn = rows.length + 1;

  const previousCheckpoint =
    rows.findLast((row) => row.checkpoint !== null)?.checkpoint?.commit ?? null;

  let checkpoint: { commit: string; tree: string } | null = null;
  let files: LedgerRow["files"] = [];
  let linesAdded = 0;
  let linesRemoved = 0;
  if (isGitRepo(root)) {
    checkpoint = createCheckpoint(root, turn, previousCheckpoint);
    // Without an earlier checkpoint, compare against init's baseline or HEAD so
    // files committed before assay was set up and init's own edits are not
    // counted as changes.
    const baseline = previousCheckpoint ?? baselineCommit(root) ?? headCommit(root);
    const diff = diffCheckpoints(root, baseline, checkpoint.commit);
    files = diff.files;
    linesAdded = diff.linesAdded;
    linesRemoved = diff.linesRemoved;
  }

  const changed = files.length > 0 || linesAdded > 0 || linesRemoved > 0;
  const row: LedgerRow = {
    turn,
    timestamp: new Date().toISOString(),
    sessionId,
    model: summary.model,
    tokens: summary.tokens,
    files,
    linesAdded,
    linesRemoved,
    tests: changed ? pendingTests() : noChangeTests(),
    checkpoint,
    lastUuid: summary.lastUuid,
    transcriptPath,
  };
  mkdirSync(join(root, ".assay"), { recursive: true });
  appendRow(ledgerPath, row);

  if (changed) startTestWorker(root, turn);
}

/** Spawn the detached test worker; it never blocks or slows the turn. */
function startTestWorker(root: string, turn: number): void {
  try {
    const cliPath = resolve(process.argv[1] ?? "");
    if (!existsSync(cliPath)) return;
    const child = spawn(process.execPath, [cliPath, "test-turn", String(turn)], {
      cwd: root,
      detached: true,
      stdio: "ignore",
      env: process.env,
    });
    child.unref();
  } catch (error) {
    logError(root, error);
  }
}

/** Called by the Stop hook. Always resolves, never throws, never fails a session. */
export async function runRecord(): Promise<void> {
  let root = process.cwd();
  try {
    const hook = parseHookInput(await readStdin());
    if (hook === null) return;
    const cwd = typeof hook.cwd === "string" && hook.cwd !== "" ? hook.cwd : process.cwd();
    root = gitRoot(cwd) ?? cwd;
    recordTurn(hook, root);
  } catch (error) {
    logError(root, error);
  }
}
