import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { check, type Exchange, type Side } from "./domain.js";
import { clients, network } from "./clients.js";

export const notice =
  "Hyperliquid SDK attempts SIEBLY referral and uses a 0.1% builder fee when approved. A main wallet may automatically approve the fee.";
export interface Target {
  exchange: Exchange;
  instrument: string;
  asset?: number;
}
function env(name: string) {
  const value = process.env[name]?.trim();
  check(value, "Missing " + name);
  return value;
}
// SDK trace switches are read at module load and can print signed request headers.
function tracing() {
  return [
    "BITGETTRACE",
    "BYBITTRACE",
    "HTXTRACE",
    "KRAKENTRACE",
    "CBTRACE",
    "KUCOINTRACE",
    "GATETRACE",
    "NODE_DEBUG",
  ].some((key) => !!process.env[key]);
}
const loadedWithTracing = tracing();
export function credentials(exchange: Exchange) {
  check(
    !loadedWithTracing && !tracing(),
    "Disable SDK and Node tracing before live use",
  );
  if (exchange === "hyperliquid") {
    const privateKey = env("HYPERLIQUID_PRIVATE_KEY");
    return { apiKey: "", apiSecret: "", privateKey };
  }
  const prefix = exchange.toUpperCase();
  const apiKey = env(prefix + "_API_KEY"),
    apiSecret = env(prefix + "_API_SECRET");
  const pass = ["kucoin", "okx", "bitget"].includes(exchange)
    ? env(prefix + "_API_PASSPHRASE")
    : undefined;
  const account = exchange === "htx" ? env("HTX_ACCOUNT_ID") : undefined;
  if (account) check(/^\d+$/.test(account), "Invalid HTX account");
  return { apiKey, apiSecret, apiPass: pass, apiPassphrase: pass, account };
}
type Auth = ReturnType<typeof credentials>;
export function owner(auth: Auth) {
  return createHash("sha256")
    .update(JSON.stringify([auth.apiKey || auth.privateKey, auth.account]))
    .digest("hex");
}

// Supply only trading parameters. Each SDK adds its own attribution during submission.
export function template(
  { exchange, instrument: symbol, asset }: Target,
  side: Side,
  price: string,
  size: string,
  account = "<HTX_ACCOUNT_ID>",
) {
  const upper = side === "buy" ? "BUY" : "SELL";
  switch (exchange) {
    case "gateio":
      return {
        exchange,
        payload: {
          currency_pair: symbol,
          side,
          type: "limit",
          account: "spot",
          amount: size,
          price,
          time_in_force: "poc",
        },
      } as const;
    case "kucoin":
      return {
        exchange,
        payload: { symbol, side, type: "limit", size, price, postOnly: true },
      } as const;
    case "coinbase":
      return {
        exchange,
        payload: {
          product_id: symbol,
          side: upper,
          order_configuration: {
            limit_limit_gtc: {
              base_size: size,
              limit_price: price,
              post_only: true,
            },
          },
        },
      } as const;
    case "hyperliquid":
      check(
        asset &&
          Number.isSafeInteger(asset) &&
          asset >= 10000 &&
          asset < 100000,
        "Invalid spot asset",
      );
      return {
        exchange,
        payload: { symbol: asset, side, size, price, postOnly: true },
      } as const;
    case "kraken":
      return {
        exchange,
        payload: {
          pair: symbol,
          type: side,
          ordertype: "limit",
          volume: size,
          price,
          oflags: "post",
        },
      } as const;
    case "htx":
      return {
        exchange,
        payload: {
          "account-id": account,
          symbol,
          type: `${side}-limit-maker`,
          amount: size,
          price,
        },
      } as const;
    case "binance":
      return {
        exchange,
        payload: {
          symbol,
          side: upper,
          type: "LIMIT_MAKER",
          quantity: size,
          price,
        },
      } as const;
    case "bybit":
      return {
        exchange,
        payload: {
          category: "spot",
          symbol,
          side: side === "buy" ? "Buy" : "Sell",
          orderType: "Limit",
          qty: size,
          price,
          timeInForce: "PostOnly",
          isLeverage: 0,
        },
      } as const;
    case "okx":
      return {
        exchange,
        payload: {
          instId: symbol,
          tdMode: "cash",
          side,
          ordType: "post_only",
          sz: size,
          px: price,
        },
      } as const;
    case "bitget":
      return {
        exchange,
        payload: {
          symbol,
          side,
          orderType: "limit",
          force: "post_only",
          size,
          price,
        },
      } as const;
  }
}
export type Template = ReturnType<typeof template>;
export function validId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}
export async function submit(order: Template, auth: Auth): Promise<string> {
  let id: unknown;
  const { exchange, payload } = order;
  switch (exchange) {
    case "gateio":
      id = (
        await new clients.Gate(auth, network).submitSpotOrder({ ...payload })
      ).id;
      break;
    case "kucoin":
      id = (
        await new clients.Kucoin(auth, network).submitHFOrder({ ...payload })
      ).data.orderId;
      break;
    case "coinbase": {
      const c = new clients.Coinbase(
        { ...auth, apiSecret: auth.apiSecret.replaceAll("\\n", "\n") },
        network,
      );
      const r = await c.submitOrder({ ...payload });
      if (r.success) id = r.success_response?.order_id;
      break;
    }
    case "hyperliquid": {
      const r = await new clients.Hyperliquid(auth, network).submitLimitOrder({
        ...payload,
      });
      if (r.status === "ok") {
        const status = r.response.data.statuses[0];
        if (status && "resting" in status) id = status.resting.oid;
      }
      break;
    }
    case "kraken":
      id = (await new clients.Kraken(auth, network).submitOrder({ ...payload }))
        .result.txid[0];
      break;
    case "htx":
      id = (await new clients.Htx(auth, network).submitOrder({ ...payload }))
        .data;
      break;
    case "binance":
      id = (
        await new clients.Binance(
          { api_key: auth.apiKey, api_secret: auth.apiSecret },
          network,
        ).submitNewOrder({ ...payload })
      ).orderId;
      break;
    case "bybit": {
      const r = await new clients.Bybit(
        { key: auth.apiKey, secret: auth.apiSecret },
        network,
      ).submitOrder({ ...payload });
      if (r.retCode === 0) id = r.result.orderId;
      break;
    }
    case "okx": {
      const [r] = await new clients.Okx(auth, network).submitOrder({
        ...payload,
      });
      if (r && String(r.sCode) === "0") id = r.ordId;
      break;
    }
    case "bitget":
      id = (
        await new clients.Bitget(auth, network).spotSubmitOrder({ ...payload })
      ).data.orderId;
      break;
  }
  if (typeof id === "number" && Number.isSafeInteger(id)) id = String(id);
  check(validId(id), "Unconfirmed order");
  return id;
}

// Some venues acknowledge cancellation asynchronously. Keep the reservation until confirmed.
async function confirm(read: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await delay(350);
    if (await read()) return true;
  }
  return false;
}
export async function cancel(
  { exchange, instrument: symbol, asset }: Target,
  orderId: string,
  auth: Auth,
): Promise<boolean> {
  switch (exchange) {
    case "gateio": {
      const r = await new clients.Gate(auth, network).cancelSpotOrder({
        order_id: orderId,
        currency_pair: symbol,
        account: "spot",
      });
      return r.id === orderId && r.status === "cancelled";
    }
    case "kucoin": {
      const r = await new clients.Kucoin(auth, network).cancelHFOrderSync({
        orderId,
        symbol,
      });
      return r.data.orderId === orderId && Number(r.data.remainSize) === 0;
    }
    case "coinbase": {
      const c = new clients.Coinbase(
        { ...auth, apiSecret: auth.apiSecret.replaceAll("\\n", "\n") },
        network,
      );
      const [r] = (await c.cancelOrders({ order_ids: [orderId] })).results;
      return (
        r?.success === true &&
        r.order_id === orderId &&
        confirm(
          async () =>
            (await c.getOrder({ order_id: orderId })).order.status ===
            "CANCELLED",
        )
      );
    }
    case "hyperliquid": {
      check(
        asset && Number.isSafeInteger(+orderId) && String(+orderId) === orderId,
        "Invalid cancel",
      );
      const r = await new clients.Hyperliquid(auth, network).cancelOrders({
        cancels: [{ a: asset, o: +orderId }],
      });
      return r.status === "ok" && r.response.data.statuses[0] === "success";
    }
    case "kraken": {
      const r = await new clients.Kraken(auth, network).cancelOrder({
        txid: orderId,
      });
      return r.result.count === 1 && !r.result.pending;
    }
    case "htx": {
      const c = new clients.Htx(auth, network);
      const r = await c.cancelOrderById({ orderId, symbol });
      return (
        r.data === orderId &&
        confirm(async () =>
          ["canceled", "partial-canceled"].includes(
            (await c.getOrder({ orderId })).data.state,
          ),
        )
      );
    }
    case "binance": {
      const r = await new clients.Binance(
        { api_key: auth.apiKey, api_secret: auth.apiSecret },
        network,
      ).cancelOrder({ orderId, symbol });
      return String(r.orderId) === orderId && r.status === "CANCELED";
    }
    case "bybit": {
      const c = new clients.Bybit(
        { key: auth.apiKey, secret: auth.apiSecret },
        network,
      );
      const params = { orderId, symbol, category: "spot" } as const;
      const r = await c.cancelOrder(params);
      return (
        r.retCode === 0 &&
        r.result.orderId === orderId &&
        confirm(async () =>
          (await c.getHistoricOrders(params)).result.list.some(
            (x) =>
              x.orderId === orderId &&
              ["Cancelled", "PartiallyFilledCanceled"].includes(x.orderStatus),
          ),
        )
      );
    }
    case "okx": {
      const c = new clients.Okx(auth, network),
        params = { instId: symbol, ordId: orderId };
      const [r] = await c.cancelOrder(params);
      return (
        r?.sCode === "0" &&
        r.ordId === orderId &&
        confirm(async () =>
          (await c.getOrderDetails(params)).some(
            (x) => x.ordId === orderId && x.state === "canceled",
          ),
        )
      );
    }
    case "bitget": {
      const c = new clients.Bitget(auth, network);
      const r = await c.spotCancelOrder({ symbol, orderId });
      return (
        r.data.orderId === orderId &&
        confirm(async () =>
          (await c.getSpotOrder({ orderId })).data.some(
            (x) => x.orderId === orderId && x.status === "cancelled",
          ),
        )
      );
    }
  }
}
