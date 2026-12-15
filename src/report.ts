import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyze } from "./attribution.js";
import type { BreakInfo } from "./attribution.js";
import { hasChange, readRows, testsOf } from "./ledger.js";
import type { LedgerRow, TestStatus } from "./ledger.js";
import { formatUsd, loadPrices } from "./prices.js";
import type { PricesFile } from "./prices.js";
import { summarize } from "./summary.js";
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
  pending: "Pending",
  "not run (no change)": "No change",
};

const STATUS_CLASS: Record<TestStatus, string> = {
  pass: "pass",
  fail: "fail",
  timeout: "fail",
  error: "fail",
  pending: "pending",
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
  parts.push(
    `${plural(totals.changes, "change")} recorded across ${plural(totals.turns, "turn")}.`,
  );
  parts.push(
    `${totals.passedChanges} of ${totals.changes} passed the project's tests.`,
  );
  if (totals.breaks > 0) {
    const cost =
      totals.reworkCost === null ? "an unknown cost" : `${formatUsd(totals.reworkCost)}`;
    parts.push(
      `${plural(totals.breaks, "change")} broke the tests, and fixing them cost ${cost}.`,
    );
  }
  parts.push(
    totals.costPerPassingChange === null
      ? "Cost per passing change: unknown."
      : `Cost per passing change: ${formatUsd(totals.costPerPassingChange)}.`,
  );
  return parts.join(" ");
}

function badge(status: TestStatus): string {
  return `<span class="badge ${STATUS_CLASS[status]}">${esc(STATUS_LABEL[status])}</span>`;
}

function modelTable(summary: Summary): string {
  const head = [
    "Model",
    "Turns",
    "Changes",
    "Pass rate",
    "Breaks",
    "Rework cost",
    "Cost per passing change",
  ];
  const cell = (stats: ModelStats): string => {
    const rate = stats.passRate === null ? "n/a" : `${Math.round(stats.passRate * 100)}%`;
    const rework = stats.breaks === 0 ? "n/a" : formatUsd(stats.reworkCost);
    const perChange =
      stats.costPerPassingChange === null ? "n/a" : formatUsd(stats.costPerPassingChange);
    return `<tr>
      <th scope="row">${esc(stats.model)}</th>
      <td class="num">${stats.turns}</td>
      <td class="num">${stats.changes}</td>
      <td class="num">${rate}</td>
      <td class="num">${stats.breaks}</td>
      <td class="num">${rework}</td>
      <td class="num">${perChange}</td>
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
        `<td class="num">${summary.totals.costPerPassingChange === null ? "n/a" : formatUsd(summary.totals.costPerPassingChange)}</td>`,
      ].join("")}</tr>
    </tbody>
  </table>
</div>`;
}

function timeline(rows: LedgerRow[]): string {
  if (rows.length === 0) return `<p class="empty">No turns recorded yet.</p>`;
  const items = rows.map((row) => {
    const status = testsOf(row).status;
    const size = hasChange(row)
      ? `<span class="mono">+${row.linesAdded} −${row.linesRemoved}</span>`
      : `<span class="muted">no change</span>`;
    const files = hasChange(row) ? plural(row.files.length, "file") : "";
    return `<li class="turn">
      <span class="turn-no mono">#${row.turn}</span>
      <span class="turn-model">${esc(row.model)}</span>
      <span class="turn-size">${size}<span class="files">${files === "" ? "" : ` · ${files}`}</span></span>
      <span class="turn-status">${badge(status)}</span>
    </li>`;
  });
  return `<ol class="timeline">\n${items.join("\n")}\n</ol>`;
}

function failingLines(outputTail: string | null): string[] {
  if (outputTail === null) return [];
  const lines = outputTail.split("\n");
  const interesting = lines.filter((line) =>
    /not ok|✖|FAIL|AssertionError|Error:|expected|actual/i.test(line),
  );
  if (interesting.length > 0) return interesting.slice(-8);
  return lines.filter((line) => line.trim() !== "").slice(-6);
}

function flaggedTurns(rows: LedgerRow[], breaks: BreakInfo[]): string {
  if (breaks.length === 0) {
    return `<p class="empty">No turn broke the tests. Nothing to flag.</p>`;
  }
  const byTurn = new Map(rows.map((row) => [row.turn, row]));
  const cards = breaks.map((entry) => {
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
                `<li><span class="mono-path">${esc(file.path)}</span> <span class="mono muted">+${file.added} −${file.removed}</span></li>`,
            )
            .join("")}${row.files.length > 8 ? `<li class="muted">and ${row.files.length - 8} more</li>` : ""}</ul>`;
    const lines = failingLines(status.outputTail);
    const output =
      lines.length === 0
        ? ""
        : `<pre class="output">${esc(lines.join("\n"))}</pre>`;
    const rework =
      entry.reworkTurns.length === 0
        ? `<p class="muted">No fix recorded yet.</p>`
        : `<p>Rework in ${entry.reworkTurns.map((turn) => `#${turn}`).join(", ")}. Rework cost: ${
            entry.reworkCost === null ? "unknown" : formatUsd(entry.reworkCost)
          }.</p>`;
    return `<article class="card">
      <h3>Turn #${row.turn} broke the tests <span class="badge fail">${esc(STATUS_LABEL[status.status])}</span></h3>
      <p class="muted">${esc(row.model)} · <span class="mono">+${row.linesAdded} −${row.linesRemoved}</span> · ${plural(row.files.length, "file")}</p>
      ${fileList}
      ${output}
      ${rework}
    </article>`;
  });
  return cards.join("\n");
}

const STYLE = `
:root {
  color-scheme: light;
  --bg: #faf9f7;
  --surface: #ffffff;
  --line: #e7e5e4;
  --text: #18181b;
  --muted: #57534e;
  --accent: #3f6f5f;
  --pass-bg: #eef6f0;
  --pass-line: #b9d8c4;
  --pass-text: #1f5d3a;
  --fail-bg: #fbeeea;
  --fail-line: #e4b8ac;
  --fail-text: #8a3b2e;
  --warn-bg: #f7f1e3;
  --warn-line: #ddc9a3;
  --warn-text: #6b4f18;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-size: 16px;
  line-height: 1.5;
  padding: 24px 16px 48px;
}
.page { max-width: 980px; margin: 0 auto; display: grid; gap: 32px; }
h1 { font-size: 1.6rem; margin: 0 0 4px; font-weight: 600; }
h2 { font-size: 1.1rem; margin: 0 0 12px; font-weight: 600; }
h3 { font-size: 1rem; margin: 0 0 6px; font-weight: 600; }
p { margin: 0 0 8px; }
.sub, .muted { color: var(--muted); }
.mono, .num { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
.answer {
  background: var(--surface);
  border: 1px solid var(--line);
  border-left: 4px solid var(--accent);
  border-radius: 6px;
  padding: 16px 20px;
  font-size: 1.05rem;
}
.table-wrap { overflow-x: auto; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; }
table { border-collapse: collapse; width: 100%; min-width: 640px; }
th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--line); white-space: nowrap; }
thead th { font-size: 0.85rem; color: var(--muted); font-weight: 600; }
tbody th { font-weight: 500; }
td.num, th.num { text-align: right; }
tr.total th, tr.total td { font-weight: 600; border-top: 2px solid var(--line); }
tbody tr:last-child td, tbody tr:last-child th { border-bottom: 0; }
.timeline { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.turn {
  display: grid;
  grid-template-columns: 3.5rem minmax(0, 1fr) auto auto;
  gap: 12px;
  align-items: center;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 8px 12px;
}
.turn-no { color: var(--muted); }
.turn-model { overflow-wrap: anywhere; }
.turn-size { color: var(--muted); font-size: 0.9rem; }
.files { color: var(--muted); }
.badge {
  display: inline-block;
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid var(--line);
  font-size: 0.8rem;
  font-weight: 600;
  white-space: nowrap;
}
.badge.pass { background: var(--pass-bg); border-color: var(--pass-line); color: var(--pass-text); }
.badge.fail { background: var(--fail-bg); border-color: var(--fail-line); color: var(--fail-text); }
.badge.pending { background: var(--warn-bg); border-color: var(--warn-line); color: var(--warn-text); }
.badge.muted { background: transparent; color: var(--muted); }
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 14px 16px;
  margin-bottom: 12px;
}
.card h3 { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
ul.files { list-style: none; margin: 0 0 8px; padding: 0; font-size: 0.9rem; }
ul.files li { padding: 2px 0; overflow-wrap: anywhere; }
pre.output {
  background: #f5f4f1;
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 10px 12px;
  overflow-x: auto;
  font-size: 0.85rem;
  line-height: 1.4;
  margin: 8px 0;
}
.empty { color: var(--muted); background: var(--surface); border: 1px dashed var(--line); border-radius: 6px; padding: 16px; }
footer { border-top: 1px solid var(--line); padding-top: 16px; color: var(--muted); font-size: 0.85rem; display: grid; gap: 6px; }
a { color: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 767px) {
  body { padding: 16px 12px 40px; }
  .turn { grid-template-columns: 3rem minmax(0, 1fr) auto; }
  .turn-size { grid-column: 2 / -1; font-size: 0.85rem; }
  .page { gap: 24px; }
}
@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; animation: none !important; scroll-behavior: auto !important; }
}
`;

export function buildReport(rows: LedgerRow[], prices: PricesFile | null, generatedAt: Date): string {
  const ordered = [...rows].sort((a, b) => a.turn - b.turn);
  const summary = summarize(ordered, prices);
  const analysis = analyze(ordered, prices);
  const answer = answerSentence(summary);

  const priceNote =
    prices === null
      ? "No price file found, so every cost is unknown."
      : `Prices: ${esc(prices.source)}, read ${esc(prices.readDate)} from ${esc(prices.url)}.`;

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
    <p class="sub">Did the cheaper model's work hold up? Generated ${esc(generatedAt.toISOString())} from ${plural(ordered.length, "recorded turn")}.</p>
  </header>

  <section aria-labelledby="answer">
    <h2 id="answer">The answer</h2>
    <p class="answer">${esc(answer)}</p>
  </section>

  <section aria-labelledby="models">
    <h2 id="models">By model</h2>
    ${modelTable(summary)}
  </section>

  <section aria-labelledby="timeline">
    <h2 id="timeline">Timeline</h2>
    ${timeline(ordered)}
  </section>

  <section aria-labelledby="flagged">
    <h2 id="flagged">Flagged turns</h2>
    ${flaggedTurns(ordered, analysis.breaks)}
  </section>

  <footer>
    <p>Data: <span class="mono">.assay/ledger.jsonl</span>, written by the Stop hook after each Claude Code turn. Model names come from the transcript's <span class="mono">message.model</span> field. Tests were run by assay with the repo's configured test command.</p>
    <p>${priceNote} All costs are list-price estimates, not invoices. Unknown models or missing prices are reported as unknown, never zero.</p>
  </footer>
</div>
</body>
</html>
`;
}

export function writeReport(root: string, open: boolean): { path: string; html: string } {
  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  const rows = readRows(ledgerPath);
  const prices = loadPrices(root);
  const html = buildReport(rows, prices, new Date());
  const path = join(root, ".assay", "report.html");
  mkdirSync(join(root, ".assay"), { recursive: true });
  writeFileSync(path, html);
  if (open) {
    try {
      const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
      const args = process.platform === "win32" ? ["/c", "start", "", path] : [path];
      const child = spawn(command, args, { detached: true, stdio: "ignore" });
      child.on("error", () => {
        // No browser available; the path was printed by the caller.
      });
      child.unref();
    } catch {
      // No browser available; the path was printed by the caller.
    }
  }
  return { path, html };
}
