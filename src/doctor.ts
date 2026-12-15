import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readConfig } from "./config.js";
import { hookCliPath } from "./hooks.js";
import { readRows } from "./ledger.js";
import { loadPrices } from "./prices.js";
import { runTestCommand } from "./worker.js";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

const INIT_FIX = 'run assay init --test "<your test command>"';

function findHookCommand(settingsPath: string): string | null {
  const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
  const hooks = (settings["hooks"] ?? {}) as Record<string, unknown>;
  const groups = Array.isArray(hooks["Stop"]) ? (hooks["Stop"] as Array<Record<string, unknown>>) : [];
  for (const group of groups) {
    const groupHooks = group["hooks"];
    if (!Array.isArray(groupHooks)) continue;
    for (const hook of groupHooks as Array<Record<string, unknown>>) {
      const command = typeof hook["command"] === "string" ? hook["command"] : "";
      if (hookCliPath(command) !== null) return command;
    }
  }
  return null;
}

export async function runDoctor(root: string): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const settingsPath = join(root, ".claude", "settings.local.json");

  // 1. Stop hook installed.
  let hookCommand: string | null = null;
  if (!existsSync(settingsPath)) {
    checks.push({
      name: "Stop hook installed",
      ok: false,
      detail: `no ${join(".claude", "settings.local.json")} in ${root}`,
      fix: INIT_FIX,
    });
  } else {
    try {
      hookCommand = findHookCommand(settingsPath);
      checks.push(
        hookCommand === null
          ? {
              name: "Stop hook installed",
              ok: false,
              detail: `${join(".claude", "settings.local.json")} has no assay record hook`,
              fix: INIT_FIX,
            }
          : { name: "Stop hook installed", ok: true, detail: hookCommand },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      checks.push({
        name: "Stop hook installed",
        ok: false,
        detail: `could not read ${settingsPath}: ${message}`,
        fix: `fix the JSON in ${settingsPath}, or ${INIT_FIX}`,
      });
    }
  }

  // 2. The CLI path in the hook exists.
  if (hookCommand === null) {
    checks.push({
      name: "Hook CLI path exists",
      ok: false,
      detail: "no hook command to check",
      fix: INIT_FIX,
    });
  } else {
    const path = hookCliPath(hookCommand);
    if (path !== null && existsSync(path)) {
      checks.push({ name: "Hook CLI path exists", ok: true, detail: path });
    } else {
      checks.push({
        name: "Hook CLI path exists",
        ok: false,
        detail: path === null ? `cannot read a CLI path from "${hookCommand}"` : `missing: ${path}`,
        fix: "rebuild with npm run build, then run assay init again from the installed assay",
      });
    }
  }

  // 3. The test command runs.
  const config = readConfig(root);
  if (config === null) {
    checks.push({
      name: "Test command runs",
      ok: false,
      detail: `no test command in ${join(".assay", "config.json")}`,
      fix: INIT_FIX,
    });
  } else {
    const outcome = await runTestCommand(config.testCommand, config.timeoutSec, root);
    const seconds = (outcome.durationMs / 1000).toFixed(1);
    checks.push({
      name: "Test command runs",
      ok: outcome.status === "pass",
      detail: `${config.testCommand}: ${outcome.status} in ${seconds}s`,
      ...(outcome.status === "pass"
        ? {}
        : { fix: "fix the test command in .assay/config.json or the failing tests, then run assay doctor again" }),
    });
  }

  // 4. Every model in the ledger has a price.
  const rows = readRows(join(root, ".assay", "ledger.jsonl"));
  const models = [...new Set(rows.map((row) => row.model))];
  const prices = loadPrices(root);
  const missing = models.filter((model) => prices === null || prices.models[model] === undefined);
  if (models.length === 0) {
    checks.push({
      name: "Every model has a price",
      ok: true,
      detail: "no turns recorded yet, so there is nothing to price",
    });
  } else if (missing.length === 0) {
    checks.push({
      name: "Every model has a price",
      ok: true,
      detail: `all ${models.length} model${models.length === 1 ? "" : "s"} in the ledger are priced`,
    });
  } else {
    checks.push({
      name: "Every model has a price",
      ok: false,
      detail: `no price for ${missing.join(", ")}`,
      fix: `add ${missing.map((model) => `"${model}"`).join(", ")} to .assay/prices.json with input, cachedInput and output rates from https://fireworks.ai/pricing`,
    });
  }

  return checks;
}

export function formatDoctor(checks: DoctorCheck[]): string {
  const lines = ["Assay doctor", ""];
  for (const check of checks) {
    lines.push(`${check.ok ? "PASS" : "FAIL"}  ${check.name}: ${check.detail}`);
    if (!check.ok && check.fix !== undefined) lines.push(`      fix: ${check.fix}`);
  }
  const failed = checks.filter((check) => !check.ok).length;
  lines.push("");
  lines.push(`${checks.length - failed} passed, ${failed} failed.`);
  return lines.join("\n");
}
