/** Days in a month, counting leap years. `month` is 1-based. */
export function daysInMonth(year: number, month: number): number {
  if (month < 1 || month > 12) throw new Error(`month out of range: ${month}`);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** A new date `days` after `date`, keeping the time of day. */
export function addDays(date: Date, days: number): Date {
  const result = new Date(date.getTime());
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

/**
 * A new date `months` after `date`. The day is clamped to the target month,
 * so 31 Jan plus one month is 28 Feb (29 Feb in a leap year).
 */
export function addMonths(date: Date, months: number): Date {
  const targetMonth = date.getUTCMonth() + months;
  const year = date.getUTCFullYear() + Math.floor(targetMonth / 12);
  const month = ((targetMonth % 12) + 12) % 12;
  const day = Math.min(date.getUTCDate(), daysInMonth(year, month + 1));
  const result = new Date(date.getTime());
  result.setUTCFullYear(year, month, day);
  return result;
}

/** The last day of the month that `date` falls in, at the same time of day. */
export function endOfMonth(date: Date): Date {
  const result = new Date(date.getTime());
  result.setUTCDate(daysInMonth(date.getUTCFullYear(), date.getUTCMonth() + 1));
  return result;
}

/** Format a date as YYYY-MM-DD in UTC. */
export function formatDate(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
