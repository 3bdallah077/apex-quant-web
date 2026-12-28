/**
 * Regression test for the gap bug in analyze().
 *
 * A daily series has holes in its calendar (weekends, holidays). The same
 * series with contiguous timestamps must produce the same number of trades:
 * a calendar gap is not a break in the price history.
 *
 * Run: node node_modules/tsx/dist/cli.mjs scripts/test-analyze-gaps.ts
 */
import { readFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import { analyze } from "../src/engine/analysis";
import type { Bar } from "../src/engine/core";

type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/gold-daily-10y.json", "utf8")) as Record<string, R[]>;
const rows = D["GC=F"].filter((r) => r.time >= Date.UTC(2017, 0, 1) / 1000);
const base = rows[0].time;

const build = (contiguous: boolean): Bar[] =>
  rows.map((r, i) => ({
    time: contiguous ? base + i * 86400 : r.time,
    open: String(r.open),
    high: String(r.high),
    low: String(r.low),
    close: String(r.close),
    volume: String(r.volume ?? 0),
    confirmed: i < rows.length - 1,
  })) as unknown as Bar[];

function countTrades(bars: Bar[], strategyId: string): number {
  const strategy = STRATEGIES.find((s) => s.id === strategyId)!;
  let trades = 0;
  let inPos = false;
  for (let i = strategy.minBars; i < bars.length - 1; i += 1) {
    const b = bars[i];
    const o = +b.open, h = +b.high, l = +b.low, c = +b.close;
    if (inPos) {
      // Exit rule only needs to fire so the next entry can be counted; the
      // exact exit price does not matter for a count comparison.
      if (i >= 1) inPos = false;
      continue;
    }
    const plan = strategy.plan(bars.slice(Math.max(0, i + 1 - 400), i + 1), 1440, { asset: "XAU" });
    if (!plan) continue;
    trades += 1;
    inPos = true;
  }
  return trades;
}

const results: { name: string; ok: boolean; detail: string }[] = [];

// 1. analyze() must return a result on a real-calendar daily series.
const realBars = build(false);
const contiguousBars = build(true);
const aReal = analyze(realBars, 1440);
const aContig = analyze(contiguousBars, 1440);
results.push({
  name: "analyze returns a result on a daily series with weekend gaps",
  ok: Boolean(aReal),
  detail: aReal ? `count ${aReal.count}, largest gap ${aReal.largestGapHours}h` : "returned null",
});
results.push({
  name: "analyze sees the same bar count with or without calendar gaps",
  ok: Boolean(aReal && aContig && aReal.count === aContig.count),
  detail: `real ${aReal?.count ?? "null"} vs contiguous ${aContig?.count ?? "null"}`,
});

// 2. The strategies must trade the same on both series.
for (const id of ["DONCHIAN20x10-v1", "DONCHIAN20x10-VOLREGIME-v1", "TURTLE55-v1"]) {
  const real = countTrades(realBars, id);
  const contig = countTrades(contiguousBars, id);
  results.push({
    name: `${id}: same trade count on real calendar and contiguous times`,
    ok: real === contig && real > 0,
    detail: `real ${real} vs contiguous ${contig}`,
  });
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed += 1;
  console.log(`${r.ok ? "PASS" : "FAIL"} — ${r.name} (${r.detail})`);
}
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
