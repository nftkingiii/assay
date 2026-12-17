import { analyze } from "./attribution.js";
import { hasChange, isGreen, readRows, testsOf } from "./ledger.js";
import type { LedgerRow } from "./ledger.js";
import { costOf, formatUsd, loadPrices } from "./prices.js";
import type { PricesFile } from "./prices.js";
import { readConfig } from "./config.js";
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
  /** Turns checked with `assay check` (status same-so-far or differs). */
  behaviorChecked: number;
  /** Checked turns whose behavior differs. */
  behaviorDiffers: number;
  /** Turns that passed tests but whose behavior differs. */
  silentChanges: number;
}

export interface PricedOnly {
  /** USD list-price estimate of the turns whose model has a price. */
  cost: number;
  /** Turns whose model has a price. */
  turns: number;
  /** All turns in the ledger. */
  totalTurns: number;
  /** Changes among those priced turns. */
  changes: number;
  /** All changes in the ledger. */
  totalChanges: number;
}

export interface Summary {
  models: ModelStats[];
  totals: ModelStats;
  pendingTests: number;
  pendingTurns: number[];
  backfilledTurns: number[];
  /** Set only when some turns are priced and some are not. */
  pricedOnly: PricedOnly | null;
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
  behaviorChecked: number;
  behaviorDiffers: number;
  silentChanges: number;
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
    behaviorChecked: acc.behaviorChecked,
    behaviorDiffers: acc.behaviorDiffers,
    silentChanges: acc.silentChanges,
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
    behaviorChecked: 0,
    behaviorDiffers: 0,
    silentChanges: 0,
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
        behaviorChecked: 0,
        behaviorDiffers: 0,
        silentChanges: 0,
      };
      byModel.set(model, acc);
    }
    return acc;
  };

  let pricedTurns = 0;
  let unpricedTurns = 0;
  let pricedCost = 0;
  let pricedChanges = 0;

  for (const row of rows) {
    const acc = accFor(row.model);
    const cost = costOf(row.tokens, row.model, prices);
    if (cost === null) {
      unpricedTurns += 1;
    } else {
      pricedTurns += 1;
      pricedCost += cost;
      if (hasChange(row)) pricedChanges += 1;
    }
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

    const behavior = row.behavior;
    if (behavior !== undefined && (behavior.status === "same-so-far" || behavior.status === "differs")) {
      acc.behaviorChecked += 1;
      totalsAcc.behaviorChecked += 1;
      if (behavior.status === "differs") {
        acc.behaviorDiffers += 1;
        totalsAcc.behaviorDiffers += 1;
        if (isGreen(row)) {
          acc.silentChanges += 1;
          totalsAcc.silentChanges += 1;
        }
      }
    }
  }

  const models = [...byModel.values()].map(finalize).sort((a, b) => b.turns - a.turns);
  const totals = finalize(totalsAcc);

  const pendingRows = rows.filter((row) => hasChange(row) && testsOf(row).status === "pending");
  const pendingTests = pendingRows.length;
  const pendingTurns = pendingRows.map((row) => row.turn);
  const backfilledTurns = rows.filter((row) => row.backfilled === true).map((row) => row.turn);
  const pricedOnly: PricedOnly | null =
    pricedTurns > 0 && unpricedTurns > 0
      ? {
          cost: pricedCost,
          turns: pricedTurns,
          totalTurns: totals.turns,
          changes: pricedChanges,
          totalChanges: totals.changes,
        }
      : null;

  return { models, totals, pendingTests, pendingTurns, backfilledTurns, pricedOnly, prices };
}

function pad(value: string, width: number, right: boolean): string {
  return right ? value.padStart(width) : value.padEnd(width);
}

function passRateText(stats: ModelStats): string {
  return stats.passRate === null ? "n/a" : `${Math.round(stats.passRate * 100)}%`;
}

/** "n/a" only when there is no passing change; a missing price is "unknown". */
function perChangeText(stats: ModelStats): string {
  if (stats.passedChanges === 0) return "n/a";
  if (stats.costPerPassingChange === null) return "unknown";
  return formatUsd(stats.costPerPassingChange);
}

/** Behavior column: turns checked, turns with differences, silent changes. */
export function behaviorText(stats: ModelStats): string {
  if (stats.behaviorChecked === 0) return "not checked";
  const parts = [`${stats.behaviorChecked} checked`, `${stats.behaviorDiffers} differs`];
  if (stats.silentChanges > 0) parts.push(`${stats.silentChanges} silent`);
  return parts.join(", ");
}

const RED = "\u001b[31m";
const RESET = "\u001b[0m";

function breaksText(count: number): string {
  return count === 0 ? "0" : `${count} BROKE`;
}

/** One labelled line for the priced subset; used by the summary and the report. */
export function pricedOnlyLine(pricedOnly: PricedOnly): string {
  return `Priced turns only: ${formatUsd(pricedOnly.cost)} for ${pricedOnly.turns} of ${pricedOnly.totalTurns} turns, covering ${pricedOnly.changes} of ${pricedOnly.totalChanges} changes (list-price estimate)`;
}

export interface SummaryFormatOptions {
  /** Colour is only used when stdout is a TTY and NO_COLOR is unset. */
  color?: boolean;
  /** Optional note from .assay/config.json, printed under the title. */
  label?: string | null;
}

export function formatSummary(summary: Summary, options: SummaryFormatOptions = {}): string {
  const color = options.color === true;
  const lines: string[] = [];
  lines.push("Assay summary (list-price estimate)");
  if (typeof options.label === "string" && options.label !== "") {
    lines.push(options.label);
  }
  if (summary.prices === null) {
    lines.push("No price file found (.assay/prices.json or prices.default.json): costs are unknown.");
  } else {
    lines.push(
      `Prices read ${summary.prices.readDate} from ${summary.prices.url}. All costs are list-price estimates.`,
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
    "Behavior",
    "Cost per passing change",
  ];
  const body = summary.models.map((stats) => [
    stats.model,
    String(stats.turns),
    String(stats.changes),
    passRateText(stats),
    breaksText(stats.breaks),
    stats.breaks === 0 ? "n/a" : formatUsd(stats.reworkCost),
    behaviorText(stats),
    perChangeText(stats),
  ]);
  const totalsRow = [
    summary.totals.model,
    String(summary.totals.turns),
    String(summary.totals.changes),
    passRateText(summary.totals),
    breaksText(summary.totals.breaks),
    summary.totals.breaks === 0 ? "n/a" : formatUsd(summary.totals.reworkCost),
    behaviorText(summary.totals),
    perChangeText(summary.totals),
  ];
  const all = [...body, totalsRow];

  const widths = headers.map((header, index) =>
    Math.max(header.length, ...all.map((row) => (row[index] ?? "").length)),
  );
  const render = (cells: string[]): string =>
    cells
      .map((cell, index) => {
        const padded = pad(cell, widths[index] ?? cell.length, index > 0);
        if (color && index === 4 && cell.includes("BROKE")) return `${RED}${padded}${RESET}`;
        return padded;
      })
      .join("  ");
  const rule = widths.map((width) => "-".repeat(width)).join("  ");

  lines.push(render(headers));
  lines.push(rule);
  for (const row of body) lines.push(render(row));
  lines.push(rule);
  lines.push(render(totalsRow));

  if (summary.pricedOnly !== null) {
    lines.push("");
    lines.push(pricedOnlyLine(summary.pricedOnly));
  }

  if (summary.pendingTurns.length > 0) {
    lines.push("");
    lines.push(`Tests running for ${turnList(summary.pendingTurns)}.`);
  }
  if (summary.backfilledTurns.length > 0) {
    lines.push("");
    lines.push(
      `Backfilled turns: ${summary.backfilledTurns.map((turn) => `#${turn}`).join(", ")} (test results were added later with assay test-turn).`,
    );
  }
  if (summary.models.length === 0) {
    lines.push("");
    lines.push("No turns recorded yet. Run assay init, then code as usual.");
  }
  return lines.join("\n");
}

function turnList(turns: number[]): string {
  const list = turns.map((turn) => `#${turn}`).join(", ");
  return turns.length === 1 ? `turn ${list}` : `turns ${list}`;
}

export function runSummary(root: string, options: SummaryFormatOptions = {}): string {
  const rows = readRows(join(root, ".assay", "ledger.jsonl"));
  const label = readConfig(root)?.label ?? null;
  return formatSummary(summarize(rows, loadPrices(root)), { ...options, label });
}

export interface SummaryJsonModel {
  model: string;
  turns: number;
  changes: number;
  testedChanges: number;
  passedChanges: number;
  /** Fraction of tested changes that passed, or null when none were tested. */
  passRate: number | null;
  breaks: number;
  /** USD list-price estimate, or null when unknown. */
  reworkCost: number | null;
  totalCost: number | null;
  costPerPassingChange: number | null;
  behaviorChecked: number;
  behaviorDiffers: number;
  silentChanges: number;
}

export interface SummaryJson {
  estimate: "list-price estimate";
  generatedAt: string;
  label: string | null;
  prices: { source: string; url: string; readDate: string; unit: string } | null;
  models: SummaryJsonModel[];
  totals: SummaryJsonModel;
  /** Present only when some turns are priced and some are not. */
  pricedOnly: PricedOnly | null;
  pendingTurns: number[];
  backfilledTurns: number[];
}

function modelJson(stats: ModelStats): SummaryJsonModel {
  return {
    model: stats.model,
    turns: stats.turns,
    changes: stats.changes,
    testedChanges: stats.testedChanges,
    passedChanges: stats.passedChanges,
    passRate: stats.passRate,
    breaks: stats.breaks,
    reworkCost: stats.reworkCost,
    totalCost: stats.totalCost,
    costPerPassingChange: stats.costPerPassingChange,
    behaviorChecked: stats.behaviorChecked,
    behaviorDiffers: stats.behaviorDiffers,
    silentChanges: stats.silentChanges,
  };
}

export interface SummaryJsonOptions {
  label?: string | null;
  generatedAt?: Date;
}

/**
 * Machine-readable form of the summary. Costs are USD floats or null when the
 * model's price is unknown; null never means zero.
 */
export function summaryToJson(summary: Summary, options: SummaryJsonOptions = {}): SummaryJson {
  return {
    estimate: "list-price estimate",
    generatedAt: (options.generatedAt ?? new Date()).toISOString(),
    label: options.label ?? null,
    prices:
      summary.prices === null
        ? null
        : {
            source: summary.prices.source,
            url: summary.prices.url,
            readDate: summary.prices.readDate,
            unit: summary.prices.unit,
          },
    models: summary.models.map(modelJson),
    totals: modelJson(summary.totals),
    pricedOnly: summary.pricedOnly,
    pendingTurns: summary.pendingTurns,
    backfilledTurns: summary.backfilledTurns,
  };
}

export function runSummaryJson(root: string): string {
  const rows = readRows(join(root, ".assay", "ledger.jsonl"));
  const label = readConfig(root)?.label ?? null;
  const json = summaryToJson(summarize(rows, loadPrices(root)), { label });
  return JSON.stringify(json, null, 2);
}
