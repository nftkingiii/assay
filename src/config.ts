import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface AssayConfig {
  testCommand: string;
  timeoutSec: number;
  /** Optional human note shown in the report header and the summary. */
  label?: string;
}

export const DEFAULT_TIMEOUT_SEC = 300;

export function configPath(root: string): string {
  return join(root, ".assay", "config.json");
}

export function readConfig(root: string): AssayConfig | null {
  const path = configPath(root);
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    const testCommand = obj["testCommand"];
    if (typeof testCommand !== "string" || testCommand.trim() === "") return null;
    const timeoutSec =
      typeof obj["timeoutSec"] === "number" && obj["timeoutSec"] > 0
        ? obj["timeoutSec"]
        : DEFAULT_TIMEOUT_SEC;
    const label =
      typeof obj["label"] === "string" && obj["label"].trim() !== ""
        ? obj["label"].trim()
        : undefined;
    return { testCommand, timeoutSec, ...(label === undefined ? {} : { label }) };
  } catch {
    return null;
  }
}
