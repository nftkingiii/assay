import { costOf } from "./prices.js";
import type { PricesFile } from "./prices.js";
import { hasChange, isGreen, isRed, testsOf } from "./ledger.js";
import type { LedgerRow, TestStatus } from "./ledger.js";

export interface BreakInfo {
  /** The turn whose change broke the tests. */
  turn: number;
  /** Turns after the break up to and including the turn that made tests green. */
  reworkTurns: number[];
  /** Sum of those turns' costs; null if any cost is unknown. */
  reworkCost: number | null;
}

export interface TurnInfo {
  turn: number;
  model: string;
  cost: number | null;
  status: TestStatus;
  changed: boolean;
  /** This turn's change turned tests from green to red. */
  broke: boolean;
  /** This turn's change turned tests from red back to green. */
  fixed: boolean;
  /** Set on the turn that broke: the rework it caused. */
  rework: BreakInfo | null;
}

export interface Analysis {
  turns: TurnInfo[];
  /** Breaks in turn order, including their rework. */
  breaks: BreakInfo[];
}

interface OpenBreak {
  turn: number;
  reworkTurns: number[];
  costs: Array<number | null>;
}

function sumOrUnknown(values: Array<number | null>): number | null {
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return total;
}

/**
 * Work out which turns broke the tests, which fixed them, and what the rework
 * cost. A break is a change turn that goes from a green test run to a red one;
 * it stays open until a change turn makes the tests green again.
 */
export function analyze(rows: LedgerRow[], prices: PricesFile | null): Analysis {
  const ordered = [...rows].sort((a, b) => a.turn - b.turn);
  const turns: TurnInfo[] = [];
  const breaks: BreakInfo[] = [];
  let lastChangeStatus: TestStatus | null = null;
  let open: OpenBreak | null = null;

  for (const row of ordered) {
    const status = testsOf(row).status;
    const changed = hasChange(row);
    const cost = costOf(row.tokens, row.model, prices);
    const info: TurnInfo = {
      turn: row.turn,
      model: row.model,
      cost,
      status,
      changed,
      broke: false,
      fixed: false,
      rework: null,
    };

    // Any turn after an open break, until the tests go green again, is rework.
    if (open !== null && row.turn > open.turn) {
      open.reworkTurns.push(row.turn);
      open.costs.push(cost);
    }

    if (changed) {
      if (isRed(row)) {
        if (lastChangeStatus === "pass" || lastChangeStatus === null) {
          if (open !== null) {
            // A break that never went green before breaking again: close it here.
            const closed: BreakInfo = {
              turn: open.turn,
              reworkTurns: open.reworkTurns,
              reworkCost: sumOrUnknown(open.costs),
            };
            breaks.push(closed);
            const breaker = turns.find((turn) => turn.turn === open!.turn);
            if (breaker !== undefined) breaker.rework = closed;
          }
          open = { turn: row.turn, reworkTurns: [], costs: [] };
          info.broke = true;
        }
        lastChangeStatus = status;
      } else if (isGreen(row)) {
        if (open !== null) {
          info.fixed = true;
          const current = open;
          const closed: BreakInfo = {
            turn: current.turn,
            reworkTurns: current.reworkTurns,
            reworkCost: sumOrUnknown(current.costs),
          };
          breaks.push(closed);
          const breaker = turns.find((turn) => turn.turn === current.turn);
          if (breaker !== undefined) breaker.rework = closed;
          open = null;
        }
        lastChangeStatus = status;
      }
    }

    turns.push(info);
  }

  // A break still open at the end of the ledger has rework but no fix yet.
  if (open !== null) {
    const closed: BreakInfo = {
      turn: open.turn,
      reworkTurns: open.reworkTurns,
      reworkCost: sumOrUnknown(open.costs),
    };
    breaks.push(closed);
    const breaker = turns.find((turn) => turn.turn === open!.turn);
    if (breaker !== undefined) breaker.rework = closed;
  }

  return { turns, breaks };
}
