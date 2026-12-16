export function sumRange(start: number, end: number): number {
  let total = 0;
  for (let i = start; i <= end; i++) total += i;
  return total;
}
