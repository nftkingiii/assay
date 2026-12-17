/**
 * Ask an Ultra-fast model for fresh argument arrays aimed at a changed
 * function, and parse its reply strictly.
 */
import { FIREWORKS_CHAT_URL } from "../explain.js";
import { TAG_HELP } from "./tags.js";

const MAX_SOURCE_CHARS = 6000;
const MAX_DIFF_CHARS = 4000;
const MAX_TRIED_CHARS = 3000;
const MAX_DIFFERENCES_CHARS = 2000;
const MAX_TRIED_ITEMS = 40;
const MAX_INPUTS_PER_ROUND = 20;

export interface PromptDifference {
  args: unknown;
  before: unknown;
  after: unknown;
}

export interface GeneratePromptOptions {
  file: string;
  name: string;
  beforeSource: string;
  afterSource: string;
  diff: string;
  tried: unknown[][];
  differences: PromptDifference[];
}

function truncate(value: string, max: number): { text: string; truncated: boolean } {
  if (value.length <= max) return { text: value, truncated: false };
  return { text: value.slice(0, max), truncated: true };
}

function compactJson(value: unknown, max: number): string {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text === undefined) text = String(value);
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

/** Pull the parameter list out of a function or arrow-function source. */
export function extractParameters(source: string): string {
  const decl = /(?:function\*?\s+[A-Za-z0-9_$]+|(?:const|let|var)\s+[A-Za-z0-9_$]+)[^=(]*\(/.exec(source);
  const open = decl === null ? source.indexOf("(") : decl.index + decl[0].length - 1;
  if (open !== -1) {
    let depth = 0;
    for (let i = open; i < source.length; i++) {
      const c = source[i];
      if (c === "(") depth++;
      else if (c === ")") {
        depth--;
        if (depth === 0) {
          const inner = source.slice(open + 1, i).replace(/\s+/g, " ").trim();
          return inner.length > 500 ? `${inner.slice(0, 500)}...` : inner;
        }
      }
    }
  }
  const single = /=\s*(?:async\s+)?([A-Za-z0-9_$]+)\s*=>/.exec(source);
  if (single !== null && single[1] !== undefined) return single[1];
  return "(unknown)";
}

export function buildGeneratePrompt(options: GeneratePromptOptions): string {
  const before = truncate(options.beforeSource, MAX_SOURCE_CHARS);
  const after = truncate(options.afterSource, MAX_SOURCE_CHARS);
  const diff = truncate(options.diff, MAX_DIFF_CHARS);
  const params = extractParameters(options.afterSource);

  const triedSlice = options.tried.slice(-MAX_TRIED_ITEMS);
  const triedLines: string[] = [];
  let triedChars = 0;
  for (const args of triedSlice) {
    const line = compactJson(args, 200);
    if (triedChars + line.length > MAX_TRIED_CHARS) break;
    triedLines.push(line);
    triedChars += line.length + 1;
  }
  const triedNote =
    options.tried.length > triedLines.length
      ? `(${options.tried.length - triedLines.length} earlier inputs not shown)`
      : "";

  const diffLines: string[] = [];
  let diffChars = 0;
  for (const d of options.differences.slice(-10)) {
    const line = `args=${compactJson(d.args, 160)} before=${compactJson(d.before, 160)} after=${compactJson(d.after, 160)}`;
    if (diffChars + line.length > MAX_DIFFERENCES_CHARS) break;
    diffLines.push(line);
    diffChars += line.length + 1;
  }

  return [
    `You are testing whether a code change kept a function's behavior the same.`,
    `Function: ${options.name} in ${options.file}`,
    `TypeScript parameters: (${params})`,
    "JSON cannot represent every TypeScript value. Match the parameter types above; when an argument needs one of these, write it as a tagged JSON value (the harness revives tags before calling, including inside arrays and objects):",
    `Tags: ${TAG_HELP}.`,
    'For example, a Date parameter needs {"$date":"2025-01-31T00:00:00.000Z"}, never a bare string.',
    "",
    "BEFORE source:",
    "```ts",
    before.text,
    "```",
    before.truncated ? `(before source truncated to ${MAX_SOURCE_CHARS} characters)` : "",
    "",
    "AFTER source:",
    "```ts",
    after.text,
    "```",
    after.truncated ? `(after source truncated to ${MAX_SOURCE_CHARS} characters)` : "",
    "",
    "Diff of the turn for this file:",
    "```diff",
    diff.text,
    "```",
    diff.truncated ? `(diff truncated to ${MAX_DIFF_CHARS} characters)` : "",
    "",
    `Inputs already tried (${options.tried.length}): ${triedLines.length > 0 ? triedLines.join(" | ") : "(none)"} ${triedNote}`.trim(),
    "",
    `Differences found so far (${options.differences.length}):`,
    diffLines.length > 0 ? diffLines.join("\n") : "(none)",
    "",
    `Write up to ${MAX_INPUTS_PER_ROUND} new inputs to call ${options.name} with, aimed at the changed lines and edge cases (boundaries, zero, negative, empty strings, missing fields, duplicates, leap years, month ends, unicode, null where allowed).`,
    "Each input is an array of arguments in call order. Values must be valid JSON.",
    "Do not repeat an input already tried.",
    "Reply with only a JSON array of argument arrays, for example [[1,\"a\"],[0,\"\"]].",
    "No prose and no code fence.",
  ]
    .filter((line, index, all) => !(line === "" && all[index - 1] === ""))
    .join("\n");
}

export interface ParsedInputs {
  inputs: unknown[][];
  invalid: number;
}

/** Strict parse: only a JSON array of argument arrays is accepted; the rest is counted. */
export function parseGeneratedInputs(text: string): ParsedInputs {
  const trimmed = text.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { inputs: [], invalid: 1 };
  }
  if (!Array.isArray(parsed)) return { inputs: [], invalid: 1 };
  const valid: unknown[][] = [];
  let invalid = 0;
  for (const item of parsed) {
    if (Array.isArray(item)) valid.push(item as unknown[]);
    else invalid++;
  }
  if (valid.length > MAX_INPUTS_PER_ROUND) {
    invalid += valid.length - MAX_INPUTS_PER_ROUND;
    valid.length = MAX_INPUTS_PER_ROUND;
  }
  return { inputs: valid, invalid };
}

interface ChatResponse {
  model?: unknown;
  choices?: Array<{ message?: { content?: unknown } }>;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown };
  };
}

export interface GenerateRequestOptions {
  apiKey: string;
  model: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxTokens?: number;
}

export interface GenerateResponse {
  inputs: unknown[][];
  invalid: number;
  /** response.model when the API returns one, else the requested id. */
  model: string;
  tokens: { input: number; output: number };
  cachedInput: number;
  raw: string;
}

export async function requestGeneratedInputs(
  prompt: string,
  options: GenerateRequestOptions,
): Promise<GenerateResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const init: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.apiKey}`,
    },
    body: JSON.stringify({
      model: options.model,
      messages: [
        {
          role: "system",
          content:
            "You generate concrete test inputs for a changed function. Reply with only a JSON array of argument arrays. Never include prose or code fences.",
        },
        { role: "user", content: prompt },
      ],
      // Reasoning models routed by `auto` can spend tokens thinking before
      // the JSON array, so leave room for both.
      max_tokens: options.maxTokens ?? 4000,
      temperature: 0.7,
    }),
  };
  if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
    init.signal = AbortSignal.timeout(Math.max(1, Math.ceil(options.timeoutMs)));
  }
  const response = await fetchImpl(FIREWORKS_CHAT_URL, init);
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Fireworks API returned ${response.status}: ${body.slice(0, 300)}`);
  }
  const data = (await response.json()) as ChatResponse;
  const content = data.choices?.[0]?.message?.content;
  const inputTokens = typeof data.usage?.prompt_tokens === "number" ? data.usage.prompt_tokens : 0;
  const outputTokens =
    typeof data.usage?.completion_tokens === "number" ? data.usage.completion_tokens : 0;
  const cachedRaw = data.usage?.prompt_tokens_details?.cached_tokens;
  const cachedInput = typeof cachedRaw === "number" && cachedRaw > 0 ? cachedRaw : 0;
  const model = typeof data.model === "string" && data.model !== "" ? data.model : options.model;
  // A reasoning model can hit max_tokens before writing any answer; count
  // that reply as one invalid item and let the next round try again.
  if (typeof content !== "string" || content.trim() === "") {
    return {
      inputs: [],
      invalid: 1,
      model,
      tokens: { input: inputTokens, output: outputTokens },
      cachedInput,
      raw: "",
    };
  }
  const parsed = parseGeneratedInputs(content);
  return {
    inputs: parsed.inputs,
    invalid: parsed.invalid,
    model,
    tokens: { input: inputTokens, output: outputTokens },
    cachedInput,
    raw: content,
  };
}
