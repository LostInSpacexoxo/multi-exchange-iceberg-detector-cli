import { setTimeout as delay } from "node:timers/promises";
import {
  check,
  checkExchange,
  detect,
  exchanges,
  pair,
  rank,
  type Exchange,
  type Signal,
  type Snapshot,
  type Trade,
} from "./domain.js";
import { market, instruments, type Market } from "./markets.js";

export interface ScanOptions {
  symbol: string;
  exchanges?: readonly Exchange[];
  fixture?: boolean;
  samples?: number;
  intervalMs?: number;
  minRatio?: number;
}
export interface Finding extends Signal {
  exchange: Exchange;
  symbol: string;
}
export interface Report {
  fixture: boolean;
  findings: Finding[];
  errors: { exchange: Exchange; message: string }[];
}

export function fixtureMarket(exchange: Exchange, symbol: string): Market {
  const hyper = exchange === "hyperliquid";
  const factor = 1 + exchanges.indexOf(exchange) / 30;
  let index = 0;
  const trades: Trade[] = [];
  return {
    symbol: hyper ? instruments(exchange, symbol) : symbol,
    instrument: hyper ? "@142" : instruments(exchange, symbol),
    asset: hyper ? 10142 : undefined,
    async rules() {
      return { tick: hyper ? "1" : "0.1", step: "0.00001", minUsd: "10" };
    },
    async read() {
      const time = 1700000000000 + index * 800;
      for (const side of ["sell", "buy"] as const) {
        for (let j = 0; j < 2; j++)
          trades.push({
            time,
            id: side + index + "-" + j,
            side,
            price: side === "sell" ? 60000 : 60005,
            size: side === "sell" ? 0.02 : 0.01,
          });
      }
      index++;
      return {
        time,
        bids: [
          [60000, 0.02 * factor],
          [59999, 2],
        ],
        asks: [
          [60005, 0.01 * factor],
          [60006, 2],
        ],
        trades: [...trades],
      };
    },
  };
}
export async function collect(
  source: Market,
  samples: number,
  interval: number,
) {
  const series: Snapshot[] = [];
  for (let i = 0; i < samples; i++) {
    if (i && interval) await delay(interval);
    series.push(await source.read());
  }
  return series;
}
export async function scan({
  symbol,
  exchanges: venues = exchanges,
  fixture = false,
  samples = 3,
  intervalMs = 800,
  minRatio,
}: ScanOptions): Promise<Report> {
  pair(symbol);
  check(
    venues.length && venues.length === new Set(venues).size,
    "Expected unique exchanges",
  );
  venues.forEach(checkExchange);
  check(
    Number.isInteger(samples) && samples >= 1 && samples <= 60,
    "Expected 1–60 samples",
  );
  check(
    Number.isInteger(intervalMs) && intervalMs >= 0 && intervalMs <= 60000,
    "Expected 0–60000 ms",
  );
  check(
    minRatio === undefined || (Number.isFinite(minRatio) && minRatio >= 0),
    "Invalid minimum ratio",
  );
  const results = await Promise.all(
    venues.map(async (exchange) => {
      try {
        const source = fixture
          ? fixtureMarket(exchange, symbol)
          : await market(exchange, symbol);
        const series = await collect(source, samples, fixture ? 0 : intervalMs);
        return detect(series, minRatio).map((signal) => ({
          exchange,
          symbol: source.symbol,
          ...signal,
        }));
      } catch {
        return { exchange, message: "Public data unavailable or invalid" };
      }
    }),
  );
  const findings: Finding[] = [],
    errors: Report["errors"] = [];
  for (const result of results)
    if (Array.isArray(result)) findings.push(...result);
    else errors.push(result);
  return { fixture, findings: findings.sort(rank), errors };
}
export function tapeAbsorption(
  options: Omit<ScanOptions, "samples" | "intervalMs">,
) {
  return scan({ ...options, samples: 1, intervalMs: 0 });
}
