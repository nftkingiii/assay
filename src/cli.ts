#!/usr/bin/env node
import { runInit } from "./init.js";
import { formatDoctor, runDoctor } from "./doctor.js";
import { runExport } from "./export.js";
import { explainTurn } from "./explain.js";
import { runRecord } from "./record.js";
import { writeReport } from "./report.js";
import { DEFAULT_PORT, startReportServer } from "./serve.js";
import { runSummary, runSummaryJson } from "./summary.js";
import { runTestsForTurn } from "./worker.js";
import { formatBehaviorCheck, runBehaviorCheck } from "./behavior/check.js";
import { gitRoot } from "./git.js";

const USAGE = `assay — did the cheaper model's work hold up?

Usage:
  assay init --test "<command>" [--label "<note>"]
                                  Set up .assay config, prices and the Stop hook in this repo
  assay record                    Record the turn that just ended (called by the Stop hook)
  assay summary [--json]          Per-model table, or the same numbers as JSON for CI
  assay doctor                    Check the hook, the CLI path, the test command and model prices
  assay export --out <file>       Write a scrubbed copy of the ledger (no paths, session ids or keys)
  assay report [--open]           Write a self-contained HTML report to .assay/report.html
  assay report --serve [--port 4173]
                                  Serve the live report on 127.0.0.1 (updates every 2s)
  assay explain <turn>            Ask Nexus Auto why a turn broke the tests (needs FIREWORKS_API_KEY)
  assay check <turn> [--budget 90] [--model <id>] [--max-usd 1.00] [--json]
                                  Compare old and new versions of changed functions on
                                  generated inputs (needs FIREWORKS_API_KEY)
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
      if (rest.includes("--json")) {
        console.log(runSummaryJson(root));
        return;
      }
      const color = process.stdout.isTTY === true && process.env["NO_COLOR"] === undefined;
      console.log(runSummary(root, { color }));
      return;
    }
    case "report": {
      const root = gitRoot(process.cwd()) ?? process.cwd();
      if (rest.includes("--serve")) {
        const portIndex = rest.indexOf("--port");
        const portRaw = portIndex === -1 ? null : (rest[portIndex + 1] ?? null);
        const port = portRaw === null ? DEFAULT_PORT : Number.parseInt(portRaw, 10);
        if (!Number.isFinite(port) || port < 0 || port > 65535) {
          console.error("Usage: assay report --serve [--port 4173]");
          process.exitCode = 1;
          return;
        }
        try {
          const running = await startReportServer(root, port);
          console.log(`Serving live report at ${running.url}`);
          console.log("Press Ctrl+C to stop.");
          const stop = (): void => {
            void running.close().then(() => process.exit(0));
          };
          process.on("SIGINT", stop);
          process.on("SIGTERM", stop);
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
          process.exitCode = 1;
        }
        return;
      }
      const { path } = writeReport(root, rest.includes("--open"));
      console.log(`Report written to ${path}`);
      console.log("Costs in the report are list-price estimates.");
      return;
    }
    case "export": {
      const index = rest.indexOf("--out");
      const outPath = index === -1 ? null : (rest[index + 1] ?? null);
      if (outPath === null) {
        console.error('Usage: assay export --out <file>');
        process.exitCode = 1;
        return;
      }
      const root = gitRoot(process.cwd()) ?? process.cwd();
      try {
        const result = runExport(root, outPath);
        console.log(`Exported ${result.turns} turn${result.turns === 1 ? "" : "s"} to ${result.path}`);
        console.log(
          "Transcript paths, session ids, last uuids and home paths were removed; costs are list-price estimates (null means unknown).",
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
      return;
    }
    case "doctor": {
      const root = gitRoot(process.cwd()) ?? process.cwd();
      const checks = await runDoctor(root);
      console.log(formatDoctor(checks));
      if (checks.some((check) => !check.ok)) process.exitCode = 1;
      return;
    }
    case "explain": {
      const turn = Number.parseInt(rest[0] ?? "", 10);
      if (!Number.isFinite(turn)) {
        console.error("Usage: assay explain <turn>");
        process.exitCode = 1;
        return;
      }
      const apiKey = process.env["FIREWORKS_API_KEY"];
      if (apiKey === undefined || apiKey === "") {
        console.log("Set FIREWORKS_API_KEY to use explain");
        return;
      }
      const root = gitRoot(process.cwd()) ?? process.cwd();
      try {
        const { answer } = await explainTurn(root, turn, apiKey);
        console.log(answer.text);
        console.log("");
        console.log(`Answered by ${answer.model}`);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
      return;
    }
    case "check": {
      const turn = Number.parseInt(rest[0] ?? "", 10);
      const flagValue = (name: string): string | null => {
        const index = rest.indexOf(name);
        return index === -1 ? null : (rest[index + 1] ?? null);
      };
      const budgetRaw = flagValue("--budget");
      const maxUsdRaw = flagValue("--max-usd");
      const budgetSec = budgetRaw === null ? 90 : Number.parseFloat(budgetRaw);
      const maxUsd = maxUsdRaw === null ? 1 : Number.parseFloat(maxUsdRaw);
      const model = flagValue("--model") ?? "auto";
      if (
        !Number.isFinite(turn) ||
        !Number.isFinite(budgetSec) ||
        budgetSec <= 0 ||
        !Number.isFinite(maxUsd) ||
        maxUsd < 0 ||
        model === ""
      ) {
        console.error("Usage: assay check <turn> [--budget 90] [--model <id>] [--max-usd 1.00] [--json]");
        process.exitCode = 1;
        return;
      }
      const apiKey = process.env["FIREWORKS_API_KEY"];
      if (apiKey === undefined || apiKey === "") {
        console.log("Set FIREWORKS_API_KEY to use check");
        return;
      }
      const root = gitRoot(process.cwd()) ?? process.cwd();
      try {
        const result = await runBehaviorCheck(root, {
          turn,
          apiKey,
          budgetSec,
          model,
          maxUsd,
        });
        if (rest.includes("--json")) {
          console.log(
            JSON.stringify(
              {
                turn: result.turn,
                ...result.behavior,
                requestedModel: result.requestedModel,
                servedModels: result.servedModels,
                roundModels: result.roundModels,
                roundTimings: result.roundTimings,
                stoppedBy: result.stoppedBy,
                testFile: result.testFile,
                skippedFunctions: result.skippedFunctions,
                functionDetails: result.functionDetails,
                invalidInputs: result.invalidInputs,
                estimatedCostUsd: result.estimatedCostUsd,
                capSpendUsd: result.capSpendUsd,
                capEstimateModel: result.capEstimateModel,
              },
              null,
              2,
            ),
          );
        } else {
          console.log(formatBehaviorCheck(result));
        }
        if (result.behavior.status === "error") process.exitCode = 1;
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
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
