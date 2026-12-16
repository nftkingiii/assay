export function types(...args: unknown[]): string {
  return args
    .map((a) => {
      if (a instanceof Date) return `Date:${a.toISOString()}`;
      if (typeof a === "bigint") return `BigInt:${a.toString()}`;
      if (a === undefined) return "undefined";
      if (typeof a === "number") {
        if (Number.isNaN(a)) return "NaN";
        if (a === Infinity) return "Infinity";
        if (a === -Infinity) return "-Infinity";
        return `number:${a}`;
      }
      if (a instanceof Map) return `Map:${JSON.stringify([...a].map(([k, v]) => [k, v]))}`;
      if (a instanceof Set) return `Set:${JSON.stringify([...a])}`;
      return `${typeof a}:${JSON.stringify(a)}`;
    })
    .join("|");
}
