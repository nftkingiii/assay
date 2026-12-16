export function parsePositive(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RangeError("not a positive number");
  }
  return value;
}
