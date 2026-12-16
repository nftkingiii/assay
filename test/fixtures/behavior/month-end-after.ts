export function addMonths(iso: string, months: number): string {
  const date = new Date(iso);
  const result = new Date(date.getTime());
  result.setUTCMonth(result.getUTCMonth() + months);
  return result.toISOString().slice(0, 10);
}
