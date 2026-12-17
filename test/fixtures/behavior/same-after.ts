export function sumRange(start: number, end: number): number {
  const count = end - start + 1;
  if (count <= 0) return 0;
  return ((start + end) * count) / 2;
}
