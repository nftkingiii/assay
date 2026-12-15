import type { LedgerRow, TestResult, TestStatus } from "../src/ledger.js";

export function testResult(status: TestStatus): TestResult {
  return {
    status,
    passed: status === "pass" ? 1 : null,
    failed: status === "fail" ? 1 : null,
    durationMs: 10,
    outputTail: null,
  };
}

export function makeRow(
  turn: number,
  overrides: Partial<LedgerRow> = {},
): LedgerRow {
  return {
    turn,
    timestamp: "2026-12-15T09:00:00.000Z",
    sessionId: "session-1",
    model: "glm-5p3-flash",
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    files: [],
    linesAdded: 0,
    linesRemoved: 0,
    tests: testResult("pending"),
    checkpoint: null,
    lastUuid: `u-${turn}`,
    transcriptPath: "/tmp/fake-project/transcript.jsonl",
    ...overrides,
  };
}

export function changed(overrides: Partial<LedgerRow> = {}): Partial<LedgerRow> {
  return {
    files: [{ path: "src/a.ts", added: 3, removed: 1 }],
    linesAdded: 3,
    linesRemoved: 1,
    ...overrides,
  };
}
