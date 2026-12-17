import { readFileSync, writeFileSync, appendFileSync, existsSync, renameSync } from "node:fs";
import type { Tokens } from "./transcript.js";
import type { FileChange } from "./git.js";

export type TestStatus =
  | "pending"
  | "not run (no change)"
  | "pass"
  | "fail"
  | "timeout"
  | "error";

export interface TestResult {
  status: TestStatus;
  passed: number | null;
  failed: number | null;
  durationMs: number | null;
  outputTail: string | null;
  /** Real failure lines pulled from the full test output, capped at 12. */
  failingTests?: string[] | null;
}

export function pendingTests(): TestResult {
  return {
    status: "pending",
    passed: null,
    failed: null,
    durationMs: null,
    outputTail: null,
    failingTests: null,
  };
}

export function noChangeTests(): TestResult {
  return {
    status: "not run (no change)",
    passed: null,
    failed: null,
    durationMs: null,
    outputTail: null,
    failingTests: null,
  };
}

export interface BehaviorFunctionStat {
  file: string;
  name: string;
  inputsTried: number;
  differences: number;
}

export interface BehaviorDifference {
  file: string;
  name: string;
  args: unknown;
  before: unknown;
  after: unknown;
}

/** Result of `assay check`: old and new versions run side by side on generated inputs. */
export interface BehaviorField {
  status: "same-so-far" | "differs" | "skipped" | "error";
  /** For skipped/error, e.g. "no exported functions changed", "module failed to load". */
  reason?: string;
  budgetSec: number;
  /** As returned by the API (response.model), else the requested id. */
  model: string;
  rounds: number;
  inputsTried: number;
  functions: BehaviorFunctionStat[];
  /** Capped at 10. */
  differences: BehaviorDifference[];
  tokens: { input: number; output: number };
  /** List-price estimate, or "unknown" when the served model has no price. */
  costUsd: number | "unknown";
  at: string;
}

export interface LedgerRow {
  turn: number;
  timestamp: string;
  sessionId: string;
  model: string;
  tokens: Tokens;
  files: FileChange[];
  linesAdded: number;
  linesRemoved: number;
  /** Structured result; older rows may hold a bare status string. */
  tests: TestResult | TestStatus;
  checkpoint: { commit: string; tree: string } | null;
  lastUuid: string;
  transcriptPath: string;
  /** Set by `assay explain`: the three-line answer and the model that wrote it. */
  explain?: { text: string; model: string; at: string };
  /** True when the test result was added later with `assay test-turn`. */
  backfilled?: boolean;
  /** True when only the failing-test detail was added later with `assay test-turn --checkpoint`. */
  failingTestsBackfilled?: boolean;
  /** Set by `assay check`: behavior comparison of old and new versions of changed functions. */
  behavior?: BehaviorField;
}

/** Normalise the legacy string form of `tests` into a TestResult. */
export function testsOf(row: LedgerRow): TestResult {
  const tests = row.tests;
  if (typeof tests === "string") {
    return { status: tests, passed: null, failed: null, durationMs: null, outputTail: null };
  }
  return tests;
}

export function isGreen(row: LedgerRow): boolean {
  return testsOf(row).status === "pass";
}

export function isRed(row: LedgerRow): boolean {
  const status = testsOf(row).status;
  return status === "fail" || status === "timeout" || status === "error";
}

export function hasChange(row: LedgerRow): boolean {
  return row.files.length > 0 || row.linesAdded > 0 || row.linesRemoved > 0;
}

export function readRows(ledgerPath: string): LedgerRow[] {
  if (!existsSync(ledgerPath)) return [];
  let raw: string;
  try {
    raw = readFileSync(ledgerPath, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read ${ledgerPath}: ${message}`);
  }
  const rows: LedgerRow[] = [];
  for (const line of raw.split("\n")) {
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

/**
 * Replace one row in place by turn number, atomically. Rows appended while the
 * rewrite is in flight are kept: the file is re-read just before the rename.
 */
export function updateRow(
  ledgerPath: string,
  turn: number,
  patch: Partial<LedgerRow>,
): boolean {
  if (!existsSync(ledgerPath)) return false;
  const rows = readRows(ledgerPath);
  const index = rows.findIndex((row) => row.turn === turn);
  if (index === -1) return false;
  const updated = { ...rows[index]!, ...patch };
  rows[index] = updated;

  const tmpPath = `${ledgerPath}.tmp-${process.pid}`;
  writeFileSync(tmpPath, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");

  // Merge rows that were appended after our read, so a concurrent record is
  // never lost.
  const fresh = readRows(ledgerPath);
  if (fresh.length > rows.length) {
    const known = new Set(rows.map((row) => row.turn));
    const extra = fresh.filter((row) => !known.has(row.turn));
    if (extra.length > 0) {
      writeFileSync(
        tmpPath,
        rows
          .concat(extra)
          .map((row) => JSON.stringify(row))
          .join("\n") + "\n",
      );
    }
  }
  renameSync(tmpPath, ledgerPath);
  return true;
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
