import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { gitRoot } from "./git.js";
import { readRows, testsOf, updateRow } from "./ledger.js";
import type { LedgerRow } from "./ledger.js";

export const FIREWORKS_CHAT_URL = "https://api.fireworks.ai/inference/v1/chat/completions";
export const EXPLAIN_MODEL = "auto";
const MAX_DIFF_CHARS = 8000;
const MAX_OUTPUT_CHARS = 3000;

export interface ExplainAnswer {
  text: string;
  model: string;
}

function truncate(value: string, max: number): { text: string; truncated: boolean } {
  if (value.length <= max) return { text: value, truncated: false };
  return { text: value.slice(0, max), truncated: true };
}

export function buildExplainPrompt(row: LedgerRow, patch: string): string {
  const tests = testsOf(row);
  const output = truncate(tests.outputTail ?? "(no test output recorded)", MAX_OUTPUT_CHARS);
  const diff = truncate(patch, MAX_DIFF_CHARS);
  const notes: string[] = [];
  if (output.truncated) notes.push(`test output truncated to the last ${MAX_OUTPUT_CHARS} characters`);
  if (diff.truncated) notes.push(`diff truncated to the first ${MAX_DIFF_CHARS} characters`);

  return [
    `A coding turn (turn ${row.turn}, model ${row.model}) changed files and its tests did not pass.`,
    `Test result: ${tests.status}${tests.passed !== null ? `, ${tests.passed} passed` : ""}${tests.failed !== null ? `, ${tests.failed} failed` : ""}.`,
    notes.length > 0 ? `Note: ${notes.join("; ")}.` : "",
    "",
    "Last lines of the test output:",
    "```",
    output.text,
    "```",
    "",
    "Diff of the turn:",
    "```diff",
    diff.text,
    "```",
    "",
    "Answer in exactly three lines, each under 25 words:",
    "1. What broke.",
    "2. Why it broke.",
    "3. The smallest fix.",
  ].join("\n");
}

interface ChatResponse {
  model?: unknown;
  choices?: Array<{ message?: { content?: unknown } }>;
}

/**
 * Ask the Fireworks OpenAI-compatible endpoint for an explanation. The key is
 * passed in by the caller and never logged.
 */
export async function requestExplanation(
  prompt: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ExplainAnswer> {
  const response = await fetchImpl(FIREWORKS_CHAT_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: EXPLAIN_MODEL,
      messages: [
        {
          role: "system",
          content:
            "You explain test failures to a developer. Be concrete and brief. Never invent test names or code that is not in the input.",
        },
        { role: "user", content: prompt },
      ],
      max_tokens: 400,
      temperature: 0.2,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Fireworks API returned ${response.status}: ${body.slice(0, 300)}`);
  }
  const data = (await response.json()) as ChatResponse;
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim() === "") {
    throw new Error("Fireworks API returned no explanation text");
  }
  return {
    text: content.trim(),
    model: typeof data.model === "string" && data.model !== "" ? data.model : "unknown",
  };
}

function patchForTurn(root: string, rows: LedgerRow[], row: LedgerRow): string {
  const previous = [...rows]
    .filter((candidate) => candidate.turn < row.turn && candidate.checkpoint !== null)
    .sort((a, b) => b.turn - a.turn)[0];
  const from = previous?.checkpoint?.commit ?? null;
  const to = row.checkpoint?.commit ?? null;
  if (to === null) return "(no checkpoint for this turn)";
  const args = ["diff-tree", "-r", "-p", "--no-commit-id", from ?? "4b825dc642cb6eb9a060e54bf8d69288fbee4904", to];
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  } catch {
    return "(could not read the diff for this turn)";
  }
}

export interface ExplainRunResult {
  answer: ExplainAnswer;
  prompt: string;
}

export async function explainTurn(
  root: string,
  turn: number,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ExplainRunResult> {
  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  const rows = readRows(ledgerPath);
  const row = rows.find((candidate) => candidate.turn === turn);
  if (row === undefined) throw new Error(`No turn ${turn} in the ledger.`);

  const prompt = buildExplainPrompt(row, patchForTurn(root, rows, row));
  const answer = await requestExplanation(prompt, apiKey, fetchImpl);
  updateRow(ledgerPath, turn, {
    explain: { text: answer.text, model: answer.model, at: new Date().toISOString() },
  });
  return { answer, prompt };
}

export function resolveRoot(): string {
  return gitRoot(process.cwd()) ?? process.cwd();
}
