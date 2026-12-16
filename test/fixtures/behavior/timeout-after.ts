export async function work(n: number): Promise<number> {
  if (n === 2) return new Promise(() => {});
  return n * 2;
}
