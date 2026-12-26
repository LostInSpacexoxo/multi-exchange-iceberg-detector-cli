# Public liquidity detector v0.1.0

## Goal
Ship a typed ESM library and CLI to rank potential hidden spot liquidity on ten exchanges and plan small passive orders.

## Decisions
- Use each SDK's keyless REST methods, normalize symbols and units, sample books with recent trades, deduplicate overlapping tape and isolate exchange failures. Use deterministic synthetic fixtures offline.
- Report heuristic evidence per resting side and tick. Treat stablecoin quotes as USD estimates and disclose limitations.
- Plan post-only orders from detected levels using exchange increments. Require explicit live intent, credentials and persistent risk reservations before submission. Fail closed on ambiguous outcomes. Limit cancellation to journal entries.
- Reserve requested dollars up to $100 per order, $200 per rolling hour and $500 per rolling day, with three open slots. Bind cancellations to a credential fingerprint and exchange order ID.
- Show the resolved UBTC/USDC market for Hyperliquid BTC/USDT scans and require an exact spot pair for live submissions.
- Preserve SDK attribution and disclose Hyperliquid fees. Publish compiled code and user documentation only.

## Acceptance criteria
All ten adapters support scan, tape analysis, passive templates and native SDK order routing. CLI and library defaults are safe offline for fixtures. Enforce per-order, aggregate and open-order limits. Support JSON, table and safe CSV output. Provide an opt-in public-only smoke test and verify the packed distribution.

## Test plan
Exercise detection and rounding boundaries, replay, malformed data, isolated failures, CLI formats, risk state and cancellation. Capture SDK-generated signed requests locally for all ten venues and verify attribution. Run typecheck, build, lint, offline tests, package verification and the negative live gate. Do not contact production exchanges.
