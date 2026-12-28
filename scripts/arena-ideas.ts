/**
 * Tests the improvements Arena proposed, one variable at a time, on the same
 * data and the same cost model as the baseline.
 *
 * Baseline: Donchian 20/10 + EMA200 trend + ATR volatility band, 2R target,
 * trailing 1.5xATR after +1R, entry at the next open (taker).
 *
 * Variants:
 *   clv      breakout bar must close in the top/bottom third of its range
 *   antiExt  breakout must not be more than 1.0 ATR past the prior channel
 *   trail2   trailing distance 2.0 ATR instead of 1.5
 *   limit    entry as a limit at the breakout close, filled only if the next
 *            bar trades 0.1 ATR through it (maker, no chasing)
 */
import { readFileSync } from "node:fs";
import { COSTS, STRATEGIES, roundTripBps, volRegimeOk } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const FUNDING = 0.0003;
const WINDOW = 400;
const FRAME = 1440;
const data = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;

function toBars(rows: Raw[]): Bar[] {
  const base = rows[0].time;
  return rows.map((r, i) => ({
    time: base + i * FRAME * 60,
    open: String(r.open),
    high: String(r.high),
    low: String(r.low),
    close: String(r.close),
    volume: String(r.volume ?? 0),
    confirmed: i < rows.length - 1,
  })) as unknown as Bar[];
}
function emaSeries(v: number[], n: number) {
  const a = 2 / (n + 1);
  const o = [v.slice(0, n).reduce((x, y) => x + y, 0) / n];
  for (let i = n; i < v.length; i += 1) o.push(a * v[i] + (1 - a) * o[o.length - 1]);
  return o;
}
function atrSeries(bars: Bar[], n = 14) {
  const tr: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const h = +bars[i].high;
    const l = +bars[i].low;
    const pc = +bars[i - 1].close;
    tr.push(Math.max(h, pc) - Math.min(l, pc));
  }
  const a = 1 / n;
  let p = tr.slice(0, n).reduce((x, y) => x + y, 0) / n;
  const o = [p];
  for (let i = n; i < tr.length; i += 1) {
    p = a * tr[i] + (1 - a) * p;
    o.push(p);
  }
  return o;
}

type Flags = { clv?: boolean; antiExt?: boolean; trail?: number; limit?: boolean };

function run(bars: Bar[], f: Flags) {
  const st = STRATEGIES.find((s) => s.id === "DONCHIAN20x10-v1")!;
  const closes = bars.map((b) => +b.close);
  const trend = emaSeries(closes, 200);
  const atr = atrSeries(bars);
  const atrAt = (i: number) => {
    const k = i - 14;
    return k >= 0 && k < atr.length ? atr[k] : NaN;
  };
  const costBps = roundTripBps(COSTS.taker);
  const makerBps = roundTripBps({ feeBpsPerSide: 16, slippageBpsPerSide: 0, spreadBpsPerSide: 0, execution: "maker" });
  const out: { t: number; r: number; gross: number }[] = [];
  let pos: any = null;

  for (let i = st.minBars; i < bars.length - 1; i += 1) {
    const b = bars[i];
    const o = +b.open;
    const h = +b.high;
    const l = +b.low;

    if (pos) {
      const long = pos.side === "BUY";
      const risk = pos.risk;
      const cost = (pos.entry * pos.costBps) / 10000 / risk;
      const days = Math.max(0, (+b.time - pos.t) / 86400);
      const fund = long ? 0 : (pos.entry * FUNDING * days) / risk;
      const sh = long ? l <= pos.stop : h >= pos.stop;
      const th = long ? h >= pos.target : l <= pos.target;
      if (sh || th) {
        let exit = pos.target;
        if (sh) {
          const g = long ? o < pos.stop : o > pos.stop;
          exit = g ? o : pos.stop;
        }
        const gross = (long ? exit - pos.entry : pos.entry - exit) / risk;
        out.push({ t: pos.t, gross, r: gross - cost - fund });
        pos = null;
        continue;
      }
      if (!pos.trailed && (long ? h >= pos.entry + risk : l <= pos.entry - risk)) {
        pos.trailed = true;
        const a = atrAt(i);
        pos.stop = long ? Math.max(pos.stop, h - (f.trail ?? 1.5) * a) : Math.min(pos.stop, l + (f.trail ?? 1.5) * a);
      } else if (pos.trailed) {
        const a = atrAt(i);
        pos.stop = long ? Math.max(pos.stop, h - (f.trail ?? 1.5) * a) : Math.min(pos.stop, l + (f.trail ?? 1.5) * a);
      }
      continue;
    }

    const window = bars.slice(Math.max(0, i + 1 - WINDOW), i + 1);
    const plan = st.plan(window, FRAME);
    if (!plan) continue;
    const te = trend[i - 200];
    if (!Number.isFinite(te)) continue;
    if (plan.side === "BUY" && !(closes[i] > te)) continue;
    if (plan.side === "SELL" && !(closes[i] < te)) continue;
    if (!volRegimeOk(window)) continue;

    const range = h - l;
    if (f.clv) {
      if (!(range > 0)) continue;
      const clv = plan.side === "BUY" ? (closes[i] - l) / range : (h - closes[i]) / range;
      if (clv < 0.65) continue;
    }
    const a = atrAt(i);
    if (f.antiExt) {
      const prevHigh = Math.max(...bars.slice(Math.max(0, i - 20), i).map((x) => +x.high));
      const prevLow = Math.min(...bars.slice(Math.max(0, i - 20), i).map((x) => +x.low));
      if (!Number.isFinite(a) || a <= 0) continue;
      if (plan.side === "BUY" && closes[i] - prevHigh > 1.0 * a) continue;
      if (plan.side === "SELL" && prevLow - closes[i] > 1.0 * a) continue;
    }

    const next = bars[i + 1];
    let entry: number;
    let costBpsUsed: number;
    let entryIndex = i + 1;
    if (f.limit) {
      // Post-only limit at the breakout close; filled only if price trades
      // through it by 0.1 ATR in the next bar (no chasing).
      const limit = closes[i];
      const through = plan.side === "BUY" ? +next.low < limit - 0.1 * a : +next.high > limit + 0.1 * a;
      if (!through) continue;
      entry = limit;
      costBpsUsed = makerBps;
      entryIndex = i + 1;
    } else {
      entry = +next.open;
      costBpsUsed = costBps;
    }
    if (!Number.isFinite(entry)) continue;
    let risk = Math.abs(entry - plan.stop);
    if (f.limit) risk = Math.abs(entry - plan.stop);
    if (!(risk > 0)) continue;
    pos = {
      side: plan.side,
      entry,
      risk,
      costBps: costBpsUsed,
      stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: +bars[entryIndex].time,
      trailed: false,
    };
  }
  return out;
}

function sum(xs: number[]) {
  const n = xs.length;
  if (!n) return { n: 0, wr: 0, mean: 0, pf: 0, dd: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const wins = xs.filter((x) => x > 0);
  const win = wins.reduce((a, b) => a + b, 0);
  const loss = Math.abs(xs.filter((x) => x < 0).reduce((a, b) => a + b, 0));
  let eq = 0;
  let peak = 0;
  let dd = 0;
  for (const x of xs) {
    eq += x;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  return { n, wr: +((100 * wins.length) / n).toFixed(1), mean: +mean.toFixed(3), pf: loss > 0 ? +(win / loss).toFixed(2) : 99, dd: +dd.toFixed(2) };
}

const VARIANTS: { id: string; f: Flags }[] = [
  { id: "base", f: {} },
  { id: "clv0.65", f: { clv: true } },
  { id: "antiExt1.0", f: { antiExt: true } },
  { id: "trail2.0", f: { trail: 2 } },
  { id: "limitMaker", f: { limit: true } },
  { id: "clv+antiExt", f: { clv: true, antiExt: true } },
  { id: "clv+limit", f: { clv: true, limit: true } },
  { id: "antiExt+trail2", f: { antiExt: true, trail: 2 } },
];

for (const asset of ["XAU", "BTC", "ETH"]) {
  const bars = toBars(data[`${asset}:1d`]);
  const cut = bars[Math.floor(bars.length * 0.7)].time;
  for (const v of VARIANTS) {
    const trades = run(bars, v.f);
    const all = sum(trades.map((x) => x.r));
    const is = sum(trades.filter((x) => x.t < cut).map((x) => x.r));
    const oos = sum(trades.filter((x) => x.t >= cut).map((x) => x.r));
    console.log(
      `${asset} ${v.id.padEnd(14)} n=${String(all.n).padStart(3)} win=${String(all.wr).padStart(5)}% net=${String(all.mean).padStart(7)}R PF=${String(all.pf).padStart(5)} DD=${String(all.dd).padStart(6)}R | IS ${String(is.mean).padStart(6)}R (${is.n}) | OOS ${String(oos.mean).padStart(6)}R (${oos.n})`,
    );
  }
}
