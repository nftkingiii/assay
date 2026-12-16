/**
 * Child-process side of the behavior harness. Imports one module from the
 * temp tree, calls one export with each argument array sent over IPC, and
 * sends back the canonical result. Runs with cwd = the temp tree and a
 * stripped environment (see harness.ts).
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { canonicalError, canonicalize, sanitizeCanonical } from "./canonical.js";
import { reviveTagged } from "./tags.js";

interface LoadMessage {
  type: "load";
  modulePath: string;
  exportName: string;
}

interface CallMessage {
  type: "call";
  id: number;
  args: unknown[];
}

type ParentMessage = LoadMessage | CallMessage;

function send(message: unknown): void {
  if (typeof process.send === "function") {
    process.send(message);
  }
}

async function main(): Promise<void> {
  if (typeof process.send !== "function") {
    process.exit(2);
  }
  let fn: ((...args: unknown[]) => unknown) | null = null;

  process.on("message", (raw: unknown) => {
    const message = raw as ParentMessage;
    if (message.type === "load") {
      void (async () => {
        try {
          const fileUrl = pathToFileURL(resolve(process.cwd(), message.modulePath)).href;
          const mod = (await import(fileUrl)) as Record<string, unknown>;
          const candidate =
            mod[message.exportName] ??
            (mod["default"] as Record<string, unknown> | undefined)?.[message.exportName];
          if (typeof candidate !== "function") {
            send({
              type: "loadError",
              error: `export ${message.exportName} is not a function in ${message.modulePath}`,
            });
            return;
          }
          fn = candidate as (...args: unknown[]) => unknown;
          send({ type: "ready" });
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          send({ type: "loadError", error: `module failed to load: ${text}` });
        }
      })();
      return;
    }
    if (message.type === "call") {
      void (async () => {
        if (fn === null) {
          send({ type: "result", id: message.id, status: "error", error: "module not loaded" });
          return;
        }
        try {
          const args = message.args.map((arg) => reviveTagged(arg));
          const value = await fn(...args);
          const canonical = sanitizeCanonical(canonicalize(value), [
            process.cwd(),
            process.argv[1] ?? "",
          ]);
          send({ type: "result", id: message.id, status: "value", canonical });
        } catch (error) {
          send({ type: "result", id: message.id, status: "threw", canonical: canonicalError(error) });
        }
      })();
    }
  });

  process.on("disconnect", () => process.exit(0));
}

void main();
