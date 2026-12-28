/** Can a filter lift gold's hourly +0.19R without cutting the trade count much? */
import { readFileSync } from "node:fs";
import { STRATEGIES } from "../src/engine/strategies-run";
import type { Bar } from "../src/engine/core";

type Raw = { time: number; open: number; high: number; low: number; close: number; volume: number };
const H = (JSON.parse(readFileSync("data/universe-hourly.json", "utf8")) as Record<string, Raw[]>)["GC=F"];
const FRAME = 60;
const BPS = 2.5;
const WINDOW = 400;

// continuous grid for the strategy math (analyze() restarts at every session
// gap, and gold has one every day); real clock times are kept for the split.
const realT = H.map((r) => r.time);
const base = realT[0];
const bars = H.map((r, i) => ({
  time: base + i * FRAME * 60,
  open: String(r.open),
  high: String(r.high),
  low: String(r.low),
  close: String(r.close),
  volume: "0",
  confirmed: i < H.length - 1,
})) as unknown as Bar[];
const closes = bars.map((b) => +b.close);
const atr: number[] = (() => {
  const tr: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const h = +bars[i].high;
    const l = +bars[i].low;
    const pc = +bars[i - 1].close;
    tr.push(Math.max(h, pc) - Math.min(l, pc));
  }
  const n = 14;
  const a = 1 / n;
  let p = tr.slice(0, n).reduce((x, y) => x + y, 0) / n;
  const o = [p];
  for (let i = n; i < tr.length; i += 1) {
    p = a * tr[i] + (1 - a) * p;
    o.push(p);
  }
  return o;
})();
const ema200: number[] = (() => {
  const n = 200;
  const a = 2 / (n + 1);
  const o = [closes.slice(0, n).reduce((x, y) => x + y, 0) / n];
  for (let i = n; i < closes.length; i += 1) o.push(a * closes[i] + (1 - a) * o[o.length - 1]);
  return o;
})();
const atrAt = (i: number) => atr[i - 14];

type Gate = (i: number, side: "BUY" | "SELL") => boolean;
const strategy = STRATEGIES.find((s) => s.id === "DONCHIAN20x10-VOLREGIME-v1")!;

function run(gate?: Gate) {
  const trades: { t: number; net: number }[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number } | null = null;
  for (let i = strategy.minBars; i < bars.length - 1; i += 1) {
    const b = bars[i];
    const o = +b.open;
    const h = +b.high;
    const l = +b.low;
    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? l <= pos.stop : h >= pos.stop;
      const targetHit = long ? h >= pos.target : l <= pos.target;
      if (stopHit || targetHit) {
        let exit = pos.target;
        if (stopHit) {
          const g = long ? o < pos.stop : o > pos.stop;
          exit = g ? o : pos.stop;
        }
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        trades.push({ t: pos.t, net: gross - (pos.entry * BPS) / 10000 / pos.risk });
        pos = null;
      }
      continue;
    }
    const plan = strategy.plan(bars.slice(Math.max(0, i + 1 - WINDOW), i + 1), FRAME, { asset: "XAU" });
    if (!plan) continue;
    if (gate && !gate(i, plan.side)) continue;
    const next = bars[i + 1];
    const entry = +next.open;
    const risk = Math.abs(entry - plan.stop);
    if (!(risk > 0)) continue;
    pos = {
      side: plan.side,
      entry,
      risk,
      stop: plan.side === "BUY" ? entry - risk : entry + risk,
      target: plan.side === "BUY" ? entry + 2 * risk : entry - 2 * risk,
      t: realT[i + 1],
    };
  }
  return trades;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);
const cut = realT[Math.floor(H.length * 0.7)];
const years = (H[H.length - 1].time - H[0].time) / (365 * 86400);
function show(label: string, ts: { t: number; net: number }[]) {
  const net = ts.map((x) => x.net);
  const m = mean(net);
  const is = ts.filter((x) => x.t < cut).map((x) => x.net);
  const oos = ts.filter((x) => x.t >= cut).map((x) => x.net);
  const t = net.length > 1 && sd(net) > 0 ? m / (sd(net) / Math.sqrt(net.length)) : 0;
  console.log(
    `${label.padEnd(16)} n=${String(net.length).padStart(4)} (${(net.length / years).toFixed(0)}/y) net=${m.toFixed(3)}R t=${t.toFixed(2)} | IS ${mean(is).toFixed(3)}(${is.length}) OOS ${mean(oos).toFixed(3)}(${oos.length})`,
  );
}

const extOf = (i: number, side: "BUY" | "SELL") => {
  const a = atrAt(i);
  if (!Number.isFinite(a) || a <= 0 || i < 21) return NaN;
  const w = bars.slice(i - 20, i);
  return side === "BUY"
    ? (+bars[i].close - Math.max(...w.map((x) => +x.high))) / a
    : (Math.min(...w.map((x) => +x.low)) - +bars[i].close) / a;
};
const rankOf = (i: number) => {
  const a = atrAt(i);
  if (!Number.isFinite(a) || a <= 0) return NaN;
  const hist: number[] = [];
  for (let k = Math.max(0, i - 250); k < i; k += 1) {
    const ak = atrAt(k);
    if (Number.isFinite(ak) && ak > 0) hist.push(ak / closes[k]);
  }
  if (hist.length < 100) return NaN;
  return hist.filter((x) => x < a / closes[i]).length / hist.length;
};
const clvOf = (i: number, side: "BUY" | "SELL") => {
  const b = bars[i];
  const h = +b.high;
  const l = +b.low;
  const c = +b.close;
  return h > l ? (side === "BUY" ? (c - l) / (h - l) : (h - c) / (h - l)) : NaN;
};
const trendBars = (i: number, side: "BUY" | "SELL") => {
  let n = 0;
  for (let k = i; k >= 200; k -= 1) {
    const e = ema200[k - 200];
    if (!Number.isFinite(e)) break;
    if (side === "BUY" ? closes[k] > e : closes[k] < e) n += 1;
    else break;
  }
  return n;
};

show("base", run());
show("ext>=0.25", run((i, s) => !(extOf(i, s) < 0.25)));
show("ext>=0.5", run((i, s) => !(extOf(i, s) < 0.5)));
show("cap85", run((i) => !(rankOf(i) > 0.85)));
show("band25-75", run((i) => {
  const r = rankOf(i);
  return r >= 0.25 && r <= 0.75;
}));
show("clv>=0.75", run((i, s) => !(clvOf(i, s) < 0.75)));
show("session 7-17", run((i) => {
  const hUTC = new Date(realT[i] * 1000).getUTCHours();
  return hUTC >= 7 && hUTC <= 17;
}));
show("trend>=20", run((i, s) => trendBars(i, s) >= 20));
show("ext>=0.25+cap85", run((i, s) => !(extOf(i, s) < 0.25) && !(rankOf(i) > 0.85)));
