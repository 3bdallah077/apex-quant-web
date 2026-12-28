/**
 * Stage 5 follow-up — the dollar gate tested properly.
 *
 * The close-only proxy suggested that taking gold longs only while the dollar
 * index sits below its 50-observation average (and shorts only above) improves
 * both halves. This runs the same gate inside the real gold setup: full OHLC
 * bars, the 2xATR stop, the 0.25 ATR breakout-depth gate, and the channel exit.
 */
import { readFileSync } from "node:fs";

type R = { time: number; open: number; high: number; low: number; close: number; volume: number };
const X = (JSON.parse(readFileSync("data/yahoo.json", "utf8")) as Record<string, R[]>)["XAU:1d"];
const FAC = JSON.parse(readFileSync("data/factors.json", "utf8")) as Record<string, { time: number; close: number }[]>;

const dayOf = (t: number) => Math.floor(t / 86400);
const dxy = new Map<number, number>();
for (const r of FAC.DXY) dxy.set(dayOf(r.time), r.close);
const dxyDays = [...dxy.keys()].sort((a, b) => a - b);
const dxyIdx = new Map<number, number>();
dxyDays.forEach((d, i) => dxyIdx.set(d, i));
/** average of the last n dollar observations up to and including this day */
const dxyMa = (d: number, n = 50) => {
  const i = dxyIdx.get(d);
  if (i === undefined || i < n - 1) return NaN;
  const arr = dxyDays.slice(i - n + 1, i + 1).map((k) => dxy.get(k)!);
  return arr.reduce((a, b) => a + b, 0) / arr.length;
};

const atr: number[] = (() => {
  const tr: number[] = [];
  for (let i = 1; i < X.length; i += 1) {
    tr.push(Math.max(X[i].high, X[i - 1].close) - Math.min(X[i].low, X[i - 1].close));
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

type Tr = { t: number; net: number };
function sim(useDollar: boolean): Tr[] {
  const out: Tr[] = [];
  let pos: { side: "BUY" | "SELL"; entry: number; risk: number; stop: number; target: number; t: number } | null = null;
  for (let i = 60; i < X.length - 1; i += 1) {
    const r = X[i];
    if (pos) {
      const long = pos.side === "BUY";
      const stopHit = long ? r.low <= pos.stop : r.high >= pos.stop;
      const targetHit = long ? r.high >= pos.target : r.low <= pos.target;
      let ruleExit = false;
      if (i >= 21) {
        const w = X.slice(i - 20, i);
        ruleExit = long ? r.close < Math.min(...w.map((x) => x.low)) : r.close > Math.max(...w.map((x) => x.high));
      }
      if (stopHit || targetHit || ruleExit) {
        let exit = pos.target;
        if (stopHit) {
          const g = long ? r.open < pos.stop : r.open > pos.stop;
          exit = g ? r.open : pos.stop;
        } else if (ruleExit && !targetHit) exit = r.close;
        const gross = (long ? exit - pos.entry : pos.entry - exit) / pos.risk;
        out.push({ t: pos.t, net: gross - (pos.entry * 2.5) / 10000 / pos.risk });
        pos = null;
      }
      continue;
    }
    const a = atr[i - 14];
    if (!Number.isFinite(a) || a <= 0) continue;
    const w = X.slice(i - 55, i);
    const hi = Math.max(...w.map((x) => x.high));
    const lo = Math.min(...w.map((x) => x.low));
    const side: "BUY" | "SELL" | null = r.close > hi ? "BUY" : r.close < lo ? "SELL" : null;
    if (!side) continue;
    // the gold gate already in the engine
    const ext = side === "BUY" ? (r.close - hi) / a : (lo - r.close) / a;
    if (!(ext >= 0.25)) continue;
    if (useDollar) {
      const d = dayOf(r.time);
      const px = dxy.get(d);
      const ma = dxyMa(d, 50);
      if (!px || !Number.isFinite(ma)) continue;
      if (side === "BUY" ? !(px < ma) : !(px > ma)) continue;
    }
    const next = X[i + 1];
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
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => (xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);
const cut = X[Math.floor(X.length * 0.7)].time;
const years = (X[X.length - 1].time - X[0].time) / (365 * 86400);

for (const [label, useDollar] of [["الأساس (بوابة الذهب بس)", false], ["+ فلتر الدولار MA50", true]] as const) {
  const ts = sim(useDollar);
  const net = ts.map((t) => t.net);
  const is = ts.filter((t) => t.t < cut).map((t) => t.net);
  const oos = ts.filter((t) => t.t >= cut).map((t) => t.net);
  const t = net.length > 1 && sd(net) > 0 ? mean(net) / (sd(net) / Math.sqrt(net.length)) : 0;
  console.log(
    `${label.padEnd(24)} n=${String(net.length).padStart(3)} (${(net.length / years).toFixed(1)}/سنة) win=${((100 * net.filter((x) => x > 0).length) / net.length).toFixed(0)}% net=${mean(net).toFixed(3)}R t=${t.toFixed(2)} | تدريب ${mean(is).toFixed(3)}(${is.length}) اختبار ${mean(oos).toFixed(3)}(${oos.length})`,
  );
}
