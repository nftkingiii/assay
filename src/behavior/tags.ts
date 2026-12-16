/**
 * Tagged JSON values let generated inputs carry TypeScript values that JSON
 * cannot represent. The harness revives them before calling the function.
 */
export const TAG_HELP = [
  '{"$date":"2025-01-31T00:00:00.000Z"} -> Date',
  '{"$bigint":"123"} -> BigInt',
  '{"$undefined":true} -> undefined',
  '{"$nan":true} -> NaN',
  '{"$inf":1} or {"$inf":-1} -> Infinity / -Infinity',
  '{"$map":[[key,value],...]} -> Map',
  '{"$set":[value,...]} -> Set',
].join("; ");

export function reviveTagged(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveTagged);
  if (value === null || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  if (typeof obj["$date"] === "string") return new Date(obj["$date"]);
  if (typeof obj["$bigint"] === "string" || typeof obj["$bigint"] === "number") {
    return BigInt(obj["$bigint"]);
  }
  if (obj["$undefined"] === true) return undefined;
  if (obj["$nan"] === true) return NaN;
  if (obj["$inf"] === 1) return Infinity;
  if (obj["$inf"] === -1) return -Infinity;
  if (Array.isArray(obj["$map"])) {
    const map = new Map<unknown, unknown>();
    for (const entry of obj["$map"] as unknown[]) {
      if (Array.isArray(entry) && entry.length >= 2) {
        map.set(reviveTagged(entry[0]), reviveTagged(entry[1]));
      }
    }
    return map;
  }
  if (Array.isArray(obj["$set"])) {
    return new Set((obj["$set"] as unknown[]).map(reviveTagged));
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(obj)) out[key] = reviveTagged(item);
  return out;
}
