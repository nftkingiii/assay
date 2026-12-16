import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalError, canonicalize, errorClass } from "../src/behavior/canonical.js";

class Point {
  constructor(
    public x: number,
    public y: number,
  ) {}
}

test("canonicalize distinguishes undefined, NaN, -0 and infinities", () => {
  assert.equal(canonicalize(undefined), "undefined");
  assert.equal(canonicalize(NaN), "NaN");
  assert.equal(canonicalize(-0), "-0");
  assert.equal(canonicalize(0), "0");
  assert.equal(canonicalize(Infinity), "Infinity");
  assert.equal(canonicalize(-Infinity), "-Infinity");
  assert.equal(canonicalize(null), "null");
  assert.notEqual(canonicalize(-0), canonicalize(0));
});

test("canonicalize handles Date, Map, Set, BigInt and typed arrays", () => {
  assert.equal(canonicalize(new Date("2026-01-02T03:04:05.000Z")), 'Date("2026-01-02T03:04:05.000Z")');
  assert.equal(canonicalize(new Date(NaN)), "Date(Invalid Date)");
  assert.equal(canonicalize(new Map<string, number>([["b", 2], ["a", 1]])), 'Map("b"=>2,"a"=>1)');
  assert.equal(canonicalize(new Set([1, 2, 3])), "Set(1,2,3)");
  assert.equal(canonicalize(42n), "BigInt(42)");
  assert.equal(canonicalize(new Uint8Array([1, 2, 255])), "Uint8Array([1,2,255])");
});

test("canonicalize names class instances and sorts object keys", () => {
  assert.equal(canonicalize(new Point(1, 2)), "Point({\"x\":1,\"y\":2})");
  assert.equal(canonicalize({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(canonicalize({ a: 2, b: 1 }), canonicalize({ b: 1, a: 2 }));
});

test("canonicalize marks cycles instead of recursing forever", () => {
  const node: { name: string; self?: unknown } = { name: "n" };
  node.self = node;
  assert.equal(canonicalize(node), '{"name":"n","self":[Circular]}');
});

test("thrown errors compare by class, not message", () => {
  const a = new TypeError("one message");
  const b = new TypeError("a different message");
  assert.equal(canonicalError(a), canonicalError(b));
  assert.equal(canonicalError(a), '{threw:"TypeError"}');
  assert.notEqual(canonicalError(a), canonicalError(new RangeError("one message")));
  assert.equal(errorClass(a), "TypeError");
  assert.equal(errorClass(new RangeError("x")), "RangeError");
  assert.equal(errorClass("plain"), "string");
});
