/**
 * Stage 2 — combination test. The live strategies already carry gates (BTC/ETH:
 * skip top-15% volatility; XAU: breakout at least 0.25 ATR past the channel).
 * This measures the new at-breakout features ON TOP of those gates, in-sample
 * and out-of-sample, so a filter is only adopted if the stack still holds.
 */
import { readFileSync } from "node:fs";

type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const D = JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, R[]>;
const BPS: Record<string, number> = { BTC: 8, ETH: 8, XAU: 2.5 };

const atrSeries = (rows: R[], n = 14) => {
  const tr: number[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    tr.push(Math.max(rows[i].high, rows[i - 1].close) - Math.min(rows[i].low, rows[i - 1].close));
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

type Feat = { clv: number; volRatio: number; atrRank: number; ext: number };
type Gate = (f: Feat) => boolean;

function sim(rows: R[], asset: string, mode: "channel" | "2r", gate?: Gate) {
  const atr = atrSeries(rows);
  const closes = rows.map((r) => r.close);
  const bps = BPS[asset] ?? 8;
  const trades: { t: number; net: number }[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number } | null = null;
  for (let i = 60; i < rows.length - 1; i += 1) {
    const r = rows[i];
    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? r.low <= pos.stop : r.high >= pos.stop;
      const targetHit = long ? r.high >= pos.target : r.low <= pos.target;
      let ruleExit = false;
      if (mode === "channel" && i >= 21) {
        const w = rows.slice(i - 20, i);
        ruleExit = long ? r.close < Math.min(...w.map((x) => x.low)) : r.close > Math.max(...w.map((x) => x.high));
      }
      if (stopHit || targetHit || ruleExit) {
        let exit = pos.target;
        if (stopHit) {
          const g = long ? r.open < pos.stop : r.open > pos.stop;
          exit = g ? r.open : pos.stop;
        } else if (ruleExit && !targetHit) exit = r.close;
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        trades.push({ t: pos.t, net: gross - (pos.entry * bps) / 10000 / pos.risk });
        pos = null;
      }
      continue;
    }
    const a = atr[i - 14];
    if (!Number.isFinite(a) || a <= 0) continue;
    const win = rows.slice(i - 55, i);
    const hi = Math.max(...win.map((x) => x.high));
    const lo = Math.min(...win.map((x) => x.low));
    const side: "BUY" | "SELL" | null = r.close > hi ? "BUY" : r.close < lo ? "SELL" : null;
    if (!side) continue;
    const rng = r.high - r.low;
    const clv = rng > 0 ? (side === "BUY" ? (r.close - r.low) / rng : (r.high - r.close) / rng) : 0;
    const volWin = rows.slice(Math.max(0, i - 20), i);
    const avgVol = volWin.reduce((x, y) => x + (y.volume ?? 0), 0) / Math.max(1, volWin.length);
    const volRatio = avgVol > 0 ? (r.volume ?? 0) / avgVol : 0;
    const hist: number[] = [];
    for (let k = Math.max(0, i - 250); k < i; k += 1) {
      const ak = atr[k - 14];
      if (Number.isFinite(ak) && ak > 0 && closes[k] > 0) hist.push(ak / closes[k]);
    }
    const atrRank = hist.length >= 60 ? hist.filter((x) => x < a / closes[i]).length / hist.length : NaN;
    const ext = side === "BUY" ? (r.close - hi) / a : (lo - r.close) / a;
    if (gate && !gate({ clv, volRatio, atrRank, ext })) continue;
    const next = rows[i + 1];
    const entry = next.open;
    const risk = 2 * a;
    if (!(risk > 0)) continue;
    pos = {
      side,
      entry,
      risk,
      stop: side === "BUY" ? entry - risk : entry + risk,
      target: side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: next.time,
    };
  }
  return trades;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);

const cryptoGate: Gate = (f) => !(f.atrRank > 0.85);
const goldGate: Gate = (f) => f.ext >= 0.25;

const stacks: { asset: string; mode: "channel" | "2r"; id: string; gate?: Gate }[] = [
  { asset: "BTC", mode: "2r", id: "الأساس (2R)" },
  { asset: "BTC", mode: "2r", id: "+CLV≥0.65", gate: (f) => f.clv >= 0.65 },
  { asset: "BTC", mode: "2r", id: "+CLV+فوليوم", gate: (f) => f.clv >= 0.65 && f.volRatio >= 1.2 },
  { asset: "BTC", mode: "channel", id: "الأساس (قناة)" },
  { asset: "BTC", mode: "channel", id: "+CLV≥0.65", gate: (f) => f.clv >= 0.65 },
  { asset: "ETH", mode: "channel", id: "الأساس + cap85", gate: cryptoGate },
  { asset: "ETH", mode: "channel", id: "+فوليوم≥1.2", gate: (f) => cryptoGate(f) && f.volRatio >= 1.2 },
  { asset: "ETH", mode: "channel", id: "+CLV≥0.65", gate: (f) => cryptoGate(f) && f.clv >= 0.65 },
  { asset: "XAU", mode: "channel", id: "الأساس + ext≥0.25", gate: goldGate },
  { asset: "XAU", mode: "channel", id: "+فوليوم≥1.2", gate: (f) => goldGate(f) && f.volRatio >= 1.2 },
  { asset: "XAU", mode: "channel", id: "+CLV≥0.65", gate: (f) => goldGate(f) && f.clv >= 0.65 },
];

for (const asset of ["BTC", "ETH", "XAU"]) {
  const rows = D[`${asset}:1d`];
  const cut = rows[Math.floor(rows.length * 0.7)].time;
  const years = (rows[rows.length - 1].time - rows[0].time) / (365 * 86400);
  console.log(`\n${asset} يومي`);
  for (const s of stacks.filter((x) => x.asset === asset)) {
    const ts = sim(rows, asset, s.mode, s.gate);
    if (ts.length < 5) {
      console.log(`  ${s.id}: صفقات قليلة (${ts.length})`);
      continue;
    }
    const net = ts.map((t) => t.net);
    const is = ts.filter((t) => t.t < cut).map((t) => t.net);
    const oos = ts.filter((t) => t.t >= cut).map((t) => t.net);
    const t = net.length > 1 && sd(net) > 0 ? mean(net) / (sd(net) / Math.sqrt(net.length)) : 0;
    console.log(
      `  ${s.id.padEnd(20)} n=${String(net.length).padStart(3)} (${(net.length / years).toFixed(1)}/سنة) win=${((100 * net.filter((x) => x > 0).length) / net.length).toFixed(0)}% net=${mean(net).toFixed(3)}R t=${t.toFixed(2)} | تدريب ${mean(is).toFixed(3)}(${is.length}) اختبار ${mean(oos).toFixed(3)}(${oos.length})`,
    );
  }
}
