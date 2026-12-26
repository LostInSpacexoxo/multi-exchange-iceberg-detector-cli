import test from "node:test";
import assert from "node:assert/strict";
import nock from "nock";
import { detect, exchanges } from "../dist/index.js";
import { market } from "../dist/markets.js";
nock.disableNetConnect();
const now = Date.now();
const bids = [["100", "1"]],
  asks = [["101", "1"]],
  depth = { bids, asks };
const trade = { price: "100", size: "2", side: "sell" };
const kucoin = (data) => ({ code: "200000", data });
const kraken = (result) => ({ error: [], result });
const okx = (item) => ({ code: "0", msg: "", data: [item] });
const bybit = (result) => ({ retCode: 0, result });
const bitget = (data) => ({ code: "00000", data });
const responses = {
  gateio: {
    "/spot/order_book": depth,
    "/spot/trades": [
      { ...trade, id: "1", amount: "2", create_time_ms: String(now) },
    ],
    "/spot/currency_pairs/BTC_USDT": { precision: 1, amount_precision: 5 },
  },
  kucoin: {
    "/market/orderbook/level2_20": kucoin(depth),
    "/market/histories": kucoin([{ ...trade, sequence: "1", time: now * 1e6 }]),
    "/symbols/BTC-USDT": kucoin({
      priceIncrement: "0.1",
      baseIncrement: "0.00001",
    }),
  },
  coinbase: {
    "/market/product_book": {
      pricebook: {
        bids: [{ price: "100", size: "1" }],
        asks: [{ price: "101", size: "1" }],
      },
    },
    "/market/products/BTC-USDT/ticker": {
      trades: [
        {
          ...trade,
          side: "BUY",
          trade_id: "1",
          time: new Date(now).toISOString(),
        },
      ],
    },
    "/market/products/BTC-USDT": {
      price_increment: "0.1",
      base_increment: "0.00001",
    },
  },
  hyperliquid: {
    spotMeta: {
      universe: [{ index: 142, name: "@142", tokens: [1, 0] }],
      tokens: [
        { index: 0, name: "USDC" },
        { index: 1, name: "UBTC", szDecimals: 5 },
      ],
    },
    allPerpMetas: [{ universe: [] }],
    perpDexs: [null],
    l2Book: {
      coin: "@142",
      levels: [[{ px: "100", sz: "1" }], [{ px: "101", sz: "1" }]],
    },
    recentTrades: [{ tid: 1, px: "100", sz: "2", side: "A", time: now }],
  },
  kraken: {
    "/public/Depth": kraken({ XBTUSDT: depth }),
    "/public/Trades": kraken({
      last: "1",
      XBTUSDT: [["100", "2", now / 1000, "s", "l", "", 1]],
    }),
    "/public/AssetPairs": kraken({
      XBTUSDT: { lot_decimals: 5, pair_decimals: 1 },
    }),
  },
  htx: {
    "/market/depth": { status: "ok", tick: depth },
    "/market/history/trade": {
      status: "ok",
      data: [
        {
          data: [
            {
              "trade-id": 1,
              amount: 2,
              price: 100,
              direction: "sell",
              ts: now,
            },
          ],
        },
      ],
    },
    "/settings/common/market-symbols": {
      status: "ok",
      data: [{ symbol: "btcusdt", pp: 1, ap: 5 }],
    },
  },
  binance: {
    "/depth": depth,
    "/trades": [
      { id: 1, isBuyerMaker: true, qty: "2", price: "100", time: now },
    ],
    "/exchangeInfo": {
      symbols: [
        {
          filters: [
            { filterType: "LOT_SIZE", stepSize: "0.00001" },
            { filterType: "PRICE_FILTER", tickSize: "0.1" },
          ],
        },
      ],
    },
  },
  bybit: {
    "/market/orderbook": bybit({ b: bids, a: asks }),
    "/market/recent-trade": bybit({
      list: [{ ...trade, side: "Sell", execId: "1", time: now }],
    }),
    "/market/instruments-info": bybit({
      list: [
        {
          priceFilter: { tickSize: "0.1" },
          lotSizeFilter: { basePrecision: "0.00001" },
        },
      ],
    }),
  },
  okx: {
    "/market/books": okx(depth),
    "/market/trades": okx({
      tradeId: "1",
      side: "sell",
      px: "100",
      sz: "2",
      ts: String(now),
    }),
    "/public/instruments": okx({ tickSz: "0.1", lotSz: "0.00001" }),
  },
  bitget: {
    "/spot/market/orderbook": bitget(depth),
    "/spot/market/fills": bitget([{ ...trade, tradeId: "1", ts: String(now) }]),
    "/spot/public/symbols": bitget([
      { pricePrecision: "1", quantityPrecision: "5" },
    ]),
  },
};
for (const exchange of exchanges)
  test(exchange + " keyless SDK book, prints and increments", async (t) => {
    const routes = responses[exchange];
    const seen = new Set();
    t.after(() => nock.cleanAll());
    const scope = nock(/https:\/\/.+/).persist();
    function reply(path, body) {
      const url = new URL(path, "https://mock.invalid");
      for (const key of [
        "authorization",
        "kc-api-key",
        "api-key",
        "access-key",
        "key",
        "x-mbx-apikey",
        "x-bapi-api-key",
        "ok-access-key",
      ])
        assert.ok(!this.req.headers[key]);
      if (exchange === "htx")
        assert.equal(url.searchParams.has("symbols"), false);
      const name =
        exchange === "hyperliquid"
          ? body.type
          : Object.keys(routes).find((key) => url.pathname.endsWith(key));
      if (exchange === "hyperliquid" && body.coin)
        assert.equal(body.coin, "@142");
      assert.ok(routes[name], url.pathname);
      seen.add(name);
      return [200, routes[name]];
    }
    if (exchange === "hyperliquid") scope.post("/info").reply(reply);
    else scope.get(/.*/).reply(reply);
    const source = await market(exchange, "BTC/USDT");
    const [s, rules] = await Promise.all([source.read(), source.rules()]);
    const [signal] = detect([s]);
    assert.equal(signal.side, "bid");
    assert.equal(signal.ratio, 2);
    assert.equal(+rules.step, 0.00001);
    assert.equal(+rules.tick, exchange === "hyperliquid" ? 0.001 : 0.1);
    assert.equal(seen.size, Object.keys(routes).length);
  });
