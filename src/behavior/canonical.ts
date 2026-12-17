/**
 * Canonical serialization for comparing function results between two versions
 * of a module. Two values serialize to the same string only when they behave
 * the same under the rules here (for example, errors compare by class, not by
 * message).
 */

export interface CallOutcome {
  status: "value" | "threw" | "timeout" | "error";
  /** Canonical text for a returned value or a thrown error class. */
  canonical: string;
  /** Detail for status "error" (for example a module load failure). */
  error?: string;
}

/** The name used to compare two thrown errors: the error class, not the message. */
export function errorClass(error: unknown): string {
  if (error instanceof Error) {
    if (error.name !== "" && error.name !== "Error") return error.name;
    const ctor = (error as { constructor?: { name?: unknown } }).constructor;
    if (ctor !== undefined && typeof ctor.name === "string" && ctor.name !== "") {
      return ctor.name;
    }
    return "Error";
  }
  if (error === null) return "null";
  return typeof error;
}

function quote(text: string): string {
  return JSON.stringify(text);
}

function keyOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function serialize(value: unknown, ancestors: Set<object>): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  const type = typeof value;
  if (type === "number") {
    const n = value as number;
    if (Number.isNaN(n)) return "NaN";
    if (Object.is(n, -0)) return "-0";
    if (n === Infinity) return "Infinity";
    if (n === -Infinity) return "-Infinity";
    return String(n);
  }
  if (type === "string") return quote(value as string);
  if (type === "boolean") return value === true ? "true" : "false";
  if (type === "bigint") return `BigInt(${String(value as bigint)})`;
  if (type === "symbol") return `Symbol(${(value as symbol).description ?? ""})`;
  if (type === "function") {
    const name = (value as { name?: unknown }).name;
    return `[Function ${typeof name === "string" && name !== "" ? name : "(anonymous)"}]`;
  }

  const obj = value as object;
  if (ancestors.has(obj)) return "[Circular]";
  ancestors.add(obj);
  try {
    if (obj instanceof Date) {
      const time = obj.getTime();
      return Number.isNaN(time) ? "Date(Invalid Date)" : `Date(${quote(obj.toISOString())})`;
    }
    if (obj instanceof RegExp) return `RegExp(${quote(obj.source)},${quote(obj.flags)})`;
    if (obj instanceof Error) return `Error(${quote(errorClass(obj))})`;
    if (obj instanceof Map) {
      const parts: string[] = [];
      for (const [k, v] of obj) {
        parts.push(`${serialize(k, ancestors)}=>${serialize(v, ancestors)}`);
      }
      return `Map(${parts.join(",")})`;
    }
    if (obj instanceof Set) {
      const parts: string[] = [];
      for (const v of obj) parts.push(serialize(v, ancestors));
      return `Set(${parts.join(",")})`;
    }
    if (obj instanceof ArrayBuffer) return `ArrayBuffer(${obj.byteLength})`;
    if (ArrayBuffer.isView(obj)) {
      const name = obj.constructor?.name ?? "TypedArray";
      if (obj instanceof DataView) {
        const bytes: number[] = [];
        for (let i = 0; i < obj.byteLength; i++) bytes.push(obj.getUint8(i));
        return `DataView([${bytes.join(",")}])`;
      }
      const view = obj as unknown as ArrayLike<number | bigint>;
      const parts: string[] = [];
      for (let i = 0; i < view.length; i++) parts.push(String(view[i]));
      return `${name}([${parts.join(",")}])`;
    }
    if (Array.isArray(obj)) {
      const parts: string[] = [];
      for (let i = 0; i < obj.length; i++) {
        if (i in obj) parts.push(serialize(obj[i], ancestors));
        else parts.push("[Empty]");
      }
      return `[${parts.join(",")}]`;
    }

    const proto = Object.getPrototypeOf(obj) as { constructor?: { name?: unknown } } | null;
    const ctorName =
      proto !== null && typeof proto.constructor?.name === "string"
        ? proto.constructor.name
        : "Object";
    const isPlain = proto === Object.prototype || proto === null;
    const keys = Object.keys(obj).sort(keyOrder);
    const parts: string[] = [];
    for (const key of keys) {
      const prop = (obj as Record<string, unknown>)[key];
      parts.push(`${quote(key)}:${serialize(prop, ancestors)}`);
    }
    if (isPlain) return `{${parts.join(",")}}`;
    return `${ctorName}({${parts.join(",")}})`;
  } finally {
    ancestors.delete(obj);
  }
}

/** Serialize a returned value to canonical text. */
export function canonicalize(value: unknown): string {
  return serialize(value, new Set<object>());
}

/**
 * Replace environment-specific paths (the temp tree root, the harness argv
 * path) with "<root>" so the two sides compare on behavior, not on which temp
 * directory they ran in.
 */
export function sanitizeCanonical(text: string, paths: string[]): string {
  let out = text;
  for (const path of paths) {
    if (path !== "") out = out.split(path).join("<root>");
  }
  return out;
}

/** Serialize a thrown value: compared by error class, not message, by default. */
export function canonicalError(error: unknown): string {
  return `{threw:${quote(errorClass(error))}}`;
}
