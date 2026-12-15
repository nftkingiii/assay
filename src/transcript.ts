export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface AssistantEntry {
  uuid: string;
  timestamp: string;
  model: string | null;
  tokens: Tokens;
}

export interface TurnSummary {
  entries: AssistantEntry[];
  model: string;
  tokens: Tokens;
  lastUuid: string;
  lastTimestamp: string;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Parse raw JSONL transcript lines into assistant entries.
 * Non-assistant lines, blank lines and unparseable lines are skipped.
 */
export function parseTranscriptLines(lines: string[]): AssistantEntry[] {
  const entries: AssistantEntry[] = [];
  for (const line of lines) {
    if (line.trim() === "") continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof record !== "object" || record === null) continue;
    const obj = record as Record<string, unknown>;
    if (obj["type"] !== "assistant") continue;
    const message = (obj["message"] ?? {}) as Record<string, unknown>;
    const usage = (message["usage"] ?? {}) as Record<string, unknown>;
    const model = message["model"];
    entries.push({
      uuid: typeof obj["uuid"] === "string" ? obj["uuid"] : "",
      timestamp: typeof obj["timestamp"] === "string" ? obj["timestamp"] : "",
      model: typeof model === "string" && model !== "" ? model : null,
      tokens: {
        input: num(usage["input_tokens"]),
        output: num(usage["output_tokens"]),
        cacheRead: num(usage["cache_read_input_tokens"]),
        cacheWrite: num(usage["cache_creation_input_tokens"]),
      },
    });
  }
  return entries;
}

/**
 * Return the assistant entries that came after the entry with `lastUuid`.
 * When `lastUuid` is empty the whole transcript is new (first recorded turn).
 * When `lastUuid` is set but not present (for example after compaction) no
 * entries are returned rather than risking a double count.
 */
export function turnAfter(entries: AssistantEntry[], lastUuid: string | null): AssistantEntry[] {
  if (lastUuid === null || lastUuid === "") return entries;
  const index = entries.findIndex((entry) => entry.uuid === lastUuid);
  if (index === -1) return [];
  return entries.slice(index + 1);
}

/**
 * Summarise one turn: sum token usage across its assistant entries and take
 * the model of the last entry (the one that finished the turn). A missing
 * model is reported as "unknown", never guessed.
 */
export function summarizeTurn(entries: AssistantEntry[]): TurnSummary {
  const tokens: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const entry of entries) {
    tokens.input += entry.tokens.input;
    tokens.output += entry.tokens.output;
    tokens.cacheRead += entry.tokens.cacheRead;
    tokens.cacheWrite += entry.tokens.cacheWrite;
  }
  const last = entries.at(-1);
  const lastModel = entries.findLast((entry) => entry.model !== null)?.model ?? null;
  return {
    entries,
    model: last?.model ?? lastModel ?? "unknown",
    tokens,
    lastUuid: last?.uuid ?? "",
    lastTimestamp: last?.timestamp ?? "",
  };
}
