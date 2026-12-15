import { analyze } from "./attribution.js";
import { hasChange, readRows, testsOf } from "./ledger.js";
import type { LedgerRow } from "./ledger.js";
import { costOf, formatUsd, loadPrices } from "./prices.js";
import type { PricesFile } from "./prices.js";
import { join } from "node:path";

export interface ModelStats {
  model: string;
  turns: number;
  changes: number;
  testedChanges: number;
  passedChanges: number;
  passRate: number | null;
  breaks: number;
  reworkCost: number | null;
  totalCost: number | null;
  costPerPassingChange: number | null;
}

export interface Summary {
  models: ModelStats[];
  totals: ModelStats;
  pendingTests: number;
  prices: PricesFile | null;
}

interface Accumulator {
  model: string;
  turns: number;
  changes: number;
  testedChanges: number;
  passedChanges: number;
  breaks: number;
  costs: Array<number | null>;
  reworkCosts: Array<number | null>;
}

function sumOrUnknown(values: Array<number | null>): number | null {
  if (values.length === 0) return null;
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return total;
}

function finalize(acc: Accumulator): ModelStats {
  const totalCost = sumOrUnknown(acc.costs);
  const reworkCost = sumOrUnknown(acc.reworkCosts);
  return {
    model: acc.model,
    turns: acc.turns,
    changes: acc.changes,
    testedChanges: acc.testedChanges,
    passedChanges: acc.passedChanges,
    passRate: acc.testedChanges === 0 ? null : acc.passedChanges / acc.testedChanges,
    breaks: acc.breaks,
    reworkCost: acc.breaks === 0 ? null : reworkCost,
    totalCost,
    costPerPassingChange:
      totalCost === null || acc.passedChanges === 0 ? null : totalCost / acc.passedChanges,
  };
}

export function summarize(rows: LedgerRow[], prices: PricesFile | null): Summary {
  const analysis = analyze(rows, prices);
  const breaksByTurn = new Map(analysis.breaks.map((entry) => [entry.turn, entry]));
  const byModel = new Map<string, Accumulator>();
  const totalsAcc: Accumulator = {
    model: "Total",
    turns: 0,
    changes: 0,
    testedChanges: 0,
    passedChanges: 0,
    breaks: 0,
    costs: [],
    reworkCosts: [],
  };

  const accFor = (model: string): Accumulator => {
    let acc = byModel.get(model);
    if (acc === undefined) {
      acc = {
        model,
        turns: 0,
        changes: 0,
        testedChanges: 0,
        passedChanges: 0,
        breaks: 0,
        costs: [],
        reworkCosts: [],
      };
      byModel.set(model, acc);
    }
    return acc;
  };

  for (const row of rows) {
    const acc = accFor(row.model);
    const cost = costOf(row.tokens, row.model, prices);
    acc.turns += 1;
    acc.costs.push(cost);
    totalsAcc.turns += 1;
    totalsAcc.costs.push(cost);

    if (hasChange(row)) {
      acc.changes += 1;
      totalsAcc.changes += 1;
      const status = testsOf(row).status;
      if (status === "pass" || status === "fail" || status === "timeout" || status === "error") {
        acc.testedChanges += 1;
        totalsAcc.testedChanges += 1;
        if (status === "pass") {
          acc.passedChanges += 1;
          totalsAcc.passedChanges += 1;
        }
      }
    }

    const entry = breaksByTurn.get(row.turn);
    if (entry !== undefined) {
      acc.breaks += 1;
      acc.reworkCosts.push(entry.reworkCost);
      totalsAcc.breaks += 1;
      totalsAcc.reworkCosts.push(entry.reworkCost);
    }
  }

  const models = [...byModel.values()].map(finalize).sort((a, b) => b.turns - a.turns);
  const totals = finalize(totalsAcc);

  const pendingTests = rows.filter(
    (row) => hasChange(row) && testsOf(row).status === "pending",
  ).length;

  return { models, totals, pendingTests, prices };
}

function pad(value: string, width: number, right: boolean): string {
  return right ? value.padStart(width) : value.padEnd(width);
}

function passRateText(stats: ModelStats): string {
  return stats.passRate === null ? "n/a" : `${Math.round(stats.passRate * 100)}%`;
}

export function formatSummary(summary: Summary): string {
  const lines: string[] = [];
  lines.push("Assay summary");
  if (summary.prices === null) {
    lines.push("No price file found (.assay/prices.json or prices.default.json): costs are unknown.");
  } else {
    lines.push(
      `Costs are list-price estimates (prices read ${summary.prices.readDate} from ${summary.prices.url}).`,
    );
  }
  lines.push("");

  const headers = [
    "Model",
    "Turns",
    "Changes",
    "Pass rate",
    "Breaks",
    "Rework cost",
    "Cost per passing change",
  ];
  const body = summary.models.map((stats) => [
    stats.model,
    String(stats.turns),
    String(stats.changes),
    passRateText(stats),
    String(stats.breaks),
    stats.breaks === 0 ? "n/a" : formatUsd(stats.reworkCost),
    stats.costPerPassingChange === null ? "n/a" : formatUsd(stats.costPerPassingChange),
  ]);
  const totalsRow = [
    summary.totals.model,
    String(summary.totals.turns),
    String(summary.totals.changes),
    passRateText(summary.totals),
    String(summary.totals.breaks),
    summary.totals.breaks === 0 ? "n/a" : formatUsd(summary.totals.reworkCost),
    summary.totals.costPerPassingChange === null
      ? "n/a"
      : formatUsd(summary.totals.costPerPassingChange),
  ];
  const all = [...body, totalsRow];

  const widths = headers.map((header, index) =>
    Math.max(header.length, ...all.map((row) => (row[index] ?? "").length)),
  );
  const render = (cells: string[]): string =>
    cells.map((cell, index) => pad(cell, widths[index] ?? cell.length, index > 0)).join("  ");
  const rule = widths.map((width) => "-".repeat(width)).join("  ");

  lines.push(render(headers));
  lines.push(rule);
  for (const row of body) lines.push(render(row));
  lines.push(rule);
  lines.push(render(totalsRow));

  if (summary.pendingTests > 0) {
    lines.push("");
    lines.push(
      `${summary.pendingTests} turn${summary.pendingTests === 1 ? "" : "s"} still waiting for test results.`,
    );
  }
  if (summary.models.length === 0) {
    lines.push("");
    lines.push("No turns recorded yet. Run assay init, then code as usual.");
  }
  return lines.join("\n");
}

export function runSummary(root: string): string {
  const rows = readRows(join(root, ".assay", "ledger.jsonl"));
  return formatSummary(summarize(rows, loadPrices(root)));
}
