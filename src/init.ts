import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, copyFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { createCheckpoint, gitRoot, isGitRepo } from "./git.js";
import { packageDefaultPricesPath } from "./prices.js";
import { isAssayRecordHook } from "./hooks.js";

function readFlagValue(args: string[], flag: string): string | null {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length) return null;
  return args[index + 1] ?? null;
}

function shellQuote(path: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(path)) return path;
  return `'${path.replaceAll("'", `'\\''`)}'`;
}

function mergeGitignoreLine(root: string, line: string): void {
  const gitignorePath = join(root, ".gitignore");
  if (!existsSync(gitignorePath)) {
    writeFileSync(gitignorePath, line + "\n");
    return;
  }
  const existing = readFileSync(gitignorePath, "utf8");
  const lines = existing.split("\n").map((entry) => entry.trim());
  if (lines.includes(line)) return;
  appendFileSync(gitignorePath, (existing.endsWith("\n") || existing === "" ? "" : "\n") + line + "\n");
}

export interface InitOptions {
  hookTimeoutSec?: number;
  /** The CLI path to register; defaults to the running script. */
  cliPath?: string;
}

/**
 * Set up .assay/config.json and merge a Stop hook into .claude/settings.local.json
 * without touching any other settings. Returns a description of what changed.
 */
export function init(args: string[], options: InitOptions = {}): string[] {
  const testCommand = readFlagValue(args, "--test");
  if (testCommand === null) {
    throw new Error('Usage: assay init --test "<command>" [--label "<note>"]');
  }
  const cwd = process.cwd();
  const root = gitRoot(cwd) ?? cwd;

  const cliPath = resolve(options.cliPath ?? process.argv[1] ?? "");
  if (!existsSync(cliPath)) {
    throw new Error(`Cannot find the assay CLI at ${cliPath}. Run npm run build first.`);
  }
  // Follow a linked binary back to the real CLI so the hook command stays the
  // same across runs and is not added twice.
  const realCliPath = realpathSync(cliPath);
  const label = readFlagValue(args, "--label");

  const assayDir = join(root, ".assay");
  mkdirSync(assayDir, { recursive: true });
  const configPath = join(assayDir, "config.json");
  let config: Record<string, unknown> = {};
  if (existsSync(configPath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
      if (typeof parsed === "object" && parsed !== null) config = parsed as Record<string, unknown>;
    } catch {
      // Start a fresh config if the old one is unreadable.
    }
  }
  config["testCommand"] = testCommand;
  if (config["timeoutSec"] === undefined) config["timeoutSec"] = 300;
  if (label !== null && label.trim() !== "") config["label"] = label.trim();
  writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");

  const pricesPath = join(assayDir, "prices.json");
  let pricesNote = "kept the existing .assay/prices.json";
  if (!existsSync(pricesPath)) {
    const defaultPrices = packageDefaultPricesPath();
    if (existsSync(defaultPrices)) {
      copyFileSync(defaultPrices, pricesPath);
      pricesNote = "copied the package price table to .assay/prices.json (edit it to add models or newer prices)";
    } else {
      pricesNote = "no packaged price table found; costs will be unknown until .assay/prices.json exists";
    }
  }

  const claudeDir = join(root, ".claude");
  mkdirSync(claudeDir, { recursive: true });
  const settingsPath = join(claudeDir, "settings.local.json");
  let settings: Record<string, unknown> = {};
  if (existsSync(settingsPath)) {
    settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
  }
  const hooks = (settings["hooks"] ?? {}) as Record<string, unknown>;
  const stopGroups = Array.isArray(hooks["Stop"]) ? (hooks["Stop"] as Array<Record<string, unknown>>) : [];

  const command = `node ${shellQuote(realCliPath)} record`;
  let alreadyPresent = false;
  const keptGroups: Array<Record<string, unknown>> = [];
  for (const group of stopGroups) {
    const groupHooks = group["hooks"];
    if (!Array.isArray(groupHooks)) {
      keptGroups.push(group);
      continue;
    }
    const keptHooks: Array<Record<string, unknown>> = [];
    for (const hook of groupHooks as Array<Record<string, unknown>>) {
      if (isAssayRecordHook(hook, realCliPath)) {
        if (alreadyPresent) continue; // drop a duplicate assay hook
        // Rewrite a hook registered through a symlink to the canonical path.
        hook["command"] = command;
        alreadyPresent = true;
        keptHooks.push(hook);
      } else {
        keptHooks.push(hook);
      }
    }
    if (keptHooks.length > 0) {
      group["hooks"] = keptHooks;
      keptGroups.push(group);
    }
  }
  stopGroups.splice(0, stopGroups.length, ...keptGroups);
  if (!alreadyPresent) {
    stopGroups.push({
      matcher: "",
      hooks: [{ type: "command", command, timeout: options.hookTimeoutSec ?? 10 }],
    });
  }
  hooks["Stop"] = stopGroups;
  settings["hooks"] = hooks;
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");

  mergeGitignoreLine(root, ".claude/settings.local.json");
  mergeGitignoreLine(root, ".assay/");

  // Baseline checkpoint after init's own edits, so the first recorded turn
  // counts only the model's changes and not the .gitignore lines init added.
  let baselineNote = "baseline: none (not a git repo)";
  if (isGitRepo(root)) {
    try {
      createCheckpoint(root, 0, null, "assay baseline (after init)");
      baselineNote = "baseline: refs/assay/0 taken after init's files were written";
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      baselineNote = `baseline: could not be taken (${message}); the first turn will diff against HEAD`;
    }
  }

  return [
    `Assay initialised in ${root}`,
    `  config: ${join(".assay", "config.json")} (test command: ${testCommand}, timeout ${config["timeoutSec"]}s)`,
    ...(typeof config["label"] === "string" ? [`  label:  ${config["label"]}`] : []),
    `  prices: ${pricesNote}`,
    `  hook:   ${join(".claude", "settings.local.json")} Stop -> ${command}`,
    `  ${baselineNote}`,
    `The hook records a ledger row after every Claude Code turn in this repo.`,
  ];
}

export function runInit(args: string[]): void {
  try {
    for (const line of init(args)) console.log(line);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
