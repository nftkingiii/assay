import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readRows } from "./ledger.js";
import type { LedgerRow } from "./ledger.js";
import { costOf, loadPrices } from "./prices.js";
import type { PricesFile } from "./prices.js";

export type ExportedRow = Omit<LedgerRow, "transcriptPath" | "sessionId" | "lastUuid"> & {
  /** USD list-price estimate for this turn, or null when the price is unknown. */
  cost: number | null;
};

const HOME_PATH = /\/home\/[^/\s"'<>]+/g;
const FIREWORKS_KEY = /fw_[A-Za-z0-9_-]+/g;

function scrubString(value: string, sessionIds: Set<string>): string {
  let out = value.replace(HOME_PATH, "~").replace(FIREWORKS_KEY, "[redacted]");
  for (const id of sessionIds) {
    if (id !== "" && out.includes(id)) out = out.split(id).join("[redacted]");
  }
  return out;
}

function scrubValue(value: unknown, sessionIds: Set<string>): unknown {
  if (typeof value === "string") return scrubString(value, sessionIds);
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, sessionIds));
  if (typeof value === "object" && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = scrubValue(item, sessionIds);
    }
    return result;
  }
  return value;
}

/**
 * Rows safe to publish: transcriptPath, sessionId and lastUuid are dropped,
 * any home path, Fireworks key or session id left in other text is redacted,
 * and each row gains its list-price cost estimate.
 */
export function exportRows(rows: LedgerRow[], prices: PricesFile | null): ExportedRow[] {
  const sessionIds = new Set(rows.map((row) => row.sessionId).filter((id) => typeof id === "string"));
  return rows.map((row) => {
    const { transcriptPath: _t, sessionId: _s, lastUuid: _u, ...rest } = row;
    const scrubbed = scrubValue(rest, sessionIds) as Omit<
      LedgerRow,
      "transcriptPath" | "sessionId" | "lastUuid"
    >;
    return {
      ...scrubbed,
      cost: costOf(row.tokens, row.model, prices),
    };
  });
}

export function formatExport(rows: LedgerRow[], prices: PricesFile | null): string {
  const exported = exportRows(rows, prices);
  if (exported.length === 0) return "";
  return exported.map((row) => JSON.stringify(row)).join("\n") + "\n";
}

export interface ExportResult {
  path: string;
  turns: number;
}

export function runExport(root: string, outPath: string): ExportResult {
  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  const rows = readRows(ledgerPath);
  const prices = loadPrices(root);
  const target = resolve(process.cwd(), outPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, formatExport(rows, prices));
  return { path: target, turns: rows.length };
}
