import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import nock from "nock";
import { planPassive, cancelOwned, exchanges } from "../dist/index.js";
import { priceOrder } from "../dist/passive.js";
import { reserve, owned } from "../dist/journal.js";

nock.disableNetConnect();
const options = {
  symbol: "BTC/USDT",
  side: "buy",
  notionalUsd: 50,
  exchange: "binance",
  fixture: true,
};
test("both sides have post-only dry runs across all exchanges", async () => {
  for (const exchange of exchanges) {
    for (const side of ["buy", "sell"]) {
      const p = await planPassive({ ...options, exchange, side });
      assert.equal(p.dryRun, true);
      assert.ok(p.payload);
      assert.equal(p.signal.side, side === "buy" ? "bid" : "ask");
      assert.ok(+p.notionalUsd <= 50 && +p.notionalUsd > 49);
      assert.equal(
        +p.price,
        side === "buy"
          ? exchange === "hyperliquid"
            ? 60001
            : 60000.1
          : exchange === "hyperliquid"
            ? 60004
            : 60004.9,
      );
    }
  }
});
test("risk and input guards run before any IO", async () => {
  for (const bad of [
    { side: "long" },
    { live: true },
    { live: "false" },
    { tickOffset: 1.5 },
    { tickOffset: -1 },
    { notionalUsd: 101 },
    { notionalUsd: 0 },
    { notionalUsd: 1 },
    { notionalUsd: NaN },
  ]) {
    await assert.rejects(planPassive({ ...options, ...bad }));
  }
  delete process.env.BINANCE_API_KEY;
  await assert.rejects(
    planPassive({ ...options, fixture: false, live: true }),
    /BINANCE_API_KEY/,
  );
  await assert.rejects(
    planPassive({
      ...options,
      exchange: "hyperliquid",
      fixture: false,
      live: true,
    }),
    /exact/,
  );
});
test("tick improvement never crosses, lot rounding floors and missing signal fails closed", () => {
  const s = {
    time: 1,
    bids: [[100, 1]],
    asks: [[100.1, 1]],
    trades: [{ id: "a", price: 100, side: "sell", time: 1, size: 2 }],
  };
  const rules = { tick: "0.1", step: "0.03" };
  const p = priceOrder([s], rules, "kraken", "buy", 50, 1);
  assert.equal(p.price, "100");
  assert.equal(p.size, "0.48");
  assert.throws(
    () => priceOrder([s], rules, "kraken", "sell", 50, 1),
    /No qualifying/,
  );
});
const target = { exchange: "binance", instrument: "BTCUSDT" };
const fingerprint = randomBytes(32).toString("hex");
function sandbox(t) {
  const home = process.env.HOME;
  process.env.HOME = mkdtempSync(join(tmpdir(), "detector-"));
  t.after(() => {
    rmSync(process.env.HOME, { recursive: true });
    process.env.HOME = home;
  });
  return join(process.env.HOME, ".iceberg-detector", "orders.json");
}
test("reserve before submission, serialize concurrent writers, retain ambiguous slots and reject corrupt journals", async (t) => {
  const file = sandbox(t);
  let count = 0;
  const send = async () => String(++count);
  const first = reserve(target, fingerprint, 20, send);
  await assert.rejects(reserve(target, fingerprint, 20, send), /locked/);
  await first;
  await assert.rejects(
    reserve(target, fingerprint, 20, async () => {
      throw Error();
    }),
    /retained/,
  );
  await reserve(target, fingerprint, 20, send);
  await assert.rejects(reserve(target, fingerprint, 20, send), /Open order/);
  assert.equal(count, 2);
  writeFileSync(file, "[{}]");
  await assert.rejects(reserve(target, fingerprint, 20, send));
  assert.equal(count, 2);
});
test("cancellation never refunds rolling hour or day budgets", async (t) => {
  const file = sandbox(t);
  const send = async () => true;
  for (let i = 1; i <= 5; i++) {
    const id = await reserve(target, fingerprint, 100, async () => String(i));
    await owned("binance", id, { owner: fingerprint, send });
    if (i === 2)
      await assert.rejects(reserve(target, fingerprint, 1, send), /Hourly/);
    const entries = JSON.parse(readFileSync(file, "utf8"));
    if (i % 2 === 0) for (const entry of entries) entry.time -= 3600001;
    writeFileSync(file, JSON.stringify(entries));
  }
  await assert.rejects(reserve(target, fingerprint, 10, send), /Daily/);
});
test("owned-only dry and signed cancellations bind account, symbol and ID", async (t) => {
  const file = sandbox(t);
  const key = randomBytes(16).toString("hex");
  process.env.BINANCE_API_KEY = key;
  process.env.BINANCE_API_SECRET = randomBytes(16).toString("hex");
  const venue = nock("https://api.binance.com");
  venue
    .get("/api/v3/exchangeInfo")
    .query(true)
    .reply(200, {
      symbols: [
        {
          filters: [
            { filterType: "PRICE_FILTER", tickSize: "0.1" },
            { filterType: "LOT_SIZE", stepSize: "0.01" },
          ],
        },
      ],
    });
  venue
    .get("/api/v3/depth")
    .query(true)
    .times(3)
    .reply(200, { bids: [["100", "1"]], asks: [["101", "1"]] });
  venue
    .get("/api/v3/trades")
    .query(true)
    .times(3)
    .reply(200, [
      { id: 10, time: Date.now(), price: "100", qty: "2", isBuyerMaker: true },
    ]);
  venue.post("/api/v3/order").query(true).reply(200, { orderId: 123 });
  const placed = await planPassive({ ...options, fixture: false, live: true });
  venue.done();
  assert.equal(placed.orderId, "123");
  assert.equal(placed.dryRun, false);
  assert.equal(placed.payload.price, "100.1");
  assert.equal(placed.payload.quantity, "0.49");
  assert.ok(!JSON.stringify(placed).includes(key));
  const opts = { exchange: "binance", orderId: "123" };
  assert.ok((await cancelOwned(opts)).dryRun);
  await assert.rejects(
    cancelOwned({ ...opts, orderId: "124", live: true }),
    /owned/,
  );
  process.env.BINANCE_API_KEY = randomBytes(16).toString("hex");
  await assert.rejects(cancelOwned({ ...opts, live: true }), /owned/);
  process.env.BINANCE_API_KEY = key;
  const api = nock("https://api.binance.com");
  api
    .delete("/api/v3/order")
    .query(
      (q) => q.orderId === "123" && q.symbol === "BTCUSDT" && !!q.signature,
    )
    .reply(200, { orderId: 123, status: "CANCELED" });
  assert.equal((await cancelOwned({ ...opts, live: true })).dryRun, false);
  api.done();
  await assert.rejects(cancelOwned(opts), /owned/);
  assert.ok(!readFileSync(file, "utf8").includes(key));
});

test("live paths refuse SDK tracing before credentials are accessed", async (t) => {
  process.env.CBTRACE = "1";
  t.after(() => delete process.env.CBTRACE);
  await assert.rejects(
    planPassive({
      ...options,
      exchange: "coinbase",
      fixture: false,
      live: true,
    }),
    /tracing/,
  );
});
test("ambiguous IDs and unconfirmed cancellations never release a slot", async (t) => {
  sandbox(t);
  const send = async () => "123";
  await reserve(target, fingerprint, 10, send);
  await assert.rejects(
    owned("binance", "123", { owner: fingerprint, send: async () => false }),
    /unconfirmed/,
  );
  await reserve({ ...target, instrument: "ETHUSDT" }, fingerprint, 10, send);
  await assert.rejects(
    owned("binance", "123", { owner: fingerprint, send: async () => true }),
    /Ambiguous/,
  );
});
