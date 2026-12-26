import { execFileSync } from "node:child_process";
if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error("Public network tests require RUN_LIVE_TESTS=1");
  process.exit(1);
}
execFileSync("npm", ["run", "build"], { stdio: "inherit" });
const { exchanges, detect } = await import("../dist/index.js");
const { market } = await import("../dist/markets.js");
for (const exchange of exchanges) {
  try {
    const source = await market(
      exchange,
      exchange === "coinbase" ? "BTC/USD" : "BTC/USDT",
    );
    const s = await source.read();
    detect([s]);
    if (!s.trades.length) throw Error();
    console.log(
      `PASS ${exchange} ${source.symbol} ${s.bids.length} bids ${s.asks.length} asks ${s.trades.length} trades`,
    );
  } catch {
    console.error(
      `FAIL ${exchange} public book or tape unavailable or invalid`,
    );
    process.exitCode = 1;
  }
}
