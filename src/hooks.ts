import { realpathSync } from "node:fs";

const RECORD_COMMAND = /^node\s+(?:'([^']+)'|"([^"]+)"|(\S+))\s+record$/;

/** The CLI path inside a `node <path> record` hook command, or null. */
export function hookCliPath(command: string): string | null {
  const match = RECORD_COMMAND.exec(command);
  if (match === null) return null;
  const path = match[1] ?? match[2] ?? match[3] ?? "";
  return path === "" ? null : path;
}

/** True when a hook command runs this assay CLI's `record` (through links too). */
export function isAssayRecordHook(hook: Record<string, unknown>, realCliPath: string): boolean {
  const command = typeof hook["command"] === "string" ? hook["command"] : "";
  const path = hookCliPath(command);
  if (path === null) return false;
  try {
    return realpathSync(path) === realCliPath;
  } catch {
    return false;
  }
}
