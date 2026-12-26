import test from "node:test";
import assert from "node:assert/strict";
import { detect } from "../dist/index.js";
const snapshot = (size = 2, trades = [], time = 100000) => ({
  time,
  bids: [[100, size]],
  asks: [[101, 2]],
  trades,
});
const print = (id, size = 2, side = "sell", price = 100, time = 100000) => ({
  id,
  price,
  size,
  side,
  time,
});
test("overlapping tape counts once, infers refill and estimates hidden size", () => {
  const a = print("a"),
    b = print("b", 4);
  const [level] = detect([
    snapshot(2, [a]),
    snapshot(2, [a, b]),
    snapshot(2, [a, b]),
  ]);
  assert.deepEqual(level, {
    price: 100,
    side: "bid",
    displayed: 2,
    executed: 6,
    prints: 2,
    ratio: 3,
    hiddenRatio: 2,
    absorbedUsd: 600,
    refills: 1,
    confidence: 60,
  });
});
test("taker buys hit asks, opposite-side and stale prints ignored", () => {
  const [level] = detect([
    snapshot(2, [
      print("a", 4, "buy", 101),
      print("b", 5, "buy"),
      print("c", 10, "sell", 100, 1),
    ]),
  ]);
  assert.equal(level.side, "ask");
  assert.equal(level.absorbedUsd, 404);
  assert.equal(level.refills, 0);
});
test("pure depth refills, persistent prints, minimum ratio and disappearing levels", () => {
  const series = [snapshot(1), snapshot(2), snapshot(3)];
  assert.equal(detect(series)[0].refills, 2);
  assert.equal(detect(series, 1).length, 0);
  const trades = [1, 2, 3].map((id) => print(String(id), 0.1));
  assert.equal(detect([snapshot(2, trades)]).length, 0);
  assert.equal(detect([snapshot(2, trades), snapshot(2, trades)]).length, 1);
  assert.equal(
    detect([snapshot(2, trades), { ...snapshot(), bids: [[99, 1]] }]).length,
    0,
  );
});
test("invalid books, sizes and settings rejected", () => {
  for (const bad of [
    snapshot(0),
    snapshot(NaN),
    snapshot(1, [print("a", -3)]),
    { ...snapshot(), asks: [[100, 2]] },
  ])
    assert.throws(() => detect([bad]));
  assert.throws(() => detect([]));
  assert.throws(() => detect([snapshot()], NaN));
});
