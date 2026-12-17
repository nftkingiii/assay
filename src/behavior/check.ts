/**
 * `assay check <turn>`: run the old and new versions of each changed exported
 * function side by side on inputs written by an Ultra-fast model, round after
 * round, until the time budget or the cost cap is reached.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { EMPTY_TREE } from "../git.js";
import { readRows, updateRow } from "../ledger.js";
import type { BehaviorDifference, BehaviorField, LedgerRow } from "../ledger.js";
import { costOf, formatUsd, highestDeepSeekRate, loadDefaultPrices } from "../prices.js";
import { buildGeneratePrompt, requestGeneratedInputs } from "./generate.js";
import type { GenerateResponse, PromptDifference } from "./generate.js";
import { DifferentialSession } from "./harness.js";
import { isRunnable, scanTargets } from "./targets.js";
import type { ChangedFunction } from "./targets.js";
import { materializeTrees } from "./trees.js";

const DEFAULT_BUDGET_SEC = 90;
const DEFAULT_MODEL = "auto";
const DEFAULT_MAX_USD = 1;
const MAX_LEDGER_DIFFERENCES = 10;
const MAX_TEST_FILE_DIFFERENCES = 50;

export interface BehaviorCheckOptions {
  turn: number;
  apiKey: string;
  budgetSec?: number;
  model?: string;
  maxUsd?: number;
  fetchImpl?: typeof fetch;
  callTimeoutMs?: number;
  /** Override the clock for tests. */
  now?: () => number;
}

export interface BehaviorCheckResult {
  turn: number;
  behavior: BehaviorField;
  requestedModel: string;
  servedModels: string[];
  /** response.model for each round, in order. */
  roundModels: string[];
  /** Wall time of the generation request for each round, in order. */
  roundTimings: Array<{ model: string; wallMs: number }>;
  testFile: string | null;
  stoppedBy: "budget" | "cost" | "skipped" | "error";
  skippedFunctions: Array<{ file: string; name: string; reason: string }>;
  functionDetails: Array<{
    file: string;
    name: string;
    rounds: number;
    inputsTried: number;
    differences: number;
    nondeterministic: number;
  }>;
  invalidInputs: number;
  /** Estimated cost of unpriced rounds, using the highest known DeepSeek rate. */
  estimatedCostUsd: number;
  /** Actual cost plus the estimate above, used to enforce --max-usd. */
  capSpendUsd: number;
  /** Model whose rate was used for the cap estimate, if any. */
  capEstimateModel: string | null;
}

function gitText(root: string, args: string[]): string {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 50 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return "";
  }
}

function beforeTreeForTurn(root: string, rows: LedgerRow[], row: LedgerRow): string {
  const previous = [...rows]
    .filter((candidate) => candidate.turn < row.turn && candidate.checkpoint !== null)
    .sort((a, b) => b.turn - a.turn)[0];
  if (previous?.checkpoint?.tree !== undefined) return previous.checkpoint.tree;
  const baseline = gitText(root, ["rev-parse", "refs/assay/0^{tree}"]).trim();
  if (baseline !== "") return baseline;
  return EMPTY_TREE;
}

function diffForFile(root: string, beforeTree: string, afterTree: string, file: string): string {
  return gitText(root, ["diff", "-U3", beforeTree, afterTree, "--", file]);
}

function canonicalHelper(): string {
  return `function canonical(value, seen = new Set()) {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  const type = typeof value;
  if (type === "number") {
    if (Number.isNaN(value)) return "NaN";
    if (Object.is(value, -0)) return "-0";
    if (value === Infinity) return "Infinity";
    if (value === -Infinity) return "-Infinity";
    return String(value);
  }
  if (type === "string") return JSON.stringify(value);
  if (type === "boolean") return value ? "true" : "false";
  if (type === "bigint") return \`BigInt(\${String(value)})\`;
  if (type === "symbol") return \`Symbol(\${value.description ?? ""})\`;
  if (type === "function") return \`[Function \${value.name || "(anonymous)"}]\`;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  try {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? "Date(Invalid Date)" : \`Date(\${JSON.stringify(value.toISOString())})\`;
    if (value instanceof RegExp) return \`RegExp(\${JSON.stringify(value.source)},\${JSON.stringify(value.flags)})\`;
    if (value instanceof Error) return \`Error(\${JSON.stringify(errorClass(value))})\`;
    if (value instanceof Map) return \`Map(\${[...value].map(([k, v]) => canonical(k, seen) + "=>" + canonical(v, seen)).join(",")})\`;
    if (value instanceof Set) return \`Set(\${[...value].map((v) => canonical(v, seen)).join(",")})\`;
    if (value instanceof ArrayBuffer) return \`ArrayBuffer(\${value.byteLength})\`;
    if (ArrayBuffer.isView(value)) {
      if (value instanceof DataView) return \`DataView([\${Array.from({ length: value.byteLength }, (_, i) => value.getUint8(i)).join(",")}])\`;
      return \`\${value.constructor?.name ?? "TypedArray"}([\${Array.from(value).join(",")}])\`;
    }
    if (Array.isArray(value)) {
      const parts = [];
      for (let i = 0; i < value.length; i++) parts.push(i in value ? canonical(value[i], seen) : "[Empty]");
      return \`[\${parts.join(",")}]\`;
    }
    const proto = Object.getPrototypeOf(value);
    const ctor = proto && typeof proto.constructor?.name === "string" ? proto.constructor.name : "Object";
    const plain = proto === Object.prototype || proto === null;
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const parts = keys.map((key) => JSON.stringify(key) + ":" + canonical(value[key], seen));
    return plain ? \`{\${parts.join(",")}}\` : \`\${ctor}({\${parts.join(",")}})\`;
  } finally {
    seen.delete(value);
  }
}

function errorClass(error) {
  if (error instanceof Error) {
    if (error.name && error.name !== "Error") return error.name;
    return error.constructor?.name || "Error";
  }
  if (error === null) return "null";
  return typeof error;
}

function revive(value) {
  if (Array.isArray(value)) return value.map(revive);
  if (value === null || typeof value !== "object") return value;
  if (typeof value.$date === "string") return new Date(value.$date);
  if (typeof value.$bigint === "string" || typeof value.$bigint === "number") return BigInt(value.$bigint);
  if (value.$undefined === true) return undefined;
  if (value.$nan === true) return NaN;
  if (value.$inf === 1) return Infinity;
  if (value.$inf === -1) return -Infinity;
  if (Array.isArray(value.$map)) return new Map(value.$map.map(([k, v]) => [revive(k), revive(v)]));
  if (Array.isArray(value.$set)) return new Set(value.$set.map(revive));
  const out = {};
  for (const key of Object.keys(value)) out[key] = revive(value[key]);
  return out;
}

const TIMEOUT = Symbol("timeout");

function sanitize(text) {
  return text.split(process.cwd()).join("<root>").split(process.argv[1] ?? "").join("<root>");
}

async function outcome(fn, args) {
  let timer;
  try {
    const value = await Promise.race([
      Promise.resolve().then(() => fn(...args)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(TIMEOUT), 2000);
      }),
    ]);
    return sanitize(canonical(value));
  } catch (error) {
    if (error === TIMEOUT) return "{timeout}";
    return \`{threw:\${JSON.stringify(errorClass(error))}}\`;
  } finally {
    clearTimeout(timer);
  }
}`;
}

export function buildRegressionTests(
  root: string,
  turn: number,
  differences: BehaviorDifference[],
): string {
  const checksDir = join(root, ".assay", "checks");
  const files = [...new Set(differences.map((d) => d.file))];
  const imports = files.map((file, index) => {
    let rel = relative(checksDir, join(root, file)).split(sep).join("/");
    if (!rel.startsWith(".")) rel = `./${rel}`;
    return `import * as target${index} from ${JSON.stringify(rel)};`;
  });
  const shown = differences.slice(0, MAX_TEST_FILE_DIFFERENCES);
  const tests = shown.map((difference, index) => {
    const targetIndex = files.indexOf(difference.file);
    const title = `turn ${turn} ${difference.file} ${difference.name} keeps the old result for input ${index + 1}`;
    return [
      `test(${JSON.stringify(title)}, async () => {`,
      `  const fn = (target${targetIndex} as Record<string, unknown>)[${JSON.stringify(difference.name)}] as (...args: unknown[]) => unknown;`,
      `  assert.equal(await outcome(fn, revive(${JSON.stringify(difference.args)})), ${JSON.stringify(difference.before)});`,
      `});`,
    ].join("\n");
  });
  const extra =
    differences.length > shown.length
      ? `\n// ${differences.length - shown.length} more differences were found but not listed here (cap ${MAX_TEST_FILE_DIFFERENCES}).\n`
      : "";
  return [
    `// Generated by assay check for turn ${turn}. This pins the behavior before the change; delete it if the change was intended.`,
    `import { test } from "node:test";`,
    `import assert from "node:assert/strict";`,
    ...imports,
    "",
    canonicalHelper(),
    "",
    ...tests,
    extra,
  ].join("\n");
}

interface TargetState {
  fn: ChangedFunction;
  session: DifferentialSession;
  tried: unknown[][];
  triedKeys: Set<string>;
  promptDifferences: PromptDifference[];
  inputsTried: number;
  differences: number;
  nondeterministic: number;
  rounds: number;
}

export async function runBehaviorCheck(
  root: string,
  options: BehaviorCheckOptions,
): Promise<BehaviorCheckResult> {
  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  const rows = readRows(ledgerPath);
  const row = rows.find((candidate) => candidate.turn === options.turn);
  if (row === undefined) throw new Error(`No turn ${options.turn} in the ledger.`);

  const budgetSec = options.budgetSec ?? DEFAULT_BUDGET_SEC;
  const requestedModel = options.model ?? DEFAULT_MODEL;
  const maxUsd = options.maxUsd ?? DEFAULT_MAX_USD;
  const now = options.now ?? (() => Date.now());
  const at = new Date().toISOString();

  const baseResult = (
    behavior: BehaviorField,
    extra: Partial<BehaviorCheckResult> = {},
  ): BehaviorCheckResult => ({
    turn: options.turn,
    behavior,
    requestedModel,
    servedModels: [],
    roundModels: [],
    roundTimings: [],
    testFile: null,
    stoppedBy: "skipped",
    skippedFunctions: [],
    functionDetails: [],
    invalidInputs: 0,
    estimatedCostUsd: 0,
    capSpendUsd: 0,
    capEstimateModel: null,
    ...extra,
  });

  const skippedBehavior = (reason: string): BehaviorCheckResult => {
    const behavior: BehaviorField = {
      status: "skipped",
      reason,
      budgetSec,
      model: requestedModel,
      rounds: 0,
      inputsTried: 0,
      functions: [],
      differences: [],
      tokens: { input: 0, output: 0 },
      costUsd: 0,
      at,
    };
    updateRow(ledgerPath, options.turn, { behavior });
    return baseResult(behavior, { stoppedBy: "skipped" });
  };

  const errorBehavior = (reason: string): BehaviorCheckResult => {
    const behavior: BehaviorField = {
      status: "error",
      reason,
      budgetSec,
      model: requestedModel,
      rounds: 0,
      inputsTried: 0,
      functions: [],
      differences: [],
      tokens: { input: 0, output: 0 },
      costUsd: 0,
      at,
    };
    updateRow(ledgerPath, options.turn, { behavior });
    return baseResult(behavior, { stoppedBy: "error" });
  };

  const afterTree = row.checkpoint?.tree;
  if (afterTree === undefined) return skippedBehavior("no checkpoint for this turn");
  const beforeTree = beforeTreeForTurn(root, rows, row);

  const scan = scanTargets(root, beforeTree, afterTree);
  const skippedFunctions = scan.functions
    .filter((fn) => !isRunnable(fn))
    .map((fn) => ({ file: fn.file, name: fn.name, reason: fn.skippedReason ?? "skipped" }));
  const runnable = scan.functions.filter(isRunnable);
  if (runnable.length === 0) {
    const reason =
      skippedFunctions.length === 0
        ? "no exported functions changed"
        : `no changed exported function exists on both sides (${skippedFunctions
            .map((fn) => `${fn.name}: ${fn.reason}`)
            .join("; ")})`;
    const result = skippedBehavior(reason);
    result.skippedFunctions = skippedFunctions;
    return result;
  }

  let trees: ReturnType<typeof materializeTrees>;
  try {
    trees = materializeTrees(root, beforeTree, afterTree);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const result = errorBehavior(`could not materialize turn trees: ${reason}`);
    result.skippedFunctions = skippedFunctions;
    return result;
  }

  const states: TargetState[] = runnable.map((fn) => ({
    fn,
    session: new DifferentialSession({
      before: { cwd: trees.beforeDir, modulePath: fn.file, exportName: fn.name },
      after: { cwd: trees.afterDir, modulePath: fn.file, exportName: fn.name },
      ...(options.callTimeoutMs !== undefined ? { callTimeoutMs: options.callTimeoutMs } : {}),
    }),
    tried: [],
    triedKeys: new Set<string>(),
    promptDifferences: [],
    inputsTried: 0,
    differences: 0,
    nondeterministic: 0,
    rounds: 0,
  }));

  try {
    const starts = await Promise.all(states.map((state) => state.session.start()));
    const failed = starts.find((start) => !start.ok);
    if (failed !== undefined) {
      const result = errorBehavior(failed.error ?? "module failed to load");
      result.skippedFunctions = skippedFunctions;
      return result;
    }

    const prices = loadDefaultPrices();
    const fallbackRate = highestDeepSeekRate(prices);
    const allDifferences: BehaviorDifference[] = [];
    const servedModels: string[] = [];
    const roundModels: string[] = [];
    const roundTimings: Array<{ model: string; wallMs: number }> = [];
    let rounds = 0;
    let inputsTried = 0;
    let invalidInputs = 0;
    let errorReason: string | null = null;
    let stoppedBy: "budget" | "cost" | "error" = "budget";
    const tokens = { input: 0, output: 0 };
    let cost = 0;
    let estimatedCost = 0;
    let costUnknown = false;

    // The budget clock starts once the trees and modules are ready, so the
    // model loop gets the full budget.
    const deadline = now() + budgetSec * 1000;
    let targetIndex = 0;

    for (;;) {
      if (now() >= deadline) {
        stoppedBy = "budget";
        break;
      }
      // The cap counts real list-price costs plus, for unpriced models, an
      // estimate at the highest known DeepSeek rate (labeled as an estimate).
      if (cost + estimatedCost >= maxUsd) {
        stoppedBy = "cost";
        break;
      }
      const state = states[targetIndex % states.length]!;
      targetIndex++;

      const prompt = buildGeneratePrompt({
        file: state.fn.file,
        name: state.fn.name,
        beforeSource: state.fn.beforeSource ?? "",
        afterSource: state.fn.afterSource ?? "",
        diff: diffForFile(root, beforeTree, afterTree, state.fn.file),
        tried: state.tried,
        differences: state.promptDifferences,
      });

      let generated: GenerateResponse;
      const roundStarted = now();
      try {
        generated = await requestGeneratedInputs(prompt, {
          apiKey: options.apiKey,
          model: requestedModel,
          ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
          timeoutMs: Math.max(1, deadline - now()),
        });
      } catch (error) {
        const isAbort =
          error instanceof Error &&
          (error.name === "TimeoutError" || error.name === "AbortError");
        if (isAbort && now() >= deadline) {
          // The budget ran out while a request was in flight: that is a
          // normal stop, not an API error.
          stoppedBy = "budget";
          break;
        }
        errorReason = error instanceof Error ? error.message : String(error);
        stoppedBy = "error";
        break;
      }

      rounds++;
      state.rounds++;
      invalidInputs += generated.invalid;
      tokens.input += generated.tokens.input;
      tokens.output += generated.tokens.output;
      roundModels.push(generated.model);
      roundTimings.push({ model: generated.model, wallMs: now() - roundStarted });
      if (!servedModels.includes(generated.model)) servedModels.push(generated.model);

      const cached = Math.min(generated.cachedInput, generated.tokens.input);
      const roundCost = costOf(
        {
          input: Math.max(0, generated.tokens.input - cached),
          output: generated.tokens.output,
          cacheRead: cached,
          cacheWrite: 0,
        },
        generated.model,
        prices,
      );
      if (roundCost === null) {
        costUnknown = true;
        if (fallbackRate !== null) {
          const estimated = costOf(
            {
              input: Math.max(0, generated.tokens.input - cached),
              output: generated.tokens.output,
              cacheRead: cached,
              cacheWrite: 0,
            },
            fallbackRate.model,
            prices,
          );
          if (estimated !== null) estimatedCost += estimated;
        }
      } else {
        cost += roundCost;
      }

      const fresh: unknown[][] = [];
      for (const args of generated.inputs) {
        const key = JSON.stringify(args);
        if (state.triedKeys.has(key)) continue;
        state.triedKeys.add(key);
        state.tried.push(args);
        fresh.push(args);
      }
      if (fresh.length === 0) continue;

      if (now() >= deadline) {
        stoppedBy = "budget";
        break;
      }
      const batchTimeoutMs = Math.max(1, deadline - now());
      const results = await state.session.run(fresh, batchTimeoutMs);
      for (const result of results) {
        inputsTried++;
        state.inputsTried++;
        if (result.classification === "differs") {
          const difference: BehaviorDifference = {
            file: state.fn.file,
            name: state.fn.name,
            args: result.args,
            before: result.before.canonical,
            after: result.after.canonical,
          };
          allDifferences.push(difference);
          state.differences++;
          state.promptDifferences.push({
            args: result.args,
            before: result.before.canonical,
            after: result.after.canonical,
          });
        } else if (result.classification === "nondeterministic") {
          state.nondeterministic++;
        } else if (result.classification === "error") {
          const detail =
            result.before.status === "error"
              ? result.before.error
              : result.after.status === "error"
                ? result.after.error
                : result.afterRepeat.error;
          errorReason = `call error: ${detail ?? "unknown"}`;
          break;
        }
      }
      if (errorReason !== null) {
        stoppedBy = "error";
        break;
      }
    }

    const functionDetails = states.map((state) => ({
      file: state.fn.file,
      name: state.fn.name,
      rounds: state.rounds,
      inputsTried: state.inputsTried,
      differences: state.differences,
      nondeterministic: state.nondeterministic,
    }));

    // A run that tried no inputs is not evidence that behavior matched.
    if (errorReason === null && inputsTried === 0) {
      errorReason = "no valid inputs generated";
    }
    const status: BehaviorField["status"] =
      errorReason !== null ? "error" : allDifferences.length > 0 ? "differs" : "same-so-far";
    const behavior: BehaviorField = {
      status,
      ...(errorReason !== null ? { reason: errorReason } : {}),
      budgetSec,
      model: servedModels[0] ?? requestedModel,
      rounds,
      inputsTried,
      functions: states.map((state) => ({
        file: state.fn.file,
        name: state.fn.name,
        inputsTried: state.inputsTried,
        differences: state.differences,
      })),
      differences: allDifferences.slice(0, MAX_LEDGER_DIFFERENCES),
      tokens,
      costUsd: costUnknown ? "unknown" : cost,
      at: new Date().toISOString(),
    };

    let testFile: string | null = null;
    if (allDifferences.length > 0) {
      const checksDir = join(root, ".assay", "checks");
      mkdirSync(checksDir, { recursive: true });
      const filePath = join(checksDir, `turn-${options.turn}.test.ts`);
      writeFileSync(filePath, buildRegressionTests(root, options.turn, allDifferences));
      testFile = relative(root, filePath).split(sep).join("/");
    }

    updateRow(ledgerPath, options.turn, { behavior });
    return baseResult(behavior, {
      servedModels,
      roundModels,
      roundTimings,
      testFile,
      stoppedBy,
      skippedFunctions,
      functionDetails,
      invalidInputs,
      estimatedCostUsd: estimatedCost,
      capSpendUsd: cost + estimatedCost,
      capEstimateModel: estimatedCost > 0 ? (fallbackRate?.model ?? null) : null,
    });
  } finally {
    for (const state of states) state.session.close();
    trees.cleanup();
  }
}

export function formatBehaviorCheck(result: BehaviorCheckResult): string {
  const b = result.behavior;
  const lines: string[] = [];
  lines.push(
    `Behavior check for turn ${result.turn} (budget ${b.budgetSec}s, requested model ${result.requestedModel})`,
  );
  if (b.status === "skipped") {
    lines.push(`Skipped: ${b.reason ?? "no exported functions changed"}`);
    return lines.join("\n");
  }
  if (b.status === "error") {
    lines.push(`Error: ${b.reason ?? "unknown error"}`);
  }
  for (const fn of result.functionDetails) {
    const extra =
      fn.nondeterministic > 0 ? `, ${fn.nondeterministic} nondeterministic ignored` : "";
    lines.push(
      `  ${fn.file} ${fn.name}: ${fn.rounds} rounds, ${fn.inputsTried} inputs tried, ${fn.differences} differences${extra}`,
    );
  }
  for (const fn of result.skippedFunctions) {
    lines.push(`  skipped: ${fn.file} ${fn.name} (${fn.reason})`);
  }
  const totalDifferences = result.functionDetails.reduce((sum, fn) => sum + fn.differences, 0);
  if (b.status === "differs") {
    lines.push(`Behavior differs on ${totalDifferences} of ${b.inputsTried} inputs.`);
    if (totalDifferences > b.differences.length) {
      lines.push(`(first ${MAX_LEDGER_DIFFERENCES} differences recorded in the ledger)`);
    }
  } else if (b.status === "same-so-far") {
    lines.push(`No difference found in ${b.inputsTried} inputs.`);
  }
  if (b.differences.length > 0) {
    lines.push("Differences:");
    for (const difference of b.differences) {
      lines.push(
        `  ${difference.file} ${difference.name}(${JSON.stringify(difference.args)}): before ${String(difference.before)} -> after ${String(difference.after)}`,
      );
    }
    if (totalDifferences > b.differences.length) {
      lines.push(
        `  (${totalDifferences - b.differences.length} more differences not shown; ledger caps at ${MAX_LEDGER_DIFFERENCES})`,
      );
    }
  }
  lines.push(`Model: ${b.model}${result.servedModels.length > 1 ? ` (also served: ${result.servedModels.slice(1).join(", ")})` : ""}`);
  lines.push(`Rounds: ${b.rounds}`);
  lines.push(`Inputs tried: ${b.inputsTried}`);
  if (result.invalidInputs > 0) lines.push(`Invalid JSON items dropped: ${result.invalidInputs}`);
  lines.push(`Tokens: ${b.tokens.input} input, ${b.tokens.output} output`);
  lines.push(`Cost: ${formatUsd(b.costUsd === "unknown" ? null : b.costUsd)} (list-price estimate)`);
  if (result.estimatedCostUsd > 0) {
    lines.push(
      `Cost cap estimate: ${formatUsd(result.estimatedCostUsd)} at the highest known DeepSeek rate (${result.capEstimateModel ?? "unknown"}); labeled as an estimate, used only to enforce --max-usd`,
    );
  }
  lines.push(`Status: ${b.status}`);
  if (result.testFile !== null) {
    lines.push(`Regression tests written to ${result.testFile}`);
  }
  return lines.join("\n");
}
