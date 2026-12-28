/**
 * Improvement harness for the daily frames.
 *
 * Every variant is a fixed, pre-declared rule change (no fitting). Each one is
 * scored on the same in-sample / out-of-sample split: IS = first 70% of trades
 * by time, OOS = last 30%. A variant only counts if IS and OOS are both net
 * positive after costs.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { COSTS, STRATEGIES, roundTripBps } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
type Trade = { t: number; net: number; gross: number };

const FUNDING_PER_DAY = 0.0003;
const WINDOW = 400;
const data = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;

function toBars(rows: Raw[], frame: number): Bar[] {
  const base = rows[0].time;
  const step = frame * 60;
  return rows.map((r, i) => ({
    time: base + i * step,
    open: String(r.open),
    high: String(r.high),
    low: String(r.low),
    close: String(r.close),
    volume: String(r.volume ?? 0),
    confirmed: i < rows.length - 1,
  })) as unknown as Bar[];
}

function emaSeries(values: number[], n: number): number[] {
  if (values.length < n) return [];
  const alpha = 2 / (n + 1);
  const out = [values.slice(0, n).reduce((a, b) => a + b, 0) / n];
  for (let i = n; i < values.length; i += 1) out.push(alpha * values[i] + (1 - alpha) * out[out.length - 1]);
  return out;
}

function atrSeries(bars: Bar[], n = 14): number[] {
  const tr: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const h = Number(bars[i].high);
    const l = Number(bars[i].low);
    const pc = Number(bars[i - 1].close);
    tr.push(Math.max(h, pc) - Math.min(l, pc));
  }
  const alpha = 1 / n;
  const out: number[] = [];
  let prev = tr.slice(0, n).reduce((a, b) => a + b, 0) / n;
  out.push(prev);
  for (let i = n; i < tr.length; i += 1) {
    prev = alpha * tr[i] + (1 - alpha) * prev;
    out.push(prev);
  }
  return out; // out[j] corresponds to bars[j + n]
}

type Variant = {
  id: string;
  trend?: number; // require close vs EMA(n) alignment
  volBand?: boolean; // skip when ATR% is in the top/bottom decile of the last 250 bars
  stopMult?: number; // override stop distance in ATR units
  rr?: number; // reward multiple (default 2)
};

const VARIANTS: Variant[] = [
  { id: "base" },
  { id: "trend200", trend: 200 },
  { id: "trend200+vol", trend: 200, volBand: true },
  { id: "volBand", volBand: true },
  { id: "stop3", stopMult: 3 },
  { id: "rr3", rr: 3 },
  { id: "trend200+stop3", trend: 200, stopMult: 3 },
];

function run(bars: Bar[], strategy: (typeof STRATEGIES)[number], frame: number, v: Variant): Trade[] {
  const costBps = roundTripBps(COSTS.taker);
  const closes = bars.map((b) => Number(b.close));
  const trendEma = v.trend ? emaSeries(closes, v.trend) : null;
  const trendAt = (i: number) => {
    if (!trendEma) return 0;
    const idx = i - (v.trend as number);
    return idx >= 0 && idx < trendEma.length ? trendEma[idx] : NaN;
  };
  const atr = atrSeries(bars, 14);
  const atrAt = (i: number) => {
    const idx = i - 14;
    return idx >= 0 && idx < atr.length ? atr[idx] : NaN;
  };
  const trades: Trade[] = [];
  let open: { side: "BUY" | "SELL"; entry: number; stop: number; target: number; t: number } | null = null;

  for (let i = strategy.minBars; i < bars.length - 1; i += 1) {
    const bar = bars[i];
    const o = Number(bar.open);
    const h = Number(bar.high);
    const l = Number(bar.low);

    if (open) {
      const stopHit = open.side === "BUY" ? l <= open.stop : h >= open.stop;
      const targetHit = open.side === "BUY" ? h >= open.target : l <= open.target;
      if (stopHit || targetHit) {
        const risk = Math.abs(open.entry - open.stop) || 1;
        let exit = open.target;
        if (stopHit) {
          const gapped = open.side === "BUY" ? o < open.stop : o > open.stop;
          exit = gapped ? o : open.stop;
        }
        const gross = (open.side === "BUY" ? exit - open.entry : open.entry - exit) / risk;
        const cost = (open.entry * costBps) / 10000 / risk;
        const holdDays = Math.max(0, (Number(bar.time) - open.t) / 86400);
        const funding = open.side === "SELL" ? (open.entry * FUNDING_PER_DAY * holdDays) / risk : 0;
        trades.push({ t: open.t, gross, net: gross - cost - funding });
        open = null;
        continue;
      }
      continue;
    }

    const window = bars.slice(Math.max(0, i + 1 - WINDOW), i + 1);
    const plan = strategy.plan(window, frame);
    if (!plan) continue;

    if (trendEma) {
      const te = trendAt(i);
      if (!Number.isFinite(te)) continue;
      if (plan.side === "BUY" && !(closes[i] > te)) continue;
      if (plan.side === "SELL" && !(closes[i] < te)) continue;
    }

    const a = atrAt(i);
    if (v.volBand) {
      if (!Number.isFinite(a) || a <= 0) continue;
      const pct = a / closes[i];
      const hist: number[] = [];
      for (let j = Math.max(0, i - 250); j < i; j += 1) {
        const aj = atrAt(j);
        if (Number.isFinite(aj) && aj > 0) hist.push(aj / closes[j]);
      }
      if (hist.length < 100) continue;
      const sorted = [...hist].sort((x, y) => x - y);
      const lo = sorted[Math.floor(sorted.length * 0.1)];
      const hi = sorted[Math.floor(sorted.length * 0.9)];
      if (pct < lo || pct > hi) continue;
    }

    const next = bars[i + 1];
    const entry = Number(next.open);
    if (!Number.isFinite(entry)) continue;
    let risk = Math.abs(entry - plan.stop);
    if (v.stopMult) {
      if (!Number.isFinite(a) || a <= 0) continue;
      risk = v.stopMult * a;
    }
    if (!(risk > 0)) continue;
    const rr = v.rr ?? 2;
    open = {
      side: plan.side,
      entry,
      stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + rr * risk : entry - rr * risk,
      t: Number(next.time),
    };
  }
  return trades;
}

function summarise(xs: number[]) {
  const n = xs.length;
  if (!n) return { n: 0, mean: 0, t: 0, dd: 0, pf: 0 };
  const mean = xs.reduce((s, x) => s + x, 0) / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : 0;
  let peak = 0;
  let eq = 0;
  let dd = 0;
  for (const x of xs) {
    eq += x;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  const win = xs.filter((x) => x > 0).reduce((s, x) => s + x, 0);
  const loss = Math.abs(xs.filter((x) => x < 0).reduce((s, x) => s + x, 0));
  return {
    n,
    mean: +mean.toFixed(3),
    t: n > 1 && sd > 0 ? +(mean / (sd / Math.sqrt(n))).toFixed(2) : 0,
    dd: +dd.toFixed(2),
    pf: loss > 0 ? +(win / loss).toFixed(2) : win > 0 ? 99 : 0,
  };
}

const BASES = ["DUAL_DONCHIAN_VOL-v2", "MACD_TREND-v1", "DONCHIAN20x10-v1", "ema-trend-rsi-pullback-v1"];
const ASSETS = ["BTC", "ETH", "XAU", "EUR"];
const out: Record<string, unknown>[] = [];

for (const asset of ASSETS) {
  const rows = data[`${asset}:1d`];
  if (!rows?.length) continue;
  const bars = toBars(rows, 1440);
  const cut = bars[Math.floor(bars.length * 0.7)].time;
  for (const id of BASES) {
    const strategy = STRATEGIES.find((s) => s.id === id);
    if (!strategy) continue;
    for (const v of VARIANTS) {
      const trades = run(bars, strategy, 1440, v);
      const is = trades.filter((x) => x.t < cut).map((x) => x.net);
      const oos = trades.filter((x) => x.t >= cut).map((x) => x.net);
      const all = summarise(trades.map((x) => x.net));
      const a = summarise(is);
      const b = summarise(oos);
      const pass = all.n >= 30 && a.mean > 0 && b.mean > 0 && all.mean > 0;
      out.push({
        asset,
        strategy: id,
        variant: v.id,
        trades: all.n,
        netR: all.mean,
        pf: all.pf,
        maxDrawdownR: all.dd,
        tStat: all.t,
        isTrades: a.n,
        isNetR: a.mean,
        oosTrades: b.n,
        oosNetR: b.mean,
        pass,
      });
      if (pass)
        console.log(
          `PASS ${asset} ${id} [${v.id}] n=${all.n} net=${all.mean}R PF=${all.pf} DD=${all.dd}R t=${all.t} | IS ${a.mean}R (${a.n}) | OOS ${b.mean}R (${b.n})`,
        );
    }
  }
}

writeFileSync("src/engine/stats-improve.json", JSON.stringify(out, null, 1));
console.log(`\nwrote ${out.length} rows; ${out.filter((r) => (r as { pass: boolean }).pass).length} passed IS+OOS`);
