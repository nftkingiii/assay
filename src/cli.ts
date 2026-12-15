#!/usr/bin/env node
import { runInit } from "./init.js";
import { runRecord } from "./record.js";
import { runSummary } from "./summary.js";
import { runTestsForTurn } from "./worker.js";
import { gitRoot } from "./git.js";

const USAGE = `assay — did the cheaper model's work hold up?

Usage:
  assay init --test "<command>"   Set up .assay config, prices and the Stop hook in this repo
  assay record                    Record the turn that just ended (called by the Stop hook)
  assay summary                   Per-model table: pass rate, breaks, rework cost, cost per passing change
  assay test-turn <n> [--checkpoint]
                                  Run the test command for turn n (internal; --checkpoint
                                  tests that turn's saved tree instead of the working tree)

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
    case "summary": {
      const root = gitRoot(process.cwd()) ?? process.cwd();
      console.log(runSummary(root));
      return;
    }
    case "test-turn": {
      const turn = Number.parseInt(rest[0] ?? "", 10);
      if (!Number.isFinite(turn)) {
        console.error("Usage: assay test-turn <turn> [--checkpoint]");
        process.exitCode = 1;
        return;
      }
      await runTestsForTurn(turn, rest.includes("--checkpoint"));
      return;
    }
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
