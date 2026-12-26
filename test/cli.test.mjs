import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { csvCell } from "../dist/output.js";
function cli(...args) {
  return spawnSync(process.execPath, ["dist/cli.js", ...args], {
    encoding: "utf8",
    env: { HOME: process.env.HOME },
    timeout: 10000,
  });
}
const scan = [
  "scan",
  "--symbol",
  "BTC/USDT",
  "--fixture",
  "--exchanges",
  "gateio,kraken",
];
test("CSV injection, controls, quotes, delimiters and multilingual text", () => {
  for (const value of [
    "=1",
    "+1",
    "-2",
    "@A",
    "  =HYPERLINK()",
    "\tdata",
    "\uFEFF@x",
    "\r1",
    "＋1",
  ])
    assert.ok(csvCell(value).replace(/^"/, "").startsWith("'"));
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell("A\nB"), '"A\nB"');
  assert.equal(csvCell("BTC/USDT"), "BTC/USDT");
  assert.equal(csvCell(-12), "-12");
});
test("CLI reports in all formats and rejects conflicting options", () => {
  const json = cli(...scan, "--json");
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).findings.length, 4);
  const csv = cli(...scan, "--csv");
  assert.match(csv.stdout, /^fixture,exchange,symbol,side,price,/);
  assert.equal(csv.stdout.trim().split("\n").length, 5);
  const table = cli("tape-absorption", ...scan.slice(1), "--table");
  assert.match(table.stdout, /Fixture data/);
  assert.match(table.stdout, /kraken/);
  assert.equal(cli(...scan, "--table", "--json").status, 1);
  assert.equal(cli(...scan, "--samples", "NaN").status, 1);
});
test("CLI plans default dry and warns on live without sending", () => {
  const args = [
    "plan-passive",
    "--exchange",
    "binance",
    "--symbol",
    "BTC/USDT",
    "--side",
    "buy",
    "--notional-usd",
    "50",
  ];
  const plan = cli(...args, "--fixture");
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(JSON.parse(plan.stdout).dryRun, true);
  const live = cli(...args, "--live");
  assert.equal(live.status, 1);
  assert.match(live.stderr, /SIEBLY referral.*0.1% builder fee/);
  assert.match(live.stderr, /Missing BINANCE_API_KEY/);
  assert.equal(cli(...args, "--live", "--fixture").status, 1);
});
