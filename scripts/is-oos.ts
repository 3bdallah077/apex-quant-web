/**
 * In-sample / out-of-sample split for the two live strategies on the ten-year
 * gold daily series. Split is time-based, not random:
 *   training 2017-01-01 .. 2023-12-31   test 2024-01-01 .. last bar
 *
 * The engine's analyze() needs contiguous bars (it restarts the window at any
 * gap), and a daily series skips weekends, so the strategy sees an evenly
 * spaced series while every bar keeps its real date for the split.
 * Cost: Exness 2.5 bps round trip, same code path as the live engine.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync(process.env.SERIES === "yahoo" ? "data/gold-daily-10y.json" : "data/gold-daily-exness.json", "utf8")) as Record<string, R[]>;
const KEY = process.env.SERIES === "yahoo" ? "GC=F" : "XAUUSD";
const rows = D[KEY].filter((r) => r.time >= Date.UTC(2017, 0, 1) / 1000);
const BPS = 2.5;
const CUT = Date.UTC(2024, 0, 1) / 1000;
const base = rows[0].time;

const bars = rows.map((r, i) => ({
  time: process.env.SERIES === "yahoo" ? base + i * 86400 : r.time,
  open: String(r.open), high: String(r.high), low: String(r.low), close: String(r.close),
  volume: String(r.volume ?? 0), confirmed: i < rows.length - 1,
})) as unknown as Bar[];
const realDate = (i: number) => rows[i].time;

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const maxDD = (xs: number[]) => {
  let eq = 0, peak = 0, dd = 0;
  for (const x of xs) { eq += x; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  return dd;
};

function trades(strategyId: string, exitChannel: boolean) {
  const strategy = STRATEGIES.find((s) => s.id === strategyId)!;
  const out: { date: number; net: number }[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; idx: number } | null = null;
  for (let i = strategy.minBars; i < bars.length - 1; i += 1) {
    const b = bars[i];
    const o = +b.open, h = +b.high, l = +b.low, c = +b.close;
    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? l <= pos.stop : h >= pos.stop;
      const targetHit = long ? h >= pos.target : l <= pos.target;
      let ruleExit = false;
      if (exitChannel && i >= 21) {
        const ch = bars.slice(i - 20, i);
        ruleExit = long ? c < Math.min(...ch.map((x) => +x.low)) : c > Math.max(...ch.map((x) => +x.high));
      }
      if (stopHit || targetHit || ruleExit) {
        let exit = pos.target;
        if (stopHit) {
          const gapped = long ? o < pos.stop : o > pos.stop;
          exit = gapped ? o : pos.stop;
        } else if (ruleExit && !targetHit) exit = c;
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        out.push({ date: realDate(pos.idx), net: gross - (pos.entry * BPS) / 10000 / pos.risk });
        pos = null;
        if (!process.env.REENTRY) continue;
      }
      continue;
    }
    const plan = strategy.plan(bars.slice(Math.max(0, i + 1 - 400), i + 1), 1440, { asset: "XAU" });
    if (!plan) continue;
    const next = bars[i + 1];
    const entry = process.env.ENTRY === "close" ? +bars[i].close : +next.open;
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0)) continue;
    pos = { side: plan.side, entry, risk, stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk, idx: i + 1 };
  }
  return out;
}

const part = (xs: { date: number; net: number }[]) => {
  const v = xs.map((x) => x.net);
  return { trades: v.length, totalR: +v.reduce((a, b) => a + b, 0).toFixed(2), avgR: +mean(v).toFixed(3), maxDD: +maxDD(v).toFixed(2) };
};

const out: Record<string, unknown> = {};
for (const [id, exit] of [["TURTLE55-v1", true], ["DONCHIAN20x10-VOLREGIME-v1", false]] as [string, boolean][]) {
  const all = trades(id, exit);
  out[id] = {
    full: part(all),
    inSample: part(all.filter((x) => x.date < CUT)),
    outOfSample: part(all.filter((x) => x.date >= CUT)),
  };
  console.log(id, JSON.stringify(out[id]));
}
writeFileSync(process.env.SERIES === "yahoo" ? "data/is-oos-gold.json" : "data/is-oos-exness.json", JSON.stringify({
  series: process.env.SERIES === "yahoo" ? "Yahoo GC=F daily 2017-01-01..2026-12-28 (proxy)" : "Exness XAUUSD daily, 3000 bars, 2017-03-19..2026-12-28",
  split: { train: "2017-01-01..2023-12-31", test: "2024-01-01..2026-12-28" },
  cost: "Exness XAU 2.5 bps round trip, engine code path",
  results: out,
}, null, 1));
