/**
 * Compares three well-known methodologies against our candidate on the same
 * data, the same costs and the same 70/30 split.
 *
 *  1. turtle55   classic turtle: enter on a 55-day breakout, exit on a 20-day
 *                low, stop 2N (N = 20-day ATR).
 *  2. rsi2mr     Connors-style mean reversion with a trend filter: buy above the
 *                200-day EMA when RSI(2) < 10, exit when close > 5-day EMA.
 *  3. trend200   trend following: long above the 200-day EMA, exit below it,
 *                stop 3 ATR.
 *
 * Long-only where the classic version is long-only; shorts only for turtle.
 */
import { readFileSync } from "node:fs";
import { COSTS, roundTripBps } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const FUNDING = 0.0003;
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
const ema = (v: number[], n: number) => {
  const a = 2 / (n + 1);
  const o = [v.slice(0, n).reduce((x, y) => x + y, 0) / n];
  for (let i = n; i < v.length; i += 1) o.push(a * v[i] + (1 - a) * o[o.length - 1]);
  return o;
};
const atrSeries = (bars: Bar[], n = 20) => {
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
};
const rsiSeries = (v: number[], n: number) => {
  const out: number[] = [];
  for (let i = n; i < v.length; i += 1) {
    let up = 0;
    let down = 0;
    for (let k = i - n + 1; k <= i; k += 1) {
      const d = v[k] - v[k - 1];
      if (d > 0) up += d;
      else down -= d;
    }
    out.push(up + down === 0 ? 50 : (100 * up) / (up + down));
  }
  return out; // out[j] -> v[j + n]
};

type Trade = { t: number; net: number };

function run(bars: Bar[], kind: "turtle55" | "rsi2mr" | "trend200"): Trade[] {
  const closes = bars.map((b) => +b.close);
  const costBps = roundTripBps(COSTS.taker);
  const atr = atrSeries(bars, 20);
  const atrAt = (i: number) => {
    const k = i - 20;
    return k >= 0 && k < atr.length ? atr[k] : NaN;
  };
  const e200 = ema(closes, 200);
  const e5 = ema(closes, 5);
  const r2 = rsiSeries(closes, 2);
  const trades: Trade[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; stop: number; t: number; exitRule: number } | null = null;

  const closeTrade = (exit: number, t: number, entry: number, risk: number, side: "BUY" | "SELL") => {
    const gross = (side === "BUY" ? exit - entry : entry - exit) / risk;
    const cost = (entry * costBps) / 10000 / risk;
    const days = Math.max(0, (t - (pos?.t ?? t)) / 86400);
    const fund = side === "SELL" ? (entry * FUNDING * days) / risk : 0;
    trades.push({ t: pos?.t ?? t, net: gross - cost - fund });
    pos = null;
  };

  for (let i = 210; i < bars.length - 1; i += 1) {
    const b = bars[i];
    const o = +b.open;
    const h = +b.high;
    const l = +b.low;
    const c = closes[i];

    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? l <= pos.stop : h >= pos.stop;
      if (stopHit) {
        const gapped = long ? o < pos.stop : o > pos.stop;
        closeTrade(gapped ? o : pos.stop, +b.time, pos.entry, Math.abs(pos.entry - pos.stop), pos.side);
        continue;
      }
      if (kind === "turtle55") {
        const low20 = Math.min(...bars.slice(i - 20, i).map((x) => +x.low));
        const high20 = Math.max(...bars.slice(i - 20, i).map((x) => +x.high));
        if (long && c < low20) closeTrade(c, +b.time, pos.entry, Math.abs(pos.entry - pos.stop), pos.side);
        else if (!long && c > high20) closeTrade(c, +b.time, pos.entry, Math.abs(pos.entry - pos.stop), pos.side);
      } else if (kind === "rsi2mr") {
        const e5i = e5[i - 5];
        if (Number.isFinite(e5i) && c > e5i) closeTrade(c, +b.time, pos.entry, Math.abs(pos.entry - pos.stop), pos.side);
      } else {
        const e200i = e200[i - 200];
        if (Number.isFinite(e200i) && c < e200i) closeTrade(c, +b.time, pos.entry, Math.abs(pos.entry - pos.stop), pos.side);
      }
      continue;
    }

    const next = bars[i + 1];
    const entry = +next.open;
    if (!Number.isFinite(entry)) continue;
    const a = atrAt(i);
    if (!Number.isFinite(a) || a <= 0) continue;

    if (kind === "turtle55") {
      const high55 = Math.max(...bars.slice(i - 55, i).map((x) => +x.high));
      const low55 = Math.min(...bars.slice(i - 55, i).map((x) => +x.low));
      if (c > high55) {
        const risk = 2 * a;
        pos = { side: "BUY", entry, stop: entry - risk, t: +next.time, exitRule: 0 };
      } else if (c < low55) {
        const risk = 2 * a;
        pos = { side: "SELL", entry, stop: entry + risk, t: +next.time, exitRule: 0 };
      }
    } else if (kind === "rsi2mr") {
      const e200i = e200[i - 200];
      const r2i = r2[i - 2];
      if (Number.isFinite(e200i) && Number.isFinite(r2i) && c > e200i && r2i < 10) {
        const risk = 2 * a;
        pos = { side: "BUY", entry, stop: entry - risk, t: +next.time, exitRule: 0 };
      }
    } else {
      const e200i = e200[i - 200];
      const e200prev = e200[i - 201];
      if (Number.isFinite(e200i) && Number.isFinite(e200prev) && c > e200i && closes[i - 1] <= e200prev) {
        const risk = 3 * a;
        pos = { side: "BUY", entry, stop: entry - risk, t: +next.time, exitRule: 0 };
      }
    }
  }
  return trades;
}

function sum(xs: number[]) {
  const n = xs.length;
  if (!n) return { n: 0, wr: 0, mean: 0, pf: 0, dd: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const wins = xs.filter((x) => x > 0);
  const loss = Math.abs(xs.filter((x) => x < 0).reduce((a, b) => a + b, 0));
  let eq = 0;
  let peak = 0;
  let dd = 0;
  for (const x of xs) {
    eq += x;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  return {
    n,
    wr: +((100 * wins.length) / n).toFixed(1),
    mean: +mean.toFixed(3),
    pf: loss > 0 ? +(wins.reduce((a, b) => a + b, 0) / loss).toFixed(2) : 99,
    dd: +dd.toFixed(2),
  };
}

for (const asset of ["XAU", "BTC", "ETH"]) {
  const bars = toBars(data[`${asset}:1d`]);
  const cut = bars[Math.floor(bars.length * 0.7)].time;
  for (const kind of ["turtle55", "rsi2mr", "trend200"] as const) {
    const trades = run(bars, kind);
    const all = sum(trades.map((x) => x.net));
    const is = sum(trades.filter((x) => x.t < cut).map((x) => x.net));
    const oos = sum(trades.filter((x) => x.t >= cut).map((x) => x.net));
    console.log(
      `${asset} ${kind.padEnd(9)} n=${String(all.n).padStart(3)} win=${String(all.wr).padStart(5)}% net=${String(all.mean).padStart(7)}R PF=${String(all.pf).padStart(5)} DD=${String(all.dd).padStart(6)}R | IS ${String(is.mean).padStart(6)}R (${is.n}) | OOS ${String(oos.mean).padStart(6)}R (${oos.n})`,
    );
  }
}
