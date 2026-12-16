/**
 * Runs a changed function in a child process, one side at a time, with a hard
 * timeout per call and per batch. The child runs in the temp tree with secrets
 * stripped from its environment.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CallOutcome } from "./canonical.js";

export const DEFAULT_CALL_TIMEOUT_MS = 2000;
export const DEFAULT_BATCH_TIMEOUT_MS = 60_000;
export const TIMEOUT_CANONICAL = "{timeout}";

const SECRET_ENV = /(_KEY|_TOKEN|_SECRET)$/i;

/** Copy of an environment with FIREWORKS_API_KEY and any *_KEY, *_TOKEN, *_SECRET removed. */
export function strippedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (key.toUpperCase() === "FIREWORKS_API_KEY") continue;
    if (SECRET_ENV.test(key)) continue;
    clean[key] = value;
  }
  return clean;
}

function tsxLoaderPath(): string | null {
  const candidate = fileURLToPath(new URL("../../node_modules/tsx/dist/loader.mjs", import.meta.url));
  return existsSync(candidate) ? candidate : null;
}

function childScriptPath(): string {
  const current = fileURLToPath(import.meta.url);
  const ext = extname(current) === ".ts" ? ".ts" : ".js";
  return fileURLToPath(new URL(`./harness-child${ext}`, import.meta.url));
}

interface ChildMessage {
  type?: unknown;
  id?: unknown;
  error?: unknown;
  status?: unknown;
  canonical?: unknown;
}

interface PendingCall {
  resolve: (outcome: CallOutcome) => void;
  timer: NodeJS.Timeout;
}

class SideProcess {
  private child: ChildProcess;
  private pending = new Map<number, PendingCall>();
  private readyResolve: ((result: { ok: boolean; error?: string }) => void) | null = null;
  private readyTimer: NodeJS.Timeout | null = null;
  private homeDir: string;

  constructor(cwd: string, env: NodeJS.ProcessEnv) {
    // A fresh HOME and TMPDIR per child, so generated calls cannot write into
    // the real home directory.
    this.homeDir = mkdtempSync(join(tmpdir(), "assay-home-"));
    const childEnv = { ...env, HOME: this.homeDir, TMPDIR: this.homeDir };
    const args: string[] = [];
    const loader = tsxLoaderPath();
    if (loader !== null) args.push("--import", loader);
    args.push(childScriptPath());
    this.child = spawn(process.execPath, args, {
      cwd,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      detached: true,
    });
    this.child.on("message", (raw: unknown) => this.onMessage(raw as ChildMessage));
    this.child.on("exit", () => {
      this.failAll({ status: "error", canonical: "", error: "harness child exited" });
      if (this.readyResolve !== null) {
        const resolve = this.readyResolve;
        this.readyResolve = null;
        resolve({ ok: false, error: "harness child exited before loading the module" });
      }
    });
    this.child.on("error", (error) => {
      this.failAll({ status: "error", canonical: "", error: error.message });
      if (this.readyResolve !== null) {
        const resolve = this.readyResolve;
        this.readyResolve = null;
        resolve({ ok: false, error: `harness child failed to start: ${error.message}` });
      }
    });
  }

  private failAll(outcome: CallOutcome): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve(outcome);
      this.pending.delete(id);
    }
  }

  private onMessage(message: ChildMessage): void {
    if (message.type === "ready" || message.type === "loadError") {
      if (this.readyResolve !== null) {
        const resolve = this.readyResolve;
        this.readyResolve = null;
        if (this.readyTimer !== null) clearTimeout(this.readyTimer);
        if (message.type === "ready") resolve({ ok: true });
        else resolve({ ok: false, error: String(message.error ?? "module failed to load") });
      }
      return;
    }
    if (message.type === "result" && typeof message.id === "number") {
      const pending = this.pending.get(message.id);
      if (pending === undefined) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.status === "value" || message.status === "threw") {
        pending.resolve({
          status: message.status,
          canonical: String(message.canonical ?? ""),
        });
      } else {
        pending.resolve({
          status: "error",
          canonical: "",
          error: String(message.error ?? "call failed"),
        });
      }
    }
  }

  load(modulePath: string, exportName: string, timeoutMs: number): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      this.readyResolve = resolve;
      this.readyTimer = setTimeout(() => {
        if (this.readyResolve === resolve) {
          this.readyResolve = null;
          resolve({ ok: false, error: `module failed to load: timed out after ${timeoutMs} ms` });
        }
      }, timeoutMs);
      this.send({ type: "load", modulePath, exportName });
    });
  }

  private send(message: Record<string, unknown>): void {
    if (this.child.connected) {
      try {
        this.child.send(message);
      } catch {
        // The exit handler resolves any waiting promise.
      }
    }
  }

  call(id: number, args: unknown[], timeoutMs: number): Promise<CallOutcome> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          resolve({ status: "timeout", canonical: TIMEOUT_CANONICAL });
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      this.send({ type: "call", id, args });
    });
  }

  kill(): void {
    try {
      if (this.child.pid !== undefined) process.kill(-this.child.pid, "SIGKILL");
      else this.child.kill("SIGKILL");
    } catch {
      try {
        this.child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }
    this.failAll({ status: "error", canonical: "", error: "harness child killed" });
    try {
      rmSync(this.homeDir, { recursive: true, force: true });
    } catch {
      // Best effort.
    }
  }
}

export interface RunInputsOptions {
  /** Working directory for the child (the temp tree). */
  cwd: string;
  /** Module path relative to cwd. */
  modulePath: string;
  exportName: string;
  inputs: unknown[][];
  callTimeoutMs?: number;
  batchTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * Call one export with each argument array in a child process and return one
 * canonical outcome per input, in order. A call that runs past the per-call
 * timeout is killed and reported as timeout; the child is restarted for the
 * remaining inputs.
 */
export async function runInputs(options: RunInputsOptions): Promise<CallOutcome[]> {
  const callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const batchTimeoutMs = options.batchTimeoutMs ?? DEFAULT_BATCH_TIMEOUT_MS;
  const env = strippedEnv(options.env ?? process.env);
  const batchDeadline = Date.now() + batchTimeoutMs;
  const results: CallOutcome[] = [];

  const loadTimeoutMs = Math.max(5000, callTimeoutMs);
  const start = async (): Promise<{ side: SideProcess | null; error?: string }> => {
    const side = new SideProcess(options.cwd, env);
    const loaded = await side.load(options.modulePath, options.exportName, loadTimeoutMs);
    if (!loaded.ok) {
      side.kill();
      return { side: null, error: loaded.error ?? "module failed to load" };
    }
    return { side };
  };

  let current: { side: SideProcess | null; error?: string } = await start();
  let fatalError: string | null = current.side === null ? (current.error ?? "module failed to load") : null;

  try {
    for (let i = 0; i < options.inputs.length; i++) {
      const args = options.inputs[i] ?? [];
      if (fatalError !== null) {
        results.push({ status: "error", canonical: "", error: fatalError });
        continue;
      }
      const remaining = batchDeadline - Date.now();
      if (remaining <= 0) {
        results.push({ status: "timeout", canonical: TIMEOUT_CANONICAL });
        continue;
      }
      if (current.side === null) {
        current = await start();
        if (current.side === null) {
          fatalError = current.error ?? "module failed to load";
          results.push({ status: "error", canonical: "", error: fatalError });
          continue;
        }
      }
      const outcome = await current.side.call(i, args, Math.min(callTimeoutMs, remaining));
      if (outcome.status === "timeout" || outcome.status === "error") {
        current.side.kill();
        current = { side: null };
        if (outcome.status === "error") {
          results.push(outcome);
          // A crashed child is restarted for the next input; keep the error for this one.
          continue;
        }
      }
      results.push(outcome);
    }
  } finally {
    current.side?.kill();
  }
  return results;
}

export interface DifferentialSide {
  cwd: string;
  modulePath: string;
  exportName: string;
}

class SideRunner {
  private side: SideProcess | null = null;

  constructor(
    private cwd: string,
    private modulePath: string,
    private exportName: string,
    private env: NodeJS.ProcessEnv,
  ) {}

  async ensure(timeoutMs: number): Promise<{ ok: boolean; error?: string }> {
    if (this.side !== null) return { ok: true };
    const side = new SideProcess(this.cwd, this.env);
    const loaded = await side.load(this.modulePath, this.exportName, timeoutMs);
    if (!loaded.ok) {
      side.kill();
      return loaded;
    }
    this.side = side;
    return { ok: true };
  }

  async call(id: number, args: unknown[], timeoutMs: number): Promise<CallOutcome> {
    const ensured = await this.ensure(Math.max(5000, timeoutMs));
    if (!ensured.ok) {
      return { status: "error", canonical: "", error: ensured.error ?? "module failed to load" };
    }
    const side = this.side;
    if (side === null) return { status: "error", canonical: "", error: "module failed to load" };
    const outcome = await side.call(id, args, timeoutMs);
    if (outcome.status === "timeout" || outcome.status === "error") {
      side.kill();
      this.side = null;
    }
    return outcome;
  }

  close(): void {
    this.side?.kill();
    this.side = null;
  }
}

export interface DifferentialSessionOptions {
  before: DifferentialSide;
  after: DifferentialSide;
  callTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * Keeps one child process per side alive across rounds, so a round only pays
 * for the calls themselves. A timed-out side is killed and restarted for the
 * next input.
 */
export class DifferentialSession {
  private before: SideRunner;
  private after: SideRunner;
  private afterRepeat: SideRunner;
  private callTimeoutMs: number;

  constructor(options: DifferentialSessionOptions) {
    this.callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    const env = strippedEnv(options.env ?? process.env);
    this.before = new SideRunner(
      options.before.cwd,
      options.before.modulePath,
      options.before.exportName,
      env,
    );
    this.after = new SideRunner(
      options.after.cwd,
      options.after.modulePath,
      options.after.exportName,
      env,
    );
    this.afterRepeat = new SideRunner(
      options.after.cwd,
      options.after.modulePath,
      options.after.exportName,
      env,
    );
  }

  /** Load the module on all three sides; returns the first load error. */
  async start(): Promise<{ ok: boolean; error?: string }> {
    const results = await Promise.all([
      this.before.ensure(10_000),
      this.after.ensure(10_000),
      this.afterRepeat.ensure(10_000),
    ]);
    const failed = results.find((result) => !result.ok);
    if (failed !== undefined) {
      this.close();
      return failed;
    }
    return { ok: true };
  }

  async run(
    inputs: unknown[][],
    batchTimeoutMs: number = DEFAULT_BATCH_TIMEOUT_MS,
  ): Promise<DifferentialResult[]> {
    const deadline = Date.now() + batchTimeoutMs;
    const results: DifferentialResult[] = [];
    for (let i = 0; i < inputs.length; i++) {
      const args = inputs[i] ?? [];
      const callOne = async (runner: SideRunner): Promise<CallOutcome> => {
        const left = deadline - Date.now();
        if (left <= 0) return { status: "timeout", canonical: TIMEOUT_CANONICAL };
        return runner.call(i, args, Math.min(this.callTimeoutMs, left));
      };
      const b = await callOne(this.before);
      const a = await callOne(this.after);
      const a2 = await callOne(this.afterRepeat);
      let classification: InputClassification;
      if (b.status === "error" || a.status === "error" || a2.status === "error") {
        classification = "error";
      } else if (!sameOutcome(a, a2)) {
        classification = "nondeterministic";
      } else if (sameOutcome(b, a)) {
        classification = "same";
      } else {
        classification = "differs";
      }
      results.push({ args, before: b, after: a, afterRepeat: a2, classification });
    }
    return results;
  }

  close(): void {
    this.before.close();
    this.after.close();
    this.afterRepeat.close();
  }
}

export interface DifferentialOptions {
  before: DifferentialSide;
  after: DifferentialSide;
  inputs: unknown[][];
  callTimeoutMs?: number;
  batchTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export type InputClassification = "same" | "differs" | "nondeterministic" | "error";

export interface DifferentialResult {
  args: unknown[];
  before: CallOutcome;
  after: CallOutcome;
  afterRepeat: CallOutcome;
  classification: InputClassification;
}

function sameOutcome(a: CallOutcome, b: CallOutcome): boolean {
  return a.status === b.status && a.canonical === b.canonical;
}

/**
 * Run each input on the before side once and on the after side twice. If the
 * two after runs disagree, the input is nondeterministic and is left out of
 * differences. Otherwise before and after are compared canonically.
 */
export async function runDifferential(options: DifferentialOptions): Promise<DifferentialResult[]> {
  const shared = {
    inputs: options.inputs,
    ...(options.callTimeoutMs !== undefined ? { callTimeoutMs: options.callTimeoutMs } : {}),
    ...(options.batchTimeoutMs !== undefined ? { batchTimeoutMs: options.batchTimeoutMs } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  };
  const before = await runInputs({ ...shared, ...options.before });
  const after = await runInputs({ ...shared, ...options.after });
  const afterRepeat = await runInputs({ ...shared, ...options.after });

  return options.inputs.map((args, i) => {
    const b = before[i] ?? { status: "error" as const, canonical: "", error: "missing result" };
    const a = after[i] ?? { status: "error" as const, canonical: "", error: "missing result" };
    const a2 = afterRepeat[i] ?? { status: "error" as const, canonical: "", error: "missing result" };
    let classification: InputClassification;
    if (b.status === "error" || a.status === "error" || a2.status === "error") {
      classification = "error";
    } else if (!sameOutcome(a, a2)) {
      classification = "nondeterministic";
    } else if (sameOutcome(b, a)) {
      classification = "same";
    } else {
      classification = "differs";
    }
    return { args, before: b, after: a, afterRepeat: a2, classification };
  });
}
