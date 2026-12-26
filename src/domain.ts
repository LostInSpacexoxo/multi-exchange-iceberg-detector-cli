export const exchanges = Object.freeze([
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const);
export type Exchange = (typeof exchanges)[number];
export type Side = "buy" | "sell";
export type Level = readonly [price: number, size: number];
export interface Trade {
  id: string;
  side: Side;
  price: number;
  size: number;
  time: number;
}
export interface Snapshot {
  time: number;
  bids: Level[];
  asks: Level[];
  trades: Trade[];
}
export interface Signal {
  side: "bid" | "ask";
  price: number;
  displayed: number;
  executed: number;
  prints: number;
  refills: number;
  ratio: number;
  hiddenRatio: number;
  absorbedUsd: number;
  confidence: number;
}
export class InputError extends Error {}
export function check(value: unknown, message: string): asserts value {
  if (!value) throw new InputError(message);
}
export function positive(n: number) {
  return Number.isFinite(n) && n > 0;
}
export function checkExchange(exchange: Exchange) {
  check(exchanges.includes(exchange), "Unknown exchange");
}
export function pair(symbol: string) {
  check(
    typeof symbol === "string" &&
      /^[A-Z0-9]{1,16}\/(USD|USDC|USDT)$/.test(symbol) &&
      !symbol.includes("\n"),
    "Expected BASE/USD, BASE/USDT or BASE/USDC",
  );
  return symbol.split("/") as [string, string];
}
export function rank(a: Signal, b: Signal) {
  return b.confidence - a.confidence || b.absorbedUsd - a.absorbedUsd;
}
function validate(s: Snapshot) {
  check(positive(s.time) && s.bids.length && s.asks.length, "Incomplete book");
  for (const levels of [s.bids, s.asks]) {
    const prices = new Set<number>();
    for (const [p, q] of levels) {
      check(positive(p) && positive(q) && !prices.has(p), "Invalid level");
      prices.add(p);
    }
  }
  check(
    Math.max(...s.bids.map((x) => x[0])) < Math.min(...s.asks.map((x) => x[0])),
    "Crossed book",
  );
  for (const t of s.trades)
    check(
      t.id &&
        positive(t.price) &&
        positive(t.size) &&
        positive(t.time) &&
        ["buy", "sell"].includes(t.side),
      "Invalid trade",
    );
}

/** Tape sides are takers. Only uninterrupted levels still resting in the last book qualify. */
export function detect(
  series: readonly Snapshot[],
  minRatio?: number,
): Signal[] {
  check(series.length, "No samples");
  check(
    minRatio === undefined || (Number.isFinite(minRatio) && minRatio >= 0),
    "Invalid minimum ratio",
  );
  const seen = new Set<string>();
  type State = {
    displayed: number;
    executed: number;
    prints: number;
    refills: number;
    samples: number;
  };
  let levels = new Map<string, State>();
  let last = 0;
  const result: Signal[] = [];
  for (const s of series) {
    validate(s);
    check(s.time >= last, "Out-of-order book");
    const flow = new Map<string, { size: number; prints: number }>();
    for (const t of s.trades) {
      if (seen.has(t.id) || t.time < s.time - 60000 || t.time > s.time + 5000)
        continue;
      seen.add(t.id);
      const key = (t.side === "buy" ? "ask" : "bid") + t.price;
      const f = flow.get(key) ?? { size: 0, prints: 0 };
      f.size += t.size;
      f.prints++;
      flow.set(key, f);
    }
    const next = new Map<string, State>();
    for (const side of ["bid", "ask"] as const) {
      for (const [price, displayed] of side === "bid" ? s.bids : s.asks) {
        const key = side + price,
          prev = levels.get(key),
          delta = flow.get(key);
        const executed = (prev?.executed ?? 0) + (delta?.size ?? 0);
        // New flow that should have depleted the prior queue implies replenishment.
        const expected = Math.max(
          0,
          (prev?.displayed ?? 0) - (delta?.size ?? 0),
        );
        const refill =
          prev && displayed > expected + prev.displayed * 1e-12 ? 1 : 0;
        next.set(key, {
          displayed,
          executed,
          prints: (prev?.prints ?? 0) + (delta?.prints ?? 0),
          refills: (prev?.refills ?? 0) + refill,
          samples: (prev?.samples ?? 0) + 1,
        });
      }
    }
    levels = next;
    last = s.time;
  }
  for (const [key, { samples, ...state }] of levels) {
    const side = key.startsWith("bid") ? "bid" : "ask",
      price = Number(key.slice(3));
    const { executed, displayed, prints, refills } = state;
    const ratio = executed / displayed,
      absorbedUsd = price * executed;
    check(
      Number.isFinite(ratio) && Number.isFinite(absorbedUsd),
      "Volume overflow",
    );
    if (minRatio !== undefined && ratio < minRatio) continue;
    if (
      !(executed > 0 && ratio >= (minRatio ?? 1.5)) &&
      refills < 2 &&
      !(samples > 1 && prints >= 3)
    )
      continue;
    const confidence = Math.round(
      Math.min(50, ratio * 10) +
        Math.min(20, prints * 5) +
        Math.min(30, refills * 20),
    );
    result.push({
      ...state,
      price,
      side,
      ratio,
      hiddenRatio: Math.max(0, ratio - 1),
      absorbedUsd,
      confidence,
    });
  }
  return result.sort(rank);
}
