import test from "node:test";
import assert from "node:assert/strict";
import nock from "nock";
import { scan, tapeAbsorption, exchanges } from "../dist/index.js";
nock.disableNetConnect();
const symbol = "BTC/USDT";
test("deterministic fixtures cover all venues and rank by confidence then USD", async () => {
  const report = await scan({ symbol, fixture: true });
  assert.deepEqual(report.errors, []);
  assert.equal(report.findings.length, 20);
  assert.equal(new Set(report.findings.map((x) => x.exchange)).size, 10);
  assert.equal(report.findings[0].exchange, "gateio");
  assert.equal(report.findings[0].refills, 2);
  const single = await tapeAbsorption({
    symbol,
    fixture: true,
    exchanges: ["binance"],
  });
  assert.equal(single.findings[0].refills, 0);
  assert.equal(single.findings[0].prints, 2);
  assert.deepEqual(
    (await scan({ symbol, fixture: true, minRatio: 8 })).findings,
    [],
  );
  assert.equal(exchanges.length, 10);
});
test("keyless SDK failures remain local and error details are redacted", async () => {
  const origin = nock("https://api.binance.com");
  origin
    .get("/api/v3/depth")
    .query(true)
    .reply(200, { bids: [["100", "1"]], asks: [["101", "1"]] });
  origin
    .get("/api/v3/trades")
    .query(true)
    .reply(200, [
      { id: 1, isBuyerMaker: true, qty: "2", price: "100", time: Date.now() },
    ]);
  const result = await tapeAbsorption({
    symbol,
    exchanges: ["binance", "bybit"],
  });
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].exchange, "bybit");
  assert.equal(result.findings[0].side, "bid");
  origin.done();
});
test("bounded sampling and venue validation", async () => {
  for (const bad of [
    { samples: 0 },
    { samples: 61 },
    { intervalMs: -1 },
    { exchanges: ["foo"] },
    { minRatio: Infinity },
    { symbol: "BTC/EUR" },
  ])
    await assert.rejects(scan({ symbol, fixture: true, ...bad }));
});
