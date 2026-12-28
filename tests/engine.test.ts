import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, ema, rsi } from "../src/engine/analysis";
import { spread, size, validate, Bar } from "../src/engine/core";
import { simulate } from "../src/engine/research";
import { bootstrap, importHistory } from "../src/engine/robustness";
import { reconcile } from "../src/engine/book";
import { crc32 } from "node:zlib";
const rows: Bar[] = Array.from({ length: 720 }, (_, i) => {
  const x = 100 + Math.round(Math.sin(i / 10) * 10);
  return {
    time: 1600002000 + i * 3600,
    open: String(x),
    close: String(x),
    high: String(x + 1),
    low: String(x - 1),
    confirmed: true,
    volume: "1",
  };
});
test("spread and midpoint exact reference", () => {
  assert.deepEqual(spread("99.99", "100.01"), {
    bid: "99.99",
    ask: "100.01",
    spread: "0.02",
    mid: "100",
    bps: "2.0000",
    percent: "0.020000",
  });
  assert.throws(() => spread("2", "1"));
});
test("quantity rounds downward including costs", () => {
  assert.deepEqual(
    size(["10000", "1", "100", "97", "0.1", "1", "0.1", "0.1"]),
    { qty: "32.2", loss: "99.82", budget: "100" },
  );
  assert.throws(() =>
    size(["10000", "2.01", "100", "97", "0.1", "1", "0.1", "0"]),
  );
});
test("Wilder RSI known reference vector and flat convention", () => {
  assert.equal(
    rsi([
      44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08,
      45.89, 46.03, 45.61, 46.28, 46.28,
    ])?.toFixed(2),
    "70.46",
  );
  assert.equal(rsi(Array(15).fill(2)), 50);
  assert.equal(rsi([1, 2]), null);
});
test("EMA arithmetic seed", () =>
  assert.deepEqual(ema([1, 2, 3, 4, 6], 3), [2, 3, 4.5]));
test("out of order and duplicate bars rejected; gaps reset indicators", () => {
  assert.throws(() => validate([rows[0], rows[0]], 60));
  assert.throws(() => validate([rows[1], rows[0]], 60));
  assert.throws(() => validate([{ ...rows[0], high: "1" }], 60));
  const v = validate([...rows.slice(0, 700), ...rows.slice(701)], 60);
  assert.equal(v.gaps, 1);
  assert.equal(analyze(v.bars, 60), null);
  assert.throws(() => simulate(v.bars, 60, 10));
});
test("causal prefix and unconfirmed exclusion", () => {
  const prefix = analyze(rows.slice(0, 200), 60);
  assert.deepEqual(prefix, analyze(rows, 60, rows[200].time));
  assert.deepEqual(
    prefix,
    analyze([...rows.slice(0, 200), { ...rows[200], confirmed: false }], 60),
  );
});
test("simulation chronological, reproducible, costs monotone", () => {
  const first = simulate(rows, 60, 1);
  assert.ok(first.trades.length > 5);
  assert.deepEqual(first, simulate(rows, 60, 1));
  assert.ok(+first.net > +simulate(rows, 60, 25).net);
  for (const trade of first.trades) {
    const b = rows.find((b) => b.time === trade.entered)!;
    assert.equal(+trade.buy, (+b.open * 10001) / 10000);
    assert.ok(trade.entered < trade.exited);
  }
  const sub = simulate(rows.slice(0, 300), 60, 1);
  assert.deepEqual(
    sub.trades,
    first.trades.filter((t) => t.exited < rows[300].time),
  );
});
test("reproducible block stress with minimum sample", () => {
  assert.equal(bootstrap(["2"]), null);
  const v = Array(40).fill("-1");
  assert.deepEqual(bootstrap(v), {
    median: "-40",
    p05: "-40",
    p95: "-40",
    dd95: "40",
  });
});
test("local history roundtrip and missing gap rejection", () => {
  const csv =
    "time,open,high,low,close,volume\n" +
    rows
      .map((r) => [r.time, r.open, r.high, r.low, r.close, r.volume].join(","))
      .join("\n");
  assert.deepEqual(importHistory(csv, 60), rows);
  assert.throws(() => importHistory(csv, 15));
});
test("Kraken v2 published CRC32 vector", () => {
  function side(s: string) {
    return s.split(" ").map((level) => {
      const [price, qty] = level.split(":");
      return { price, qty };
    });
  }
  const asks = side(
      "45285.2:0.00100000 45286.4:1.54571953 45286.6:1.54571109 45289.6:1.54560911 45290.2:0.15890660 45291.8:1.54553491 45294.7:0.04454749 45296.1:0.35380000 45297.5:0.09945542 45299.5:0.18772827",
    ),
    bids = side(
      "45283.5:0.10000000 45283.4:1.54582015 45282.1:0.10000000 45281.0:0.10000000 45280.3:1.54592586 45279.0:0.07990000 45277.6:0.03310103 45277.5:0.30000000 45277.3:1.54602737 45276.6:0.15445238",
    );
  assert.deepEqual(reconcile(null, { asks, bids }, 3310070434), { asks, bids });
  assert.throws(() => reconcile(null, { asks, bids }, 3310070435));
});
test("book replacements and deletions are atomic", () => {
  const prev = {
    asks: [{ price: "12", qty: "2" }],
    bids: [
      { price: "10", qty: "1" },
      { price: "9", qty: "5" },
    ],
  };
  const next = reconcile(
    prev,
    {
      bids: [
        { price: "10", qty: "0" },
        { price: "9", qty: "3" },
      ],
    },
    crc32("12293"),
  );
  assert.equal(next.bids.length, 1);
  assert.equal(prev.bids.length, 2);
});
test("bounded replay stress: 100 x 720 bars", () => {
  for (let i = 0; i < 100; i++) assert.equal(analyze(rows, 60)?.count, 720);
});
import { technical, structures } from "../src/engine/context";
import { eligibility } from "../src/engine/decision";
test("flat market indicator safety, no FX volume inference", () => {
  const a = rows.map((r) => ({
    ...r,
    volume: null,
    open: "10",
    high: "10",
    close: "10",
    low: "10",
  }));
  const t = technical(a)!;
  assert.equal(t["CMF 20"], null);
  assert.equal(t["ADX 14"], 0);
  assert.equal(t["HMA 20"], 10);
  assert.ok(Object.values(t).every((x) => x === null || Number.isFinite(x)));
});
test("swing not visible before two subsequent confirmations", () => {
  const a = rows.slice(0, 5);
  a[2] = { ...a[2], high: "200" };
  assert.equal(structures(a.slice(0, 4), 60, "BTC").length, 0);
  const swing = structures(a, 60, "BTC")[0];
  assert.equal(swing.detected, a[4].time + 3600);
  assert.equal(swing.origin, a[2].time);
});
test("unvalidated strategy rejects even current complete history", () => {
  const e = eligibility("BTC", rows, 0, 1000, 1001);
  assert.equal(e.decision, "NO_TRADE");
  assert.ok(e.reasons.includes("NO_VALIDATED_STRATEGY"));
  assert.equal(e.score, null);
});
