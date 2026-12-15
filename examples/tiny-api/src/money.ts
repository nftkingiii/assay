/** Format integer cents as a dollar string: 1234 -> "$12.34". */
export function formatCents(cents: number): string {
  if (!Number.isInteger(cents)) throw new Error(`cents must be an integer: ${cents}`);
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  const dollars = Math.floor(absolute / 100);
  const remainder = String(absolute % 100).padStart(2, "0");
  return `${sign}$${dollars}.${remainder}`;
}

/** Parse a plain dollar amount into integer cents: "12.34" -> 1234. */
export function parseAmount(amount: string): number {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (match === null) throw new Error(`not a dollar amount: ${amount}`);
  const sign = match[1] === "-" ? -1 : 1;
  const dollars = Number.parseInt(match[2] ?? "0", 10);
  const cents = Number.parseInt((match[3] ?? "").padEnd(2, "0") || "0", 10);
  return sign * (dollars * 100 + cents);
}

/** Add a list of cent amounts. */
export function addCents(...amounts: number[]): number {
  return amounts.reduce((total, amount) => total + amount, 0);
}
