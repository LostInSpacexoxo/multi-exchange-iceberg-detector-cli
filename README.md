# multi-exchange-iceberg-detector-cli

Rank possible hidden spot liquidity by comparing public trades with resting orders across ten exchanges. Start with a synthetic scan. Requires Node.js 22.18+ and npm.

```sh
npm install multi-exchange-iceberg-detector-cli
npx multi-exchange-iceberg-detector-cli scan --symbol BTC/USDT --fixture
```

> **Hyperliquid referral and 0.1% builder fee**
> On live orders and cancellations, the [Hyperliquid SDK](https://github.com/sieblyio/hyperliquid-api#referral--builder-codes-4-fee-discount) attempts to set the `SIEBLY` referral. It includes a 0.1% builder fee on orders when approval is confirmed. With a main-wallet key the SDK may request approval automatically in the background. An agent wallet cannot grant approval. Review [builder codes](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes) before enabling trading. Fixtures and dry runs never sign anything.

To install from GitHub instead, npm builds the TypeScript source during preparation.

```sh
npm install github:LostInSpacexoxo/multi-exchange-iceberg-detector-cli
npx multi-exchange-iceberg-detector-cli --help
```

## Read the tape

```sh
npx multi-exchange-iceberg-detector-cli scan --symbol BTC/USDT --samples 3 --interval-ms 800 --min-ratio 1.5 --json
npx multi-exchange-iceberg-detector-cli scan --symbol BTC/USDT --exchanges gateio,binance --csv
npx multi-exchange-iceberg-detector-cli tape-absorption --symbol BTC/USDT --exchanges bybit,okx --table
```

These commands read public market data without keys. Omit `--exchanges` to query all venues concurrently. Each poll fetches depth and recent trades in parallel. Scan defaults to three polls 800 ms apart, with 1–60 samples and 0–60000 ms allowed. Tape absorption uses one poll. Add `--fixture` for offline operation without delays.

Use uppercase `BASE/QUOTE` with USD, USDC or USDT. The scanner estimates dollar values at one dollar per quote unit. Listings vary. Kraken uses XBT for BTC. On Hyperliquid, BTC maps to UBTC and USDT maps to USDC for analysis and previews. The reported pair identifies the actual spot market. Live Hyperliquid submissions require its exact name, such as `UBTC/USDC`. The SDK resolves the asset from spot metadata.

### Fixture output

```sh
npx multi-exchange-iceberg-detector-cli scan --symbol BTC/USDT --exchanges binance --table --fixture
```

```text
Fixture data
exchange  symbol    side  price  displayed  executed  prints  ratio  hiddenRatio  refills  absorbedUsd  confidence
binance   BTC/USDT  bid   60000  0.024      0.12      6       5      4            2        7200         100
binance   BTC/USDT  ask   60005  0.012      0.06      6       5      4            2        3600.3       100
```

In this fixture, sellers hit the bid six times for a total of 0.12 BTC. The last snapshot still shows 0.024 BTC. The executed volume is five times the displayed amount, leaving an estimated four times the displayed amount in excess volume.

### How to interpret a finding

- Taker sells hit bids and taker buys lift asks. The scanner deduplicates trade IDs across polls, admits prints up to 60 seconds old at each poll and allows five seconds of clock skew. A level must still be present. Its history resets if it disappears.
- `ratio` is executed base size divided by the last displayed base size. `hiddenRatio` is the positive part of `ratio - 1`. `absorbedUsd` is price times executed size.
- A refill is an interval ending with more depth than expected after new prints at that tick. The detector flags ratios of at least 1.5, two refill intervals, or three prints at a level visible across multiple snapshots. Explicit `--min-ratio` replaces 1.5 and applies a floor to all findings.
- Confidence adds up to 50 points for the ratio (10 per unit), 20 for prints (5 each) and 30 for refills (20 each), rounded to an integer. Higher scores rank first, with absorbed dollars breaking ties.

The score is a heuristic measure of evidence. The initial tape can precede the first book. Polling can miss changes, and ordinary new orders can look like refills. A public book cannot establish common ownership or prove that an iceberg exists.

Table output is the default. JSON includes `fixture`, `findings` and per-exchange `errors`. Table and CSV send exchange errors to stderr. Partial results are retained. The CLI exits nonzero if all requested venues fail, inputs are invalid or an order action fails.

## Plan a passive order

```sh
npx multi-exchange-iceberg-detector-cli plan-passive --exchange binance --symbol BTC/USDT --side buy --notional-usd 50 --tick-offset 1 --fixture
```

The plan is JSON. The SDK payload excerpt from this **fixture dry run** is

```json
{
  "symbol": "BTCUSDT",
  "side": "BUY",
  "type": "LIMIT_MAKER",
  "quantity": "0.00083",
  "price": "60000.1"
}
```

Without `--fixture`, the planner reads public increments and three snapshots. It chooses the highest-ranked bid for a buy or ask for a sell. Zero ticks joins the level. An offset of 1–10 ticks improves the price toward the opposite quote, stopping before it crosses. Size rounds down to the lot increment. The planner refuses missing signals, nonpositive sizes and orders below applicable minimums. SDKs add their own attribution, signatures and generated identifiers at submission. The HTX account field stays a placeholder in output.

### Live safeguards

**Orders and cancellations are dry runs by default.** Adding `--live` to either action authorizes a real signed request. Live placement always replans from public data. It cannot use fixtures. A post-only order can still fill after it rests. Exchange fees are additional.

- Hard limits are $100 per request, $200 per rolling hour, $500 per rolling 24 hours and three open or unconfirmed orders. They apply across all exchanges sharing one local journal. The reserved amount is the requested budget before rounding. Cancellations do not refund rolling limits.
- A private directory at `~/.iceberg-detector` holds `orders.json` and a temporary lock. The journal binds orders to an exchange, instrument and credential fingerprint. It reserves a slot before submission and releases it only after confirmed cancellation. It cannot track other devices, external orders or fills automatically.
- If submission or cancellation is uncertain, check the exchange first. A crash can leave a lock. Stop all local writers and reconcile the journal against exchange history before removing a stale lock or marking a confirmed terminal entry closed. Preserve the timestamps and amounts for the rolling caps. Protect the journal from edits or deletion.
- Use dedicated trading credentials without withdrawal access. Disable HTTP tracing. The CLI takes credentials only through environment variables. There is no telemetry.

For a cancellation preview, supply the exchange order ID returned by a live placement.

```sh
npx multi-exchange-iceberg-detector-cli cancel-owned --exchange binance --order-id "$ORDER_ID"
```

Live cancellation requires the same credential identity as the original order. Unknown, closed and ambiguous orders are rejected.

### Exchanges and credentials

These Siebly SDKs are easy to use because they provide typed REST methods, handle exchange-specific signing and attach broker attribution. Their WebSocket clients also provide reconnect support. This tool uses REST polling.

For each prefix below, set `<PREFIX>_API_KEY` and `<PREFIX>_API_SECRET` only for live actions. Coinbase uses a CDP key name and private key. Use a PEM with actual or escaped newlines for ECDSA. Hyperliquid uses only the variable listed in its row.

| Exchange | SDK | Source | Prefix | Additional live variables |
| --- | --- | --- | --- | --- |
| gateio | [gateio-api](https://www.npmjs.com/package/gateio-api) | [GitHub](https://github.com/sieblyio/gateio-api) | GATEIO | — |
| kucoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [GitHub](https://github.com/sieblyio/kucoin-api) | KUCOIN | `KUCOIN_API_PASSPHRASE` |
| coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [GitHub](https://github.com/sieblyio/coinbase-api) | COINBASE | — |
| hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [GitHub](https://github.com/sieblyio/hyperliquid-api) | — | `HYPERLIQUID_PRIVATE_KEY` |
| kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [GitHub](https://github.com/sieblyio/kraken-api) | KRAKEN | — |
| htx | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [GitHub](https://github.com/sieblyio/htx-api) | HTX | `HTX_ACCOUNT_ID` |
| binance | [binance](https://www.npmjs.com/package/binance) | [GitHub](https://github.com/sieblyio/binance) | BINANCE | — |
| bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | [GitHub](https://github.com/sieblyio/bybit-api) | BYBIT | — |
| okx | [okx-api](https://www.npmjs.com/package/okx-api) | [GitHub](https://github.com/sieblyio/okx-api) | OKX | `OKX_API_PASSPHRASE` |
| bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | [GitHub](https://github.com/sieblyio/bitget-api) | BITGET | `BITGET_API_PASSPHRASE` |

## Typed ESM library

```ts
import { scan, planPassive, type Report } from "multi-exchange-iceberg-detector-cli"

const report: Report = await scan({ symbol: "BTC/USDT", fixture: true })
console.table(report.findings.slice(0, 3))

const plan = await planPassive({
  symbol: "BTC/USDT", exchange: "binance", side: "buy",
  notionalUsd: 50, fixture: true
})
console.log(plan.payload)
```

Use `tapeAbsorption(options)` for a single poll or `detect(snapshots, minRatio?)` to replay your own data. Supply chronological snapshots with epoch milliseconds, `[price, size]` bids and asks, and trades with unique string IDs, taker side, price, size and epoch milliseconds. `planPassive` and `cancelOwned` require explicit `live: true` for execution.

## Development

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
```

Offline tests mock SDK HTTP traffic and generate temporary signing material in memory. Package verification requires npm and tar. It inspects the archive, installs it in a temporary directory and runs CLI, ESM and TypeScript checks.

The optional network smoke test requires `RUN_LIVE_TESTS=1 npm run test:live`. It reads public books and trades only, prints a result for each venue and fails if any venue fails. Without the opt-in it exits nonzero.

[MIT license](LICENSE)
