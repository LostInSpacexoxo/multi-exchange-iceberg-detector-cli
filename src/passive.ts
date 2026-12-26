import { Decimal } from "decimal.js";
import {
  check,
  checkExchange,
  detect,
  InputError,
  pair,
  positive,
  type Exchange,
  type Side,
  type Snapshot,
} from "./domain.js";
import { market, type Rules, instruments } from "./markets.js";
import { collect, fixtureMarket } from "./scan.js";
import {
  cancel,
  credentials,
  notice,
  owner,
  submit,
  template,
  validId,
  type Target,
} from "./orders.js";
import { caps, owned, reserve } from "./journal.js";

export interface PassiveOptions {
  exchange: Exchange;
  symbol: string;
  side: Side;
  notionalUsd: number;
  tickOffset?: number;
  fixture?: boolean;
  live?: boolean;
}
export interface CancelOptions {
  exchange: Exchange;
  orderId: string;
  live?: boolean;
}

const Money = Decimal.clone({ precision: 50 });
export function priceOrder(
  series: Snapshot[],
  rules: Rules,
  exchange: Exchange,
  side: Side,
  usd: number,
  offset: number,
) {
  const buy = side === "buy";
  const signal = detect(series).find((x) => x.side === (buy ? "bid" : "ask"));
  check(signal, "No qualifying resting level on this side");
  const current = series.at(-1)!;
  const opposite = buy
    ? Math.min(...current.asks.map((x) => x[0]))
    : Math.max(...current.bids.map((x) => x[0]));
  let tick = new Money(rules.tick);
  const step = new Money(rules.step);
  check(
    tick.isPositive() &&
      tick.isFinite() &&
      !tick.isZero() &&
      step.gt(0) &&
      step.isFinite(),
    "Invalid market increments",
  );
  if (exchange === "hyperliquid") {
    // Spot prices allow five significant figures or any integer.
    tick = Money.max(
      tick,
      new Money(10).pow(Math.min(0, new Money(signal.price).e - 4)),
    );
  }
  const base = new Money(signal.price);
  check(base.mod(tick).eq(0), "Invalid tick for resting level");
  const desired = base.plus(tick.times(buy ? offset : -offset));
  const bound = new Money(opposite).div(tick);
  const limit = (buy ? bound.ceil().minus(1) : bound.floor().plus(1)).times(
    tick,
  );
  const price = buy ? Money.min(desired, limit) : Money.max(desired, limit);
  check(
    price.gt(0) &&
      (buy
        ? price.lt(opposite) && price.gte(base)
        : price.gt(opposite) && price.lte(base)),
    "Would cross book",
  );
  const size = new Money(usd).div(price).div(step).floor().times(step);
  const actual = price.times(size);
  check(
    size.gt(0) &&
      size.gte(rules.minSize ?? 0) &&
      actual.gte(rules.minUsd ?? 0) &&
      actual.lte(usd),
    "Outside size or notional limits",
  );
  return {
    signal,
    price: price.toFixed(),
    size: size.toFixed(),
    notionalUsd: actual.toFixed(),
  };
}

export async function planPassive({
  exchange,
  symbol,
  side,
  notionalUsd,
  tickOffset = 1,
  fixture = false,
  live = false,
}: PassiveOptions) {
  checkExchange(exchange);
  pair(symbol);
  check(side === "buy" || side === "sell", "Expected buy or sell");
  check(
    positive(notionalUsd) && notionalUsd <= caps.orderUsd,
    "Expected positive notional up to $" + caps.orderUsd,
  );
  check(
    Number.isInteger(tickOffset) && tickOffset >= 0 && tickOffset <= 10,
    "Expected 0–10 ticks",
  );
  check(
    typeof live === "boolean" &&
      typeof fixture === "boolean" &&
      !(fixture && live),
    "Live cannot use fixtures",
  );
  if (live && exchange === "hyperliquid")
    check(
      symbol === instruments(exchange, symbol),
      "Specify the exact Hyperliquid spot pair for live orders",
    );
  const auth = live ? credentials(exchange) : undefined;
  try {
    const source = fixture
      ? fixtureMarket(exchange, symbol)
      : await market(exchange, symbol);
    const rules = await source.rules();
    const series = await collect(source, 3, fixture ? 0 : 800);
    const details = priceOrder(
      series,
      rules,
      exchange,
      side,
      notionalUsd,
      tickOffset,
    );
    const target: Target = {
      exchange,
      instrument: source.instrument,
      asset: source.asset,
    };
    const order = template(target, side, details.price, details.size);
    const orderId = auth
      ? await reserve(target, owner(auth), notionalUsd, () =>
          submit(
            template(target, side, details.price, details.size, auth.account),
            auth,
          ),
        )
      : undefined;
    return {
      ...order,
      ...details,
      symbol: source.symbol,
      fixture,
      dryRun: !live,
      orderId,
      caps,
      notice: exchange === "hyperliquid" ? notice : undefined,
    };
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(
      "Unable to prepare order. Check market data and journal.",
    );
  }
}
export async function cancelOwned({
  exchange,
  orderId,
  live = false,
}: CancelOptions) {
  checkExchange(exchange);
  check(validId(orderId) && typeof live === "boolean", "Invalid cancellation");
  const auth = live ? credentials(exchange) : undefined;
  return owned(
    exchange,
    orderId,
    auth
      ? { owner: owner(auth), send: (entry) => cancel(entry, orderId, auth) }
      : undefined,
  );
}
