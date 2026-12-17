import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { analyze } from "./attribution.js";
import type { BreakInfo } from "./attribution.js";
import { hasChange, readRows, testsOf } from "./ledger.js";
import type { BehaviorDifference, LedgerRow, TestResult, TestStatus } from "./ledger.js";
import { readConfig } from "./config.js";
import { formatUsd, loadPrices } from "./prices.js";
import type { PricesFile } from "./prices.js";
import { pricedOnlyLine, summarize } from "./summary.js";
import type { ModelStats, Summary } from "./summary.js";

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

const STATUS_LABEL: Record<TestStatus, string> = {
  pass: "Pass",
  fail: "Fail",
  timeout: "Timeout",
  error: "Error",
  pending: "Tests running",
  "not run (no change)": "No change",
};

const TIMELINE_LABEL: Record<TestStatus, string> = {
  pass: "pass",
  fail: "fail",
  timeout: "timeout",
  error: "error",
  pending: "running",
  "not run (no change)": "no change",
};

const STATUS_CLASS: Record<TestStatus, string> = {
  pass: "pass",
  fail: "fail",
  timeout: "fail",
  error: "fail",
  pending: "muted",
  "not run (no change)": "muted",
};

function answerSentence(summary: Summary): string {
  const { totals } = summary;
  if (totals.turns === 0) {
    return "No turns recorded yet. Run assay init, then code as usual.";
  }
  if (totals.changes === 0) {
    return `${plural(totals.turns, "turn")} recorded, but none changed files, so there is nothing to test yet.`;
  }

  const parts: string[] = [];
  parts.push(`${plural(totals.changes, "change")} recorded across ${plural(totals.turns, "turn")}.`);
  const behaviorNote =
    totals.behaviorChecked > 0
      ? `; ${totals.silentChanges} of ${totals.behaviorChecked} checked changes behave differently`
      : "";
  parts.push(`${totals.passedChanges} of ${totals.changes} passed the project's tests${behaviorNote}.`);
  if (totals.breaks > 0) {
    const cost =
      totals.reworkCost === null ? "an unknown cost" : `${formatUsd(totals.reworkCost)}`;
    parts.push(`${plural(totals.breaks, "change")} broke the tests, and fixing them cost ${cost}.`);
  }
  parts.push(
    totals.costPerPassingChange === null
      ? "Cost per passing change: unknown."
      : `Cost per passing change: ${formatUsd(totals.costPerPassingChange)}.`,
  );
  return parts.join(" ");
}

/** "n/a" only when there is no passing change; a missing price is "unknown". */
function perChangeText(stats: ModelStats): string {
  if (stats.passedChanges === 0) return "n/a";
  if (stats.costPerPassingChange === null) return "unknown";
  return formatUsd(stats.costPerPassingChange);
}

function figure(value: string, label: string): string {
  return `<div class="figure"><span class="fig-num">${esc(value)}</span><span class="fig-label">${esc(label)}</span></div>`;
}

function verdictStamp(summary: Summary): string {
  const hasBehavior = summary.totals.behaviorChecked > 0;
  const figures =
    summary.totals.turns === 0
      ? ""
      : `<div class="figures${hasBehavior ? " five" : ""}">
      ${figure(String(summary.totals.changes), "changes")}
      ${figure(
        summary.totals.passRate === null ? "n/a" : `${Math.round(summary.totals.passRate * 100)}%`,
        "pass rate after change",
      )}
      ${figure(String(summary.totals.breaks), "breaks")}
      ${figure(perChangeText(summary.totals), "cost per passing change")}
      ${hasBehavior ? figure(String(summary.totals.silentChanges), "silent changes") : ""}
    </div>`;
  const pricedOnly =
    summary.pricedOnly === null
      ? ""
      : `<p class="priced-only">${esc(pricedOnlyLine(summary.pricedOnly))}</p>`;
  return `<section class="stamp" aria-labelledby="answer">
    <h2 id="answer" class="sr-only">The answer</h2>
    <p class="stamp-text">${esc(answerSentence(summary))}</p>
    ${figures}
    ${pricedOnly}
  </section>`;
}

function modelTable(summary: Summary): string {
  const head = [
    "Model",
    "Turns",
    "Changes",
    "Pass rate",
    "Breaks",
    "Rework cost",
    "Checked · differs · silent",
    "Cost per passing change",
  ];
  const cell = (stats: ModelStats): string => {
    const rate = stats.passRate === null ? "n/a" : `${Math.round(stats.passRate * 100)}%`;
    const rework = stats.breaks === 0 ? "n/a" : formatUsd(stats.reworkCost);
    return `<tr>
      <th scope="row">${esc(stats.model)}</th>
      <td class="num">${stats.turns}</td>
      <td class="num">${stats.changes}</td>
      <td class="num">${rate}</td>
      <td class="num">${stats.breaks}</td>
      <td class="num">${rework}</td>
      <td class="num mono">${stats.behaviorChecked} · ${stats.behaviorDiffers} · ${stats.silentChanges}</td>
      <td class="num">${perChangeText(stats)}</td>
    </tr>`;
  };
  return `<div class="table-wrap">
  <table>
    <thead><tr>${head.map((label) => `<th scope="col">${esc(label)}</th>`).join("")}</tr></thead>
    <tbody>
      ${summary.models.map(cell).join("\n      ")}
      <tr class="total">${[
        `<th scope="row">${esc(summary.totals.model)}</th>`,
        `<td class="num">${summary.totals.turns}</td>`,
        `<td class="num">${summary.totals.changes}</td>`,
        `<td class="num">${summary.totals.passRate === null ? "n/a" : `${Math.round(summary.totals.passRate * 100)}%`}</td>`,
        `<td class="num">${summary.totals.breaks}</td>`,
        `<td class="num">${summary.totals.breaks === 0 ? "n/a" : formatUsd(summary.totals.reworkCost)}</td>`,
        `<td class="num mono">${summary.totals.behaviorChecked} · ${summary.totals.behaviorDiffers} · ${summary.totals.silentChanges}</td>`,
        `<td class="num">${perChangeText(summary.totals)}</td>`,
      ].join("")}</tr>
    </tbody>
  </table>
</div>`;
}

function costBars(summary: Summary): string {
  if (summary.models.length === 0) return "";
  const known = summary.models
    .map((stats) => stats.costPerPassingChange)
    .filter((value): value is number => value !== null);
  const max = known.length === 0 ? 0 : Math.max(...known);

  const rows = summary.models.map((stats) => {
    const label = `<span class="bar-label">${esc(stats.model)}</span>`;
    if (stats.costPerPassingChange === null) {
      return `<div class="bar-row">${label}<span class="bar-track"><span class="bar-unknown">unknown</span></span></div>`;
    }
    const width = max === 0 ? 0 : Math.max(2, Math.round((stats.costPerPassingChange / max) * 200));
    const value = formatUsd(stats.costPerPassingChange);
    return `<div class="bar-row">${label}<span class="bar-track"><svg class="bar" width="300" height="22" viewBox="0 0 300 22" role="img" aria-label="${esc(stats.model)}: ${esc(value)} per passing change"><rect x="0" y="7" width="${width}" height="8" fill="#4b5563"></rect><text x="${width + 6}" y="16" font-size="12" fill="#18181b" font-family="ui-monospace, SFMono-Regular, Consolas, monospace">${esc(value)}</text></svg></span></div>`;
  });

  return `<div class="bars" aria-label="Cost per passing change by model">
    ${rows.join("\n    ")}
  </div>`;
}

/** Short, stable codes for the timeline legend: G = glm-5p3-flash, D = deepseek... */
export function modelCodes(rows: LedgerRow[]): Map<string, string> {
  const codes = new Map<string, string>();
  const used = new Set<string>();
  for (const row of rows) {
    if (codes.has(row.model)) continue;
    const first = row.model.trim().toUpperCase().charAt(0);
    const base = /[A-Z]/.test(first) ? first : "X";
    let code = base;
    let suffix = 2;
    while (used.has(code)) {
      code = `${base}${suffix}`;
      suffix += 1;
    }
    used.add(code);
    codes.set(row.model, code);
  }
  return codes;
}

function timeline(rows: LedgerRow[]): string {
  if (rows.length === 0) return `<p class="empty">No turns recorded yet.</p>`;
  const maxLines = Math.max(1, ...rows.map((row) => row.linesAdded + row.linesRemoved));
  const codes = modelCodes(rows);

  const legendModels = [...codes.entries()];
  const legend = `<p class="tl-legend">${legendModels
    .map(([model, code]) => `<span class="code">${esc(code)}</span> ${esc(model)}`)
    .join(" · ")}</p>`;

  const slots = rows.map((row) => {
    const status = testsOf(row).status;
    const lines = row.linesAdded + row.linesRemoved;
    const height = hasChange(row)
      ? Math.round(6 + (Math.log(1 + lines) / Math.log(1 + maxLines)) * 82)
      : 4;
    const behaviorStatus = row.behavior?.status;
    const behaviorTag =
      behaviorStatus === "differs"
        ? `<span class="tag checked-differs">checked · differs</span>`
        : behaviorStatus === "same-so-far"
          ? `<span class="tag checked-same">checked · same</span>`
          : "";
    const behaviorTitle =
      behaviorStatus === "differs"
        ? " · checked · differs"
        : behaviorStatus === "same-so-far"
          ? " · checked · same"
          : "";
    const title = `Turn ${row.turn} · ${row.model} · ${STATUS_LABEL[status]} · +${row.linesAdded} −${row.linesRemoved}${row.backfilled === true ? " · backfilled" : ""}${behaviorTitle}`;
    const backfilled = row.backfilled === true ? " backfilled" : "";
    return `<div class="tl-slot" role="listitem" data-turn="${row.turn}">
        <div class="tl-bar-area"><div class="tl-bar ${STATUS_CLASS[status]}${backfilled}" style="height:${height}px" title="${esc(title)}"></div></div>
        <span class="tl-label">${esc(TIMELINE_LABEL[status])}</span>
        ${behaviorTag}
        <span class="tl-turn">#${row.turn}</span>
        <span class="tl-code">${esc(codes.get(row.model) ?? "?")}</span>
      </div>`;
  });

  return `<div class="timeline-wrap">
    ${legend}
    <div class="timeline" style="--turns: ${rows.length}" role="list" aria-label="Turn timeline: ${plural(rows.length, "turn")}, bar height by lines changed">
      ${slots.join("\n      ")}
    </div>
  </div>`;
}

function backfilledNote(rows: LedgerRow[]): string {
  const turns = rows.filter((row) => row.backfilled === true).map((row) => `#${row.turn}`);
  if (turns.length === 0) return "";
  return `<p class="backfill-note"><span class="tag backfilled">backfilled</span> Turns ${turns.join(", ")}: test results were added later with <span class="mono">assay test-turn</span>.</p>`;
}

function failingLines(tests: TestResult): string[] {
  const stored = tests.failingTests;
  if (Array.isArray(stored) && stored.length > 0) return stored;
  if (tests.outputTail === null) return [];
  const lines = tests.outputTail.split("\n").filter((line) => line.trim() !== "");
  const interesting = lines.filter((line) =>
    /not ok|✖|FAIL|AssertionError|Error:|expected|actual/i.test(line),
  );
  return interesting.length > 0 ? interesting : lines.slice(-12);
}

function rangeText(turns: number[]): string {
  if (turns.length === 0) return "";
  const sorted = [...turns].sort((a, b) => a - b);
  const contiguous = sorted.every((turn, index) => index === 0 || turn === sorted[index - 1]! + 1);
  if (contiguous && sorted.length > 1) return `${sorted[0]}-${sorted.at(-1)}`;
  return sorted.join(", ");
}

function breakChain(entry: BreakInfo, row: LedgerRow): string {
  const failed = testsOf(row).failed;
  const broke = failed === null ? "broke the tests" : `broke ${plural(failed, "test")}`;
  const first = `Turn ${row.turn} (${row.model}) ${broke}.`;
  const fix =
    entry.reworkTurns.length === 0
      ? "No rework turn yet."
      : `${entry.reworkTurns.length === 1 ? "Turn" : "Turns"} ${rangeText(entry.reworkTurns)} fixed it.`;
  const cost = entry.reworkCost === null ? "unknown" : formatUsd(entry.reworkCost);
  return `${first} ${fix} Rework cost ${cost} (list-price estimate).`;
}

function isSilentChange(row: LedgerRow): boolean {
  return row.behavior?.status === "differs" && testsOf(row).status === "pass";
}

function behaviorDiffCount(row: LedgerRow): number {
  const behavior = row.behavior;
  if (behavior === undefined) return 0;
  const fromFunctions = behavior.functions.reduce((sum, fn) => sum + fn.differences, 0);
  return fromFunctions > 0 ? fromFunctions : behavior.differences.length;
}

function fullValue(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
}

function shortValue(value: unknown, max = 140): string {
  const text = fullValue(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** First stored example per function, then fill up to `limit` from the rest. */
function exampleDifferences(row: LedgerRow, limit = 3): BehaviorDifference[] {
  const stored = row.behavior?.differences ?? [];
  const chosen: BehaviorDifference[] = [];
  const seen = new Set<string>();
  for (const difference of stored) {
    if (chosen.length >= limit) break;
    if (seen.has(difference.name)) continue;
    seen.add(difference.name);
    chosen.push(difference);
  }
  for (const difference of stored) {
    if (chosen.length >= limit) break;
    if (!chosen.includes(difference)) chosen.push(difference);
  }
  return chosen;
}

function silentChangeCard(row: LedgerRow): string {
  const tests = testsOf(row);
  const passed = tests.passed;
  const failed = tests.failed;
  const testsText =
    passed !== null && failed !== null
      ? `passed ${passed}/${passed + failed} tests`
      : "passed the tests";
  const total = behaviorDiffCount(row);
  const inputs = row.behavior?.inputsTried ?? 0;
  const examples = exampleDifferences(row);
  const list =
    examples.length === 0
      ? ""
      : `<ul class="diff-examples">${examples
          .map((difference) => {
            const beforeFull = fullValue(difference.before);
            const afterFull = fullValue(difference.after);
            return `<li class="diff-example">
        <p class="diff-head"><span class="mono">${esc(difference.file)} ${esc(difference.name)}(${esc(JSON.stringify(difference.args))})</span></p>
        <div class="diff-cols">
          <div class="diff-col"><span class="diff-label">before</span><div class="mono diff-value" title="${esc(beforeFull)}">${esc(shortValue(difference.before))}</div></div>
          <div class="diff-col"><span class="diff-label">after</span><div class="mono diff-value" title="${esc(afterFull)}">${esc(shortValue(difference.after))}</div></div>
        </div>
      </li>`;
          })
          .join("")}</ul>`;
  const stored = row.behavior?.differences.length ?? 0;
  const note =
    total > examples.length
      ? `<p class="muted">Showing ${examples.length} of ${total} differences${stored < total ? ` (the ledger stores at most ${stored})` : ""}.</p>`
      : "";
  return `<article class="card silent">
      <p class="chain">Turn ${row.turn} (${esc(row.model)}) ${esc(testsText)}, but behavior differs on ${total} of ${inputs} inputs${examples.length > 0 ? ":" : "."}</p>
      ${list}
      ${note}
    </article>`;
}

function flaggedTurns(rows: LedgerRow[], breaks: BreakInfo[]): string {
  const silent = rows.filter(isSilentChange).sort((a, b) => a.turn - b.turn);
  if (breaks.length === 0 && silent.length === 0) {
    return `<p class="empty">No turn broke the tests. Nothing to flag.</p>`;
  }
  const byTurn = new Map(rows.map((row) => [row.turn, row]));
  const breakCards = breaks.map((entry) => {
    const row = byTurn.get(entry.turn);
    if (row === undefined) return "";
    const status = testsOf(row);
    const fileList =
      row.files.length === 0
        ? `<p class="muted">No files changed.</p>`
        : `<ul class="files">${row.files
            .slice(0, 8)
            .map(
              (file) =>
                `<li><span class="mono">${esc(file.path)}</span> <span class="mono muted">+${file.added} −${file.removed}</span></li>`,
            )
            .join("")}${row.files.length > 8 ? `<li class="muted">and ${row.files.length - 8} more</li>` : ""}</ul>`;

    const lines = failingLines(status);
    const shown = lines.slice(0, 12);
    const rest = lines.slice(12);
    const output =
      lines.length === 0
        ? ""
        : `<h4>Failing test lines${
            row.failingTestsBackfilled === true
              ? ` <span class="tag backfilled">backfilled</span>`
              : ""
          }</h4>
      <pre class="output">${esc(shown.join("\n"))}</pre>${
        rest.length > 0
          ? `<details><summary>show all ${lines.length} lines</summary><pre class="output">${esc(rest.join("\n"))}</pre></details>`
          : ""
      }`;

    return `<article class="card">
      <p class="chain">${esc(breakChain(entry, row))}</p>
      <p class="muted"><span class="mono">+${row.linesAdded} −${row.linesRemoved}</span> · ${plural(row.files.length, "file")}</p>
      ${fileList}
      ${output}
    </article>`;
  });
  const silentCards = silent.map(silentChangeCard);
  return [...breakCards, ...silentCards].join("\n");
}

const STYLE = `
:root {
  color-scheme: light;
  --bg: #f3f4f5;
  --surface: #ffffff;
  --line: #d9dde1;
  --muted: #4b5563;
  --text: #18181b;
  --gold: #8a6a1f;
  --pass-bg: #e8f2ee;
  --pass-text: #1f5f4f;
  --fail-bg: #f8ebe7;
  --fail-text: #8f3a2a;
  --dash: #9aa3ad;
}
* { box-sizing: border-box; }
html { background: var(--bg); }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, "Segoe UI", system-ui, sans-serif;
  font-size: 16px;
  line-height: 1.5;
  padding: 24px 16px 48px;
}
.page {
  max-width: 980px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 32px;
}
.page > * { min-width: 0; }
h1 { font-size: 28px; font-weight: 600; margin: 0 0 2px; }
h2 { font-size: 18px; font-weight: 600; margin: 0 0 12px; }
h4 { font-size: 13px; font-weight: 600; margin: 10px 0 4px; color: var(--muted); }
p { margin: 0 0 8px; }
.sub, .muted { color: var(--muted); }
.report-label { margin: 0 0 2px; }
.mono, .num { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-variant-numeric: tabular-nums; }
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
.stamp {
  background: var(--surface);
  border: 2px solid var(--gold);
  border-radius: 2px;
  padding: 18px 20px;
  display: grid;
  gap: 16px;
}
.stamp-text { font-size: 18px; line-height: 1.45; margin: 0; }
.figures {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
.figures.five { grid-template-columns: repeat(5, minmax(0, 1fr)); }
.figure { display: grid; gap: 2px; min-width: 0; }
.fig-num {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 26px;
  font-weight: 600;
}
.fig-label { font-size: 13px; color: var(--muted); }
.priced-only { font-size: 14px; color: var(--muted); margin: 0; }
.table-wrap { overflow-x: auto; background: var(--surface); border: 1px solid var(--line); border-radius: 2px; }
table { border-collapse: collapse; width: 100%; min-width: 640px; font-size: 14px; }
th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--line); white-space: nowrap; }
thead th { font-size: 12px; color: var(--muted); font-weight: 600; }
tbody th { font-weight: 500; }
td.num, th.num { text-align: right; }
tr.total th, tr.total td { font-weight: 600; border-top: 1px solid var(--line); }
tbody tr:last-child td, tbody tr:last-child th { border-bottom: 0; }
.bars { display: grid; gap: 10px; margin-top: 14px; }
.bar-row {
  display: grid;
  grid-template-columns: minmax(0, 260px) minmax(0, 1fr);
  gap: 16px;
  align-items: center;
}
.bar-label { font-size: 14px; color: var(--text); overflow-wrap: anywhere; }
.bar-track { display: flex; align-items: center; min-width: 0; }
.bar { width: 300px; height: 22px; flex: none; }
.bar-unknown {
  font-size: 12px;
  color: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}
.timeline-wrap {
  overflow-x: auto;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 2px;
  padding: 12px;
}
.tl-legend { font-size: 13px; color: var(--muted); margin: 0 0 12px; }
.tl-legend .code {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  color: var(--text);
  font-weight: 600;
}
.timeline {
  display: grid;
  grid-template-columns: repeat(var(--turns), minmax(44px, 1fr));
  gap: 8px;
  align-items: end;
}
.tl-slot { display: grid; justify-items: center; gap: 2px; min-width: 0; }
.tl-bar-area { height: 96px; display: flex; align-items: flex-end; justify-content: center; width: 100%; }
.tl-bar { width: 24px; max-width: 100%; }
.tl-bar.pass { background: #1f5f4f; }
.tl-bar.fail { background: #8f3a2a; }
.tl-bar.muted { background: #d9dde1; }
.tl-bar.backfilled { border: 1px dashed #9aa3ad; }
.tl-label, .tl-turn, .tl-code { font-size: 12px; line-height: 1.3; }
.tl-label { color: var(--muted); }
.tl-turn { color: var(--text); }
.tl-code {
  color: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}
.tag {
  display: inline-block;
  font-size: 12px;
  padding: 0 6px;
  border-radius: 2px;
  white-space: nowrap;
}
.tag.backfilled { color: var(--muted); border: 1px dashed var(--dash); }
.tag.checked-same { color: var(--pass-text); background: var(--pass-bg); }
.tag.checked-differs { color: var(--fail-text); background: var(--fail-bg); }
ul.diff-examples { list-style: none; margin: 10px 0 8px; padding: 0; display: grid; gap: 10px; }
.diff-example { border-top: 1px solid var(--line); padding-top: 8px; }
.diff-head { margin: 0 0 4px; font-size: 14px; overflow-wrap: anywhere; }
.diff-cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  border: 1px solid var(--line);
  border-radius: 2px;
}
.diff-col { padding: 8px 10px; min-width: 0; }
.diff-col + .diff-col { border-left: 1px solid var(--line); }
.diff-label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 2px; }
.diff-value { font-size: 13px; line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; }
.live-status { font-size: 13px; }
.tl-slot.is-new { outline: 2px solid var(--gold); outline-offset: 2px; }
.backfill-note { color: var(--muted); font-size: 13px; margin-top: 10px; }
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 2px;
  padding: 14px 16px;
  margin-bottom: 12px;
}
.chain { font-weight: 500; }
ul.files { list-style: none; margin: 0 0 8px; padding: 0; font-size: 14px; }
ul.files li { padding: 2px 0; overflow-wrap: anywhere; }
pre.output {
  background: #f3f4f5;
  border: 1px solid var(--line);
  border-radius: 2px;
  padding: 10px 12px;
  overflow-x: auto;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 13px;
  line-height: 1.4;
  margin: 4px 0 8px;
}
details summary { color: var(--gold); cursor: pointer; font-size: 13px; }
.empty { color: var(--muted); background: var(--surface); border: 1px dashed var(--line); border-radius: 2px; padding: 16px; }
footer { border-top: 1px solid var(--line); padding-top: 16px; color: var(--muted); font-size: 13px; display: grid; gap: 6px; }
a { color: var(--gold); }
:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
@media (max-width: 767px) {
  body { padding: 16px 12px 40px; }
  .page { gap: 24px; }
  .figures, .figures.five { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .bar-row { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; animation: none !important; scroll-behavior: auto !important; }
}
`;

const LIVE_SCRIPT = `
(function () {
  var last = null;
  var maxTurn = 0;
  var wasDisconnected = false;
  function newest() {
    var best = null;
    var bestTurn = -1;
    document.querySelectorAll('.tl-slot[data-turn]').forEach(function (slot) {
      var turn = Number(slot.getAttribute('data-turn'));
      if (turn > bestTurn) { bestTurn = turn; best = slot; }
    });
    return { slot: best, turn: bestTurn };
  }
  function markNewest() {
    document.querySelectorAll('.tl-slot.is-new').forEach(function (el) { el.classList.remove('is-new'); });
    var n = newest();
    if (n.slot) {
      var slot = n.slot;
      slot.classList.add('is-new');
      setTimeout(function () { slot.classList.remove('is-new'); }, 4000);
    }
    maxTurn = n.turn;
  }
  function setStatus(text) {
    var el = document.getElementById('live-status');
    if (el) el.textContent = text;
  }
  function timeText() {
    var d = new Date();
    function p(n) { return String(n).padStart(2, '0'); }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  async function check() {
    try {
      var res = await fetch('/version', { cache: 'no-store' });
      if (!res.ok) throw new Error('bad status');
      var version = await res.json();
      var key = version.size + ':' + version.mtimeMs;
      var changed = last !== null && key !== last;
      if (last === null) {
        last = key;
        setStatus('Live: updated ' + timeText());
        wasDisconnected = false;
        markNewest();
        return;
      }
      if (changed) {
        last = key;
        var pageRes = await fetch(location.pathname + location.search, { cache: 'no-store' });
        if (!pageRes.ok) throw new Error('bad page');
        var html = await pageRes.text();
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var freshPage = doc.querySelector('.page');
        var currentPage = document.querySelector('.page');
        if (freshPage && currentPage) {
          var y = window.scrollY;
          var wraps = Array.from(document.querySelectorAll('.table-wrap, .timeline-wrap'));
          var lefts = wraps.map(function (w) { return w.scrollLeft; });
          currentPage.innerHTML = freshPage.innerHTML;
          wraps.forEach(function (w, i) { if (lefts[i]) w.scrollLeft = lefts[i]; });
          window.scrollTo(0, y);
          var n = newest();
          if (n.turn > maxTurn) markNewest();
        }
        setStatus('Live: updated ' + timeText());
      } else if (wasDisconnected) {
        setStatus('Live: updated ' + timeText());
      }
      wasDisconnected = false;
    } catch (error) {
      wasDisconnected = true;
      setStatus('Live: disconnected');
    }
  }
  setInterval(check, 2000);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check);
  else check();
})();`;

export function buildReport(
  rows: LedgerRow[],
  prices: PricesFile | null,
  generatedAt: Date,
  repoName = "repository",
  label: string | null = null,
  live = false,
): string {
  const ordered = [...rows].sort((a, b) => a.turn - b.turn);
  const summary = summarize(ordered, prices);
  const analysis = analyze(ordered, prices);
  const date = generatedAt.toISOString().slice(0, 10);

  const priceNote =
    prices === null
      ? "No price file found, so every cost is unknown."
      : `Prices: ${esc(prices.source)}, read ${esc(prices.readDate)} from ${esc(prices.url)}.`;
  const backfilled =
    summary.backfilledTurns.length === 0
      ? "No backfilled rows."
      : `Backfilled rows: ${summary.backfilledTurns.map((turn) => `#${turn}`).join(", ")} (test results added later with assay test-turn).`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Assay report</title>
<style>${STYLE}</style>
</head>
<body>
<div class="page">
  <header>
    <h1>Assay report</h1>
    ${label === null ? "" : `<p class="sub report-label">${esc(label)}</p>`}
    <p class="sub">${esc(repoName)} · ${esc(date)} · ${plural(ordered.length, "turn")}</p>
    ${live ? `<p class="sub live-status" id="live-status">Live: updated ${esc(generatedAt.toTimeString().slice(0, 8))}</p>` : ""}
  </header>

  ${verdictStamp(summary)}

  <section aria-labelledby="models">
    <h2 id="models">By model</h2>
    ${modelTable(summary)}
    ${costBars(summary)}
  </section>

  <section aria-labelledby="timeline">
    <h2 id="timeline">Timeline</h2>
    ${timeline(ordered)}
    ${backfilledNote(ordered)}
  </section>

  <section aria-labelledby="flagged">
    <h2 id="flagged">Flagged turns</h2>
    ${flaggedTurns(ordered, analysis.breaks)}
  </section>

  <footer>
    <p>Data: <span class="mono">.assay/ledger.jsonl</span>, written by the Stop hook after each Claude Code turn. Model names come from the transcript's <span class="mono">message.model</span> field.</p>
    <p>All costs are list-price estimates. ${priceNote}</p>
    <p>${esc(backfilled)}</p>
  </footer>
</div>
${live ? `<script>${LIVE_SCRIPT}</script>` : ""}
</body>
</html>
`;
}

export function writeReport(root: string, open: boolean): { path: string; html: string } {
  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  const rows = readRows(ledgerPath);
  const prices = loadPrices(root);
  const label = readConfig(root)?.label ?? null;
  const html = buildReport(rows, prices, new Date(), basename(root), label);
  const path = join(root, ".assay", "report.html");
  mkdirSync(join(root, ".assay"), { recursive: true });
  writeFileSync(path, html);
  if (open) {
    try {
      const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
      const args = process.platform === "win32" ? ["/c", "start", "", path] : [path];
      const child = spawn(command, args, { detached: true, stdio: "ignore" });
      child.on("error", () => {
        // No browser available; the caller prints the path.
      });
      child.unref();
    } catch {
      // No browser available; the caller prints the path.
    }
  }
  return { path, html };
}
