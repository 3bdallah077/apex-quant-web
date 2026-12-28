import { readFileSync } from "node:fs";
import { COSTS, STRATEGIES, roundTripBps } from "../src/engine/strategies-run";
import { volRegimeOk } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const FUNDING = 0.0003, WINDOW = 400, FRAME = 1440;
const data = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, Raw[]>;

function toBars(rows: Raw[]): Bar[] {
  const base = rows[0].time, step = FRAME * 60;
  return rows.map((r, i) => ({ time: base + i * step, open: String(r.open), high: String(r.high), low: String(r.low), close: String(r.close), volume: String(r.volume ?? 0), confirmed: i < rows.length - 1 })) as unknown as Bar[];
}
function emaSeries(v: number[], n: number) { const a = 2 / (n + 1); const o = [v.slice(0, n).reduce((x, y) => x + y, 0) / n]; for (let i = n; i < v.length; i++) o.push(a * v[i] + (1 - a) * o[o.length - 1]); return o; }
function atrSeries(bars: Bar[], n = 14) { const tr: number[] = []; for (let i = 1; i < bars.length; i++) { const h = +bars[i].high, l = +bars[i].low, pc = +bars[i - 1].close; tr.push(Math.max(h, pc) - Math.min(l, pc)); } const a = 1 / n; let p = tr.slice(0, n).reduce((x, y) => x + y, 0) / n; const o = [p]; for (let i = n; i < tr.length; i++) { p = a * tr[i] + (1 - a) * p; o.push(p); } return o; }

type Mode = "plain" | "partial" | "trail";

function run(bars: Bar[], mode: Mode) {
  const st = STRATEGIES.find((s) => s.id === "DONCHIAN20x10-v1")!;
  const closes = bars.map((b) => +b.close);
  const trend = emaSeries(closes, 200);
  const atr = atrSeries(bars);
  const atrAt = (i: number) => { const k = i - 14; return k >= 0 && k < atr.length ? atr[k] : NaN; };
  const costBps = roundTripBps(COSTS.taker);
  const out: { t: number; r: number }[] = [];
  let pos: any = null;

  for (let i = st.minBars; i < bars.length - 1; i++) {
    const b = bars[i], o = +b.open, h = +b.high, l = +b.low;
    if (pos) {
      const long = pos.side === "BUY";
      const risk = pos.risk;
      const cost = (pos.entry * costBps) / 10000 / risk;
      const days = Math.max(0, (+b.time - pos.t) / 86400);
      const fund = long ? 0 : (pos.entry * FUNDING * days) / risk;
      let realized = 0;
      let closed = false;

      // 1) partial at +1R
      if (mode === "partial" && !pos.partial && (long ? h >= pos.entry + risk : l <= pos.entry - risk)) {
        pos.partial = true;
        realized += 0.5 * 1; // half position at +1R
        pos.stop = pos.entry; // move to breakeven
      }

      const stopHit = long ? l <= pos.stop : h >= pos.stop;
      const targetHit = long ? h >= pos.target : l <= pos.target;

      if (stopHit) {
        const gapped = long ? o < pos.stop : o > pos.stop;
        const exit = gapped ? o : pos.stop;
        const r = (long ? exit - pos.entry : pos.entry - exit) / risk;
        realized += (pos.partial ? 0.5 : 1) * r;
        out.push({ t: pos.t, r: realized - cost - fund });
        pos = null; closed = true;
      } else if (targetHit) {
        const r = (long ? pos.target - pos.entry : pos.entry - pos.target) / risk;
        realized += (pos.partial ? 0.5 : 1) * r;
        out.push({ t: pos.t, r: realized - cost - fund });
        pos = null; closed = true;
      } else if (mode === "trail" && !pos.trailed && (long ? h >= pos.entry + risk : l <= pos.entry - risk)) {
        // after +1R, trail by 1.5 ATR from the best price reached
        pos.trailed = true;
        pos.trailAt = long ? h - 1.5 * atrAt(i) : l + 1.5 * atrAt(i);
        pos.stop = long ? Math.max(pos.stop, pos.trailAt) : Math.min(pos.stop, pos.trailAt);
      } else if (mode === "trail" && pos.trailed) {
        const next = long ? h - 1.5 * atrAt(i) : l + 1.5 * atrAt(i);
        pos.stop = long ? Math.max(pos.stop, next) : Math.min(pos.stop, next);
      }
      if (closed) continue;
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
    const next = bars[i + 1], entry = +next.open;
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0)) continue;
    pos = { side: plan.side, entry, risk, stop: plan.side === "BUY" ? entry - risk : entry + risk, target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk, t: +next.time, partial: false, trailed: false };
  }
  return out;
}

function sum(xs: number[]) {
  const n = xs.length; if (!n) return { n: 0, mean: 0, pf: 0, dd: 0, wr: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const win = xs.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const loss = Math.abs(xs.filter((x) => x < 0).reduce((a, b) => a + b, 0));
  let eq = 0, peak = 0, dd = 0; for (const x of xs) { eq += x; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  const wins = xs.filter((x) => x > 0).length;
  return { n, mean: +mean.toFixed(3), pf: loss > 0 ? +(win / loss).toFixed(2) : 99, dd: +dd.toFixed(2), wr: n ? +((100 * wins) / n).toFixed(1) : 0 };
}

for (const asset of ["XAU", "BTC", "ETH"]) {
  const bars = toBars(data[`${asset}:1d`]);
  const cut = bars[Math.floor(bars.length * 0.7)].time;
  for (const mode of ["plain", "partial", "trail"] as Mode[]) {
    const trades = run(bars, mode);
    const all = sum(trades.map((x) => x.r));
    const is = sum(trades.filter((x) => x.t < cut).map((x) => x.r));
    const oos = sum(trades.filter((x) => x.t >= cut).map((x) => x.r));
    console.log(`${asset} ${mode.padEnd(7)} n=${String(all.n).padStart(3)} win=${String(all.wr).padStart(5)}% net=${String(all.mean).padStart(7)}R PF=${String(all.pf).padStart(5)} DD=${String(all.dd).padStart(6)}R | IS ${is.mean}R (${is.n}) | OOS ${oos.mean}R (${oos.n})`);
  }
}
