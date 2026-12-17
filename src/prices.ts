import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Tokens } from "./transcript.js";

export interface ModelPrice {
  input: number;
  cachedInput: number;
  output: number;
}

export interface PricesFile {
  source: string;
  url: string;
  readDate: string;
  unit: string;
  notes?: string[];
  models: Record<string, ModelPrice>;
}

function isPrice(value: unknown): value is ModelPrice {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj["input"] === "number" &&
    typeof obj["cachedInput"] === "number" &&
    typeof obj["output"] === "number"
  );
}

function parsePrices(raw: string): PricesFile | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  const modelsRaw = obj["models"];
  if (typeof modelsRaw !== "object" || modelsRaw === null) return null;
  const models: Record<string, ModelPrice> = {};
  for (const [id, price] of Object.entries(modelsRaw as Record<string, unknown>)) {
    if (isPrice(price)) models[id] = price;
  }
  return {
    source: typeof obj["source"] === "string" ? obj["source"] : "unknown source",
    url: typeof obj["url"] === "string" ? obj["url"] : "",
    readDate: typeof obj["readDate"] === "string" ? obj["readDate"] : "unknown",
    unit: typeof obj["unit"] === "string" ? obj["unit"] : "USD per 1M tokens",
    ...(Array.isArray(obj["notes"]) ? { notes: (obj["notes"] as unknown[]).map(String) } : {}),
    models,
  };
}

/**
 * The price table shipped with the assay package, found next to the running
 * module (dist/prices.js or src/prices.ts) rather than in the measured repo.
 */
export function packageDefaultPricesPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "prices.default.json");
}

/** Load the price table shipped with the assay package, ignoring repo copies. */
export function loadDefaultPrices(): PricesFile | null {
  const path = packageDefaultPricesPath();
  if (!existsSync(path)) return null;
  return parsePrices(readFileSync(path, "utf8"));
}

/**
 * Load .assay/prices.json from the measured repo first, then a repo-level
 * prices.default.json, then the table shipped with the assay package. Returns
 * null when none exists, so every cost becomes "unknown" rather than a
 * made-up number.
 */
export function loadPrices(root: string): PricesFile | null {
  const candidates = [
    join(root, ".assay", "prices.json"),
    join(root, "prices.default.json"),
    packageDefaultPricesPath(),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const parsed = parsePrices(readFileSync(path, "utf8"));
    if (parsed !== null) return parsed;
  }
  return null;
}

/**
 * Cost of one turn in USD, or null when the model or its price is unknown.
 * Never returns 0 as a stand-in for missing data.
 */
export function costOf(tokens: Tokens, model: string, prices: PricesFile | null): number | null {
  if (prices === null) return null;
  const price = prices.models[model];
  if (price === undefined) return null;
  const cost =
    (tokens.input * price.input +
      tokens.output * price.output +
      tokens.cacheRead * price.cachedInput +
      tokens.cacheWrite * price.input) /
    1_000_000;
  return Number.isFinite(cost) ? cost : null;
}

/**
 * The highest known DeepSeek rate in a price table. Used only as a
 * worst-case estimate to enforce --max-usd when a served model has no price
 * of its own.
 */
export function highestDeepSeekRate(
  prices: PricesFile | null,
): { model: string; price: ModelPrice } | null {
  if (prices === null) return null;
  let best: { model: string; price: ModelPrice } | null = null;
  for (const [model, price] of Object.entries(prices.models)) {
    if (!/^deepseek/i.test(model)) continue;
    if (
      best === null ||
      price.output > best.price.output ||
      (price.output === best.price.output && price.input > best.price.input)
    ) {
      best = { model, price };
    }
  }
  return best;
}

export function formatUsd(value: number | null): string {
  if (value === null) return "unknown";
  if (value === 0) return "$0.00";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}
