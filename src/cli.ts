#!/usr/bin/env node
import { runInit } from "./init.js";
import { runRecord } from "./record.js";

const USAGE = `assay — did the cheaper model's work hold up?

Usage:
  assay init --test "<command>"   Set up .assay config and the Stop hook in this repo
  assay record                    Record the turn that just ended (called by the Stop hook)

Costs shown by assay are list-price estimates.`;

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "init":
      runInit(rest);
      return;
    case "record":
      await runRecord();
      return;
    case undefined:
    case "-h":
    case "--help":
    case "help":
      console.log(USAGE);
      return;
    default:
      console.error(`Unknown command: ${command}\n\n${USAGE}`);
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
