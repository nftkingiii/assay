import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import type { Tokens } from "./transcript.js";
import type { FileChange } from "./git.js";

export type TestStatus =
  | "pending"
  | "not run (no change)"
  | "pass"
  | "fail"
  | "timeout"
  | "error";

export interface LedgerRow {
  turn: number;
  timestamp: string;
  sessionId: string;
  model: string;
  tokens: Tokens;
  files: FileChange[];
  linesAdded: number;
  linesRemoved: number;
  tests: TestStatus;
  checkpoint: { commit: string; tree: string } | null;
  lastUuid: string;
  transcriptPath: string;
}

export function readRows(ledgerPath: string): LedgerRow[] {
  if (!existsSync(ledgerPath)) return [];
  const rows: LedgerRow[] = [];
  for (const line of readFileSync(ledgerPath, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      rows.push(JSON.parse(line) as LedgerRow);
    } catch {
      // A malformed line is skipped; the ledger stays append-only.
    }
  }
  return rows;
}

export function appendRow(ledgerPath: string, row: LedgerRow): void {
  if (existsSync(ledgerPath)) {
    appendFileSync(ledgerPath, JSON.stringify(row) + "\n");
  } else {
    writeFileSync(ledgerPath, JSON.stringify(row) + "\n");
  }
}

export function lastRowForSession(rows: LedgerRow[], sessionId: string): LedgerRow | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i] !== undefined && rows[i]!.sessionId === sessionId) return rows[i]!;
  }
  return null;
}

export interface HookInput {
  session_id?: unknown;
  transcript_path?: unknown;
  cwd?: unknown;
  stop_hook_active?: unknown;
}

export function parseHookInput(raw: string): HookInput | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as HookInput;
  } catch {
    return null;
  }
}
