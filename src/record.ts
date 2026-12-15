import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createCheckpoint, diffCheckpoints, gitRoot, isGitRepo } from "./git.js";
import { appendRow, lastRowForSession, parseHookInput, readRows } from "./ledger.js";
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
    const diff = diffCheckpoints(root, previousCheckpoint, checkpoint.commit);
    files = diff.files;
    linesAdded = diff.linesAdded;
    linesRemoved = diff.linesRemoved;
  }

  const row: LedgerRow = {
    turn,
    timestamp: new Date().toISOString(),
    sessionId,
    model: summary.model,
    tokens: summary.tokens,
    files,
    linesAdded,
    linesRemoved,
    tests: "pending",
    checkpoint,
    lastUuid: summary.lastUuid,
    transcriptPath,
  };
  mkdirSync(join(root, ".assay"), { recursive: true });
  appendRow(ledgerPath, row);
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
