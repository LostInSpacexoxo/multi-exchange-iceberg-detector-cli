import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { SpotClient as Htx } from "@siebly/htx-api";
import { MainClient as Binance } from "binance";
import { RestClientV5 as Bybit } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV2 as Bitget } from "bitget-api";
import {
  check,
  pair,
  type Exchange,
  type Snapshot,
  type Level,
  type Trade,
} from "./domain.js";

export const clients = {
  Gate,
  Kucoin,
  Coinbase,
  Hyperliquid,
  Kraken,
  Htx,
  Binance,
  Bybit,
  Okx,
  Bitget,
};
export const network = { timeout: 10000, maxRedirects: 0 };
export interface Rules {
  tick: Num;
  step: Num;
  minSize?: Num;
  minUsd?: Num;
}
export interface Market {
  symbol: string;
  instrument: string;
  asset?: number;
  read: () => Promise<Snapshot>;
  rules: () => Promise<Rules>;
}
type Num = number | string;
function trade(id: Num, side: string, price: Num, size: Num, time: Num): Trade {
  const direction = side.toLowerCase();
  check(direction === "buy" || direction === "sell", "Unknown trade side");
  check(id !== undefined && id !== null, "Missing trade id");
  return {
    id: String(id),
    side: direction,
    price: +price,
    size: +size,
    time: +time,
  };
}
function rows(data: Num[][]): Level[] {
  return data.map((row) => [Number(row[0]), Number(row[1])]);
}
function book(
  data: { bids: Num[][]; asks: Num[][] },
  trades: Trade[],
): Snapshot {
  return {
    time: Date.now(),
    bids: rows(data.bids),
    asks: rows(data.asks),
    trades,
  };
}
function unit(decimals?: Num) {
  check(
    decimals != null &&
      Number.isInteger(+decimals) &&
      +decimals >= 0 &&
      +decimals <= 18,
    "Invalid precision",
  );
  return "1e-" + decimals;
}
export function instruments(exchange: Exchange, symbol: string) {
  const [base, quote] = pair(symbol);
  switch (exchange) {
    case "gateio":
      return base + "_" + quote;
    case "okx":
    case "coinbase":
    case "kucoin":
      return base + "-" + quote;
    case "kraken":
      return (base === "BTC" ? "XBT" : base) + quote;
    case "htx":
      return (base + quote).toLowerCase();
    case "hyperliquid":
      return (
        (base === "BTC" ? "UBTC" : base) +
        "/" +
        (quote === "USDT" ? "USDC" : quote)
      );
    default:
      return base + quote;
  }
}

export async function market(
  exchange: Exchange,
  symbol: string,
): Promise<Market> {
  const id = instruments(exchange, symbol);
  const common = { symbol, instrument: id };
  const request = { symbol: id };
  switch (exchange) {
    case "gateio": {
      const c = new Gate({}, network),
        params = { currency_pair: id };
      return {
        ...common,
        async read() {
          const [b, t] = await Promise.all([
            c.getSpotOrderBook({ ...params, limit: 20 }),
            c.getSpotTrades({ ...params, limit: 100 }),
          ]);
          return book(
            b,
            t.map((x) =>
              trade(x.id, x.side, x.price, x.amount, x.create_time_ms),
            ),
          );
        },
        async rules() {
          const p = await c.getSpotCurrencyPair(params);
          return {
            tick: unit(p.precision),
            step: unit(p.amount_precision),
            minSize: p.min_base_amount,
            minUsd: p.min_quote_amount,
          };
        },
      };
    }
    case "kucoin": {
      const c = new Kucoin({}, network);
      return {
        ...common,
        async read() {
          const [b, t] = await Promise.all([
            c.getOrderBookLevel20(request),
            c.getTradeHistories(request),
          ]);
          return book(
            b.data,
            t.data.map((x) =>
              trade(x.sequence, x.side, x.price, x.size, x.time / 1e6),
            ),
          );
        },
        async rules() {
          const { data: p } = await c.getSymbol(request);
          return {
            tick: p.priceIncrement,
            step: p.baseIncrement,
            minSize: p.baseMinSize,
            minUsd: p.minFunds,
          };
        },
      };
    }
    case "coinbase": {
      const c = new Coinbase({}, network),
        params = { product_id: id };
      return {
        ...common,
        async read() {
          const [b, t] = await Promise.all([
            c.getPublicProductBook({ ...params, limit: 20 }),
            c.getPublicMarketTrades({ ...params, limit: 100 }),
          ]);
          const convert = (x: { price: string; size: string }) => [
            x.price,
            x.size,
          ];
          // Coinbase reports the maker's side.
          return book(
            {
              bids: b.pricebook.bids.map(convert),
              asks: b.pricebook.asks.map(convert),
            },
            t.trades.map((x) =>
              trade(
                x.trade_id,
                x.side === "BUY" ? "sell" : "buy",
                x.price,
                x.size,
                Date.parse(x.time),
              ),
            ),
          );
        },
        async rules() {
          const p = await c.getPublicProduct(params);
          return {
            tick: p.price_increment || p.quote_increment,
            step: p.base_increment,
            minSize: p.base_min_size,
            minUsd: p.quote_min_size,
          };
        },
      };
    }
    case "hyperliquid": {
      const c = new Hyperliquid({}, network);
      const meta = await c.getSpotMetadata();
      const token = (i: number) => meta.tokens.find((x) => x.index === i);
      const p = meta.universe.find(
        (x) => x.tokens.map((i) => token(i)?.name).join("/") === id,
      );
      check(p, "No matching Hyperliquid spot pair");
      const decimals = token(p.tokens[0])!.szDecimals;
      const params = { coin: p.name };
      return {
        symbol: id,
        instrument: p.name,
        asset: 10000 + p.index,
        async read() {
          const [b, t] = await Promise.all([
            c.getOrderBook(params),
            c.getRecentTrades(params),
          ]);
          const convert = (x: { px: string; sz: string }) => [x.px, x.sz];
          return book(
            { bids: b.levels[0].map(convert), asks: b.levels[1].map(convert) },
            t.map((x) =>
              trade(x.tid, x.side === "B" ? "buy" : "sell", x.px, x.sz, x.time),
            ),
          );
        },
        async rules() {
          return {
            tick: unit(8 - decimals),
            step: unit(decimals),
            minUsd: "10",
          };
        },
      };
    }
    case "kraken": {
      const c = new Kraken({}, network),
        params = { pair: id };
      return {
        ...common,
        async read() {
          const [b, t] = await Promise.all([
            c.getOrderBook({ ...params, count: 20 }),
            c.getRecentTrades({ ...params, count: 100 }),
          ]);
          const prints = Object.values(t.result).find(
            (x) => typeof x !== "string",
          )!;
          return book(
            Object.values(b.result)[0]!,
            prints.map((x) =>
              trade(
                x[6],
                x[3] === "b" ? "buy" : "sell",
                x[0],
                x[1],
                x[2] * 1000,
              ),
            ),
          );
        },
        async rules() {
          const p = Object.values((await c.getAssetPairs(params)).result)[0]!;
          return {
            tick: p.tick_size ?? unit(p.pair_decimals),
            step: unit(p.lot_decimals),
            minSize: p.ordermin,
            minUsd: p.costmin,
          };
        },
      };
    }
    case "htx": {
      const c = new Htx({}, network);
      return {
        ...common,
        async read() {
          const [b, t] = await Promise.all([
            c.getMarketDepth({ ...request, type: "step0", depth: 20 }),
            c.getHistoryTrades({ ...request, size: 50 }),
          ]);
          return book(
            b.tick,
            t.data.flatMap((g) =>
              g.data.map((x) =>
                trade(x["trade-id"], x.direction, x.price, x.amount, x.ts),
              ),
            ),
          );
        },
        async rules() {
          const p = (await c.getMarketSymbolsSettings()).data.find(
            (x) => x.symbol === id,
          )!;
          return {
            tick: unit(p.pp),
            step: unit(p.ap),
            minSize: String(p.lominoa ?? p.minoa ?? 0),
            minUsd: String(p.minov ?? 0),
          };
        },
      };
    }
    case "binance": {
      const c = new Binance({}, network);
      return {
        ...common,
        async read() {
          const [b, t] = await Promise.all([
            c.getOrderBook({ ...request, limit: 20 }),
            c.getRecentTrades({ ...request, limit: 100 }),
          ]);
          return book(
            b,
            t.map((x) =>
              trade(
                x.id,
                x.isBuyerMaker ? "sell" : "buy",
                x.price,
                x.qty,
                x.time,
              ),
            ),
          );
        },
        async rules() {
          const filters = (await c.getExchangeInfo(request)).symbols[0]!
            .filters;
          const lot = filters.find((x) => x.filterType === "LOT_SIZE")!;
          const min = filters.find(
            (x) =>
              x.filterType === "NOTIONAL" || x.filterType === "MIN_NOTIONAL",
          );
          return {
            tick: filters.find((x) => x.filterType === "PRICE_FILTER")!
              .tickSize,
            step: lot.stepSize,
            minSize: lot.minQty,
            minUsd: min?.minNotional,
          };
        },
      };
    }
    case "bybit": {
      const c = new Bybit({}, network),
        params = { ...request, category: "spot" } as const;
      return {
        ...common,
        async read() {
          const [b, t] = await Promise.all([
            c.getOrderbook({ ...params, limit: 20 }),
            c.getPublicTradingHistory({ ...params, limit: 60 }),
          ]);
          return book(
            { bids: b.result.b, asks: b.result.a },
            t.result.list.map((x) =>
              trade(x.execId, x.side, x.price, x.size, x.time),
            ),
          );
        },
        async rules() {
          const p = (await c.getInstrumentsInfo(params)).result.list[0]!;
          return {
            tick: p.priceFilter.tickSize,
            step: p.lotSizeFilter.basePrecision,
            minUsd: p.lotSizeFilter.minOrderAmt,
          };
        },
      };
    }
    case "okx": {
      const c = new Okx({}, network),
        params = { instId: id };
      return {
        ...common,
        async read() {
          const [b, t] = await Promise.all([
            c.getOrderBook({ ...params, sz: "20" }),
            c.getTrades({ ...params, limit: 100 }),
          ]);
          return book(
            b[0]!,
            t.map((x) => trade(x.tradeId, x.side, x.px, x.sz, x.ts)),
          );
        },
        async rules() {
          const p = (
            await c.getInstruments({ ...params, instType: "SPOT" })
          )[0]!;
          return { tick: p.tickSz, step: p.lotSz, minSize: p.minSz };
        },
      };
    }
    case "bitget": {
      const c = new Bitget({}, network);
      return {
        ...common,
        async read() {
          const [b, t] = await Promise.all([
            c.getSpotOrderBookDepth({ ...request, type: "step0", limit: "20" }),
            c.getSpotRecentTrades({ ...request, limit: "100" }),
          ]);
          return book(
            b.data,
            t.data.map((x) => trade(x.tradeId, x.side, x.price, x.size, x.ts)),
          );
        },
        async rules() {
          const p = (await c.getSpotSymbolInfo(request)).data[0]!;
          return {
            tick: unit(p.pricePrecision),
            step: unit(p.quantityPrecision),
            minUsd: p.minTradeUSDT,
          };
        },
      };
    }
  }
}
