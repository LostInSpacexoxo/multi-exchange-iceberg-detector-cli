#!/usr/bin/env node
import { Command, Option } from "commander";
import { check, exchanges, InputError, type Exchange } from "./domain.js";
import { scan, tapeAbsorption, type ScanOptions } from "./scan.js";
import { notice } from "./orders.js";
import {
  cancelOwned,
  planPassive,
  type PassiveOptions,
  type CancelOptions,
} from "./passive.js";
import { csv, table } from "./output.js";

const cli = new Command()
  .name("multi-exchange-iceberg-detector-cli")
  .version("0.1.0")
  .description(
    "Rank suspected hidden spot liquidity and prepare post-only orders.",
  )
  .addHelpText("after", "\nExchanges: " + exchanges.join(", ") + "\n" + notice);
function symbol(command: Command) {
  return command
    .requiredOption("--symbol <pair>", "Spot market, e.g. BTC/USDT")
    .option("--fixture", "Use synthetic offline data");
}
function number(text: string) {
  check(
    /^\d+(?:\.\d+)?$/.test(text) && Number.isFinite(Number(text)),
    "Expected a nonnegative decimal",
  );
  return Number(text);
}
type Format = { json?: boolean; csv?: boolean; table?: boolean };
function reportCommand(name: string, description: string) {
  return symbol(cli.command(name).description(description))
    .option(
      "--exchanges <names>",
      "Comma-separated venues (default all)",
      (text: string) =>
        text.split(",").map((x) => x.trim().toLowerCase() as Exchange),
    )
    .addOption(new Option("--json", "JSON report").conflicts(["table", "csv"]))
    .addOption(
      new Option("--table", "Table (default)").conflicts(["json", "csv"]),
    );
}
async function report(opts: ScanOptions & Format, tape = false) {
  const result = await (tape ? tapeAbsorption : scan)(opts);
  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(opts.csv ? csv(result) : table(result));
    for (const error of result.errors)
      console.error(error.exchange, error.message);
  }
  if (result.errors.length === (opts.exchanges ?? exchanges).length)
    process.exitCode = 1;
}
reportCommand("scan", "Sample public depth and tape for absorption and refills")
  .option("--samples <count>", "Depth samples per exchange", number, 3)
  .option("--interval-ms <ms>", "Delay between polls", number, 800)
  .option(
    "--min-ratio <ratio>",
    "Require executed / displayed volume at least this high",
    number,
  )
  .addOption(new Option("--csv", "CSV output").conflicts(["json", "table"]))
  .action((opts: ScanOptions & Format) => report(opts));
reportCommand(
  "tape-absorption",
  "Compare recent prints with one public book",
).action((opts: ScanOptions & Format) => report(opts, true));
function action(name: string, description: string) {
  return cli
    .command(name)
    .description(description)
    .addOption(
      new Option("--exchange <name>", "Exchange")
        .choices(exchanges)
        .makeOptionMandatory(),
    )
    .option("--live", "Send a real signed request (default dry run)")
    .hook("preAction", (cmd) => {
      if (cmd.opts().live) console.error(notice);
    });
}
symbol(
  action("plan-passive", "Prepare a post-only limit order at a detected level"),
)
  .requiredOption("--side <side>", "buy or sell")
  .requiredOption(
    "--notional-usd <amount>",
    "Maximum order value in USD",
    number,
  )
  .option("--tick-offset <ticks>", "Ticks toward the spread", number, 1)
  .action(async (opts: PassiveOptions) => {
    console.log(JSON.stringify(await planPassive(opts), null, 2));
  });
action("cancel-owned", "Preview cancellation of one journaled order")
  .requiredOption("--order-id <id>", "Exchange order ID")
  .action(async (opts: CancelOptions) => {
    console.log(JSON.stringify(await cancelOwned(opts), null, 2));
  });
try {
  await cli.parseAsync();
} catch (error) {
  console.error(
    error instanceof InputError
      ? error.message
      : "Command failed. Check inputs and journal.",
  );
  process.exitCode = 1;
}
