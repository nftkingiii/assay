export function where(): string {
  return `${process.cwd()}|${process.argv[1] ?? ""}`;
}
