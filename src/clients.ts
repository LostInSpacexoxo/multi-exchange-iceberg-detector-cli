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
